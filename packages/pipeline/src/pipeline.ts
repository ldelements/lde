import { createReadStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Dataset, Distribution } from '@lde/dataset';
import {
  createHostLimiter,
  positiveIntOrDefault,
  type HostLimiter,
} from '@lde/host-limiter';
import type { Quad } from '@rdfjs/types';
import { StreamParser } from 'n3';
import type { DatasetSelector } from './selector.js';
import { Stage } from './stage.js';
import type { QuadTransform, SourceKind } from './stage.js';
import { AsyncQueue } from './asyncQueue.js';
import type {
  DatasetOutcome,
  DatasetWriter,
  RunContext,
  RunWriter,
  Writer,
} from './writer/writer.js';
import { FileWriter } from './writer/fileWriter.js';
import {
  type DistributionResolver,
  type ProbedDistributions,
  type ProbedSource,
  NoDistributionAvailable,
  ResolvedDistribution,
} from './distribution/resolver.js';
import { SparqlDistributionResolver } from './distribution/index.js';
import {
  importFingerprints,
  sourceFingerprint,
} from './provenance/sourceFingerprint.js';
import { shouldReprocess } from './provenance/reprocessDecision.js';
import type { ProcessingRecord } from './provenance/record.js';
import type { ProvenanceStore } from './provenance/store.js';
import {
  NetworkError,
  SparqlProbeResult,
  type ProbeResultType,
} from '@lde/distribution-probe';
import {
  importOutcomeToVerdict,
  probeResultToVerdict,
} from '@lde/distribution-health';
import { NoItemsSelected, NotSupported } from './sparql/reader.js';
import type { StageOutputResolver } from './stageOutputResolver.js';
import {
  levelOf,
  type DatasetSkipReason,
  type DistributionAnalysisResult,
  type PipelineEvent,
  type PipelineEventPayload,
  type StageSummary,
} from './pipelineEvent.js';
import type { Reporter } from './reporter.js';
import { UnreadValueTally } from './unreadValueTally.js';
import type { Validator } from './validator.js';
import {
  ConstantTimeoutPolicy,
  type TimeoutPolicy,
} from './sparql/timeoutPolicy.js';

/**
 * Why a run was abandoned rather than committed: its selector produced no
 * datasets, so the run holds no membership a writer could safely act on.
 *
 * Every writer reads the run’s selection as the authoritative membership of its
 * destination – that is what lets an In-place writer sweep departed sources and
 * a Blue/green writer ship a fresh collection. An empty selection would make
 * that reading catastrophic (delete everything / swap in an empty collection),
 * and it is indistinguishable from a registry outage or a criteria typo, so the
 * pipeline aborts instead. Handed to {@link RunWriter.abort}, whose contract –
 * leave the live destination as it was – is exactly the wanted behaviour.
 */
export class EmptySelection extends Error {
  constructor() {
    super(
      'Selection produced no datasets; abandoning the run rather than treating an empty selection as membership. The destination is unchanged.',
    );
    this.name = 'EmptySelection';
  }
}

/**
 * Context handed to a {@link PipelinePlugin.beforeStageWrite} transform: the
 * `dataset` whose merged output is being written and the `stage` that produced
 * it. The stage identity lets a transform mint stable IRIs keyed on
 * `(dataset, stage)` instead of blank nodes, which would fuse across stages and
 * datasets once the per-dataset outputs are merged into one graph (see issue
 * #474).
 */
export interface BeforeStageWriteContext {
  dataset: Dataset;
  stage: string;
}

/**
 * Context handed to a {@link PipelinePlugin.beforeDatasetWrite} transform: the
 * `dataset` whose complete, cross-stage output is being written. Unlike
 * {@link BeforeStageWriteContext} there is no `stage` – the transform sees one
 * dataset's quads from every stage as a single stream.
 */
export interface BeforeDatasetWriteContext {
  dataset: Dataset;
}

/** Plugin that hooks into pipeline lifecycle events. */
export interface PipelinePlugin {
  name: string;
  /**
   * Transform a single stage's merged output before writing (extension point
   * 2: per stage, post-merge). Runs once per stage per dataset, carrying the
   * stage identity so it can mint stable per-`(dataset, stage)` IRIs. The home
   * of stage-scoped concerns – provenance stamping, namespace rewriting of a
   * stage's own quads.
   */
  beforeStageWrite?: QuadTransform<BeforeStageWriteContext>;
  /**
   * Transform a whole dataset's output before writing (extension point 3: per
   * dataset, cross-stage). Runs once over the concatenation of every stage's
   * output for one dataset, after all stages complete and before the write is
   * flushed. The home of concerns that need to reconcile quads *across* stages
   * – deduplication, cross-stage roll-ups, or merging partition nodes that
   * different stages contribute to.
   *
   * The transform is a streaming {@link QuadTransform}: the pipeline pipes each
   * stage's output through it via a bounded queue and never materializes the
   * dataset, so a pass-through or streaming transform stays O(1). A transform
   * that genuinely needs cross-stage state buffers only its own working set.
   */
  beforeDatasetWrite?: QuadTransform<BeforeDatasetWriteContext>;
}

export interface PipelineOptions<Out = Quad> {
  datasetSelector: DatasetSelector;
  stages: Stage<Out>[];
  writers: Writer<Out> | Writer<Out>[];
  /**
   * Quad-level plugins ({@link PipelinePlugin}). Available only to a plain quad
   * pipeline: a projecting pipeline's write-side data is already the projected
   * item, and both plugin points are `QuadTransform`s with no quads to act on,
   * so the type forbids them (`never`). Reader-attached quad transforms are
   * unaffected – they run before the projection seam. See
   * {@link https://github.com/ldelements/lde/blob/main/docs/decisions/0013-project-inside-the-batch-per-root-type.md | ADR 13}.
   */
  plugins?: [Out] extends [Quad] ? PipelinePlugin[] : never;
  name?: string;
  distributionResolver?: DistributionResolver;
  chaining?: {
    stageOutputResolver: StageOutputResolver;
    /**
     * Where every chained stage writes its output, as N-Triples at
     * `<outputDir>/<stage name>/<dataset>.nt`, for the next stage to query.
     * The files stay after the run – including those a chain with
     * `chainOutput: 'last'` leaves out of what it writes – so each step can be
     * inspected; the next run of the dataset overwrites them.
     */
    outputDir: string;
  };
  /** Reporter(s) handed every {@link PipelineEvent} of a run, in array order. */
  reporter?: Reporter | readonly Reporter[];
  /**
   * Optional per-dataset processing memory. When set, the pipeline skips a
   * dataset whose source-change fingerprint and {@link pipelineVersion} both
   * match the stored record – before paying the import cost – and writes an
   * updated record after processing. When omitted, every dataset is
   * reprocessed (today’s behaviour).
   */
  provenanceStore?: ProvenanceStore;
  /**
   * Opaque, consumer-declared version of the pipeline’s output-affecting
   * logic, rotated only on releases that change output. Compared for equality,
   * never parsed or ordered. Required when {@link provenanceStore} is set (a
   * skip-enabled pipeline with no version would silently freeze); ignored
   * otherwise.
   *
   * The pipeline stores it combined with what else decides the output, so
   * that a change to any of it reprocesses every dataset without a rotation:
   * the stages in run order, sub-stages included, with the name,
   * {@link StageOptions.fingerprint} and validator’s
   * {@link Validator.fingerprint} of each. Rotate it for changes
   * these don’t cover: your own code, and an upgrade of an LDE package whose
   * release changes the output.
   */
  pipelineVersion?: string;
  /**
   * Factory producing a fresh {@link TimeoutPolicy} per dataset. Defaults
   * to {@link constantTimeoutPolicy}`(300_000)` so existing call sites
   * keep today’s 5-minute fixed budget.
   *
   * Use {@link adaptiveTimeoutPolicy} to fast-fail stages on endpoints
   * that have shown a run of consecutive timeouts. State is per
   * {@link TimeoutPolicy} instance, and the Pipeline invokes the factory
   * once per dataset so state resets between datasets.
   */
  timeout?: () => TimeoutPolicy;
}

/**
 * Split an async iterable into `count` branches that can be consumed
 * independently. Backpressure is enforced by the slowest consumer –
 * the source only advances once every branch has consumed the current item.
 */
function tee<T>(source: AsyncIterable<T>, count: number): AsyncIterable<T>[] {
  const iterator = source[Symbol.asyncIterator]();
  let current: Promise<IteratorResult<T>> | undefined;
  const consumed = new Array<boolean>(count).fill(false);
  const waiting: (() => void)[] = [];

  function advance(branch: number): Promise<IteratorResult<T>> {
    // First branch to request a new round fetches from the source.
    if (!current || consumed.every(Boolean)) {
      consumed.fill(false);
      current = iterator.next();
    }

    // This branch already consumed the current item – wait for the next round.
    if (consumed[branch]) {
      return new Promise<void>((resolve) => waiting.push(resolve)).then(() =>
        advance(branch),
      );
    }

    consumed[branch] = true;

    // All branches consumed – wake up any that are waiting for the next round.
    if (consumed.every(Boolean)) {
      for (const resolve of waiting.splice(0)) resolve();
    }

    return current;
  }

  return Array.from({ length: count }, (_, index) => ({
    [Symbol.asyncIterator](): AsyncIterator<T> {
      return {
        async next() {
          return advance(index);
        },
      };
    },
  }));
}

class FanOutWriter<Item> implements Writer<Item> {
  constructor(private readonly writers: Writer<Item>[]) {}

  async openRun(context: RunContext): Promise<RunWriter<Item>> {
    // Opening a writer's run can have side effects (a cross-pod lock, a fresh
    // collection). If one writer opens but a sibling then fails, the pipeline
    // never gets a RunWriter to abort, so roll the opened ones back here
    // before rethrowing – otherwise their locks and collections leak.
    const results = await Promise.allSettled(
      this.writers.map((writer) => writer.openRun(context)),
    );
    const opened = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) {
      await Promise.allSettled(opened.map((run) => run.abort(failure.reason)));
      throw failure.reason;
    }
    return new FanOutRunWriter<Item>(opened);
  }
}

/**
 * Run independent branch operations concurrently, giving every branch its
 * chance even when one fails; the first failure is rethrown afterwards.
 */
async function settleBranches(tasks: readonly Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (failed) throw failed.reason;
}

class FanOutRunWriter<Item> implements RunWriter<Item> {
  readonly discardsOnAbort: boolean;

  constructor(private readonly runs: RunWriter<Item>[]) {
    this.discardsOnAbort = runs.some((run) => run.discardsOnAbort);
  }

  async write(dataset: Dataset, items: AsyncIterable<Item>): Promise<void> {
    const branches = tee(items, this.runs.length);
    await Promise.all(
      this.runs.map((run, index) => run.write(dataset, branches[index])),
    );
  }

  async flush(dataset: Dataset, outcome: DatasetOutcome): Promise<void> {
    for (const run of this.runs) await run.flush?.(dataset, outcome);
  }

  async reset(dataset: Dataset): Promise<void> {
    for (const run of this.runs) await run.reset?.(dataset);
  }

  async commit(): Promise<void> {
    // Destinations are independent, so their commits (alias swaps, sweeps –
    // the slowest part of a run) need not queue behind each other.
    await settleBranches(this.runs.map((run) => run.commit()));
  }

  async abort(error: unknown): Promise<void> {
    // Abort every branch even when one abort fails: each destination must get
    // its chance to clean up.
    await settleBranches(this.runs.map((run) => run.abort(error)));
  }
}

class TransformWriter implements DatasetWriter {
  constructor(
    private readonly inner: DatasetWriter,
    private readonly transform: QuadTransform<BeforeStageWriteContext>,
    private readonly stage: string,
  ) {}

  async write(dataset: Dataset, quads: AsyncIterable<Quad>): Promise<void> {
    await this.inner.write(
      dataset,
      this.transform(quads, { dataset, stage: this.stage }),
    );
  }
  // Only write(): the Pipeline flushes the underlying run writer directly, once
  // per dataset after all stages – a TransformWriter only wraps a single write.
}

/** A dataset’s processing record, held until the run commits – by the
 *  dataset’s IRI, so the run does not hold on to every dataset it processed. */
interface RecordAwaitingCommit {
  readonly iri: URL;
  readonly record: ProcessingRecord;
}

/** Discards a dataset's queued output; used to unblock the transform on reset. */
class DatasetReset extends Error {}

/**
 * A {@link RunWriter} decorator that applies a {@link PipelinePlugin.beforeDatasetWrite}
 * transform once over a dataset's complete, cross-stage output.
 *
 * Every stage's {@link write} for a dataset feeds a single {@link AsyncQueue};
 * the transform consumes that queue as one stream and its output goes to the
 * inner writer. The queue is created on the first write and closed on
 * {@link flush}, so stage output streams through the transform (bounded by the
 * queue's backpressure) rather than being materialized. Datasets are processed
 * one at a time, so a single in-flight queue suffices.
 */
class DatasetTransformWriter implements RunWriter {
  private current?: {
    iri: string;
    queue: AsyncQueue<Quad>;
    innerWrite: Promise<void>;
  };

  readonly discardsOnAbort?: boolean;

  constructor(
    private readonly inner: RunWriter,
    private readonly transform: QuadTransform<BeforeDatasetWriteContext>,
  ) {
    this.discardsOnAbort = inner.discardsOnAbort;
  }

  async write(dataset: Dataset, quads: AsyncIterable<Quad>): Promise<void> {
    const { queue } = this.open(dataset);
    for await (const quad of quads) {
      await queue.push(quad);
    }
  }

  async flush(dataset: Dataset, outcome: DatasetOutcome): Promise<void> {
    let writeError: unknown;
    if (this.current?.iri === dataset.iri.toString()) {
      const { queue, innerWrite } = this.current;
      this.current = undefined;
      queue.close();
      // Capture rather than propagate immediately, so the inner writer still
      // gets its flush (as 'failed') to finalize/clean up this dataset.
      try {
        await innerWrite;
      } catch (error) {
        writeError = error;
      }
    }
    await this.inner.flush?.(dataset, writeError ? 'failed' : outcome);
    if (writeError) throw writeError;
  }

  async reset(dataset: Dataset): Promise<void> {
    await this.discardCurrent(dataset, new DatasetReset());
    await this.inner.reset?.(dataset);
  }

  async commit(): Promise<void> {
    await this.inner.commit();
  }

  async abort(error: unknown): Promise<void> {
    await this.discardCurrent(undefined, error);
    await this.inner.abort(error);
  }

  private open(dataset: Dataset): NonNullable<typeof this.current> {
    const iri = dataset.iri.toString();
    if (this.current?.iri === iri) return this.current;
    const queue = new AsyncQueue<Quad>();
    const innerWrite = this.inner.write(
      dataset,
      this.transform(queue, { dataset }),
    );
    // If the inner write (or the transform) fails, abort the queue so a
    // producer blocked on push() is released and surfaces the error, instead
    // of hanging forever waiting for a consumer that has stopped pulling. The
    // rejection is re-observed (and re-thrown) by flush()/discardCurrent via
    // `innerWrite`, so attaching this handler does not swallow it.
    void innerWrite.catch((error) => queue.abort(error));
    this.current = { iri, queue, innerWrite };
    return this.current;
  }

  /**
   * Abandon the in-flight dataset (the given one, or any when `dataset` is
   * undefined): abort the queue so the transform and inner write terminate,
   * then await them, swallowing the abort so it does not mask the caller's flow.
   */
  private async discardCurrent(
    dataset: Dataset | undefined,
    error: unknown,
  ): Promise<void> {
    if (!this.current) return;
    if (dataset && this.current.iri !== dataset.iri.toString()) return;
    const { queue, innerWrite } = this.current;
    this.current = undefined;
    queue.abort(error);
    await innerWrite.catch(() => undefined);
  }
}

export class Pipeline<Out = Quad> {
  private readonly name: string;
  private readonly datasetSelector: DatasetSelector;
  private readonly stages: Stage<Out>[];
  private readonly writer: Writer<Out>;
  private readonly beforeStageWrite?: QuadTransform<BeforeStageWriteContext>;
  private readonly beforeDatasetWrite?: QuadTransform<BeforeDatasetWriteContext>;
  private readonly distributionResolver: DistributionResolver;
  private readonly chaining?: PipelineOptions<Out>['chaining'];
  private readonly reporters: readonly Reporter[];
  private readonly timeoutFactory: () => TimeoutPolicy;
  /**
   * The limiter every stage’s readers run their queries on, keyed on the
   * endpoint, so each endpoint’s limit adapts to how it responds and carries
   * over to the next dataset it serves; see {@link SparqlConstructReader}.
   * Its ceiling is the highest `maxConcurrency` of any stage.
   */
  private readonly limiter: HostLimiter;
  private readonly provenanceStore?: ProvenanceStore;
  private readonly pipelineVersion?: string;

  constructor(options: PipelineOptions<Out>) {
    const hasSubStages = options.stages.some(
      (stage) => stage.stages.length > 0,
    );
    if (hasSubStages && !options.chaining) {
      throw new Error('chaining is required when any stage has sub-stages');
    }

    if (options.provenanceStore && options.pipelineVersion === undefined) {
      throw new Error(
        'pipelineVersion is required when a provenanceStore is configured',
      );
    }

    this.name = options.name ?? '';
    this.datasetSelector = options.datasetSelector;
    this.stages = options.stages;

    // The user writer is the post-merge target; the plugins' beforeStageWrite
    // transforms wrap it per stage (see stageWriter) so each carries the stage
    // identity it needs to mint stable, non-fusing IRIs.
    this.writer = Array.isArray(options.writers)
      ? new FanOutWriter<Out>(options.writers)
      : options.writers;

    // Plugins are quad-typed and only reachable when `Out` is `Quad` (the
    // `plugins` field is `never` otherwise), but inside the class body `Out` is
    // opaque, so the conditional-typed field is read as a plain plugin array.
    const plugins = options.plugins as PipelinePlugin[] | undefined;
    const transforms = plugins
      ?.map((p) => p.beforeStageWrite)
      .filter(
        (t): t is QuadTransform<BeforeStageWriteContext> => t !== undefined,
      );
    this.beforeStageWrite = transforms?.length
      ? (quads, context) => transforms.reduce((q, fn) => fn(q, context), quads)
      : undefined;

    const datasetTransforms = plugins
      ?.map((p) => p.beforeDatasetWrite)
      .filter(
        (t): t is QuadTransform<BeforeDatasetWriteContext> => t !== undefined,
      );
    this.beforeDatasetWrite = datasetTransforms?.length
      ? (quads, context) =>
          datasetTransforms.reduce((q, fn) => fn(q, context), quads)
      : undefined;
    this.distributionResolver =
      options.distributionResolver ?? new SparqlDistributionResolver();
    this.chaining = options.chaining;
    this.reporters = [options.reporter ?? []].flat();
    this.timeoutFactory =
      options.timeout ?? (() => new ConstantTimeoutPolicy(300_000));
    const ceiling = positiveIntOrDefault(
      Math.max(
        ...[...allStages(options.stages)].map((stage) => stage.maxConcurrency),
      ),
      10,
    );
    this.limiter = createHostLimiter(ceiling, ceiling);
    this.provenanceStore = options.provenanceStore;
    this.pipelineVersion = options.pipelineVersion;
  }

  async run(): Promise<void> {
    const start = Date.now();
    const runId = randomUUID();

    this.report(runId, { type: 'pipelineStart', name: this.name });

    // Fail fast on a store that cannot persist records (e.g. a provenance
    // file on a mount the runtime user cannot write to): every dataset would
    // process fine, but the records would be lost and skip-unchanged would
    // silently never engage on any later run.
    await this.provenanceStore?.check?.();
    const logicVersion = this.provenanceStore
      ? await this.logicVersion()
      : undefined;

    const selectStart = Date.now();
    const datasets = await this.datasetSelector.select();
    this.report(runId, {
      type: 'datasetsSelected',
      count: datasets.total,
      durationMs: Date.now() - selectStart,
    });

    // The run transaction: one openRun → write* → commit/abort per pipeline
    // run. `selectedSources` accumulates every selected dataset – including
    // ones skipped as unchanged – so a writer's commit can sweep by registry
    // membership.
    const selectedSources: string[] = [];
    const context: RunContext = {
      runId,
      startedAt: new Date().toISOString(),
      selectedSources: () => selectedSources,
      itemsRejected: (dataset, rejection) =>
        this.report(runId, { type: 'itemsRejected', dataset, rejection }),
      provenance: this.provenanceStore,
    };
    const openedWriter = await this.writer.openRun(context);
    // Wrap the run writer so a whole-dataset transform sees every stage's
    // output for a dataset as one stream before it is written. The transform is
    // quad-typed and only present when `Out` is `Quad` (a projecting pipeline
    // has no plugins), so narrowing the run writer to `RunWriter<Quad>` here is
    // sound – tsc cannot see that invariant.
    const runWriter: RunWriter<Out> = this.beforeDatasetWrite
      ? (new DatasetTransformWriter(
          openedWriter as unknown as RunWriter<Quad>,
          this.beforeDatasetWrite,
        ) as unknown as RunWriter<Out>)
      : openedWriter;
    let abandoned = false;
    // A writer whose abort discards the run’s output must not leave processing
    // records behind for datasets the destination never received, so their
    // records wait here for the commit. Bounded like `selectedSources`: one
    // record per dataset.
    const recordsAwaitingCommit: RecordAwaitingCommit[] | undefined =
      runWriter.discardsOnAbort ? [] : undefined;

    try {
      for await (const dataset of datasets) {
        selectedSources.push(dataset.iri.toString());
        await this.processDataset(
          dataset,
          runWriter,
          context,
          recordsAwaitingCommit,
          logicVersion,
        );
      }
      // Committing an empty selection would hand every writer an empty
      // membership as if it were the truth: an In-place writer’s sweep reads
      // every indexed source as departed and deletes the lot, and a Blue/green
      // writer swaps an empty collection live and drops the one that held the
      // data. A selector returning nothing is indistinguishable from a registry
      // outage or a criteria typo, so the run is abandoned instead – leaving
      // the destination exactly as it was, which is what `abort` already
      // guarantees for both writers. To empty a destination on purpose, drop it.
      abandoned = selectedSources.length === 0;
      if (!abandoned) {
        await runWriter.commit();
        for (const { iri, record } of recordsAwaitingCommit ?? []) {
          await this.persistRecord(
            runId,
            new Dataset({ iri, distributions: [] }),
            record,
          );
        }
      }
    } catch (error) {
      await runWriter.abort(error);
      throw error;
    }

    // Outside the try, so the run is aborted exactly once. Inside it, an abort
    // that rejected (a writer whose lock release fails, a fan-out branch that
    // rethrows) would fall into the catch and be aborted a second time, and
    // would make an abandoned run throw – which is the one thing abandoning is
    // meant not to do.
    if (abandoned) {
      const reason = new EmptySelection();
      this.report(runId, { type: 'selectionEmpty', message: reason.message });
      await runWriter.abort(reason);
    }

    const finalMemory = process.memoryUsage();
    this.report(runId, {
      type: 'pipelineComplete',
      durationMs: Date.now() - start,
      memoryUsageBytes: finalMemory.rss,
      heapUsedBytes: finalMemory.heapUsed,
    });
  }

  /**
   * The version stored with every dataset’s record: the consumer’s
   * {@link PipelineOptions.pipelineVersion}, then a hash of everything else
   * that decides the output (see there).
   */
  private async logicVersion(): Promise<string> {
    const validators = [...this.validators()];
    const fingerprints = new Map(
      await Promise.all(
        validators.map(
          async (validator) =>
            [validator, await validator.fingerprint()] as const,
        ),
      ),
    );
    // The stage tree in run order, each stage with its own validator, so that
    // reordering, nesting or moving a validator also changes the hash.
    const describe = (stages: readonly Stage<unknown>[]): unknown[] =>
      stages.map((stage) => [
        stage.name,
        stage.fingerprint ?? null,
        stage.validator ? fingerprints.get(stage.validator) : null,
        describe(stage.stages),
      ]);
    const logic = createHash('sha256')
      .update(JSON.stringify(describe(this.stages)))
      .digest('hex');
    return `${this.pipelineVersion!}+logic=${logic}`;
  }

  private async processDataset(
    dataset: Dataset,
    runWriter: RunWriter<Out>,
    context: RunContext,
    recordsAwaitingCommit: RecordAwaitingCommit[] | undefined,
    logicVersion: string | undefined,
  ): Promise<void> {
    const { runId } = context;
    const datasetStart = Date.now();
    this.report(runId, { type: 'datasetStart', dataset });
    const skip = (reason: DatasetSkipReason) =>
      this.report(runId, { type: 'datasetSkipped', dataset, reason });
    const skipOnError = (
      code: 'probeFailed' | 'resolveFailed',
      prefix: string,
      thrown: unknown,
    ) => {
      const error =
        thrown instanceof Error
          ? thrown
          : new Error(String(thrown), { cause: thrown });
      this.report(runId, {
        type: 'datasetSkipped',
        dataset,
        reason: { code, message: `${prefix}: ${error.message}` },
        error,
      });
    };

    // Probe phase: gather probe results and the source-to-be, without importing.
    let probed: ProbedDistributions;
    try {
      probed = await this.distributionResolver.probe(dataset, {
        onProbe: (distribution, result) => {
          this.report(runId, {
            type: 'distributionProbed',
            dataset,
            distribution,
            result: mapProbeResult(distribution, result),
          });
          // Shallow validity: the probe parse-validates small RDF bodies as a
          // by-product. Surface that verdict per distribution, judged against
          // the distribution's own observed fingerprint.
          const verdict = probeResultToVerdict(
            result,
            sourceFingerprint(distribution, result),
          );
          if (verdict) {
            this.report(runId, {
              type: 'distributionValidated',
              dataset,
              distribution,
              verdict,
            });
          }
        },
      });
    } catch (error) {
      skipOnError('probeFailed', 'Distribution probing failed', error);
      return;
    }

    // Derive the source-change fingerprint from the probed source: null for a
    // live SPARQL endpoint (always reprocess) or when no source is available.
    // A data dump is fingerprinted together with the dumps its import tries
    // before it (see importFingerprints), so the record names exactly what was
    // imported. Reassigned once the import tells which dump it ended on, and
    // once a reactive fallback has re-run the stages against a dump, so
    // change-detection can skip an unchanged dump on a next run where the
    // endpoint fails probing.
    const { imported: dumpFingerprints, allFailed: allDumpsFailedFingerprint } =
      importFingerprints(probed.dumps);
    const resolvedFingerprint = (
      resolved: ResolvedDistribution,
      source: ProbedSource | null,
    ): string | null => {
      const from = resolved.imported?.from;
      const index = probed.dumps.findIndex(
        ({ distribution }) => distribution === from,
      );
      if (index !== -1) return dumpFingerprints[index];
      // A resolver that ranks no dumps: the imported dump’s own fingerprint.
      if (from) return ownFingerprint(from, probed.probeResults);
      return source
        ? sourceFingerprint(source.distribution, source.probeResult)
        : null;
    };
    const sourceIsRankedDump = probed.source === probed.dumps[0];
    let fingerprint = probed.source
      ? sourceFingerprint(probed.source.distribution, probed.source.probeResult)
      : null;

    // Gate: skip an unchanged dataset before paying any import cost.
    if (this.provenanceStore) {
      let stored: ProcessingRecord | null = null;
      try {
        stored = await this.provenanceStore.get(dataset.iri);
      } catch {
        // An unreadable record must not abort the whole run, nor wrongly skip:
        // treat it as ‘never processed’ so this dataset reprocesses. The
        // periodic full reprocess is the backstop.
        stored = null;
      }
      // Unchanged when the record matches any way the import may end: the
      // dumps ranked after the one it ended on last time do not count.
      const possibleFingerprints = sourceIsRankedDump
        ? [...dumpFingerprints, allDumpsFailedFingerprint]
        : [fingerprint];
      if (
        possibleFingerprints.some(
          (sourceFingerprint) =>
            !shouldReprocess(
              { sourceFingerprint, pipelineVersion: logicVersion! },
              stored,
            ),
        )
      ) {
        skip({ code: 'unchanged', message: 'Unchanged since last run' });
        return;
      }
    }

    // Resolve phase: import a data dump only when the source is one.
    const importCallbacks = {
      onImportStart: () =>
        this.report(runId, { type: 'importStarted', dataset }),
      onImportFailed: (distribution: Distribution, error: Error) =>
        this.report(runId, {
          type: 'importFailed',
          dataset,
          distribution,
          error,
        }),
    };
    let resolved;
    // Whether the fallback source already took over, which leaves none for a
    // stage failure to fall back to.
    let tookOver = false;
    try {
      resolved = await this.distributionResolver.resolve(
        probed,
        importCallbacks,
      );
    } catch (error) {
      skipOnError('resolveFailed', 'Distribution resolution failed', error);
      return;
    }

    if (resolved instanceof NoDistributionAvailable) {
      // A failed import is a deep RDF-validity verdict on the distribution
      // attempted. Surface it per distribution even though the dataset produces
      // no summary, so an invalid distribution is recorded rather than silently
      // dropped.
      if (resolved.importFailed) {
        this.report(runId, {
          type: 'distributionValidated',
          dataset,
          distribution: resolved.importFailed.distribution,
          verdict: importOutcomeToVerdict(
            resolved.importFailed,
            ownFingerprint(
              resolved.importFailed.distribution,
              probed.probeResults,
            ),
          ),
        });
        // A failed import tried every ranked dump.
        if (sourceIsRankedDump) {
          fingerprint = allDumpsFailedFingerprint;
        }
      }
      // A source that failed to resolve gives way to the next listed one: an
      // endpoint after a dump that could not be imported.
      let fallback: ResolvedDistribution | NoDistributionAvailable | undefined;
      try {
        fallback = await this.distributionResolver.resolveFallback?.(
          probed,
          importCallbacks,
        );
      } catch (error) {
        skipOnError('resolveFailed', 'Distribution resolution failed', error);
        return;
      }
      if (!(fallback instanceof ResolvedDistribution)) {
        // Record the failure so a dataset whose source is unchanged is not
        // re-imported every run; it is retried at the next fingerprint change
        // or version rotation – or on the next run, for a writer that
        // discards on abort (see recordOutcome).
        await this.recordOutcome(
          runId,
          dataset,
          fingerprint,
          'failed',
          recordsAwaitingCommit,
          logicVersion,
        );
        skip({ code: 'noDistributionAvailable', message: resolved.message });
        return;
      }
      // The dataset is recorded under the fingerprint of the source that took
      // over – null for an endpoint, so the next run retries the import.
      resolved = fallback;
      tookOver = true;
      fingerprint = resolvedFingerprint(fallback, probed.fallback);
    } else {
      fingerprint = resolvedFingerprint(resolved, probed.source);
    }

    this.reportSelectedDistribution(runId, dataset, resolved);

    const timeout: TimeoutPolicy = this.timeoutFactory();
    const unsubscribe = timeout.subscribe?.({
      onTighten: (transition) =>
        this.report(runId, {
          ...transition,
          type: 'timeoutTightened',
          dataset,
        }),
      onRelax: (transition) =>
        this.report(runId, { ...transition, type: 'timeoutRelaxed', dataset }),
    });

    let stageFailed = false;
    // What the kept attempt’s stages could not read, reported once the dataset
    // completes.
    let unread: UnreadValueTally | undefined;
    try {
      ({ stageFailed, unread } = await this.runStages(
        dataset,
        resolved.distribution,
        sourceKindOf(resolved),
        timeout,
        runWriter,
        context,
      ));

      // Reactive fallback: an endpoint that passed probing but could not serve
      // the analysis stages is empirically incapable. Switch to the dataset’s
      // data dump and re-run all stages locally, discarding the
      // endpoint-sourced partial results. Only a live endpoint
      // (`imported === undefined`) can fall back – a run already on an
      // imported dump has nowhere further to go.
      if (
        stageFailed &&
        !tookOver &&
        resolved.imported === undefined &&
        this.distributionResolver.resolveFallback
      ) {
        // A failing fallback import must abort only this dataset, never the
        // whole run – matching the per-dataset isolation of the primary resolve
        // path. The dataset stays recorded as failed (stageFailed is already
        // true) and processing continues with the next dataset.
        try {
          const fallback = await this.distributionResolver.resolveFallback(
            probed,
            importCallbacks,
          );
          if (fallback instanceof ResolvedDistribution) {
            // The dump is now the dataset's effective source: report it as
            // selected/validated under its own change fingerprint so the next
            // run can skip an unchanged dump (the endpoint's fingerprint is
            // null, which would force a re-import every run).
            const fallbackFingerprint = resolvedFingerprint(
              fallback,
              probed.fallback,
            );
            this.reportSelectedDistribution(runId, dataset, fallback);
            // Discard the endpoint-sourced partial output before the re-run so
            // the dump-sourced stats replace it rather than appending to it.
            await runWriter.reset?.(dataset);
            ({ stageFailed, unread } = await this.runStages(
              dataset,
              fallback.distribution,
              sourceKindOf(fallback),
              timeout,
              runWriter,
              context,
            ));
            // Adopt the dump’s fingerprint only once the re-run has succeeded.
            // If the reset or the re-run throws, or a stage fails against the
            // dump, the dataset is recorded ‘failed’ under the endpoint’s
            // fingerprint (null), so the next run retries it; recorded under
            // the dump’s, a transient failure would freeze it out until the
            // dump changes.
            if (!stageFailed) {
              fingerprint = fallbackFingerprint;
            }
          } else if (fallback.importFailed) {
            // A failed dump import is a deep validity verdict on that dump –
            // surface it rather than silently keeping the endpoint's partial
            // output, matching the primary NoDistributionAvailable path.
            this.report(runId, {
              type: 'distributionValidated',
              dataset,
              distribution: fallback.importFailed.distribution,
              verdict: importOutcomeToVerdict(
                fallback.importFailed,
                ownFingerprint(
                  fallback.importFailed.distribution,
                  probed.probeResults,
                ),
              ),
            });
          }
        } catch (error) {
          this.reportStageFailed(
            runId,
            dataset,
            'reactive-dump-fallback',
            error,
          );
        }
      }
    } finally {
      await this.distributionResolver.cleanup?.();
      unsubscribe?.();
    }

    try {
      await runWriter.flush?.(dataset, stageFailed ? 'failed' : 'success');
    } catch (error) {
      // A per-dataset writer failure must not abort the whole run: isolate it
      // like a stage failure so the remaining datasets still process. The
      // dataset is recorded 'failed' below and retried on the next run.
      this.reportStageFailed(runId, dataset, 'write', error);
      stageFailed = true;
    }
    await this.reportValidators(runId, dataset);
    // A dataset whose stages threw produced incomplete output; record it as
    // ‘failed’ rather than freezing a broken result under a ‘success’ record.
    await this.recordOutcome(
      runId,
      dataset,
      fingerprint,
      stageFailed ? 'failed' : 'success',
      recordsAwaitingCommit,
      logicVersion,
    );
    if (!stageFailed && unread !== undefined) {
      for (const entry of unread.entries()) {
        this.report(runId, { type: 'valuesUnread', dataset, unread: entry });
      }
    }
    const datasetMemory = process.memoryUsage();
    this.report(runId, {
      type: 'datasetComplete',
      dataset,
      durationMs: Date.now() - datasetStart,
      memoryUsageBytes: datasetMemory.rss,
      heapUsedBytes: datasetMemory.heapUsed,
    });
  }

  private report(runId: string, payload: PipelineEventPayload): void {
    if (this.reporters.length === 0) return;
    const event = {
      ...payload,
      defaultLevel: levelOf(payload),
      timestamp: new Date(),
      runId,
    } as PipelineEvent;
    for (const reporter of this.reporters) {
      // A reporter only observes the run, so its failure must not change it:
      // the other reporters still get the event, and the run carries on.
      try {
        reporter.onEvent(event);
      } catch (error) {
        process.emitWarning(
          `A reporter threw on a ${event.type} event: ${error instanceof Error ? error.message : String(error)}`,
          {
            type: 'ReporterWarning',
            detail: error instanceof Error ? error.stack : undefined,
          },
        );
      }
    }
  }

  private reportStageFailed(
    runId: string,
    dataset: Dataset,
    stage: string,
    error: unknown,
  ): void {
    this.report(runId, {
      type: 'stageFailed',
      dataset,
      stage,
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }

  /**
   * Record how a dataset’s processing ended, when a store is configured:
   * persisted at once, or – for a writer that discards the run’s output on
   * abort – once the run has committed.
   *
   * Such a writer builds the destination anew, so a failed dataset may be
   * missing from it altogether: its failure is recorded under no fingerprint,
   * which never compares equal, and the dataset is retried on every run rather
   * than skipped as unchanged until its source changes.
   */
  private async recordOutcome(
    runId: string,
    dataset: Dataset,
    fingerprint: string | null,
    status: ProcessingRecord['status'],
    recordsAwaitingCommit: RecordAwaitingCommit[] | undefined,
    logicVersion: string | undefined,
  ): Promise<void> {
    // Set exactly when a provenance store is.
    if (logicVersion === undefined) return;
    const record: ProcessingRecord = {
      sourceFingerprint: fingerprint,
      pipelineVersion: logicVersion,
      generatedAt: new Date().toISOString(),
      status,
    };
    if (recordsAwaitingCommit) {
      recordsAwaitingCommit.push({
        iri: dataset.iri,
        record:
          status === 'failed' ? { ...record, sourceFingerprint: null } : record,
      });
      return;
    }
    await this.persistRecord(runId, dataset, record);
  }

  /** Persist a dataset’s processing record. */
  private async persistRecord(
    runId: string,
    dataset: Dataset,
    record: ProcessingRecord,
  ): Promise<void> {
    try {
      await this.provenanceStore?.set(dataset.iri, record);
    } catch (error) {
      // A failed write must not abort the run – the dataset simply
      // reprocesses next run, its record not yet updated – but it must be
      // surfaced: a store that fails every write silently disables
      // skip-unchanged.
      this.reportStageFailed(runId, dataset, 'provenance', error);
    }
  }

  private async reportValidators(
    runId: string,
    dataset: Dataset,
  ): Promise<void> {
    for (const validator of this.validators()) {
      const report = await validator.report(dataset);
      this.report(runId, { type: 'datasetValidated', dataset, report });
    }
  }

  // Walks every stage and sub-stage to collect validators; it reads only
  // `validator`/`stages`, never output, so it is agnostic to the item type.
  private validators(): Set<Validator> {
    const validators = new Set<Validator>();
    for (const stage of allStages(this.stages)) {
      if (stage.validator) validators.add(stage.validator);
    }
    return validators;
  }

  /**
   * The writer a stage's merged output is written through: the open run
   * wrapped with the plugins' {@link PipelinePlugin.beforeStageWrite}
   * transforms, carrying this `stage`'s identity so a transform can mint stable
   * per-`(dataset, stage)` IRIs rather than blank nodes.
   */
  private stageWriter(
    runWriter: RunWriter<Out>,
    stage: string,
  ): DatasetWriter<Out> {
    // `beforeStageWrite` is quad-typed and only present when `Out` is `Quad` (a
    // projecting pipeline has no plugins), so the `TransformWriter` wrap is
    // reached only in that case; tsc cannot see the invariant, hence the casts.
    return this.beforeStageWrite
      ? (new TransformWriter(
          runWriter as unknown as DatasetWriter<Quad>,
          this.beforeStageWrite,
          stage,
        ) as unknown as DatasetWriter<Out>)
      : runWriter;
  }

  /**
   * Report a resolved distribution as the dataset's selected source, plus its
   * deep validity verdict when it was imported. Shared by the primary resolve
   * path and the reactive dump fallback so both surface the same reporter
   * events for the source they actually use. A completed data-dump import is a
   * deep validity verdict on the imported distribution (valid, or empty when it
   * yielded no triples); native SPARQL endpoints are not imported and carry no
   * deep verdict.
   */
  private reportSelectedDistribution(
    runId: string,
    dataset: Dataset,
    resolved: ResolvedDistribution,
  ): void {
    this.report(runId, {
      type: 'distributionSelected',
      dataset,
      distribution: resolved.distribution,
      imported: resolved.imported,
    });

    if (resolved.imported) {
      this.report(runId, {
        type: 'distributionValidated',
        dataset,
        distribution: resolved.imported.from,
        verdict: importOutcomeToVerdict(
          {
            type: 'successful',
            distribution: resolved.imported.from,
            tripleCount: resolved.imported.tripleCount,
            warnings: [],
          },
          ownFingerprint(resolved.imported.from, resolved.probeResults),
        ),
      });
    }
  }

  /**
   * Run every top-level stage against one distribution, catching and reporting
   * per-stage failures so one failing stage does not abort the rest. Returns
   * whether any stage hard-failed – the signal the reactive dump fallback
   * reacts to – and what the stages could not read, which belongs to this
   * attempt alone.
   */
  private async runStages(
    dataset: Dataset,
    distribution: Distribution,
    source: SourceKind,
    timeout: TimeoutPolicy,
    runWriter: RunWriter<Out>,
    context: RunContext,
  ): Promise<{ stageFailed: boolean; unread: UnreadValueTally }> {
    const unread = new UnreadValueTally();
    let stageFailed = false;
    for (const stage of this.stages) {
      try {
        if (stage.stages.length > 0) {
          await this.runChain(
            dataset,
            distribution,
            source,
            stage,
            runWriter,
            context,
            timeout,
          );
        } else {
          await this.runStage(
            context.runId,
            dataset,
            distribution,
            stage,
            this.stageWriter(runWriter, stage.name),
            source,
            timeout,
            unread,
          );
        }
      } catch (error) {
        stageFailed = true;
        this.reportStageFailed(context.runId, dataset, stage.name, error);
      }
    }
    return { stageFailed, unread };
  }

  /**
   * Run a stage with reporting. Returns the {@link NotSupported} reason when
   * the stage was skipped, and nothing when it ran.
   */
  private async runStage<Item>(
    runId: string,
    dataset: Dataset,
    distribution: Distribution,
    stage: Stage<Item>,
    writer: DatasetWriter<Item>,
    source: SourceKind,
    timeout?: TimeoutPolicy,
    unread?: UnreadValueTally,
  ): Promise<NotSupported | undefined> {
    this.report(runId, { type: 'stageStart', dataset, stage: stage.name });
    const stageStart = Date.now();

    let itemsProcessed = 0;
    let quadsGenerated = 0;
    let summary: StageSummary | undefined;

    const result = await stage.run(dataset, distribution, writer, {
      source,
      onProgress: (items, quads) => {
        itemsProcessed = items;
        quadsGenerated = quads;
        const stageMemory = process.memoryUsage();
        this.report(runId, {
          type: 'stageProgress',
          dataset,
          stage: stage.name,
          itemsProcessed,
          quadsGenerated,
          memoryUsageBytes: stageMemory.rss,
          heapUsedBytes: stageMemory.heapUsed,
        });
      },
      timeout,
      limiter: this.limiter,
      onRootSkipped: (root, error) =>
        this.report(runId, {
          type: 'rootSkipped',
          dataset,
          stage: stage.name,
          root,
          error,
        }),
      valueUnread:
        unread && ((target, field, value) => unread.add(target, field, value)),
      onComplete: (stageSummary) => {
        summary = stageSummary;
      },
    });

    if (result instanceof NotSupported) {
      this.report(runId, {
        type: 'stageSkipped',
        dataset,
        stage: stage.name,
        reason: {
          code:
            result instanceof NoItemsSelected
              ? 'noItemsSelected'
              : 'notSupported',
          message: result.message,
        },
      });
      return result;
    }

    this.report(runId, {
      type: 'stageComplete',
      dataset,
      stage: stage.name,
      itemsProcessed,
      quadsGenerated,
      durationMs: Date.now() - stageStart,
      ...summary,
    });
    return undefined;
  }

  /**
   * Run a stage in chained mode. A stage whose item selector selects nothing
   * produced empty output, which the next stage can still read; any other
   * NotSupported throws, because the chain cannot continue without the stage.
   */
  private async runChainedStage<Item>(
    runId: string,
    dataset: Dataset,
    distribution: Distribution,
    stage: Stage<Item>,
    writer: DatasetWriter<Item>,
    source: SourceKind,
    timeout?: TimeoutPolicy,
  ): Promise<void> {
    const skipped = await this.runStage(
      runId,
      dataset,
      distribution,
      stage,
      writer,
      source,
      timeout,
    );
    if (skipped && !(skipped instanceof NoItemsSelected)) {
      throw new Error(
        `Stage '${stage.name}' returned NotSupported in chained mode`,
      );
    }
  }

  private async runChain(
    dataset: Dataset,
    distribution: Distribution,
    source: SourceKind,
    stage: Stage<Out>,
    runWriter: RunWriter<Out>,
    context: RunContext,
    timeout?: TimeoutPolicy,
  ): Promise<void> {
    const { stageOutputResolver, outputDir } = this.chaining!;
    // Scratch files of every stage in the chain, in order; `chainOutput`
    // decides which of them reach the writers.
    const outputFiles: string[] = [];

    // Chaining is a quad-only concern: every stage in a chain writes N-Triples
    // to a scratch FileWriter (a `Writer<Quad>`), and a chained parent cannot
    // project (a stage with `stages` forbids `project`), so it emits quads. The
    // requirement "sub-stages imply `Out` is `Quad`" is not expressible – `stages`
    // and `chaining` are independent options – so it is a runtime contract, and
    // the scratch machinery treats the parent stage as `Stage<Quad>`.
    const runScratchStage = async (
      chainedStage: Stage<Quad>,
      stageDistribution: Distribution,
      stageSource: SourceKind,
    ): Promise<string> => {
      const scratchWriter = new FileWriter({
        outputDir: `${outputDir}/${chainedStage.name}`,
        format: 'n-triples',
      });
      const outputPath = scratchWriter.getOutputPath(dataset);
      // The FileWriter writes no file for empty output, so remove the previous
      // run's file first: it must never stand in for this run's output.
      await rm(outputPath, { force: true });
      const scratchRun = await scratchWriter.openRun(context);
      try {
        await this.runChainedStage(
          context.runId,
          dataset,
          stageDistribution,
          chainedStage,
          scratchRun,
          stageSource,
          timeout,
        );
        await scratchRun.flush(dataset, 'success');
        await scratchRun.commit();
      } catch (error) {
        await scratchRun.abort(error);
        throw error;
      }
      // A stage that produced nothing leaves an empty file, so the next stage
      // and the writers read an empty graph rather than a missing file.
      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(outputPath, '', { flag: 'a' });
      return outputPath;
    };

    try {
      // 1. Run parent stage → scratch FileWriter (quad-only, per above).
      const parentOutput = await runScratchStage(
        stage as unknown as Stage<Quad>,
        distribution,
        source,
      );
      outputFiles.push(parentOutput);

      // 2. Chain through children.
      let currentDistribution = await stageOutputResolver.resolve(parentOutput);
      for (let i = 0; i < stage.stages.length; i++) {
        // A child reads its parent’s output, which the pipeline serves from
        // a store of its own, as it does an imported dump.
        const childOutput = await runScratchStage(
          stage.stages[i],
          currentDistribution,
          'dump',
        );
        outputFiles.push(childOutput);

        if (i < stage.stages.length - 1) {
          currentDistribution = await stageOutputResolver.resolve(childOutput);
        }
      }

      // 3. Concatenate the output files `chainOutput` selects → the open run,
      // applying the plugins' beforeStageWrite transforms once for the chain
      // under the parent stage. The concatenation is quads (per the quad-only
      // contract above), written to the `Out`-typed run writer – sound because
      // chaining implies `Quad`.
      const emitted =
        stage.chainOutput === 'last' ? outputFiles.slice(-1) : outputFiles;
      await this.stageWriter(runWriter, stage.name).write(
        dataset,
        this.readFiles(emitted) as unknown as AsyncIterable<Out>,
      );
    } finally {
      await stageOutputResolver.cleanup();
    }
  }

  private async *readFiles(paths: string[]): AsyncIterable<Quad> {
    for (const path of paths) {
      const stream = createReadStream(path);
      const parser = new StreamParser();
      stream.pipe(parser);
      try {
        for await (const quad of parser) {
          yield quad as Quad;
        }
      } finally {
        stream.destroy();
      }
    }
  }
}

/** Every stage, with the stages chained under it. */
function* allStages(
  stages: readonly Stage<unknown>[],
): Iterable<Stage<unknown>> {
  for (const stage of stages) {
    yield stage;
    yield* allStages(stage.stages);
  }
}

/**
 * A distribution’s own source fingerprint, judged from its probe result among
 * `probeResults`, or `null` when it was not probed.
 */
function ownFingerprint(
  distribution: Distribution,
  probeResults: readonly ProbeResultType[],
): string | null {
  const probeResult = probeResults.find(
    (result) => result.url === distribution.accessUrl.toString(),
  );
  return probeResult ? sourceFingerprint(distribution, probeResult) : null;
}

function mapProbeResult(
  distribution: Distribution,
  result: ProbeResultType,
): DistributionAnalysisResult {
  const fingerprint = sourceFingerprint(distribution, result);
  if (result instanceof NetworkError) {
    return {
      type: 'network-error' as const,
      available: false,
      error: result.message,
      warnings: [],
      fingerprint,
    };
  }
  return {
    type:
      result instanceof SparqlProbeResult
        ? ('sparql' as const)
        : ('data-dump' as const),
    available: result.isSuccess(),
    statusCode: result.statusCode,
    error: result.failureReason ?? undefined,
    warnings: result.warnings,
    fingerprint,
  };
}

/** What kind of source a resolved distribution serves the stages. */
function sourceKindOf(resolved: ResolvedDistribution): SourceKind {
  return resolved.imported === undefined ? 'endpoint' : 'dump';
}
