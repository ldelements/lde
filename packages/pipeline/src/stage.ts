import { Dataset, Distribution } from '@lde/dataset';
import {
  createHostLimiter,
  positiveIntOrDefault,
  type HostLimiter,
} from '@lde/host-limiter';
import type { Quad } from '@rdfjs/types';
import type { ReadOptions, Reader, VariableBindings } from './sparql/reader.js';
import { NoItemsSelected, NotSupported } from './sparql/reader.js';
import type { TimeoutPolicy } from './sparql/timeoutPolicy.js';
import {
  datasetBindingsFor,
  type DatasetBindings,
  type DatasetBindingsProvider,
} from './sparql/datasetBindings.js';
import { batch } from './batch.js';
import type { Validator } from './validator.js';
import type { DatasetWriter } from './writer/writer.js';
import { AsyncQueue } from './asyncQueue.js';
import type { StageSummary, UnreadValue } from './pipelineEvent.js';
import { StageTally } from './stageTally.js';

/**
 * Transforms a quad stream, given the context of its extension point.
 *
 * Every pipeline extension is the same operation – intercept the quad stream,
 * `AsyncIterable<Quad> → AsyncIterable<Quad>` – differing only in *where* it
 * runs and the `Ctx` in scope. See
 * {@link https://github.com/ldelements/lde/blob/main/docs/decisions/0002-unify-pipeline-extension-on-quad-transforms.md | ADR 2}.
 */
export type QuadTransform<Ctx> = (
  quads: AsyncIterable<Quad>,
  context: Ctx,
) => AsyncIterable<Quad>;

/**
 * Context handed to a {@link QuadTransform} attached to a reader (extension
 * point 1: per-reader output, pre-merge).
 *
 * `distribution` gives the transform endpoint reach – it may fire its own
 * SPARQL queries – and `stage` carries the stage identity.
 */
export interface ReaderContext {
  dataset: Dataset;
  distribution: Distribution;
  stage: string;
  /**
   * Add `amount` (1 when left out) to the count called `name`. The pipeline
   * adds up each name over the stage and reports the totals when it completes
   * (`stageComplete`’s `counts`) – how many images were fetched and how many
   * came from a store, say.
   */
  count(name: string, amount?: number): void;
}

/**
 * The pipeline's one type-changing seam: turn a root-complete batch of quads
 * into a stage's output items. The only extension point whose output is not
 * `Quad` – a quad enrichment is a {@link QuadTransform} attached to a reader
 * (extension point 1), which runs *before* this. See
 * {@link https://github.com/ldelements/lde/blob/main/docs/decisions/0013-project-inside-the-batch-per-root-type.md | ADR 13}.
 */
export type BatchTransform<Out> = (
  quads: readonly Quad[],
  context: BatchContext,
) => Iterable<Out> | AsyncIterable<Out>;

/**
 * Context handed to a {@link BatchTransform}: {@link ReaderContext} plus the
 * batch's selected roots. `bindings` are the item-selector rows the readers were
 * given as a `VALUES` block, so the batch is root-complete by construction – the
 * projection frames exactly these roots rather than discovering them.
 */
export interface BatchContext extends ReaderContext {
  bindings: readonly VariableBindings[];
  /**
   * Report a value the transform could not read and so left out of the item
   * it produced – an integer field over `onbekend`, say. The pipeline tallies
   * them per (`target`, `field`) and reports them when the dataset completes
   * (the `valuesUnread` event).
   */
  valueUnread(target: string, field: string, unread: UnreadValue): void;
}

/**
 * An {@link Reader} with zero or more {@link QuadTransform}s attached as data.
 *
 * The stage runner applies the transform(s) in order to **this reader's
 * output** before merging it with sibling readers. The window is one
 * `read()` call:
 *
 * - for a global stage that is the reader's complete output;
 * - for a per-class stage that is one batch – one class at `batchSize: 1`.
 *
 * Decorating a reader is therefore construction-time data, not a wrapping
 * class: the runner is the only code that delegates to the inner reader.
 */
export interface AttachedReader {
  reader: Reader;
  transform?: QuadTransform<ReaderContext> | QuadTransform<ReaderContext>[];
}

/** One or more readers, each optionally carrying attached transforms. */
export type StageReaders =
  Reader | AttachedReader | (Reader | AttachedReader)[];

/** A reader paired with its attached transforms, normalised to an array. */
interface NormalizedReader {
  reader: Reader;
  transforms: QuadTransform<ReaderContext>[];
  /** The position of the reader’s first transform among all of the stage’s. */
  firstTransform: number;
}

export interface StageOptions<Out = Quad> {
  name: string;
  readers: StageReaders;
  itemSelector?: ItemSelector;
  /**
   * Turn each root-complete batch into this stage's output items – the one seam
   * whose output type differs from `Quad` ({@link BatchTransform}). Requires
   * {@link StageOptions.itemSelector} (a batch only exists under a selector) and
   * forbids {@link StageOptions.stages} (a chained stage serializes to
   * N-Triples, which a projected item cannot). Omit for a plain quad stage.
   */
  project?: BatchTransform<Out>;
  /**
   * Capacity of the bounded queue funnelling this stage's concurrent batches
   * into the single write. The queue applies backpressure at this many items,
   * so it bounds memory – set it where the cost per item is large (a projected
   * document is far heavier than a quad). Only meaningful with an item selector.
   *
   * @default 128
   */
  queueCapacity?: number;
  /**
   * Maximum number of bindings per reader call.
   *
   * Also the item selector’s page size for a live endpoint, so that each
   * paginated request fills one batch. From an imported dump,
   * `SparqlItemSelector` fetches pages of 1000 bindings by default (its
   * `pageSize`) and the stage cuts them into batches of this size.
   *
   * Give a value per {@link SourceKind} where the two kinds of source want
   * different sizes: an engine that imported a dump for this run alone
   * answers a large batch easily, while a live endpoint shared with others
   * may fail on one. The pipeline tells the stage which kind it reads
   * ({@link RunOptions.source}).
   *
   * ```ts
   * batchSize: { endpoint: 10, dump: 100 }
   * ```
   *
   * @default 10
   */
  batchSize?: number | Readonly<Record<SourceKind, number>>;
  /**
   * Maximum concurrent in-flight SPARQL queries. Within each batch, all
   * readers run in parallel; the number of concurrent batches is
   * automatically reduced to `⌊maxConcurrency / readerCount⌋` so the
   * total query pressure stays within this limit.
   *
   * @default 10
   */
  maxConcurrency?: number;
  /**
   * Where this stage reads, when that is **not** the dataset’s own
   * distribution: given the dataset and the distribution the pipeline resolved
   * for it, return the {@link Distribution} this stage should use instead.
   *
   * One hook covers the whole stage – the item selector and every reader are
   * handed the same substitute – because a stage that reads elsewhere must
   * *select* there too, or its roots and its quads come from different sources.
   *
   * The dataset is passed so the substitute can be derived per dataset. The
   * motivating case is a stage sourced from the dataset registry rather than
   * from the dataset’s data: the registry endpoint is fixed, but the graph to
   * scope to is the dataset in hand.
   *
   * ```ts
   * sourceFor: (dataset) => {
   *   const source = new Distribution(registryEndpoint, SPARQL_MEDIA_TYPE);
   *   source.namedGraph = dataset.iri.toString();
   *   return source;
   * }
   * ```
   *
   * Omit it – the default – to read the dataset’s own distribution.
   *
   * A **chained child** stage may not declare one: a child is handed its
   * parent’s output as its distribution, so substituting a source would discard
   * the chain it exists to continue. The parent’s constructor rejects that.
   */
  sourceFor?: (dataset: Dataset, distribution: Distribution) => Distribution;
  /** Child stages that chain off this stage's output. */
  stages?: Stage[];
  /**
   * Which outputs of this stage’s chain reach the pipeline’s writers:
   *
   * - `'all'` – this stage’s output and that of every chained stage. Use it
   *   when each stage adds to the result, such as a chained stage that
   *   enriches this stage’s output with data from another source.
   * - `'last'` – only the last chained stage’s output. Use it when the earlier
   *   stages produce working graphs that only feed the next stage, such as a
   *   normalisation that a shared mapping then reads: they still write their
   *   scratch files for the next stage to query, but the chain leaves them out
   *   of what it writes. Their validation still runs and is reported.
   *
   * Requires {@link StageOptions.stages}: a stage without them is no chain, and
   * its output is always written.
   *
   * @default 'all'
   */
  chainOutput?: 'all' | 'last';
  /**
   * Treat a supported stage that produces no quads as a hard failure (throws),
   * rather than a legitimately empty result.
   *
   * Set this for stages whose query must yield output – typically a scalar
   * aggregate such as `SELECT (COUNT(*) AS ?n)`, which always returns exactly
   * one row, so zero quads can only mean the endpoint truncated or aborted the
   * response (e.g. a timeout surfaced as an empty `HTTP 200`). The resulting
   * failure flows through the pipeline like any other hard stage failure,
   * triggering the reactive dump fallback when one is configured.
   *
   * Leave it `false` (default) for stages that may legitimately be empty, such
   * as class/property partitions of a dataset that lacks that structure.
   *
   * @default false
   */
  expectsOutput?: boolean;
  /** Optional validation of the combined quads produced by all readers per batch. */
  validation?: {
    validator: Validator;
    /** What to do when a batch fails validation. @default 'write' */
    onInvalid?: 'write' | 'skip' | 'halt';
  };
  /**
   * Supplies additional per-dataset bindings beyond the built-in DCAT ones
   * (see {@link DATASET_BINDING_VARIABLES}), for values this library can't
   * know about (e.g. a caller-local `edm:type`). Handed to both the item
   * selector and every reader.
   */
  bindingsProvider?: DatasetBindingsProvider;
  /**
   * An opaque string that changes whenever this stage’s output could change
   * for the same source – its queries, the version of the code that builds
   * them – and only then. Compared for equality only, never parsed.
   *
   * A pipeline with a provenance store reprocesses every dataset when a stage’s
   * fingerprint differs from the one stored with that dataset’s last run; see
   * {@link PipelineOptions.pipelineVersion}. Set it from code that generates
   * stages, such as one stage per shape of a shapes file. Omit it for a stage
   * whose logic only changes with the consumer’s own `pipelineVersion`.
   */
  fingerprint?: string;
}

/**
 * What a stage reads: a live SPARQL `endpoint` the dataset publishes, or a
 * data `dump` the pipeline imported into a store of its own for the run.
 */
export type SourceKind = 'endpoint' | 'dump';

export interface RunOptions extends Pick<
  ReadOptions,
  'limiter' | 'onRootSkipped'
> {
  onProgress?: (itemsProcessed: number, quadsGenerated: number) => void;
  /**
   * What the distribution handed to {@link Stage.run} serves, which picks the
   * {@link StageOptions.batchSize} of a stage that gives one per kind. A stage
   * whose {@link StageOptions.sourceFor} substitutes another distribution reads
   * a source the pipeline did not resolve, so it reads that as an `endpoint`
   * whatever this says.
   *
   * @default 'endpoint'
   */
  source?: SourceKind;
  /**
   * Per-dataset {@link TimeoutPolicy} threaded through to readers and
   * item selectors. The Pipeline owns lifecycle (factory invocation per
   * dataset), so a single policy instance covers all stages and child
   * stages within one dataset.
   */
  timeout?: TimeoutPolicy;
  /** Receives what a {@link BatchTransform} reports through
   *  {@link BatchContext.valueUnread}; dropped when absent. */
  valueUnread?: BatchContext['valueUnread'];
  /** Receives where the stage spent its time and what it counted, once, when
   *  it completes. Not called for a stage that is not supported or that fails. */
  onComplete?: (summary: StageSummary) => void;
}

/** Options accepted by {@link ItemSelector.select}. */
export interface SelectOptions {
  /** Per-call timeout policy. */
  timeout?: TimeoutPolicy;
  /**
   * Dataset-level bindings so an {@link ItemSelector} can inject the same
   * bindings a reader would, e.g. to filter selected items by
   * `?datasetLicense` – see {@link injectDatasetBindings}.
   */
  datasetBindings?: DatasetBindings;
  /**
   * What the distribution handed to {@link ItemSelector.select} serves, as the
   * stage reads it ({@link RunOptions.source}). A selector may page an
   * imported dump in larger requests than a live endpoint.
   *
   * @default 'endpoint'
   */
  source?: SourceKind;
}

export class Stage<Out = Quad> {
  readonly name: string;
  readonly stages: readonly Stage[];
  /** Whether an empty result is treated as a hard failure. @see {@link StageOptions.expectsOutput} */
  readonly expectsOutput: boolean;
  /** Whether this stage reads a source of its own rather than the dataset’s
   *  resolved distribution. @see {@link StageOptions.sourceFor} */
  readonly sourcesOwnData: boolean;
  /** Which outputs of this stage’s chain reach the pipeline’s writers.
   *  @see {@link StageOptions.chainOutput} */
  readonly chainOutput: 'all' | 'last';
  /** Maximum concurrent in-flight SPARQL queries. @see {@link StageOptions.maxConcurrency} */
  readonly maxConcurrency: number;
  /** What decides this stage’s output besides the source.
   *  @see {@link StageOptions.fingerprint} */
  readonly fingerprint?: string;
  private readonly readers: NormalizedReader[];
  private readonly itemSelector?: ItemSelector;
  private readonly batchSize: number | Readonly<Record<SourceKind, number>>;
  /** The limiter of a run not given one, so its batches back off together. */
  private readonly limiter: HostLimiter;
  private readonly validation?: StageOptions<Out>['validation'];
  private readonly project?: BatchTransform<Out>;
  private readonly queueCapacity?: number;
  private readonly sourceFor?: StageOptions<Out>['sourceFor'];
  private readonly bindingsProvider?: DatasetBindingsProvider;

  constructor(options: StageOptions<Out>) {
    if (options.project && !options.itemSelector) {
      throw new Error(
        `Stage '${options.name}': 'project' requires an 'itemSelector' – without one there is no batch to project, only the readers' whole output.`,
      );
    }
    if (options.project && (options.stages?.length ?? 0) > 0) {
      throw new Error(
        `Stage '${options.name}': 'project' cannot combine with chained 'stages' – a chained stage serializes to N-Triples, which a projected item cannot.`,
      );
    }
    if (options.chainOutput && !options.stages?.length) {
      throw new Error(
        `Stage '${options.name}': 'chainOutput' requires chained 'stages' – set it on the stage that starts the chain.`,
      );
    }
    // A child is handed its parent's output as its distribution; a `sourceFor`
    // would substitute that away, silently reading elsewhere instead of
    // continuing the chain. Caught here rather than at run time, where it looks
    // like a chain that mysteriously produced nothing.
    const sourcedChild = options.stages?.find((child) => child.sourcesOwnData);
    if (sourcedChild) {
      throw new Error(
        `Stage '${options.name}': chained stage '${sourcedChild.name}' declares 'sourceFor' – a chained stage reads its parent's output, so it cannot source its own data.`,
      );
    }
    // A chain is one line: the pipeline runs only the direct children, so a
    // child's own `stages` would silently never run.
    const nestingChild = options.stages?.find(
      (child) => child.stages.length > 0,
    );
    if (nestingChild) {
      throw new Error(
        `Stage '${options.name}': chained stage '${nestingChild.name}' declares 'stages' – a chain is one line, so list its stages under '${options.name}' instead.`,
      );
    }
    // Each stage in a chain writes its scratch file under its own name, so two
    // stages with one name would overwrite each other's output.
    const chainNames = [
      options.name,
      ...(options.stages ?? []).map((child) => child.name),
    ];
    const duplicateName = chainNames.find(
      (name, index) => chainNames.indexOf(name) !== index,
    );
    if (duplicateName) {
      throw new Error(
        `Stage '${options.name}': two stages in the chain are named '${duplicateName}' – each writes its scratch file under its name, so the names must differ.`,
      );
    }
    this.name = options.name;
    this.stages = options.stages ?? [];
    this.readers = normalizeReaders(options.readers);
    this.itemSelector = options.itemSelector;
    this.batchSize = options.batchSize ?? 10;
    this.maxConcurrency = options.maxConcurrency ?? 10;
    const ceiling = positiveIntOrDefault(this.maxConcurrency, 10);
    this.limiter = createHostLimiter(ceiling, ceiling);
    this.validation = options.validation;
    this.expectsOutput = options.expectsOutput ?? false;
    this.project = options.project;
    this.queueCapacity = options.queueCapacity;
    this.sourceFor = options.sourceFor;
    this.sourcesOwnData = options.sourceFor !== undefined;
    this.chainOutput = options.chainOutput ?? 'all';
    this.bindingsProvider = options.bindingsProvider;
    this.fingerprint = options.fingerprint;
  }

  /** The validator for this stage, if configured. */
  get validator(): Validator | undefined {
    return this.validation?.validator;
  }

  async run(
    dataset: Dataset,
    resolved: Distribution,
    writer: DatasetWriter<Out>,
    options?: RunOptions,
  ): Promise<NotSupported | void> {
    const timeout = options?.timeout;
    // Substituted once, before anything reads: the selector and the readers
    // must agree on where this stage's data comes from.
    const distribution = this.sourceFor
      ? this.sourceFor(dataset, resolved)
      : resolved;
    const datasetBindings = datasetBindingsFor(
      dataset,
      this.bindingsProvider
        ? await this.bindingsProvider.bindings(dataset, distribution)
        : [],
    );
    const readOptions: ReadOptions = {
      timeout,
      limiter: options?.limiter ?? this.limiter,
      onRootSkipped: options?.onRootSkipped,
      datasetBindings,
    };

    const tally = new StageTally(this.transformNames);
    if (this.itemSelector) {
      // A substituted source is one the pipeline did not resolve; one handed
      // back unchanged is still the source the pipeline resolved.
      const source =
        distribution === resolved
          ? (options?.source ?? 'endpoint')
          : 'endpoint';
      const batchSize =
        typeof this.batchSize === 'number'
          ? this.batchSize
          : this.batchSize[source];
      const result = await this.runWithSelector(
        tally.selected(
          this.itemSelector.select(distribution, batchSize, {
            timeout,
            source,
            datasetBindings,
          }),
        ),
        batchSize,
        dataset,
        distribution,
        writer,
        tally,
        readOptions,
        options,
      );
      if (!(result instanceof NotSupported)) {
        options?.onComplete?.(tally.summary());
      }
      return result;
    }

    const chains = await this.readAll(
      dataset,
      distribution,
      readOptions,
      tally,
    );
    if (chains instanceof NotSupported) {
      return chains;
    }
    const streams = chains.map(({ stream }) => stream);

    // The non-selector path has no batch, so `project` is forbidden here (the
    // constructor rejects `project` without an `itemSelector`). It therefore
    // only ever writes quads, and `Out` is `Quad` at runtime – tsc cannot see
    // that invariant, so the writer is narrowed once.
    const quadWriter = writer as unknown as DatasetWriter<Quad>;

    // Quads the readers produced (before any validation filtering); used to
    // enforce `expectsOutput` below.
    let produced = 0;

    const write = (quads: AsyncIterable<Quad>) =>
      tally.written(quads, (timedQuads) =>
        quadWriter.write(dataset, timedQuads),
      );

    if (this.validation) {
      const buffer: Quad[] = [];
      for (const stream of streams) {
        for await (const quad of stream) {
          buffer.push(quad);
        }
      }
      produced = buffer.length;
      const onInvalid = this.validation.onInvalid ?? 'write';
      if (onInvalid === 'write') {
        await Promise.all([
          write(
            (async function* () {
              yield* buffer;
            })(),
          ),
          tally.validated(this.validation.validator.validate(buffer, dataset)),
        ]);
      } else {
        const accepted = await tally.validated(
          this.validateBuffer(buffer, dataset),
        );
        if (accepted.length > 0) {
          await write(
            (async function* () {
              yield* accepted;
            })(),
          );
        }
      }
    } else if (this.expectsOutput) {
      // Only thread the per-quad counter through when the count is actually
      // needed.
      await write(
        countQuads(mergeStreams(streams), (count) => {
          produced = count;
        }),
      );
    } else {
      await write(mergeStreams(streams));
    }

    for (const { settle } of chains) {
      settle();
    }
    this.assertProduced(produced);
    options?.onComplete?.(tally.summary());
  }

  /**
   * Throw when {@link StageOptions.expectsOutput} is set but the stage produced
   * no quads – a supported-but-empty result that signals a truncated or aborted
   * endpoint response rather than a legitimately empty one.
   */
  private assertProduced(produced: number): void {
    if (this.expectsOutput && produced === 0) {
      throw new Error(`Stage '${this.name}' expected output but produced none`);
    }
  }

  private async runWithSelector(
    selector: AsyncIterable<VariableBindings>,
    batchSize: number,
    dataset: Dataset,
    distribution: Distribution,
    writer: DatasetWriter<Out>,
    tally: StageTally,
    readOptions: ReadOptions,
    options?: RunOptions,
  ): Promise<NotSupported | void> {
    // Peek the first batch to detect an empty selector before starting the
    // writer (important because e.g. SparqlUpdateWriter does CLEAR GRAPH).
    const batches = batch(selector, batchSize);
    const iter = batches[Symbol.asyncIterator]();
    const first = await iter.next();
    if (first.done) {
      return new NoItemsSelected();
    }

    // Reconstruct a full iterable including the peeked first batch.
    const allBatches: AsyncIterable<VariableBindings[]> = (async function* () {
      yield first.value;
      // Continue yielding remaining batches from the same iterator.
      for (;;) {
        const next = await iter.next();
        if (next.done) break;
        yield next.value;
      }
    })();

    const queue = new AsyncQueue<Out>(this.queueCapacity);
    let itemsProcessed = 0;
    // Output items written this run. Equals quads written for a plain stage;
    // for a projecting stage it counts projected items (documents), one or more
    // – or fewer – per root, which is what `expectsOutput`/`onProgress` report.
    let quadsGenerated = 0;
    let hasResults = false;

    const onInvalid = this.validation?.onInvalid ?? 'write';
    const pendingValidations: Promise<unknown>[] = [];

    const dispatch = async () => {
      const inFlight = new Set<Promise<void>>();
      let firstError: unknown;

      // Divide maxConcurrency by reader count so the total concurrent
      // SPARQL queries stays at maxConcurrency (each batch runs all
      // readers in parallel).
      const maxConcurrentBatches = Math.max(
        1,
        Math.floor(this.maxConcurrency / this.readers.length),
      );

      const track = (promise: Promise<void>) => {
        const p = promise.then(
          () => {
            inFlight.delete(p);
          },
          (err: unknown) => {
            inFlight.delete(p);
            firstError ??= err;
          },
        );
        inFlight.add(p);
      };

      try {
        for await (const bindings of allBatches) {
          if (firstError) break;

          // Respect maxConcurrency: wait for a slot to open.
          if (inFlight.size >= maxConcurrentBatches) {
            await Promise.race(inFlight);
            if (firstError) break;
          }

          track(
            (async () => {
              // Run all readers for this batch in parallel.
              const readerOutputs = await Promise.all(
                this.readers.map(async (normalized) => {
                  const result = await this.read(
                    normalized,
                    dataset,
                    distribution,
                    { ...readOptions, bindings },
                    tally,
                  );
                  if (result instanceof NotSupported) return [];
                  hasResults = true;
                  const quads: Quad[] = [];
                  for await (const quad of result.stream) {
                    quads.push(quad);
                  }
                  result.settle();
                  return quads;
                }),
              );
              const batchQuads = readerOutputs.flat();

              // Validation runs on the quads, before projection – validators are
              // quad-typed. 'skip'/'halt' must resolve it before writing; 'write'
              // validates concurrently, below, without blocking.
              let acceptedQuads = batchQuads;
              if (
                this.validation &&
                batchQuads.length > 0 &&
                onInvalid !== 'write'
              ) {
                acceptedQuads = await tally.validated(
                  this.validateBuffer(batchQuads, dataset),
                );
              }

              // The one type-changing seam: project the root-complete batch into
              // output items, or pass the quads through for a plain stage (`Out`
              // is `Quad` at runtime when there is no projection).
              const project = this.project;
              const items: Iterable<Out> | AsyncIterable<Out> = project
                ? tally.projected(() =>
                    project(acceptedQuads, {
                      dataset,
                      distribution,
                      stage: this.name,
                      bindings,
                      count: countIn(tally),
                      valueUnread: options?.valueUnread ?? ignoreUnreadValue,
                    }),
                  )
                : (acceptedQuads as unknown as Out[]);
              for await (const item of items) {
                await queue.push(item);
                quadsGenerated++;
              }

              if (
                this.validation &&
                batchQuads.length > 0 &&
                onInvalid === 'write'
              ) {
                pendingValidations.push(
                  tally.validated(
                    this.validation.validator.validate(batchQuads, dataset),
                  ),
                );
              }

              itemsProcessed += bindings.length;
              options?.onProgress?.(itemsProcessed, quadsGenerated);
            })(),
          );
        }
      } catch (err) {
        firstError ??= err;
      }

      // Wait for all remaining in-flight tasks to settle.
      await Promise.all(inFlight);
      // Ensure all background validations complete before report() is called.
      await Promise.all(pendingValidations);

      if (firstError) {
        queue.abort(firstError);
      } else {
        queue.close();
      }
    };

    const dispatchPromise = dispatch();
    const writePromise = (async () => {
      try {
        await tally.written(queue, (items) => writer.write(dataset, items));
      } catch (err) {
        queue.abort(err);
        throw err;
      }
    })();

    await Promise.all([dispatchPromise, writePromise]);

    if (!hasResults) {
      return new NotSupported('All readers returned NotSupported');
    }

    this.assertProduced(quadsGenerated);
  }

  /**
   * Validate a buffer of quads. Throws on halt, returns the quads to write
   * (empty array when skipping invalid batches).
   */
  private async validateBuffer(
    buffer: Quad[],
    dataset: Dataset,
  ): Promise<Quad[]> {
    const validationResult = await this.validation!.validator.validate(
      buffer,
      dataset,
    );
    const onInvalid = this.validation!.onInvalid ?? 'write';
    if (!validationResult.conforms && onInvalid === 'halt') {
      throw new Error(
        `Validation failed: ${validationResult.violations} violation(s)${validationResult.message ? `. ${validationResult.message}` : ''}`,
      );
    }
    if (validationResult.conforms || onInvalid === 'write') {
      return buffer;
    }
    // 'skip': discard
    return [];
  }

  private async readAll(
    dataset: Dataset,
    distribution: Distribution,
    readOptions: ReadOptions,
    tally: StageTally,
  ): Promise<TimedChain[] | NotSupported> {
    const results = await Promise.all(
      this.readers.map((normalized) =>
        this.read(normalized, dataset, distribution, readOptions, tally),
      ),
    );

    const chains: TimedChain[] = [];
    for (const result of results) {
      if (!(result instanceof NotSupported)) {
        chains.push(result);
      }
    }

    if (chains.length === 0) {
      return new NotSupported('All readers returned NotSupported');
    }

    return chains;
  }

  /**
   * Run one reader and fold its attached transforms over its output, in order,
   * supplying the {@link ReaderContext}, each layer timed by `tally`. A
   * transform sees one `read()` call's output (see {@link AttachedReader});
   * `NotSupported` is returned as is and never reaches a transform.
   */
  private async read(
    { reader, transforms, firstTransform }: NormalizedReader,
    dataset: Dataset,
    distribution: Distribution,
    readOptions: ReadOptions,
    tally: StageTally,
  ): Promise<TimedChain | NotSupported> {
    const started = performance.now();
    const result = await reader.read(dataset, distribution, readOptions);
    tally.addRead(performance.now() - started);
    if (result instanceof NotSupported) return result;
    const context: ReaderContext = {
      dataset,
      distribution,
      stage: this.name,
      count: countIn(tally),
    };
    return tally.chain(
      result,
      transforms.map(
        (transform) => (quads: AsyncIterable<Quad>) =>
          transform(quads, context),
      ),
      firstTransform,
    );
  }

  /** Every attached transform’s name, readers in order, for the phase tally. */
  private get transformNames(): string[] {
    return this.readers.flatMap(({ transforms, firstTransform }) =>
      transforms.map(
        (transform, index) =>
          transform.name || `transform ${firstTransform + index + 1}`,
      ),
    );
  }
}

/** A reader’s timed output, and how to add its times once it is drained. */
interface TimedChain {
  stream: AsyncIterable<Quad>;
  settle: () => void;
}

/** Normalise the {@link StageReaders} union to reader + transforms pairs. */
function normalizeReaders(readers: StageReaders): NormalizedReader[] {
  const list = Array.isArray(readers) ? readers : [readers];
  let firstTransform = 0;
  return list.map((entry) => {
    if ('read' in entry) {
      return { reader: entry, transforms: [], firstTransform };
    }
    const { reader, transform } = entry;
    const transforms =
      transform === undefined
        ? []
        : Array.isArray(transform)
          ? [...transform]
          : [transform];
    const normalized = { reader, transforms, firstTransform };
    firstTransform += transforms.length;
    return normalized;
  });
}

async function* mergeStreams(
  streams: AsyncIterable<Quad>[],
): AsyncIterable<Quad> {
  for (const stream of streams) {
    yield* stream;
  }
}

/**
 * Pass a quad stream through unchanged while counting it, reporting the total
 * via `onCount` once the stream is exhausted. Lets a streaming write enforce
 * {@link StageOptions.expectsOutput} without buffering.
 *
 * `onCount` fires only when the consumer drains the stream – which the pipeline
 * writers do. A writer that stops early would leave the count short; callers
 * relying on it for `expectsOutput` must consume the stream fully.
 */
async function* countQuads(
  stream: AsyncIterable<Quad>,
  onCount: (count: number) => void,
): AsyncIterable<Quad> {
  let count = 0;
  for await (const quad of stream) {
    count++;
    yield quad;
  }
  onCount(count);
}

/**
 * Selects items (as variable bindings) for readers to process. Pagination is an
 * implementation detail.
 *
 * A selector that pages through its source must yield each item exactly once
 * across pages: an item skipped between pages is never read, and an item
 * repeated is read twice. A paginated SPARQL query therefore needs a total
 * order over its projected variables (see `SparqlItemSelector`).
 */
export interface ItemSelector {
  select(
    distribution: Distribution,
    batchSize?: number,
    options?: SelectOptions,
  ): AsyncIterable<VariableBindings>;
}

/** The {@link ReaderContext.count} that adds to `tally`. */
function countIn(tally: StageTally): ReaderContext['count'] {
  return (name, amount = 1) => tally.count(name, amount);
}

/** The {@link BatchContext.valueUnread} a stage run without a receiver hands
 *  its transform. */
function ignoreUnreadValue(): void {
  // Nobody asked for the report, so there is nothing to tally.
}
