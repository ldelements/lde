import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  EmptySelection,
  Pipeline,
  type PipelinePlugin,
} from '../src/pipeline.js';
import { Dataset, Distribution } from '@lde/dataset';
import { Stage, type StageOptions } from '../src/stage.js';
import {
  NoItemsSelected,
  NotSupported,
  type Reader,
} from '../src/sparql/reader.js';
import {
  ResolvedDistribution,
  NoDistributionAvailable,
  ProbedDistributions,
  type DistributionResolver,
  type ResolveCallbacks,
} from '../src/distribution/resolver.js';
import {
  SparqlProbeResult,
  DataDumpProbeResult,
  NetworkError,
  type ProbeResultType,
} from '@lde/distribution-probe';
import type { RunContext, RunWriter, Writer } from '../src/writer/writer.js';
import type { PipelineEvent } from '../src/pipelineEvent.js';
import type { Reporter } from '../src/reporter.js';
import type { StageOutputResolver } from '../src/stageOutputResolver.js';
import type { DatasetSelector } from '../src/selector.js';
import { sourceFingerprint } from '../src/provenance/sourceFingerprint.js';
import type { ProvenanceStore } from '../src/provenance/store.js';
import type { ProcessingRecord } from '../src/provenance/record.js';
import type { Validator } from '../src/validator.js';
import { Paginator } from '@lde/dataset-registry-client';
import { DataFactory } from 'n3';
import type { Quad } from '@rdfjs/types';

function makeDataset(iri = 'http://example.org/dataset'): Dataset {
  return new Dataset({
    iri: new URL(iri),
    distributions: [],
  });
}

const sparqlDistribution = Distribution.sparql(
  new URL('http://example.org/sparql'),
);

function makeDatasetSelector(...datasets: Dataset[]): DatasetSelector {
  return {
    select: async () => new Paginator(async () => datasets, datasets.length),
  };
}

function makeResolver(
  result: ResolvedDistribution | NoDistributionAvailable,
  /** Distributions and probe results to fire via onProbe callback. */
  probes?: Array<{ distribution: Distribution; result: ProbeResultType }>,
): DistributionResolver {
  return {
    probe: vi.fn(async (dataset: Dataset, callbacks?: ResolveCallbacks) => {
      for (const p of probes ?? []) {
        callbacks?.onProbe?.(p.distribution, p.result);
      }
      return new ProbedDistributions(
        dataset,
        (probes ?? []).map((p) => p.result),
        null,
      );
    }),
    resolve: vi.fn(async () => result),
  };
}

function makeResolvedDistribution(): ResolvedDistribution {
  return new ResolvedDistribution(sparqlDistribution, []);
}

/**
 * A transactional fake writer exposing its single {@link RunWriter} so tests
 * can assert on per-dataset writes and the run lifecycle alike.
 */
function makeWriter(): Writer & {
  openRun: ReturnType<typeof vi.fn>;
  runWriter: {
    write: ReturnType<typeof vi.fn>;
    flush: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
    commit: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
  };
} {
  const runWriter = {
    write: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
  };
  return {
    openRun: vi.fn().mockResolvedValue(runWriter),
    runWriter,
  };
}

const eventTypes = [
  'pipelineStart',
  'datasetsSelected',
  'selectionEmpty',
  'pipelineComplete',
  'datasetStart',
  'distributionProbed',
  'distributionValidated',
  'importStarted',
  'importFailed',
  'distributionSelected',
  'stageStart',
  'stageProgress',
  'stageComplete',
  'stageFailed',
  'stageSkipped',
  'rootSkipped',
  'datasetValidated',
  'datasetComplete',
  'datasetSkipped',
  'itemsRejected',
  'valuesUnread',
  'timeoutTightened',
  'timeoutRelaxed',
] as const satisfies readonly PipelineEvent['type'][];

type RecordingReporter = Reporter & {
  events: PipelineEvent[];
} & {
  [Type in PipelineEvent['type']]: Mock<
    (event: Extract<PipelineEvent, { type: Type }>) => void
  >;
};

function makeReporter(): RecordingReporter {
  const events: PipelineEvent[] = [];
  const spies = Object.fromEntries(
    eventTypes.map((type) => [type, vi.fn()]),
  ) as Record<PipelineEvent['type'], Mock>;
  return {
    ...spies,
    events,
    onEvent(event) {
      events.push(event);
      spies[event.type](event);
    },
  } as RecordingReporter;
}

function makeStageOutputResolver(): StageOutputResolver & {
  resolve: ReturnType<typeof vi.fn>;
  cleanup: ReturnType<typeof vi.fn>;
} {
  return {
    resolve: vi
      .fn<StageOutputResolver['resolve']>()
      .mockResolvedValue(
        Distribution.sparql(new URL('http://resolved.example.org/sparql')),
      ),
    cleanup: vi
      .fn<StageOutputResolver['cleanup']>()
      .mockResolvedValue(undefined),
  };
}

function makeStage(
  name: string,
  result: NotSupported | void = undefined,
  subStages: Stage[] = [],
): Stage {
  const stage = new Stage({ name, readers: [], stages: subStages });
  vi.spyOn(stage, 'run').mockResolvedValue(result);
  return stage;
}

describe('Pipeline', () => {
  let dataset: Dataset;
  let writer: ReturnType<typeof makeWriter>;

  beforeEach(() => {
    dataset = makeDataset();
    writer = makeWriter();
  });

  describe('run transaction', () => {
    it('opens one run, writes through it, and commits after all datasets', async () => {
      const datasetA = makeDataset('http://example.org/dataset/a');
      const datasetB = makeDataset('http://example.org/dataset/b');
      const events: string[] = [];
      const runWriter: RunWriter = {
        write: vi.fn(async (written: Dataset) => {
          events.push(`write ${written.iri}`);
        }),
        commit: vi.fn(async () => {
          events.push('commit');
        }),
        abort: vi.fn(async () => {
          events.push('abort');
        }),
      };
      const transactionalWriter: Writer = {
        openRun: vi.fn(async () => {
          events.push('open');
          return runWriter;
        }),
      };

      const stage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(stage, 'run').mockImplementation(
        async (staged, _distribution, stageWriter) => {
          await stageWriter.write(
            staged,
            (async function* () {
              yield DataFactory.quad(
                DataFactory.namedNode('http://s'),
                DataFactory.namedNode('http://p'),
                DataFactory.namedNode('http://o'),
              );
            })(),
          );
        },
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(datasetA, datasetB),
        stages: [stage],
        writers: transactionalWriter,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(transactionalWriter.openRun).toHaveBeenCalledOnce();
      expect(events).toEqual([
        'open',
        'write http://example.org/dataset/a',
        'write http://example.org/dataset/b',
        'commit',
      ]);
      expect(runWriter.abort).not.toHaveBeenCalled();
    });

    it('aborts the run and rethrows when dataset selection fails mid-run', async () => {
      const selectionFailure = new Error('registry went away');
      const failingSelector: DatasetSelector = {
        select: async () =>
          new Paginator<Dataset>(async () => {
            throw selectionFailure;
          }, 1),
      };

      const pipeline = new Pipeline({
        datasetSelector: failingSelector,
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).rejects.toThrow('registry went away');

      expect(writer.runWriter.abort).toHaveBeenCalledExactlyOnceWith(
        selectionFailure,
      );
      expect(writer.runWriter.commit).not.toHaveBeenCalled();
    });

    it('hands the writer a run context with identity, clock and provenance', async () => {
      const store: ProvenanceStore = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };
      const contexts: RunContext[] = [];
      const capturingWriter: Writer = {
        openRun: async (context) => {
          contexts.push(context);
          return {
            write: () => Promise.resolve(),
            commit: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          };
        },
      };

      const makePipeline = () =>
        new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [makeStage('stage1')],
          writers: capturingWriter,
          distributionResolver: makeResolver(makeResolvedDistribution()),
          provenanceStore: store,
          pipelineVersion: 'v1',
        });
      await makePipeline().run();
      await makePipeline().run();

      const [first, second] = contexts;
      // Each run gets its own identity.
      expect(first.runId).toBeTruthy();
      expect(first.runId).not.toBe(second.runId);
      // startedAt is a valid ISO 8601 timestamp.
      expect(new Date(first.startedAt).toISOString()).toBe(first.startedAt);
      // The pipeline's provenance store is shared with the writer.
      expect(first.provenance).toBe(store);
      // The full selection set is available by commit time.
      expect([...first.selectedSources()]).toEqual([
        'http://example.org/dataset',
      ]);
    });

    it('passes the rejections a writer reports on to the reporters', async () => {
      const reporter = makeReporter();
      const rejection = {
        target: 'Work',
        written: 3,
        rejected: 1,
        reasons: [{ reason: 'missing name', count: 1, examples: ['urn:x'] }],
      };
      const rejectingWriter: Writer = {
        openRun: async (context) => ({
          write: () => Promise.resolve(),
          flush: async (flushed) => context.itemsRejected?.(flushed, rejection),
          commit: () => Promise.resolve(),
          abort: () => Promise.resolve(),
        }),
      };

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: rejectingWriter,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      }).run();

      expect(reporter.itemsRejected).toHaveBeenCalledWith(
        expect.objectContaining({ dataset, rejection }),
      );
    });

    it('reports the values a stage could not read, per field, before the dataset completes', async () => {
      const reporter = makeReporter();
      const unreadingStage = makeStage('stage1');
      vi.spyOn(unreadingStage, 'run').mockImplementation(
        async (_dataset, _distribution, _writer, options) => {
          for (let index = 0; index < 7; index++) {
            options?.valueUnread?.('Work', 'dateCreated', {
              id: `urn:work:${index}`,
              value: `onbekend ${index}`,
            });
          }
          options?.valueUnread?.('Work', 'dateCreated', {
            id: 'urn:work:repeat',
            value: 'onbekend 0',
          });
          options?.valueUnread?.('Work', 'count', {
            id: 'urn:work:0',
            value: 'many',
          });
        },
      );

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [unreadingStage],
        writers: makeWriter(),
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      }).run();

      expect(reporter.valuesUnread).toHaveBeenCalledTimes(2);
      expect(reporter.valuesUnread).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          dataset,
          unread: {
            target: 'Work',
            field: 'dateCreated',
            unread: 8,
            // Five distinct values; the repeated `onbekend 0` is not a new example.
            examples: [0, 1, 2, 3, 4].map((index) => ({
              id: `urn:work:${index}`,
              value: `onbekend ${index}`,
            })),
          },
        }),
      );
      expect(reporter.valuesUnread).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          dataset,
          unread: {
            target: 'Work',
            field: 'count',
            unread: 1,
            examples: [{ id: 'urn:work:0', value: 'many' }],
          },
        }),
      );
      expect(reporter.valuesUnread.mock.invocationCallOrder[1]).toBeLessThan(
        reporter.datasetComplete.mock.invocationCallOrder[0],
      );
    });

    it('reports no unread values for a dataset whose stage failed', async () => {
      const reporter = makeReporter();
      const failingStage = makeStage('stage1');
      vi.spyOn(failingStage, 'run').mockImplementation(
        async (_dataset, _distribution, _writer, options) => {
          options?.valueUnread?.('Work', 'dateCreated', {
            id: 'urn:work:0',
            value: 'onbekend',
          });
          throw new Error('query timed out');
        },
      );

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage],
        writers: makeWriter(),
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      }).run();

      expect(reporter.valuesUnread).not.toHaveBeenCalled();
      expect(reporter.datasetComplete).toHaveBeenCalled();
    });

    it('commits – not aborts – when a stage fails for one dataset', async () => {
      // A stage failure is a per-dataset outcome: the pipeline records the
      // dataset as failed and moves on, so the run as a whole still commits.
      const failingStage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(failingStage, 'run').mockRejectedValue(
        new Error('query timed out'),
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(writer.runWriter.commit).toHaveBeenCalledOnce();
      expect(writer.runWriter.abort).not.toHaveBeenCalled();
    });

    it('abandons the run rather than committing an empty selection', async () => {
      // Every writer reads the run's selection as the authoritative membership
      // of its destination: an In-place sweep would read every indexed source
      // as departed and delete the lot, and a Blue/green swap would ship an
      // empty collection over the one holding the data. An empty selection is
      // indistinguishable from a registry outage, so it must not commit.
      const reporter = makeReporter();
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(writer.runWriter.commit).not.toHaveBeenCalled();
      expect(writer.runWriter.abort).toHaveBeenCalledExactlyOnceWith(
        expect.any(EmptySelection),
      );
      expect(reporter.selectionEmpty).toHaveBeenCalledOnce();
    });

    it('aborts an abandoned run exactly once', async () => {
      // Were the abandon-abort inside the run's try, an abort that rejected
      // would fall into the catch and abort a second time – and make an
      // abandoned run throw, which is the one thing abandoning must not do.
      const failing = makeWriter();
      failing.runWriter.abort.mockRejectedValue(new Error('lock release'));
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(),
        stages: [makeStage('stage1')],
        writers: failing,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).rejects.toThrow('lock release');
      expect(failing.runWriter.abort).toHaveBeenCalledOnce();
    });

    it('does not throw when the selection is empty', async () => {
      // An empty registry is a legitimate state, not a failure: the run leaves
      // the destination alone and reports it, rather than failing a cron.
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(),
        stages: [makeStage('stage1')],
        writers: makeWriter(),
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).resolves.toBeUndefined();
    });

    it('still commits a selection whose only dataset was skipped', async () => {
      // Selection is membership, not processing: a dataset skipped as unchanged
      // is still selected, so the run has a membership to commit.
      const store: ProvenanceStore = {
        get: vi.fn().mockResolvedValue({
          fingerprint: 'unchanged',
          pipelineVersion: 'v1',
        }),
        set: vi.fn().mockResolvedValue(undefined),
      };
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(writer.runWriter.commit).toHaveBeenCalledOnce();
      expect(writer.runWriter.abort).not.toHaveBeenCalled();
    });

    it('tolerates fanned-out writers without flush and reset', async () => {
      // A lifecycle-free branch (e.g. a hand-rolled writer with no
      // flush/reset) must not break the fan-out's per-dataset lifecycle.
      const minimalWriter: Writer = {
        openRun: async () => ({
          write: () => Promise.resolve(),
          commit: () => Promise.resolve(),
          abort: () => Promise.resolve(),
        }),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: [minimalWriter, writer],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset, 'success');
      expect(writer.runWriter.commit).toHaveBeenCalledOnce();
    });

    it('flushes a dataset with its outcome so writers can gate sweeps on success', async () => {
      // An In-place writer deletes documents the run did not rewrite when a
      // dataset flushes – but only a successful dataset may sweep, or a failed
      // run would delete documents it never got to rewrite.
      const failingStage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(failingStage, 'run').mockRejectedValue(new Error('boom'));

      const failed = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });
      await failed.run();
      expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset, 'failed');

      const succeedingWriter = makeWriter();
      const succeeded = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: succeedingWriter,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });
      await succeeded.run();
      expect(succeedingWriter.runWriter.flush).toHaveBeenCalledWith(
        dataset,
        'success',
      );
    });

    it('opens, commits and aborts every writer when fanning out', async () => {
      const writerA = makeWriter();
      const writerB = makeWriter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: [writerA, writerB],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(writerA.openRun).toHaveBeenCalledOnce();
      expect(writerB.openRun).toHaveBeenCalledOnce();
      expect(writerA.runWriter.commit).toHaveBeenCalledOnce();
      expect(writerB.runWriter.commit).toHaveBeenCalledOnce();
    });

    it('rolls back an already-opened writer when a sibling’s openRun fails', async () => {
      // Writer A opens (acquiring its lock / creating its collection); writer
      // B's openRun then rejects. The pipeline never receives a run to abort,
      // so the fan-out must abort A itself or A's lock and collection leak.
      const writerA = makeWriter();
      const openFailure = new Error('another rebuild already running');
      const writerB: Writer = {
        openRun: vi.fn().mockRejectedValue(openFailure),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: [writerA, writerB],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).rejects.toThrow(
        'another rebuild already running',
      );

      expect(writerA.runWriter.abort).toHaveBeenCalledExactlyOnceWith(
        openFailure,
      );
      expect(writerA.runWriter.commit).not.toHaveBeenCalled();
    });

    it('rethrows the run failure when all fanned-out aborts succeed', async () => {
      const writerA = makeWriter();
      const writerB = makeWriter();

      const failingSelector: DatasetSelector = {
        select: async () =>
          new Paginator<Dataset>(async () => {
            throw new Error('registry went away');
          }, 1),
      };

      const pipeline = new Pipeline({
        datasetSelector: failingSelector,
        stages: [makeStage('stage1')],
        writers: [writerA, writerB],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).rejects.toThrow('registry went away');

      expect(writerA.runWriter.abort).toHaveBeenCalledOnce();
      expect(writerB.runWriter.abort).toHaveBeenCalledOnce();
    });

    it('aborts every fanned-out writer even when one abort fails', async () => {
      const writerA = makeWriter();
      writerA.runWriter.abort.mockRejectedValue(new Error('abort failed'));
      const writerB = makeWriter();

      const failingSelector: DatasetSelector = {
        select: async () =>
          new Paginator<Dataset>(async () => {
            throw new Error('registry went away');
          }, 1),
      };

      const pipeline = new Pipeline({
        datasetSelector: failingSelector,
        stages: [makeStage('stage1')],
        writers: [writerA, writerB],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      // The first abort failure is rethrown – but only after every branch got
      // its chance to clean up.
      await expect(pipeline.run()).rejects.toThrow('abort failed');

      expect(writerA.runWriter.abort).toHaveBeenCalledOnce();
      expect(writerB.runWriter.abort).toHaveBeenCalledOnce();
    });
  });

  describe('flat stages', () => {
    it('runs stages with the same distribution and user writer', async () => {
      const stage1 = makeStage('stage1');
      const stage2 = makeStage('stage2');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage1, stage2],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(stage1.run).toHaveBeenCalledWith(
        dataset,
        sparqlDistribution,
        writer.runWriter,
        expect.objectContaining({ onProgress: expect.any(Function) }),
      );
      expect(stage2.run).toHaveBeenCalledWith(
        dataset,
        sparqlDistribution,
        writer.runWriter,
        expect.objectContaining({ onProgress: expect.any(Function) }),
      );
    });

    it('skips dataset when no distribution is available', async () => {
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(
          new NoDistributionAvailable(dataset, 'No SPARQL endpoint', []),
        ),
        reporter,
      });

      await pipeline.run();

      expect(stage.run).not.toHaveBeenCalled();
      expect(reporter.datasetSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          defaultLevel: 'warn',
          reason: {
            code: 'noDistributionAvailable',
            message: 'No SPARQL endpoint',
          },
        }),
      );
    });

    it('fans out to multiple writers at different speeds', async () => {
      const quadsA: Quad[] = [];
      const quadsB: Quad[] = [];
      const writerA: Writer = {
        async openRun(): Promise<RunWriter> {
          return {
            async write(_dataset, quads) {
              for await (const quad of quads) quadsA.push(quad);
            },
            commit: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          };
        },
      };
      const writerB: Writer = {
        async openRun(): Promise<RunWriter> {
          return {
            async write(_dataset, quads) {
              for await (const quad of quads) {
                // Simulate a slow consumer (e.g. HTTP-based SparqlUpdateWriter).
                await new Promise((resolve) => setTimeout(resolve, 50));
                quadsB.push(quad);
              }
            },
            commit: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          };
        },
      };

      const testQuads = [
        DataFactory.quad(
          DataFactory.namedNode('http://s1'),
          DataFactory.namedNode('http://p1'),
          DataFactory.namedNode('http://o1'),
        ),
        DataFactory.quad(
          DataFactory.namedNode('http://s2'),
          DataFactory.namedNode('http://p2'),
          DataFactory.namedNode('http://o2'),
        ),
        DataFactory.quad(
          DataFactory.namedNode('http://s3'),
          DataFactory.namedNode('http://p3'),
          DataFactory.namedNode('http://o3'),
        ),
      ];

      const stage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, _distribution, stageWriter) => {
          await stageWriter.write(
            _dataset,
            (async function* () {
              yield* testQuads;
            })(),
          );
        },
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: [writerA, writerB],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(quadsA).toEqual(testQuads);
      expect(quadsB).toEqual(testQuads);
    });

    it('calls flush on writer after all stages complete for a dataset', async () => {
      const stage1 = makeStage('stage1');
      const stage2 = makeStage('stage2');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage1, stage2],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset, 'success');
      expect(writer.runWriter.flush).toHaveBeenCalledTimes(1);
    });

    it('calls flush once per dataset', async () => {
      const dataset1 = makeDataset('http://example.org/dataset/1');
      const dataset2 = makeDataset('http://example.org/dataset/2');
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset1, dataset2),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(writer.runWriter.flush).toHaveBeenCalledTimes(2);
      expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset1, 'success');
      expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset2, 'success');
    });

    it('skips stage returning NotSupported', async () => {
      const stage1 = makeStage(
        'stage1',
        new NotSupported('Not supported reason'),
      );
      const stage2 = makeStage('stage2');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage1, stage2],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(reporter.stageSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'stage1',
          reason: { code: 'notSupported', message: 'Not supported reason' },
        }),
      );
      expect(stage2.run).toHaveBeenCalled();
    });

    it('reports a stage that selected no items at info, as not applying', async () => {
      const stage = makeStage('stage1', new NoItemsSelected());
      const reporter = makeReporter();

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      }).run();

      expect(reporter.stageSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'stage1',
          defaultLevel: 'info',
          reason: { code: 'noItemsSelected', message: 'No items selected' },
        }),
      );
    });
  });

  describe('sub-stage chaining', () => {
    it('runs parent with FileWriter, children chain off parent output', async () => {
      const resolvedDistribution = Distribution.sparql(
        new URL('http://resolved.example.org/sparql'),
      );
      const stageOutputResolver = makeStageOutputResolver();
      stageOutputResolver.resolve.mockResolvedValue(resolvedDistribution);

      const child = makeStage('child');
      const parent = makeStage('parent', undefined, [child]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      // Parent should get a scratch file writer, not the user writer.
      const parentWriter = (parent.run as ReturnType<typeof vi.fn>).mock
        .calls[0][2];
      expect(parentWriter).not.toBe(writer.runWriter);

      // Child should receive the resolved distribution.
      const childDistribution = (child.run as ReturnType<typeof vi.fn>).mock
        .calls[0][1];
      expect(childDistribution).toBe(resolvedDistribution);

      // Resolver should be called with the parent's scratch output path.
      expect(stageOutputResolver.resolve).toHaveBeenCalledWith(
        expect.stringContaining('/tmp/test/parent/'),
      );
    });

    it('calls stageOutputResolver between chained stages', async () => {
      const dist1 = Distribution.sparql(
        new URL('http://resolved.example.org/sparql/1'),
      );
      const dist2 = Distribution.sparql(
        new URL('http://resolved.example.org/sparql/2'),
      );
      const stageOutputResolver = makeStageOutputResolver();
      stageOutputResolver.resolve
        .mockResolvedValueOnce(dist1)
        .mockResolvedValueOnce(dist2);

      const child1 = makeStage('child1');
      const child2 = makeStage('child2');
      const parent = makeStage('parent', undefined, [child1, child2]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      // resolve() called: once for parent→child1, once for child1→child2.
      expect(stageOutputResolver.resolve).toHaveBeenCalledTimes(2);

      // child1 gets dist1 (resolved from parent output).
      expect((child1.run as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(
        dist1,
      );
      // child2 gets dist2 (resolved from child1 output).
      expect((child2.run as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(
        dist2,
      );
    });

    it('concatenates all output files to user writer', async () => {
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const parent = makeStage('parent', undefined, [child]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      // writer.runWriter.write() should have been called with the dataset and an async iterable.
      expect(writer.runWriter.write).toHaveBeenCalledWith(
        dataset,
        expect.anything(),
      );
    });

    it('cleans up on success', async () => {
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const parent = makeStage('parent', undefined, [child]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      expect(stageOutputResolver.cleanup).toHaveBeenCalledTimes(1);
    });

    it('cleans up on error', async () => {
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const failingParent = makeStage('failing', undefined, [child]);
      vi.spyOn(failingParent, 'run').mockRejectedValue(
        new Error('Stage failed'),
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingParent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      expect(stageOutputResolver.cleanup).toHaveBeenCalledTimes(1);
    });

    it('aborts a failing stage’s scratch run, leaving no temp file behind', async () => {
      const outputDir = await mkdtemp(join(tmpdir(), 'pipeline-chain-test-'));
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const failingParent = new Stage({
        name: 'failing',
        readers: [],
        stages: [child],
      });
      // The stage writes into its scratch run, then hard-fails: the abort must
      // discard the temp output rather than leave a stale `*.tmp` behind.
      vi.spyOn(failingParent, 'run').mockImplementation(
        async (staged, _distribution, stageWriter) => {
          await stageWriter.write(
            staged,
            (async function* () {
              yield DataFactory.quad(
                DataFactory.namedNode('http://s'),
                DataFactory.namedNode('http://p'),
                DataFactory.namedNode('http://o'),
              );
            })(),
          );
          throw new Error('Stage failed after writing');
        },
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingParent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: { stageOutputResolver, outputDir },
      });

      try {
        await pipeline.run();
        expect(await readdir(join(outputDir, 'failing'))).toEqual([]);
      } finally {
        await rm(outputDir, { recursive: true, force: true });
      }
    });

    it('reports a chained stage that returns NotSupported and skips the concat', async () => {
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const parent = makeStage(
        'parent',
        new NotSupported('No items selected'),
        [child],
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      // The chain throws internally; the pipeline catches it, so run resolves.
      await pipeline.run();

      // The concat to the user writer never runs, and resources are cleaned up.
      expect(writer.runWriter.write).not.toHaveBeenCalled();
      expect(stageOutputResolver.cleanup).toHaveBeenCalledTimes(1);
    });

    describe('chainOutput', () => {
      /**
       * A stage whose run writes one quad with subject `http://<name>`, or no
       * quads when `empty` is set.
       */
      function writingStage(
        name: string,
        {
          empty = false,
          ...options
        }: {
          chainOutput?: StageOptions['chainOutput'];
          stages?: Stage[];
          empty?: boolean;
        } = {},
      ): Stage {
        const stage = new Stage({ name, readers: [], ...options });
        vi.spyOn(stage, 'run').mockImplementation(
          async (staged, _distribution, stageWriter) => {
            await stageWriter.write(
              staged,
              (async function* () {
                if (empty) return;
                yield DataFactory.quad(
                  DataFactory.namedNode(`http://${name}`),
                  DataFactory.namedNode('http://p'),
                  DataFactory.namedNode('http://o'),
                );
              })(),
            );
          },
        );
        return stage;
      }

      /**
       * Run `parent` as a chain and return the subjects the writers got.
       * `inspect` sees the scratch directory before it is removed.
       */
      async function writtenSubjects(
        parent: Stage,
        inspect?: (outputDir: string) => Promise<void>,
      ): Promise<string[]> {
        const outputDir = await mkdtemp(
          join(tmpdir(), 'pipeline-chain-output-test-'),
        );
        const subjects: string[] = [];
        writer.runWriter.write.mockImplementation(
          async (_dataset: Dataset, quads: AsyncIterable<Quad>) => {
            for await (const quad of quads) subjects.push(quad.subject.value);
          },
        );
        const pipeline = new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [parent],
          writers: writer,
          distributionResolver: makeResolver(makeResolvedDistribution()),
          chaining: {
            stageOutputResolver: makeStageOutputResolver(),
            outputDir,
          },
        });
        try {
          await pipeline.run();
          await inspect?.(outputDir);
        } finally {
          await rm(outputDir, { recursive: true, force: true });
        }
        return subjects;
      }

      it('writes the output of every stage in a chain by default', async () => {
        const parent = writingStage('parent', {
          stages: [writingStage('child')],
        });

        expect(await writtenSubjects(parent)).toEqual([
          'http://parent',
          'http://child',
        ]);
      });

      it('writes only the last chained stage’s output when set to last, while every stage still runs', async () => {
        const middle = writingStage('middle');
        const last = writingStage('last');
        const parent = writingStage('parent', {
          chainOutput: 'last',
          stages: [middle, last],
        });

        expect(await writtenSubjects(parent)).toEqual(['http://last']);
        expect(parent.run).toHaveBeenCalledTimes(1);
        expect(middle.run).toHaveBeenCalledTimes(1);
        expect(last.run).toHaveBeenCalledTimes(1);
      });

      it('lets a chained stage select from its parent’s output and read another source', async () => {
        const otherSource = Distribution.sparql(
          new URL('http://other.example.org/sparql'),
        );
        const otherSourceQuery = {
          read: vi.fn<Reader['read']>(
            async (_dataset, _distribution, options) =>
              (async function* () {
                for (const row of options?.bindings ?? []) {
                  yield DataFactory.quad(
                    DataFactory.namedNode(row['this'].value),
                    DataFactory.namedNode('http://label'),
                    DataFactory.literal('enriched'),
                  );
                }
              })(),
          ),
        };
        const enrich = new Stage({
          name: 'enrich',
          itemSelector: {
            async *select() {
              yield { this: DataFactory.namedNode('http://parent') };
            },
          },
          readers: {
            read: (staged, _distribution, options) =>
              otherSourceQuery.read(staged, otherSource, options),
          },
        });
        const parent = writingStage('parent', { stages: [enrich] });

        expect(await writtenSubjects(parent)).toEqual([
          'http://parent',
          'http://parent',
        ]);
        expect(otherSourceQuery.read).toHaveBeenCalledWith(
          dataset,
          otherSource,
          expect.objectContaining({
            bindings: [{ this: DataFactory.namedNode('http://parent') }],
          }),
        );
      });

      it('writes the parent’s output when a chained stage selects nothing', async () => {
        const enrich = new Stage({ name: 'enrich', readers: [] });
        vi.spyOn(enrich, 'run').mockResolvedValue(new NoItemsSelected());
        const parent = writingStage('parent', { stages: [enrich] });

        expect(await writtenSubjects(parent)).toEqual(['http://parent']);
        expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset, 'success');
      });

      it('keeps the scratch file of every stage it leaves out of the written output', async () => {
        const parent = writingStage('parent', {
          chainOutput: 'last',
          stages: [writingStage('middle'), writingStage('last')],
        });

        const scratch: Record<string, string> = {};
        await writtenSubjects(parent, async (outputDir) => {
          for (const name of ['parent', 'middle']) {
            const [file] = await readdir(join(outputDir, name));
            scratch[name] = await readFile(join(outputDir, name, file), 'utf8');
          }
        });

        expect(scratch['parent']).toContain('<http://parent>');
        expect(scratch['middle']).toContain('<http://middle>');
      });

      it('never writes a previous run’s output for a stage that produced nothing this run', async () => {
        const outputDir = await mkdtemp(
          join(tmpdir(), 'pipeline-chain-output-test-'),
        );
        const subjects: string[] = [];
        writer.runWriter.write.mockImplementation(
          async (_dataset: Dataset, quads: AsyncIterable<Quad>) => {
            for await (const quad of quads) subjects.push(quad.subject.value);
          },
        );
        const runChain = (last: Stage) =>
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset),
            stages: [
              writingStage('parent', { chainOutput: 'last', stages: [last] }),
            ],
            writers: writer,
            distributionResolver: makeResolver(makeResolvedDistribution()),
            chaining: {
              stageOutputResolver: makeStageOutputResolver(),
              outputDir,
            },
          }).run();

        try {
          await runChain(writingStage('last'));
          subjects.length = 0;
          await runChain(writingStage('last', { empty: true }));
        } finally {
          await rm(outputDir, { recursive: true, force: true });
        }

        expect(subjects).toEqual([]);
      });

      it('hands the next stage an empty file when a stage produced nothing', async () => {
        const outputDir = await mkdtemp(
          join(tmpdir(), 'pipeline-chain-output-test-'),
        );
        const stageOutputResolver = makeStageOutputResolver();
        const resolvedContents: string[] = [];
        stageOutputResolver.resolve.mockImplementation(async (outputPath) => {
          resolvedContents.push(await readFile(outputPath, 'utf8'));
          return Distribution.sparql(
            new URL('http://resolved.example.org/sparql'),
          );
        });
        const pipeline = new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [
            writingStage('parent', {
              empty: true,
              stages: [writingStage('child')],
            }),
          ],
          writers: writer,
          distributionResolver: makeResolver(makeResolvedDistribution()),
          chaining: { stageOutputResolver, outputDir },
        });

        try {
          await pipeline.run();
        } finally {
          await rm(outputDir, { recursive: true, force: true });
        }

        expect(resolvedContents).toEqual(['']);
      });

      it('writes nothing, without failing, when the last chained stage’s output is empty', async () => {
        const parent = writingStage('parent', {
          chainOutput: 'last',
          stages: [writingStage('last', { empty: true })],
        });

        expect(await writtenSubjects(parent)).toEqual([]);
        expect(writer.runWriter.flush).toHaveBeenCalledWith(dataset, 'success');
      });
    });

    it('validates chaining is required for sub-stages', () => {
      const child = makeStage('child');
      const parent = makeStage('parent', undefined, [child]);

      expect(
        () =>
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset),
            stages: [parent],
            writers: writer,
            distributionResolver: makeResolver(makeResolvedDistribution()),
          }),
      ).toThrow('chaining is required when any stage has sub-stages');
    });
  });

  describe('mixed flat and chained stages', () => {
    it('runs flat stages with user writer and chained stages through chain', async () => {
      const stageOutputResolver = makeStageOutputResolver();

      const flatStage = makeStage('flat');
      const child = makeStage('child');
      const chainedParent = makeStage('chained', undefined, [child]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [flatStage, chainedParent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
      });

      await pipeline.run();

      // Flat stage gets user writer.
      const flatWriter = (flatStage.run as ReturnType<typeof vi.fn>).mock
        .calls[0][2];
      expect(flatWriter).toBe(writer.runWriter);

      // Chained parent gets a scratch file writer, not the user writer.
      const chainedWriter = (chainedParent.run as ReturnType<typeof vi.fn>).mock
        .calls[0][2];
      expect(chainedWriter).not.toBe(writer.runWriter);
      expect(stageOutputResolver.resolve).toHaveBeenCalledWith(
        expect.stringContaining('/tmp/test/chained/'),
      );
    });
  });

  describe('reporter', () => {
    it('calls reporter hooks in order', async () => {
      const reporter = makeReporter();
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        name: 'my-pipeline',
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      const callOrder = [
        reporter.pipelineStart,
        reporter.datasetStart,
        reporter.distributionSelected,
        reporter.stageStart,
        reporter.stageComplete,
        reporter.datasetComplete,
        reporter.pipelineComplete,
      ];

      for (let i = 0; i < callOrder.length; i++) {
        expect(callOrder[i]).toHaveBeenCalledTimes(1);
        if (i > 0) {
          expect(callOrder[i].mock.invocationCallOrder[0]).toBeGreaterThan(
            callOrder[i - 1].mock.invocationCallOrder[0],
          );
        }
      }

      expect(reporter.pipelineStart).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'my-pipeline' }),
      );
      expect(reporter.datasetStart).toHaveBeenCalledWith(
        expect.objectContaining({ dataset }),
      );
      expect(reporter.stageStart).toHaveBeenCalledWith(
        expect.objectContaining({ dataset, stage: 'stage1' }),
      );
      expect(reporter.pipelineComplete).toHaveBeenCalledWith(
        expect.objectContaining({ durationMs: expect.any(Number) }),
      );
    });

    it('reports stage progress with counts and memory usage', async () => {
      const reporter = makeReporter();
      const stage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, _distribution, _writer, options) => {
          options?.onProgress?.(3, 12);
        },
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(reporter.stageProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          stage: 'stage1',
          itemsProcessed: 3,
          quadsGenerated: 12,
          memoryUsageBytes: expect.any(Number),
          heapUsedBytes: expect.any(Number),
        }),
      );
      expect(reporter.stageComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          stage: 'stage1',
          itemsProcessed: 3,
          quadsGenerated: 12,
          durationMs: expect.any(Number),
        }),
      );
    });

    it('reports where the stage spent its time and what it counted', async () => {
      const reporter = makeReporter();
      const phases = {
        selectMs: 1,
        readMs: 2,
        transforms: [{ name: 'enrich', durationMs: 3 }],
        validateMs: 4,
        projectMs: 5,
        writeMs: 6,
      };
      const stage = new Stage({ name: 'stage1', readers: [] });
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, _distribution, _writer, options) => {
          options?.onComplete?.({ phases, counts: { fetched: 7 } });
        },
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: makeWriter(),
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(reporter.stageComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'stage1',
          phases,
          counts: { fetched: 7 },
        }),
      );
    });

    it('reports each stage validator’s per-dataset verdict after the stages ran', async () => {
      const reporter = makeReporter();
      const report = { conforms: true, violations: 0, quadsValidated: 7 };
      const validator = {
        validate: vi.fn().mockResolvedValue({ conforms: true, violations: 0 }),
        report: vi.fn().mockResolvedValue(report),
        fingerprint: async () => 'fake',
      };
      const stage = new Stage({
        name: 'stage1',
        readers: [],
        validation: { validator },
      });
      vi.spyOn(stage, 'run').mockResolvedValue(undefined);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(validator.report).toHaveBeenCalledExactlyOnceWith(dataset);
      expect(reporter.datasetValidated).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ dataset, report }),
      );
    });

    it('calls reporter hooks for parent and child stages in chain', async () => {
      const reporter = makeReporter();
      const stageOutputResolver = makeStageOutputResolver();
      const child = makeStage('child');
      const parent = makeStage('parent', undefined, [child]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [parent],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
        reporter,
      });

      await pipeline.run();

      expect(reporter.stageStart).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'parent' }),
      );
      expect(reporter.stageStart).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'child' }),
      );
      expect(reporter.stageComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'parent',
          durationMs: expect.any(Number),
        }),
      );
      expect(reporter.stageComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'child',
          durationMs: expect.any(Number),
        }),
      );
    });

    it('works without reporter', async () => {
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await expect(pipeline.run()).resolves.toBeUndefined();
    });

    it('notifies every reporter when passed an array', async () => {
      const first = makeReporter();
      const second = makeReporter();

      const pipeline = new Pipeline({
        name: 'my-pipeline',
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter: [first, second],
      });

      await pipeline.run();

      for (const reporter of [first, second]) {
        expect(reporter.pipelineStart).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'my-pipeline' }),
        );
        expect(reporter.stageStart).toHaveBeenCalledWith(
          expect.objectContaining({ stage: 'stage1' }),
        );
        expect(reporter.pipelineComplete).toHaveBeenCalledTimes(1);
      }
    });

    it('keeps running and notifying the other reporters when one throws', async () => {
      const failing: Reporter = {
        onEvent: (event) => {
          // Thrown values need not be Errors; cover both.
          throw event.type === 'pipelineStart'
            ? 'log transport down'
            : new Error('log transport down');
        },
      };
      const second = makeReporter();
      const emitWarning = vi
        .spyOn(process, 'emitWarning')
        .mockImplementation(() => undefined);

      try {
        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [makeStage('stage1')],
          writers: writer,
          distributionResolver: makeResolver(makeResolvedDistribution()),
          reporter: [failing, second],
        }).run();

        expect(second.stageComplete).toHaveBeenCalled();
        expect(second.pipelineComplete).toHaveBeenCalledTimes(1);
        expect(writer.runWriter.commit).toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringContaining('log transport down'),
          expect.objectContaining({ type: 'ReporterWarning' }),
        );
      } finally {
        emitWarning.mockRestore();
      }
    });

    it('distributionProbed called once per distribution with correct result', async () => {
      const reporter = makeReporter();

      const sparqlDist = Distribution.sparql(
        new URL('http://example.org/sparql'),
      );
      const dataDumpDist = new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      );
      const downDist = new Distribution(
        new URL('http://example.org/down'),
        'application/n-triples',
      );

      const datasetWithDists = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [sparqlDist, dataDumpDist, downDist],
      });

      const sparqlResult = new SparqlProbeResult(
        'http://example.org/sparql',
        new Response('', {
          status: 200,
          headers: { 'Content-Type': 'application/sparql-results+json' },
        }),
        0,
        'application/sparql-results+json',
      );
      const dataDumpResult = new DataDumpProbeResult(
        'http://example.org/data.nt',
        new Response('', { status: 404 }),
        0,
      );
      const networkError = new NetworkError(
        'http://example.org/down',
        'Connection refused',
        0,
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(datasetWithDists),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(
          new ResolvedDistribution(sparqlDist, [
            sparqlResult,
            dataDumpResult,
            networkError,
          ]),
          [
            { distribution: sparqlDist, result: sparqlResult },
            { distribution: dataDumpDist, result: dataDumpResult },
            { distribution: downDist, result: networkError },
          ],
        ),
        reporter,
      });

      await pipeline.run();

      expect(reporter.distributionProbed).toHaveBeenCalledTimes(3);
      expect(reporter.distributionProbed).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: sparqlDist,
          result: {
            type: 'sparql',
            available: true,
            statusCode: 200,
            warnings: [],
            fingerprint: sourceFingerprint(sparqlDist, sparqlResult),
          },
        }),
      );
      expect(reporter.distributionProbed).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dataDumpDist,
          result: {
            type: 'data-dump',
            available: false,
            statusCode: 404,
            warnings: [],
            fingerprint: sourceFingerprint(dataDumpDist, dataDumpResult),
          },
        }),
      );
      expect(reporter.distributionProbed).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: downDist,
          result: {
            type: 'network-error',
            available: false,
            error: 'Connection refused',
            warnings: [],
            fingerprint: sourceFingerprint(downDist, networkError),
          },
        }),
      );
    });

    it('distributionSelected reports the import when one was used', async () => {
      const reporter = makeReporter();
      const importedFromDistribution = new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      );
      const resolved = new ResolvedDistribution(sparqlDistribution, [], {
        from: importedFromDistribution,
        durationMs: 1000,
        tripleCount: 42000,
      });

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(resolved),
        reporter,
      });

      await pipeline.run();

      expect(reporter.distributionSelected).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          distribution: sparqlDistribution,
          imported: {
            from: importedFromDistribution,
            durationMs: 1000,
            tripleCount: 42000,
          },
        }),
      );
    });

    it('tells each stage whether it reads an imported dump', async () => {
      const imported = new ResolvedDistribution(sparqlDistribution, [], {
        from: new Distribution(
          new URL('http://example.org/data.nt'),
          'application/n-triples',
        ),
        durationMs: 1000,
      });
      const stage = makeStage('stage1');

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(imported),
      }).run();

      expect(stage.run).toHaveBeenCalledWith(
        dataset,
        sparqlDistribution,
        expect.anything(),
        expect.objectContaining({ source: 'dump' }),
      );
    });

    it('tells each stage it reads an endpoint when nothing was imported', async () => {
      const stage = makeStage('stage1');

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(
          new ResolvedDistribution(sparqlDistribution, []),
        ),
      }).run();

      expect(stage.run).toHaveBeenCalledWith(
        dataset,
        sparqlDistribution,
        expect.anything(),
        expect.objectContaining({ source: 'endpoint' }),
      );
    });

    it('calls importStarted before distributionSelected when a data dump is imported', async () => {
      const reporter = makeReporter();
      const importedFromDistribution = new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      );
      const resolved = new ResolvedDistribution(sparqlDistribution, [], {
        from: importedFromDistribution,
        durationMs: 1000,
        tripleCount: 42000,
      });

      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn(async (_probed, callbacks?: ResolveCallbacks) => {
          callbacks?.onImportStart?.();
          return resolved;
        }),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(reporter.importStarted).toHaveBeenCalledTimes(1);
      expect(reporter.importStarted.mock.invocationCallOrder[0]).toBeLessThan(
        reporter.distributionSelected.mock.invocationCallOrder[0],
      );
    });

    it('distributionProbed called even when dataset is skipped', async () => {
      const reporter = makeReporter();
      const downDist = new Distribution(
        new URL('http://example.org/down'),
        'application/n-triples',
      );
      const datasetWithDist = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [downDist],
      });
      const networkError = new NetworkError(
        'http://example.org/down',
        'Connection refused',
        0,
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(datasetWithDist),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(
          new NoDistributionAvailable(datasetWithDist, 'No SPARQL endpoint', [
            networkError,
          ]),
          [{ distribution: downDist, result: networkError }],
        ),
        reporter,
      });

      await pipeline.run();

      expect(reporter.distributionProbed).toHaveBeenCalledTimes(1);
      expect(reporter.distributionProbed).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: downDist,
          result: {
            type: 'network-error',
            available: false,
            error: 'Connection refused',
            warnings: [],
            fingerprint: sourceFingerprint(downDist, networkError),
          },
        }),
      );
      expect(reporter.distributionSelected).not.toHaveBeenCalled();
    });

    it('wraps every event in an envelope shared by the run', async () => {
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        name: 'my-pipeline',
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      const [first] = reporter.events;
      expect(first).toMatchObject({
        type: 'pipelineStart',
        defaultLevel: 'info',
        timestamp: expect.any(Date),
        runId: expect.any(String),
      });
      for (const event of reporter.events) {
        expect(event.runId).toBe(first.runId);
      }
      expect(reporter.stageStart).toHaveBeenCalledWith(
        expect.objectContaining({ defaultLevel: 'debug' }),
      );
    });

    it('gives each run its own runId', async () => {
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();
      await pipeline.run();

      const [first, second] = reporter.pipelineStart.mock.calls.map(
        ([event]) => event.runId,
      );
      expect(first).not.toBe(second);
    });
  });

  describe('multiple datasets', () => {
    it('processes each dataset through all stages', async () => {
      const dataset1 = makeDataset('http://example.org/dataset/1');
      const dataset2 = makeDataset('http://example.org/dataset/2');
      const stage = makeStage('stage1');
      const resolver = makeResolver(makeResolvedDistribution());

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset1, dataset2),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(stage.run).toHaveBeenCalledTimes(2);
      expect(resolver.resolve).toHaveBeenCalledTimes(2);
    });
  });

  describe('error handling', () => {
    it('continues to next dataset when a stage throws', async () => {
      const dataset1 = makeDataset('http://example.org/dataset/1');
      const dataset2 = makeDataset('http://example.org/dataset/2');

      const failingStage = makeStage('failing');
      let callCount = 0;
      vi.spyOn(failingStage, 'run').mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          throw new Error('Stage failed');
        }
      });

      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset1, dataset2),
        stages: [failingStage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      // Both datasets should be attempted.
      expect(failingStage.run).toHaveBeenCalledTimes(2);
      expect(reporter.datasetComplete).toHaveBeenCalledTimes(2);
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'failing',
          defaultLevel: 'error',
          error: expect.any(Error),
        }),
      );
    });

    it('continues to next stage when a stage throws', async () => {
      const failingStage = makeStage('failing');
      vi.spyOn(failingStage, 'run').mockRejectedValue(
        new Error('Stage failed'),
      );
      const okStage = makeStage('ok');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage, okStage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      });

      await pipeline.run();

      expect(okStage.run).toHaveBeenCalledTimes(1);
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'failing',
          defaultLevel: 'error',
          error: expect.any(Error),
        }),
      );
      expect(reporter.datasetComplete).toHaveBeenCalledTimes(1);
    });

    it('continues to next top-level stage when a chain throws', async () => {
      const stageOutputResolver = makeStageOutputResolver();

      const child = makeStage('child');
      const chainedParent = makeStage('chained', undefined, [child]);
      vi.spyOn(chainedParent, 'run').mockRejectedValue(
        new Error('Chain failed'),
      );

      const flatStage = makeStage('flat');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [chainedParent, flatStage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        chaining: {
          stageOutputResolver,
          outputDir: '/tmp/test',
        },
        reporter,
      });

      await pipeline.run();

      expect(flatStage.run).toHaveBeenCalledTimes(1);
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'chained',
          defaultLevel: 'error',
          error: expect.any(Error),
        }),
      );
    });
  });

  describe('reactive dump fallback', () => {
    const endpointDistribution = Distribution.sparql(
      new URL('http://endpoint.example.org/sparql'),
    );
    const importedDistribution = Distribution.sparql(
      new URL('http://localhost/imported/sparql'),
    );
    const dumpDistribution = new Distribution(
      new URL('http://example.org/dump.ttl'),
      'application/n-triples',
    );

    /**
     * A resolver whose endpoint resolves first, but whose `resolveFallback`
     * yields a freshly imported dump distribution.
     */
    function makeFallbackResolver(): DistributionResolver & {
      resolveFallback: ReturnType<typeof vi.fn>;
    } {
      return {
        probe: vi.fn(
          async (ds: Dataset) => new ProbedDistributions(ds, [], null),
        ),
        resolve: vi.fn(
          async () => new ResolvedDistribution(endpointDistribution, []),
        ),
        resolveFallback: vi.fn(
          async () =>
            new ResolvedDistribution(importedDistribution, [], {
              from: dumpDistribution,
              durationMs: 0,
            }),
        ),
      };
    }

    it('re-runs all stages against the imported dump when an endpoint stage hard-fails', async () => {
      // Fails on the endpoint (first call), succeeds on the dump (re-run).
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(resolver.resolveFallback).toHaveBeenCalledTimes(1);
      // Ran once against the endpoint (threw), then again against the dump.
      expect(stage.run).toHaveBeenCalledTimes(2);
      expect(stage.run).toHaveBeenLastCalledWith(
        dataset,
        importedDistribution,
        writer.runWriter,
        expect.objectContaining({ onProgress: expect.any(Function) }),
      );
    });

    it('resets the writer before re-running so endpoint output is discarded', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(writer.runWriter.reset).toHaveBeenCalledTimes(1);
      expect(writer.runWriter.reset).toHaveBeenCalledWith(dataset);
      // The reset must precede the dump re-run, or its output would append to
      // the discarded endpoint-sourced quads.
      const resetOrder = writer.runWriter.reset.mock.invocationCallOrder[0];
      const reRunOrder = (stage.run as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[1];
      expect(resetOrder).toBeLessThan(reRunOrder);
    });

    it('keeps endpoint output when no dump is available to fall back to', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('endpoint killed the heavy query'),
      );
      const resolver = makeFallbackResolver();
      // No importable dump passed probing.
      resolver.resolveFallback.mockResolvedValue(
        new NoDistributionAvailable(dataset, 'No importable distributions', []),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(resolver.resolveFallback).toHaveBeenCalledTimes(1);
      // No re-run: the stage ran once and nothing was reset.
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(writer.runWriter.reset).not.toHaveBeenCalled();
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'aggregate',
          defaultLevel: 'error',
          error: expect.any(Error),
        }),
      );
    });

    it('does not fall back again when already running on an imported dump', async () => {
      // A stage that always fails, even on the imported dump.
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('import is broken too'),
      );
      const resolver = makeFallbackResolver();
      // The dataset resolves directly to an already-imported dump.
      resolver.resolve = vi.fn(
        async () =>
          new ResolvedDistribution(importedDistribution, [], {
            from: dumpDistribution,
            durationMs: 0,
          }),
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      // An imported dump has no further fallback; resolveFallback is never tried.
      expect(resolver.resolveFallback).not.toHaveBeenCalled();
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(writer.runWriter.reset).not.toHaveBeenCalled();
    });

    it('reports the import lifecycle of a successful fallback to the reporter', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();
      // The fallback import announces its start through the callbacks.
      resolver.resolveFallback.mockImplementation(
        async (_probed, callbacks?: ResolveCallbacks) => {
          callbacks?.onImportStart?.();
          return new ResolvedDistribution(importedDistribution, [], {
            from: dumpDistribution,
            durationMs: 0,
          });
        },
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(reporter.importStarted).toHaveBeenCalledTimes(1);
    });

    it('reports a failed fallback import to the reporter and keeps endpoint output', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('endpoint killed the heavy query'),
      );
      const resolver = makeFallbackResolver();
      // The dump import fails: announce it, then report no distribution.
      resolver.resolveFallback.mockImplementation(
        async (_probed, callbacks?: ResolveCallbacks) => {
          callbacks?.onImportStart?.();
          callbacks?.onImportFailed?.(
            dumpDistribution,
            new Error('Parse error'),
          );
          return new NoDistributionAvailable(dataset, 'Import failed', []);
        },
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(reporter.importFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          distribution: dumpDistribution,
          defaultLevel: 'warn',
          error: expect.objectContaining({ message: 'Parse error' }),
        }),
      );
      // Import failed → no re-run, endpoint output is kept.
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(writer.runWriter.reset).not.toHaveBeenCalled();
    });

    it('resets every writer when fanning out to multiple writers', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const writerA = makeWriter();
      const writerB = makeWriter();
      const resolver = makeFallbackResolver();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: [writerA, writerB],
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(writerA.runWriter.reset).toHaveBeenCalledWith(dataset);
      expect(writerB.runWriter.reset).toHaveBeenCalledWith(dataset);
    });

    it('reports the imported dump as the selected and validated distribution', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      // The dump, not the failed endpoint, is reported as the source actually used.
      expect(reporter.distributionSelected).toHaveBeenLastCalledWith(
        expect.objectContaining({
          dataset,
          distribution: importedDistribution,
          imported: { from: dumpDistribution, durationMs: 0 },
        }),
      );
      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({ distribution: dumpDistribution }),
      );
    });

    it('isolates a throwing fallback import to the dataset without aborting the run', async () => {
      const dataset1 = makeDataset('http://example.org/dataset/1');
      const dataset2 = makeDataset('http://example.org/dataset/2');
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();
      resolver.resolveFallback.mockRejectedValue(
        new Error('importer exploded'),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset1, dataset2),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      // A throwing fallback must not propagate out of run().
      await expect(pipeline.run()).resolves.toBeUndefined();
      // Both datasets are still attempted and completed.
      expect(reporter.datasetComplete).toHaveBeenCalledTimes(2);
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'reactive-dump-fallback',
          defaultLevel: 'error',
          error: expect.any(Error),
        }),
      );
    });

    it('re-runs against a non-imported fallback source without a deep verdict', async () => {
      // A custom resolver may fall back to another live source (e.g. a secondary
      // endpoint) rather than an imported dump: no import, so no deep
      // validity verdict and the endpoint's fingerprint is kept.
      const secondaryEndpoint = Distribution.sparql(
        new URL('http://secondary.example.org/sparql'),
      );
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();
      resolver.resolveFallback.mockResolvedValue(
        new ResolvedDistribution(secondaryEndpoint, []),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      // Re-ran against the secondary source, reported as selected with no import.
      expect(stage.run).toHaveBeenLastCalledWith(
        dataset,
        secondaryEndpoint,
        writer.runWriter,
        expect.objectContaining({ onProgress: expect.any(Function) }),
      );
      expect(reporter.distributionSelected).toHaveBeenLastCalledWith(
        expect.objectContaining({
          dataset,
          distribution: secondaryEndpoint,
          imported: undefined,
        }),
      );
      // No imported distribution → no deep validity verdict for the fallback.
      expect(reporter.distributionValidated).not.toHaveBeenCalled();
    });

    it('surfaces the validity verdict of a failed fallback import', async () => {
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('endpoint killed the heavy query'),
      );
      const resolver = makeFallbackResolver();
      // The dump import fails with a deep RDF-validity verdict.
      resolver.resolveFallback.mockResolvedValue(
        new NoDistributionAvailable(dataset, 'Import failed', [], {
          type: 'failed',
          distribution: dumpDistribution,
          error: 'Parse error',
        }),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({ distribution: dumpDistribution }),
      );
      // The failed import means no re-run; endpoint output is kept.
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(writer.runWriter.reset).not.toHaveBeenCalled();
    });

    it("adopts the imported dump's change fingerprint so the next run can skip it", async () => {
      const dumpProbe = new DataDumpProbeResult(
        dumpDistribution.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Last-Modified': 'Sat, 01 Jun 2024 00:00:00 GMT',
          },
        }),
        0,
      );
      const dumpFingerprint = sourceFingerprint(dumpDistribution, dumpProbe);

      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockImplementation(
        async (_dataset, distribution) => {
          if (distribution === endpointDistribution) {
            throw new Error('endpoint killed the heavy query');
          }
        },
      );
      const resolver = makeFallbackResolver();
      // Probe surfaces the dump's result; the endpoint is the chosen source.
      resolver.probe = vi.fn(
        async (ds: Dataset) => new ProbedDistributions(ds, [dumpProbe], null),
      );
      const store = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      // The recorded fingerprint is the dump's, not the endpoint's null.
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({ sourceFingerprint: dumpFingerprint }),
      );
    });

    it('keeps the endpoint’s fingerprint when the fallback re-run throws, so the next run retries', async () => {
      // The dump imports, but the writer reset before the re-run throws. Were
      // the failure recorded under the dump’s fingerprint, the next run would
      // see an unchanged dump and skip the dataset for good.
      const dumpProbe = new DataDumpProbeResult(
        dumpDistribution.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Last-Modified': 'Sat, 01 Jun 2024 00:00:00 GMT',
          },
        }),
        0,
      );
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('endpoint killed the heavy query'),
      );
      const resolver = makeFallbackResolver();
      resolver.probe = vi.fn(
        async (ds: Dataset) => new ProbedDistributions(ds, [dumpProbe], null),
      );
      const failingWriter = makeWriter();
      failingWriter.runWriter.reset.mockRejectedValue(
        new Error('delete-by-filter timed out'),
      );
      const store = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: failingWriter,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
        reporter,
      });

      await pipeline.run();

      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'reactive-dump-fallback',
          error: expect.objectContaining({
            message: 'delete-by-filter timed out',
          }),
        }),
      );
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({ sourceFingerprint: null, status: 'failed' }),
      );
    });

    it('keeps the endpoint’s fingerprint when a stage fails against the dump too', async () => {
      // A stage failure on the dump is caught inside the re-run rather than
      // thrown; it must not be recorded under the dump’s fingerprint either.
      const dumpProbe = new DataDumpProbeResult(
        dumpDistribution.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Last-Modified': 'Sat, 01 Jun 2024 00:00:00 GMT',
          },
        }),
        0,
      );
      const stage = makeStage('aggregate');
      vi.spyOn(stage, 'run').mockRejectedValue(
        new Error('fails on the endpoint and on the dump'),
      );
      const resolver = makeFallbackResolver();
      resolver.probe = vi.fn(
        async (ds: Dataset) => new ProbedDistributions(ds, [dumpProbe], null),
      );
      const store = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(stage.run).toHaveBeenCalledTimes(2);
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({ sourceFingerprint: null, status: 'failed' }),
      );
    });

    it('recovers via the dump when an expectsOutput stage is empty on the endpoint', async () => {
      // End-to-end: a real stage whose query yields nothing on the endpoint
      // (a truncated COUNT) but has data in the dump. expectsOutput turns the
      // empty endpoint result into a hard failure that triggers the fallback.
      const tripleQuad = DataFactory.quad(
        DataFactory.namedNode('http://example.org/s'),
        DataFactory.namedNode('http://example.org/p'),
        DataFactory.namedNode('http://example.org/o'),
      );
      const reader = {
        read: async (_dataset: Dataset, distribution: Distribution) =>
          distribution === endpointDistribution
            ? // endpoint truncated: no rows
              (async function* (): AsyncIterable<Quad> {
                yield* [];
              })()
            : (async function* () {
                yield tripleQuad;
              })(),
      };
      const stage = new Stage({
        name: 'triples-count',
        readers: reader,
        expectsOutput: true,
      });

      // A real writer that consumes the stream (the mock writer would not, so
      // the produced-quad count would never advance).
      const collected: Quad[] = [];
      const consumingWriter: Writer = {
        async openRun(): Promise<RunWriter> {
          return {
            write: async (_dataset, quads) => {
              for await (const quad of quads) collected.push(quad);
            },
            reset: async () => {
              collected.length = 0;
            },
            commit: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          };
        },
      };
      const resolver = makeFallbackResolver();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: consumingWriter,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(resolver.resolveFallback).toHaveBeenCalledTimes(1);
      // Final stored output is the dump's, not the empty endpoint result.
      expect(collected).toEqual([tripleQuad]);
    });
  });

  describe('plugins', () => {
    const { namedNode, quad: q } = DataFactory;
    const extra = q(
      namedNode('http://example.org/extra'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );

    function realExecutor(quads: Quad[]) {
      return {
        async read(): Promise<AsyncIterable<Quad> | NotSupported> {
          return (async function* () {
            yield* quads;
          })();
        },
      };
    }

    function collectingWriter(): Writer & { quads: Quad[] } {
      const quads: Quad[] = [];
      return {
        quads,
        async openRun(): Promise<RunWriter> {
          return {
            async write(_dataset: Dataset, data: AsyncIterable<Quad>) {
              for await (const quad of data) {
                quads.push(quad);
              }
            },
            commit: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          };
        },
      };
    }

    it('applies beforeStageWrite transform', async () => {
      const q1 = q(
        namedNode('http://example.org/s'),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      );
      const cw = collectingWriter();

      const plugin: PipelinePlugin = {
        name: 'test',
        beforeStageWrite: async function* (quads) {
          yield* quads;
          yield extra;
        },
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(makeDataset()),
        stages: [new Stage({ name: 'stage1', readers: realExecutor([q1]) })],
        writers: cw,
        plugins: [plugin],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(cw.quads).toEqual([q1, extra]);
    });

    it('composes multiple beforeStageWrite plugins in order', async () => {
      const q1 = q(
        namedNode('http://example.org/s'),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      );
      const extra2 = q(
        namedNode('http://example.org/extra2'),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      );
      const cw = collectingWriter();

      const plugin1: PipelinePlugin = {
        name: 'first',
        beforeStageWrite: async function* (quads) {
          yield* quads;
          yield extra;
        },
      };

      const plugin2: PipelinePlugin = {
        name: 'second',
        beforeStageWrite: async function* (quads) {
          yield* quads;
          yield extra2;
        },
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(makeDataset()),
        stages: [new Stage({ name: 'stage1', readers: realExecutor([q1]) })],
        writers: cw,
        plugins: [plugin1, plugin2],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(cw.quads).toEqual([q1, extra, extra2]);
    });

    it('does not wrap writer when plugins have no beforeStageWrite', async () => {
      const stage = makeStage('stage1');
      const plugin: PipelinePlugin = { name: 'noop' };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        plugins: [plugin],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      // Stage receives the original writer (no TransformWriter wrapping).
      const usedWriter = (stage.run as ReturnType<typeof vi.fn>).mock
        .calls[0][2];
      expect(usedWriter).toBe(writer.runWriter);
    });

    it('passes dataset to beforeStageWrite transform', async () => {
      const cw = collectingWriter();
      const ds = makeDataset('http://example.org/my-dataset');

      const plugin: PipelinePlugin = {
        name: 'dataset-aware',
        beforeStageWrite: async function* (quads, { dataset }) {
          yield* quads;
          yield q(
            namedNode(dataset.iri.toString()),
            namedNode('http://example.org/p'),
            namedNode('http://example.org/o'),
          );
        },
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(ds),
        stages: [new Stage({ name: 'stage1', readers: realExecutor([]) })],
        writers: cw,
        plugins: [plugin],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(cw.quads).toHaveLength(1);
      expect(cw.quads[0].subject.value).toBe('http://example.org/my-dataset');
    });

    it('passes the stage name to beforeStageWrite transform', async () => {
      const seenStages: string[] = [];

      const plugin: PipelinePlugin = {
        name: 'stage-aware',
        beforeStageWrite: async function* (quads, { stage }) {
          seenStages.push(stage);
          yield* quads;
        },
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(makeDataset()),
        stages: [
          new Stage({ name: 'first', readers: realExecutor([]) }),
          new Stage({ name: 'second', readers: realExecutor([]) }),
        ],
        writers: collectingWriter(),
        plugins: [plugin],
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      expect(seenStages).toEqual(['first', 'second']);
    });
  });

  describe('resolver cleanup', () => {
    it('calls resolver.cleanup after processing a dataset', async () => {
      const cleanup = vi.fn().mockResolvedValue(undefined);
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn().mockResolvedValue(makeResolvedDistribution()),
        cleanup,
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('calls resolver.cleanup even when a stage throws', async () => {
      const cleanup = vi.fn().mockResolvedValue(undefined);
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn().mockResolvedValue(makeResolvedDistribution()),
        cleanup,
      };

      const failingStage = makeStage('failing');
      vi.spyOn(failingStage, 'run').mockRejectedValue(
        new Error('Stage failed'),
      );

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('works when resolver has no cleanup method', async () => {
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn().mockResolvedValue(makeResolvedDistribution()),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
      });

      await expect(pipeline.run()).resolves.toBeUndefined();
    });
  });

  describe('limiter', () => {
    const limitersOf = (stage: Stage) =>
      (stage.run as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[3].limiter,
      );

    it('hands every stage, for every dataset, one limiter of its own', async () => {
      const first = makeStage('first');
      const second = makeStage('second');

      await new Pipeline({
        datasetSelector: makeDatasetSelector(
          makeDataset('http://example.org/dataset-a'),
          makeDataset('http://example.org/dataset-b'),
        ),
        stages: [first, second],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      }).run();

      const limiters = [...limitersOf(first), ...limitersOf(second)];
      expect(limiters).toHaveLength(4);
      expect(limiters[0]).toBeDefined();
      expect(new Set(limiters).size).toBe(1);
    });

    it('shares no limiter between pipelines', async () => {
      const stages = [makeStage('first'), makeStage('second')];

      for (const stage of stages) {
        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [stage],
          writers: writer,
          distributionResolver: makeResolver(makeResolvedDistribution()),
        }).run();
      }

      const [first, second] = stages.map((stage) => limitersOf(stage)[0]);
      expect(first).toBeDefined();
      expect(first).not.toBe(second);
    });

    it('reports a root a stage skipped', async () => {
      const stage = makeStage('works');
      const root = { item: DataFactory.namedNode('http://example.org/work') };
      const error = new Error('HTTP status 500');
      vi.mocked(stage.run).mockImplementation(
        async (_dataset, _distribution, _writer, options) => {
          options?.onRootSkipped?.(root, error);
        },
      );
      const reporter = makeReporter();

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        reporter,
      }).run();

      expect(reporter.rootSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          stage: 'works',
          root,
          error,
          defaultLevel: 'warn',
        }),
      );
    });
  });

  describe('timeout', () => {
    it('passes a TimeoutPolicy instance to each stage.run', async () => {
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
      });

      await pipeline.run();

      const call = (stage.run as ReturnType<typeof vi.fn>).mock.calls[0];
      const options = call[3];
      expect(options.timeout).toBeDefined();
      expect(typeof options.timeout.beforeRequest).toBe('function');
      expect(typeof options.timeout.afterRequest).toBe('function');
    });

    it('invokes the factory once per dataset', async () => {
      const factory = vi.fn().mockImplementation(() => ({
        beforeRequest: () => ({ timeoutMs: 300_000 }),
        afterRequest: vi.fn(),
      }));

      const datasetA = makeDataset('http://example.org/dataset-a');
      const datasetB = makeDataset('http://example.org/dataset-b');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(datasetA, datasetB),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        timeout: factory,
      });

      await pipeline.run();

      expect(factory).toHaveBeenCalledTimes(2);
    });

    it('does not share state between datasets', async () => {
      const policies: unknown[] = [];
      const factory = vi.fn().mockImplementation(() => {
        const policy = {
          beforeRequest: () => ({ timeoutMs: 300_000 }),
          afterRequest: vi.fn(),
        };
        policies.push(policy);
        return policy;
      });

      const stage = makeStage('stage1');
      const datasetA = makeDataset('http://example.org/dataset-a');
      const datasetB = makeDataset('http://example.org/dataset-b');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(datasetA, datasetB),
        stages: [stage],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        timeout: factory,
      });

      await pipeline.run();

      const runCalls = (stage.run as ReturnType<typeof vi.fn>).mock.calls;
      expect(runCalls[0][3].timeout).toBe(policies[0]);
      expect(runCalls[1][3].timeout).toBe(policies[1]);
      expect(policies[0]).not.toBe(policies[1]);
    });

    it('forwards onTighten/onRelax transitions to the reporter', async () => {
      const tightenEvent = {
        endpoint: new URL('http://example.org/sparql'),
        fromTimeoutMs: 300_000,
        toTimeoutMs: 10_000,
        consecutiveTimeouts: 2,
      };
      const relaxEvent = {
        endpoint: new URL('http://example.org/sparql'),
        fromTimeoutMs: 10_000,
        toTimeoutMs: 300_000,
        consecutiveTimeouts: 0,
      };
      const factory = vi.fn().mockImplementation(() => ({
        beforeRequest: () => ({ timeoutMs: 300_000 }),
        afterRequest: vi.fn(),
        subscribe(observer: {
          onTighten?: (event: unknown) => void;
          onRelax?: (event: unknown) => void;
        }) {
          // Fire one of each transition synchronously after subscription
          // so the test doesn't depend on stage timing.
          observer.onTighten?.(tightenEvent);
          observer.onRelax?.(relaxEvent);
          return vi.fn();
        },
      }));

      const reporter = makeReporter();
      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: makeResolver(makeResolvedDistribution()),
        timeout: factory,
        reporter,
      });

      await pipeline.run();

      expect(reporter.timeoutTightened).toHaveBeenCalledWith(
        expect.objectContaining({
          ...tightenEvent,
          dataset,
          defaultLevel: 'warn',
        }),
      );
      expect(reporter.timeoutRelaxed).toHaveBeenCalledWith(
        expect.objectContaining({
          ...relaxEvent,
          dataset,
          defaultLevel: 'info',
        }),
      );
    });
  });

  describe('provenance store gate', () => {
    // A data-dump source with a deterministic fingerprint, so a stored record
    // can be made to match (or not) the current run.
    const dumpDistribution = new Distribution(
      new URL('http://example.org/data.nt'),
      'application/n-triples',
    );
    const dumpProbe = new DataDumpProbeResult(
      'http://example.org/data.nt',
      new Response('', {
        status: 200,
        headers: {
          'Content-Length': '1000',
          'Last-Modified': 'Sat, 01 Jun 2024 00:00:00 GMT',
        },
      }),
      0,
    );
    const currentFingerprint = sourceFingerprint(dumpDistribution, dumpProbe);

    /** A resolver whose probe selects the data dump, then resolves/imports it. */
    function makeDumpResolver(
      resolveResult:
        | ResolvedDistribution
        | NoDistributionAvailable = new ResolvedDistribution(
        sparqlDistribution,
        [dumpProbe],
        {
          from: dumpDistribution,
          durationMs: 1,
          tripleCount: 100,
        },
      ),
    ): DistributionResolver & {
      probe: ReturnType<typeof vi.fn>;
      resolve: ReturnType<typeof vi.fn>;
    } {
      return {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [dumpProbe], {
              distribution: dumpDistribution,
              probeResult: dumpProbe,
            }),
        ),
        resolve: vi.fn(async () => resolveResult),
      };
    }

    function makeStore(stored: ProcessingRecord | null): ProvenanceStore & {
      get: ReturnType<typeof vi.fn>;
      set: ReturnType<typeof vi.fn>;
    } {
      return {
        get: vi.fn().mockResolvedValue(stored),
        set: vi.fn().mockResolvedValue(undefined),
      };
    }

    /**
     * Process the dataset once with these stages, into an empty store, and
     * return the record the run stored: what a next run compares against.
     */
    async function recordOfFirstRun(
      stages: Stage[],
      pipelineVersion = 'v1',
    ): Promise<ProcessingRecord> {
      const store = makeStore(null);
      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages,
        writers: writer,
        distributionResolver: makeDumpResolver(),
        provenanceStore: store,
        pipelineVersion,
      }).run();
      return store.set.mock.calls[0][1];
    }

    /** A validator that conforms, with the given fingerprint. */
    function makeValidator(fingerprint: () => Promise<string>): Validator {
      return {
        validate: async () => ({ conforms: true, violations: 0 }),
        report: async () => ({
          conforms: true,
          violations: 0,
          quadsValidated: 0,
        }),
        fingerprint,
      };
    }

    /** A stage that does nothing, with the given fingerprint and validator. */
    function makeLogicStage(
      fingerprint: string | undefined,
      validator?: Validator,
    ): Stage {
      const stage = new Stage({
        name: 'stage1',
        readers: [],
        fingerprint,
        validation: validator ? { validator } : undefined,
      });
      vi.spyOn(stage, 'run').mockResolvedValue(undefined);
      return stage;
    }

    /** Whether a pipeline with these stages skips a dataset last processed
     *  under `stored`. */
    async function skips(
      stages: Stage[],
      stored: ProcessingRecord,
      pipelineVersion = 'v1',
    ): Promise<boolean> {
      const store = makeStore(stored);
      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages,
        writers: writer,
        distributionResolver: makeDumpResolver(),
        provenanceStore: store,
        pipelineVersion,
      }).run();
      return store.set.mock.calls.length === 0;
    }

    it('throws when a store is configured without a pipelineVersion', () => {
      expect(
        () =>
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset),
            stages: [makeStage('stage1')],
            writers: writer,
            distributionResolver: makeResolver(makeResolvedDistribution()),
            provenanceStore: makeStore(null),
          }),
      ).toThrow(
        'pipelineVersion is required when a provenanceStore is configured',
      );
    });

    it('skips an unchanged dataset before importing', async () => {
      const resolver = makeDumpResolver();
      const store = makeStore(await recordOfFirstRun([makeStage('stage1')]));
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
        reporter,
      });

      await pipeline.run();

      // The decisive guarantee: gated out before the import/resolve phase.
      expect(resolver.probe).toHaveBeenCalledTimes(1);
      expect(resolver.resolve).not.toHaveBeenCalled();
      expect(stage.run).not.toHaveBeenCalled();
      expect(store.set).not.toHaveBeenCalled();
      expect(reporter.datasetSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          defaultLevel: 'info',
          reason: { code: 'unchanged', message: 'Unchanged since last run' },
        }),
      );
    });

    it('includes skipped-unchanged datasets in the run’s selected sources', async () => {
      // A dataset skipped as unchanged is still a member of the selection: a
      // writer’s registry-membership sweep must not delete its documents.
      const resolver = makeDumpResolver();
      const store = makeStore(await recordOfFirstRun([makeStage('stage1')]));
      let sourcesAtCommit: string[] = [];
      const capturingWriter: Writer = {
        openRun: async (context) => ({
          write: () => Promise.resolve(),
          commit: async () => {
            sourcesAtCommit = [...context.selectedSources()];
          },
          abort: () => Promise.resolve(),
        }),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: capturingWriter,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(sourcesAtCommit).toEqual([dataset.iri.toString()]);
    });

    it('reprocesses and records a dataset with no prior record', async () => {
      const resolver = makeDumpResolver();
      const store = makeStore(null);
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(resolver.resolve).toHaveBeenCalledTimes(1);
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({
          sourceFingerprint: currentFingerprint,
          pipelineVersion: expect.stringMatching(/^v1\+logic=[0-9a-f]{64}$/),
          status: 'success',
        }),
      );
    });

    it('reprocesses when the stored pipelineVersion differs', async () => {
      const resolver = makeDumpResolver();
      const store = makeStore(await recordOfFirstRun([makeStage('stage1')]));
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v2', // rotated → full reprocess
      });

      await pipeline.run();

      expect(resolver.resolve).toHaveBeenCalledTimes(1);
      expect(stage.run).toHaveBeenCalledTimes(1);
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({
          pipelineVersion: expect.stringMatching(/^v2\+logic=/),
          status: 'success',
        }),
      );
    });

    it('reprocesses when a stage’s fingerprint differs', async () => {
      const stored = await recordOfFirstRun([makeLogicStage('queries-1')]);

      expect(await skips([makeLogicStage('queries-1')], stored)).toBe(true);
      expect(await skips([makeLogicStage('queries-2')], stored)).toBe(false);
    });

    it('reprocesses when a stage is added', async () => {
      const stored = await recordOfFirstRun([makeStage('stage1')]);

      expect(
        await skips([makeStage('stage1'), makeStage('stage2')], stored),
      ).toBe(false);
    });

    it('reprocesses when stages are reordered', async () => {
      const stored = await recordOfFirstRun([
        makeStage('stage1'),
        makeStage('stage2'),
      ]);

      expect(
        await skips([makeStage('stage2'), makeStage('stage1')], stored),
      ).toBe(false);
    });

    it('reprocesses when a validator moves to another stage', async () => {
      const validator = makeValidator(async () => 'shapes-1');
      const stage = (name: string, withValidator: boolean) => {
        const built = new Stage({
          name,
          readers: [],
          validation: withValidator ? { validator } : undefined,
        });
        vi.spyOn(built, 'run').mockResolvedValue(undefined);
        return built;
      };
      const stored = await recordOfFirstRun([
        stage('stage1', true),
        stage('stage2', false),
      ]);

      expect(
        await skips([stage('stage1', false), stage('stage2', true)], stored),
      ).toBe(false);
    });

    it('reprocesses when a validator’s fingerprint differs', async () => {
      const stored = await recordOfFirstRun([
        makeLogicStage(
          undefined,
          makeValidator(async () => 'shapes-1'),
        ),
      ]);

      expect(
        await skips(
          [
            makeLogicStage(
              undefined,
              makeValidator(async () => 'shapes-1'),
            ),
          ],
          stored,
        ),
      ).toBe(true);
      expect(
        await skips(
          [
            makeLogicStage(
              undefined,
              makeValidator(async () => 'shapes-2'),
            ),
          ],
          stored,
        ),
      ).toBe(false);
    });

    it('asks each validator for its fingerprint once per run', async () => {
      const fingerprint = vi.fn(async () => 'shapes-1');
      const validator = makeValidator(fingerprint);
      const store = makeStore(null);

      await new Pipeline({
        datasetSelector: makeDatasetSelector(
          makeDataset('http://example.org/dataset/1'),
          makeDataset('http://example.org/dataset/2'),
        ),
        stages: [
          makeLogicStage(undefined, validator),
          new Stage({
            name: 'stage2',
            readers: [],
            validation: { validator },
          }),
        ],
        writers: writer,
        distributionResolver: makeDumpResolver(),
        provenanceStore: store,
        pipelineVersion: 'v1',
      }).run();

      expect(fingerprint).toHaveBeenCalledTimes(1);
    });

    it('fails the run when a validator cannot fingerprint, before selecting datasets', async () => {
      const datasetSelector = makeDatasetSelector(dataset);
      const select = vi.spyOn(datasetSelector, 'select');

      await expect(
        new Pipeline({
          datasetSelector,
          stages: [
            makeLogicStage(
              undefined,
              makeValidator(async () => {
                throw new Error('Shapes unreachable');
              }),
            ),
          ],
          writers: writer,
          distributionResolver: makeDumpResolver(),
          provenanceStore: makeStore(null),
          pipelineVersion: 'v1',
        }).run(),
      ).rejects.toThrow('Shapes unreachable');
      expect(select).not.toHaveBeenCalled();
    });

    it('asks no validator for a fingerprint without a store', async () => {
      const fingerprint = vi.fn(async () => 'shapes-1');

      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeLogicStage(undefined, makeValidator(fingerprint))],
        writers: writer,
        distributionResolver: makeDumpResolver(),
      }).run();

      expect(fingerprint).not.toHaveBeenCalled();
    });

    it('records a failed outcome when no distribution resolves', async () => {
      const resolver = makeDumpResolver(
        new NoDistributionAvailable(dataset, 'Import failed', [dumpProbe]),
      );
      const store = makeStore(null);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({
          sourceFingerprint: currentFingerprint,
          status: 'failed',
        }),
      );
    });

    it('surfaces an invalid deep validity verdict when a distribution fails to import', async () => {
      const resolver = makeDumpResolver(
        new NoDistributionAvailable(dataset, 'Import failed', [dumpProbe], {
          type: 'failed',
          distribution: dumpDistribution,
          error: 'QName not allowed for property: rdf:Description',
        }),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dumpDistribution,
          verdict: {
            valid: false,
            reason: 'parse-error',
            message: 'QName not allowed for property: rdf:Description',
            validatedFingerprint: currentFingerprint,
            depth: 'deep',
          },
        }),
      );
    });

    it('falls back to the endpoint after a failed import, recording it under the endpoint’s fingerprint', async () => {
      const failedImport = {
        type: 'failed' as const,
        distribution: dumpDistribution,
        error: 'QName not allowed for property: rdf:Description',
      };
      const endpoint = Distribution.sparql(
        new URL('http://example.org/sparql'),
      );
      const endpointProbe = new SparqlProbeResult(
        'http://example.org/sparql',
        new Response('{}', {
          status: 200,
          headers: { 'Content-Type': 'application/sparql-results+json' },
        }),
        0,
        'application/sparql-results+json',
      );
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(
              probedDataset,
              [dumpProbe, endpointProbe],
              { distribution: dumpDistribution, probeResult: dumpProbe },
              { distribution: endpoint, probeResult: endpointProbe },
            ),
        ),
        resolve: vi.fn(
          async () =>
            new NoDistributionAvailable(
              dataset,
              'Import failed',
              [dumpProbe],
              failedImport,
            ),
        ),
        resolveFallback: vi.fn(
          async () => new ResolvedDistribution(endpoint, [dumpProbe]),
        ),
      };
      const reporter = makeReporter();
      const store = makeStore(null);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dumpDistribution,
          verdict: expect.objectContaining({
            valid: false,
            reason: 'parse-error',
            validatedFingerprint: currentFingerprint,
          }),
        }),
      );
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({
          sourceFingerprint: null,
          status: 'success',
        }),
      );
    });

    it('records a fallback the probe did not name under a null fingerprint', async () => {
      const endpoint = Distribution.sparql(
        new URL('http://example.org/sparql'),
      );
      const resolver = makeDumpResolver(
        new NoDistributionAvailable(dataset, 'Import failed', [dumpProbe]),
      );
      const withFallback: DistributionResolver = {
        ...resolver,
        resolveFallback: vi.fn(
          async () => new ResolvedDistribution(endpoint, [dumpProbe]),
        ),
      };
      const store = makeStore(null);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: withFallback,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({ sourceFingerprint: null, status: 'success' }),
      );
    });

    it('surfaces a valid deep verdict when a distribution imports successfully', async () => {
      const resolver = makeDumpResolver(); // default: imports dumpDistribution, 100 triples
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dumpDistribution,
          verdict: {
            valid: true,
            validatedFingerprint: currentFingerprint,
            depth: 'deep',
          },
        }),
      );
    });

    it('surfaces an empty deep verdict when an import yields no triples', async () => {
      const resolver = makeDumpResolver(
        new ResolvedDistribution(sparqlDistribution, [dumpProbe], {
          from: dumpDistribution,
          durationMs: 1,
          tripleCount: 0,
        }),
      );
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dumpDistribution,
          verdict: {
            valid: false,
            reason: 'empty',
            validatedFingerprint: currentFingerprint,
            depth: 'deep',
          },
        }),
      );
    });

    it('surfaces a shallow verdict from a probe that detected invalid RDF', async () => {
      const ttl = new Distribution(
        new URL('http://example.org/probe.ttl'),
        'text/turtle',
      );
      const probeResult = new DataDumpProbeResult(
        'http://example.org/probe.ttl',
        new Response('', {
          status: 200,
          headers: { 'Content-Type': 'text/turtle', 'Content-Length': '500' },
        }),
        0,
        'Unexpected "." on line 3.',
      );
      const reporter = makeReporter();
      const resolver = makeResolver(makeResolvedDistribution(), [
        { distribution: ttl, result: probeResult },
      ]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionValidated).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: ttl,
          defaultLevel: 'warn',
          verdict: {
            valid: false,
            reason: 'parse-error',
            message: 'Unexpected "." on line 3.',
            validatedFingerprint: sourceFingerprint(ttl, probeResult),
            depth: 'shallow',
          },
        }),
      );
    });

    it('records the observed fingerprint on the reachability result', async () => {
      const reporter = makeReporter();
      const resolver = makeResolver(makeResolvedDistribution(), [
        { distribution: dumpDistribution, result: dumpProbe },
      ]);

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        reporter,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(reporter.distributionProbed).toHaveBeenCalledWith(
        expect.objectContaining({
          distribution: dumpDistribution,
          result: expect.objectContaining({
            fingerprint: currentFingerprint,
          }),
        }),
      );
    });

    it("records 'failed' when a stage throws", async () => {
      const resolver = makeDumpResolver();
      const store = makeStore(null);
      const failingStage = makeStage('failing');
      vi.spyOn(failingStage, 'run').mockRejectedValue(new Error('stage boom'));

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [failingStage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      // The dataset produced no output, so it must not be recorded as success.
      expect(store.set).toHaveBeenCalledWith(
        dataset.iri,
        expect.objectContaining({ status: 'failed' }),
      );
    });

    it('reprocesses without crashing when the store read fails', async () => {
      const resolver = makeDumpResolver();
      const store: ProvenanceStore & { get: ReturnType<typeof vi.fn> } = {
        get: vi.fn().mockRejectedValue(new Error('store unreachable')),
        set: vi.fn().mockResolvedValue(undefined),
      };
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      // A store read failure must not abort the run; it falls through to
      // reprocessing rather than wrongly skipping or crashing.
      await expect(pipeline.run()).resolves.toBeUndefined();
      expect(resolver.resolve).toHaveBeenCalledTimes(1);
      expect(stage.run).toHaveBeenCalledTimes(1);
    });

    it('continues the run when the store write fails, reporting each failure', async () => {
      const dataset1 = makeDataset('http://example.org/dataset/1');
      const dataset2 = makeDataset('http://example.org/dataset/2');
      const resolver = makeDumpResolver();
      const store: ProvenanceStore & { set: ReturnType<typeof vi.fn> } = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockRejectedValue(new Error('disk full')),
      };
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset1, dataset2),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
        reporter,
      });

      await expect(pipeline.run()).resolves.toBeUndefined();
      // Both datasets are processed despite each write throwing.
      expect(stage.run).toHaveBeenCalledTimes(2);
      expect(store.set).toHaveBeenCalledTimes(2);
      // But the failures are surfaced, not swallowed: a store that fails
      // every write silently disables skip-unchanged.
      expect(reporter.stageFailed).toHaveBeenCalledTimes(2);
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'provenance',
          error: expect.objectContaining({ message: 'disk full' }),
        }),
      );
    });

    it('wraps a non-Error write failure for the reporter', async () => {
      const resolver = makeDumpResolver();
      const store: ProvenanceStore & { set: ReturnType<typeof vi.fn> } = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockRejectedValue('disk full'),
      };
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
        reporter,
      });

      await expect(pipeline.run()).resolves.toBeUndefined();
      expect(reporter.stageFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'provenance',
          error: expect.objectContaining({ message: 'disk full' }),
        }),
      );
    });

    it('fails the run when the store check fails, before selecting datasets', async () => {
      const resolver = makeDumpResolver();
      const store: ProvenanceStore & { check: ReturnType<typeof vi.fn> } = {
        check: vi.fn().mockRejectedValue(new Error('not writable')),
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      // A store that cannot persist records would process every dataset but
      // lose the outcome, so skip-unchanged would silently never engage.
      await expect(pipeline.run()).rejects.toThrow('not writable');
      expect(resolver.probe).not.toHaveBeenCalled();
    });

    it('checks the store once at the start of the run', async () => {
      const resolver = makeDumpResolver();
      const store: ProvenanceStore & { check: ReturnType<typeof vi.fn> } = {
        check: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      });

      await pipeline.run();

      expect(store.check).toHaveBeenCalledTimes(1);
    });

    describe('with a writer whose abort discards the run', () => {
      /** A writer like a Blue/green rebuild: nothing it wrote survives an
       *  abort. Records when it committed against the store’s writes. */
      function makeDiscardingWriter(
        store: { set: ReturnType<typeof vi.fn> },
        commit: () => Promise<void> = async () => undefined,
      ) {
        const recordsAtCommit: number[] = [];
        const discardingWriter: Writer = {
          openRun: async () => ({
            discardsOnAbort: true,
            write: () => Promise.resolve(),
            commit: async () => {
              recordsAtCommit.push(store.set.mock.calls.length);
              await commit();
            },
            abort: () => Promise.resolve(),
          }),
        };
        return { discardingWriter, recordsAtCommit };
      }

      it('persists the records only once the run has committed', async () => {
        const dataset1 = makeDataset('http://example.org/dataset/1');
        const dataset2 = makeDataset('http://example.org/dataset/2');
        const store = makeStore(null);
        const { discardingWriter, recordsAtCommit } =
          makeDiscardingWriter(store);

        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset1, dataset2),
          stages: [makeStage('stage1')],
          writers: discardingWriter,
          distributionResolver: makeDumpResolver(),
          provenanceStore: store,
          pipelineVersion: 'v1',
        }).run();

        expect(recordsAtCommit).toEqual([0]);
        expect(store.set.mock.calls.map(([iri]) => String(iri))).toEqual([
          dataset1.iri.toString(),
          dataset2.iri.toString(),
        ]);
        expect(store.set).toHaveBeenCalledWith(
          dataset1.iri,
          expect.objectContaining({
            sourceFingerprint: currentFingerprint,
            pipelineVersion: expect.stringMatching(/^v1\+logic=/),
            status: 'success',
          }),
        );
      });

      it('persists no record when the commit fails', async () => {
        // The run processed the dataset, but nothing went live: a record
        // would have the next run skip a dataset the destination never got.
        const store = makeStore(null);
        const { discardingWriter } = makeDiscardingWriter(store, () =>
          Promise.reject(new Error('swap failed')),
        );

        await expect(
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset),
            stages: [makeStage('stage1')],
            writers: discardingWriter,
            distributionResolver: makeDumpResolver(),
            provenanceStore: store,
            pipelineVersion: 'v1',
          }).run(),
        ).rejects.toThrow('swap failed');

        expect(store.set).not.toHaveBeenCalled();
      });

      it('persists no record when the run aborts midway', async () => {
        const dataset1 = makeDataset('http://example.org/dataset/1');
        const dataset2 = makeDataset('http://example.org/dataset/2');
        const store = makeStore(null);
        const { discardingWriter } = makeDiscardingWriter(store);
        const resolver = makeDumpResolver();
        resolver.cleanup = vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('cleanup failed'));

        await expect(
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset1, dataset2),
            stages: [makeStage('stage1')],
            writers: discardingWriter,
            distributionResolver: resolver,
            provenanceStore: store,
            pipelineVersion: 'v1',
          }).run(),
        ).rejects.toThrow('cleanup failed');

        expect(store.set).not.toHaveBeenCalled();
      });

      it('holds the records back behind a whole-dataset transform', async () => {
        const store = makeStore(null);
        const { discardingWriter, recordsAtCommit } =
          makeDiscardingWriter(store);

        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [makeStage('stage1')],
          writers: discardingWriter,
          distributionResolver: makeDumpResolver(),
          provenanceStore: store,
          pipelineVersion: 'v1',
          plugins: [
            {
              name: 'pass-through',
              async *beforeDatasetWrite(quads) {
                yield* quads;
              },
            },
          ],
        }).run();

        expect(recordsAtCommit).toEqual([0]);
        expect(store.set).toHaveBeenCalledTimes(1);
      });

      it('holds the records back when one of several writers discards', async () => {
        const store = makeStore(null);
        const { discardingWriter, recordsAtCommit } =
          makeDiscardingWriter(store);

        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [makeStage('stage1')],
          writers: [writer, discardingWriter],
          distributionResolver: makeDumpResolver(),
          provenanceStore: store,
          pipelineVersion: 'v1',
        }).run();

        expect(recordsAtCommit).toEqual([0]);
        expect(store.set).toHaveBeenCalledTimes(1);
      });

      it('retries a dataset whose stage failed on the next run, its source unchanged', async () => {
        // Such a writer may have left the failed dataset out of what it
        // built, so an unchanged source must not have the next run skip it.
        const records = new Map<string, ProcessingRecord>();
        const store = {
          get: vi.fn(async (iri: URL) => records.get(iri.toString()) ?? null),
          set: vi.fn(async (iri: URL, record: ProcessingRecord) => {
            records.set(iri.toString(), record);
          }),
        };
        const { discardingWriter } = makeDiscardingWriter(store);
        const failingStage = makeStage('failing');
        vi.spyOn(failingStage, 'run').mockRejectedValue(
          new Error('stage boom'),
        );
        const run = () =>
          new Pipeline({
            datasetSelector: makeDatasetSelector(dataset),
            stages: [failingStage],
            writers: discardingWriter,
            distributionResolver: makeDumpResolver(),
            provenanceStore: store,
            pipelineVersion: 'v1',
          }).run();

        await run();
        expect(store.set).toHaveBeenCalledWith(
          dataset.iri,
          expect.objectContaining({
            sourceFingerprint: null,
            status: 'failed',
          }),
        );

        await run();
        expect(failingStage.run).toHaveBeenCalledTimes(2);
      });

      it('retries a dataset no distribution resolved for on the next run', async () => {
        const store = makeStore(null);
        const { discardingWriter } = makeDiscardingWriter(store);

        await new Pipeline({
          datasetSelector: makeDatasetSelector(dataset),
          stages: [makeStage('stage1')],
          writers: discardingWriter,
          distributionResolver: makeDumpResolver(
            new NoDistributionAvailable(dataset, 'Import failed', [dumpProbe]),
          ),
          provenanceStore: store,
          pipelineVersion: 'v1',
        }).run();

        // Under the dump’s fingerprint the unchanged dump would be skipped.
        expect(store.set).toHaveBeenCalledExactlyOnceWith(
          dataset.iri,
          expect.objectContaining({
            sourceFingerprint: null,
            status: 'failed',
          }),
        );
      });
    });

    it('does not gate or record when no store is configured', async () => {
      const resolver = makeDumpResolver();
      const stage = makeStage('stage1');

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
      });

      await pipeline.run();

      // Today's behaviour: always resolve and run.
      expect(resolver.resolve).toHaveBeenCalledTimes(1);
      expect(stage.run).toHaveBeenCalledTimes(1);
    });
  });

  describe('provenance store gate with several ranked dumps', () => {
    // Two dumps the import tries in this order: N-Quads, then N-Triples.
    function rankedDump(name: string, contentLength: number) {
      const distribution = new Distribution(
        new URL(`http://example.org/${name}`),
        'application/n-triples',
      );
      const probeResult = new DataDumpProbeResult(
        distribution.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: { 'Content-Length': String(contentLength) },
        }),
        0,
      );
      return { distribution, probeResult };
    }

    /** A resolver that ranks the dumps as given and imports `importedIndex`,
     *  or fails every import when it is `null`. */
    function makeRankedResolver(
      dumps: ReturnType<typeof rankedDump>[],
      importedIndex: number | null,
    ): DistributionResolver & { resolve: ReturnType<typeof vi.fn> } {
      const probeResults = dumps.map(({ probeResult }) => probeResult);
      return {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(
              probedDataset,
              probeResults,
              dumps[0],
              null,
              dumps,
            ),
        ),
        resolve: vi.fn(async (probed: ProbedDistributions) =>
          importedIndex === null
            ? new NoDistributionAvailable(
                probed.dataset,
                'No SPARQL endpoint or importable data dump available',
                probeResults,
                {
                  type: 'failed',
                  distribution: dumps.at(-1)!.distribution,
                  error: 'parse error',
                },
              )
            : new ResolvedDistribution(sparqlDistribution, probeResults, {
                from: dumps[importedIndex].distribution,
                durationMs: 1,
              }),
        ),
      };
    }

    /** Run once and return the record stored, or `undefined` if skipped. */
    async function run(
      resolver: DistributionResolver,
      stored: ProcessingRecord | null,
    ): Promise<ProcessingRecord | undefined> {
      const store: ProvenanceStore & { set: ReturnType<typeof vi.fn> } = {
        get: vi.fn().mockResolvedValue(stored),
        set: vi.fn().mockResolvedValue(undefined),
      };
      await new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [makeStage('stage1')],
        writers: writer,
        distributionResolver: resolver,
        provenanceStore: store,
        pipelineVersion: 'v1',
      }).run();
      return store.set.mock.calls[0]?.[1];
    }

    it('records the first dump’s own fingerprint when it imports', async () => {
      const dumps = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];

      const record = await run(makeRankedResolver(dumps, 0), null);

      expect(record?.sourceFingerprint).toBe(
        sourceFingerprint(dumps[0].distribution, dumps[0].probeResult),
      );
    });

    it('skips a dataset whose import fell through, its dumps unchanged', async () => {
      const dumps = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];
      const record = await run(makeRankedResolver(dumps, 1), null);

      expect(record?.sourceFingerprint).not.toBe(
        sourceFingerprint(dumps[0].distribution, dumps[0].probeResult),
      );
      expect(await run(makeRankedResolver(dumps, 1), record!)).toBeUndefined();
    });

    it('reprocesses when a dump that failed to import before changed', async () => {
      const before = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];
      const record = await run(makeRankedResolver(before, 1), null);
      const after = [rankedDump('data.nq', 1001), rankedDump('data.nt', 900)];

      expect(await run(makeRankedResolver(after, 0), record!)).toBeDefined();
    });

    it('skips when only a dump ranked after the imported one changed', async () => {
      const before = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];
      const record = await run(makeRankedResolver(before, 0), null);
      const after = [rankedDump('data.nq', 1000), rankedDump('data.nt', 901)];

      expect(await run(makeRankedResolver(after, 0), record!)).toBeUndefined();
    });

    it('records a failed import under every dump it tried', async () => {
      const dumps = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];
      const record = await run(makeRankedResolver(dumps, null), null);

      expect(record).toEqual(expect.objectContaining({ status: 'failed' }));
      expect(
        await run(makeRankedResolver(dumps, null), record!),
      ).toBeUndefined();

      const changed = [rankedDump('data.nq', 1000), rankedDump('data.nt', 901)];
      expect(
        await run(makeRankedResolver(changed, null), record!),
      ).toBeDefined();
    });

    it('tries a dump added after those that all failed to import', async () => {
      const before = [rankedDump('data.nq', 1000), rankedDump('data.nt', 900)];
      const record = await run(makeRankedResolver(before, null), null);
      const after = [...before, rankedDump('data.ttl', 800)];

      expect(await run(makeRankedResolver(after, 2), record!)).toBeDefined();
    });
  });

  describe('resolver phase errors', () => {
    it('skips a dataset and never resolves when probing throws', async () => {
      const probeError = new Error('probe boom');
      const resolver: DistributionResolver = {
        probe: vi.fn().mockRejectedValue(probeError),
        resolve: vi.fn(),
      };
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(resolver.resolve).not.toHaveBeenCalled();
      expect(stage.run).not.toHaveBeenCalled();
      expect(reporter.datasetSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          reason: {
            code: 'probeFailed',
            message: expect.stringContaining('Distribution probing failed'),
          },
          error: probeError,
        }),
      );
    });

    it('skips a dataset when resolution throws', async () => {
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn().mockRejectedValue('resolve boom'),
      };
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(stage.run).not.toHaveBeenCalled();
      expect(reporter.datasetSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset,
          reason: {
            code: 'resolveFailed',
            message: expect.stringContaining('Distribution resolution failed'),
          },
          error: new Error('resolve boom', { cause: 'resolve boom' }),
        }),
      );
    });

    it('skips a dataset when resolving its fallback throws', async () => {
      const resolver: DistributionResolver = {
        probe: vi.fn(
          async (probedDataset: Dataset) =>
            new ProbedDistributions(probedDataset, [], null),
        ),
        resolve: vi.fn(
          async () => new NoDistributionAvailable(dataset, 'Import failed', []),
        ),
        resolveFallback: vi.fn().mockRejectedValue('fallback boom'),
      };
      const stage = makeStage('stage1');
      const reporter = makeReporter();

      const pipeline = new Pipeline({
        datasetSelector: makeDatasetSelector(dataset),
        stages: [stage],
        writers: writer,
        distributionResolver: resolver,
        reporter,
      });

      await pipeline.run();

      expect(stage.run).not.toHaveBeenCalled();
      expect(reporter.datasetSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: expect.objectContaining({ code: 'resolveFailed' }),
        }),
      );
    });
  });
});

describe('beforeDatasetWrite hook', () => {
  const { namedNode, quad } = DataFactory;
  const q1 = quad(
    namedNode('http://example.org/s1'),
    namedNode('http://example.org/p'),
    namedNode('http://example.org/o1'),
  );
  const q2 = quad(
    namedNode('http://example.org/s2'),
    namedNode('http://example.org/p'),
    namedNode('http://example.org/o2'),
  );
  const marker = quad(
    namedNode('http://example.org/dataset'),
    namedNode('http://example.org/merged'),
    namedNode('http://example.org/true'),
  );

  /** A run writer that drains and records every quad written per dataset. */
  function collectingWriter(): Writer & { written: Quad[] } {
    const written: Quad[] = [];
    const runWriter: RunWriter = {
      async write(_dataset, items) {
        for await (const item of items) written.push(item);
      },
      flush: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    return { written, openRun: async () => runWriter };
  }

  /** A stage that writes the given quads through the writer it is handed. */
  function writingStage(name: string, quads: Quad[]): Stage {
    const stage = new Stage({ name, readers: [] });
    vi.spyOn(stage, 'run').mockImplementation(
      async (dataset, _distribution, writer) => {
        await writer.write(
          dataset,
          (async function* () {
            yield* quads;
          })(),
        );
      },
    );
    return stage;
  }

  it("runs once over every stage's output for a dataset", async () => {
    const appendMarker: PipelinePlugin = {
      name: 'append-marker',
      async *beforeDatasetWrite(quads) {
        let count = 0;
        for await (const q of quads) {
          count++;
          yield q;
        }
        // The marker proves the transform saw both stages' quads as one stream.
        if (count === 2) yield marker;
      },
    };
    const writer = collectingWriter();
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(makeDataset()),
      stages: [writingStage('s1', [q1]), writingStage('s2', [q2])],
      writers: writer,
      distributionResolver: makeResolver(makeResolvedDistribution()),
      plugins: [appendMarker],
    });

    await pipeline.run();

    expect(writer.written).toEqual([q1, q2, marker]);
  });

  it('is absent when no plugin declares it (quads pass through unchanged)', async () => {
    const writer = collectingWriter();
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(makeDataset()),
      stages: [writingStage('s1', [q1, q2])],
      writers: writer,
      distributionResolver: makeResolver(makeResolvedDistribution()),
    });

    await pipeline.run();

    expect(writer.written).toEqual([q1, q2]);
  });

  it('discards the in-flight dataset on reset, keeping only the re-run output', async () => {
    const endpoint = Distribution.sparql(
      new URL('http://endpoint.example.org/sparql'),
    );
    const dump = Distribution.sparql(
      new URL('http://localhost/imported/sparql'),
    );
    const resolver: DistributionResolver = {
      probe: vi.fn(
        async (ds: Dataset) => new ProbedDistributions(ds, [], null),
      ),
      resolve: vi.fn(async () => new ResolvedDistribution(endpoint, [])),
      resolveFallback: vi.fn(
        async () =>
          new ResolvedDistribution(dump, [], {
            from: new Distribution(
              new URL('http://example.org/dump.ttl'),
              'application/n-triples',
            ),
            durationMs: 0,
          }),
      ),
    };
    // Writes q1 on the endpoint then hard-fails; writes q2 on the dump re-run.
    const stage = new Stage({ name: 's', readers: [] });
    vi.spyOn(stage, 'run').mockImplementation(
      async (dataset, distribution, writer) => {
        if (distribution === endpoint) {
          await writer.write(
            dataset,
            (async function* () {
              yield q1;
            })(),
          );
          throw new Error('endpoint died');
        }
        await writer.write(
          dataset,
          (async function* () {
            yield q2;
          })(),
        );
      },
    );
    const written: Quad[] = [];
    const runWriter: RunWriter = {
      async write(_d, items) {
        for await (const item of items) written.push(item);
      },
      flush: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn(async () => {
        written.length = 0;
      }),
      commit: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const passThrough: PipelinePlugin = {
      name: 'pass-through',
      async *beforeDatasetWrite(quads) {
        yield* quads;
      },
    };
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(makeDataset()),
      stages: [stage],
      writers: { openRun: async () => runWriter },
      distributionResolver: resolver,
      plugins: [passThrough],
    });

    await pipeline.run();

    expect(runWriter.reset).toHaveBeenCalledTimes(1);
    expect(written).toEqual([q2]);
  });

  it('delegates run abort to the inner writer', async () => {
    const abort = vi.fn().mockResolvedValue(undefined);
    const commitError = new Error('commit failed');
    const runWriter: RunWriter = {
      async write(_d, items) {
        for await (const _ of items) {
          /* drain */
        }
      },
      flush: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockRejectedValue(commitError),
      abort,
    };
    const passThrough: PipelinePlugin = {
      name: 'pass-through',
      async *beforeDatasetWrite(quads) {
        yield* quads;
      },
    };
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(makeDataset()),
      stages: [writingStage('s', [q1])],
      writers: { openRun: async () => runWriter },
      distributionResolver: makeResolver(makeResolvedDistribution()),
      plugins: [passThrough],
    });

    await expect(pipeline.run()).rejects.toThrow('commit failed');
    expect(abort).toHaveBeenCalledWith(commitError);
  });

  it('surfaces an inner-write failure instead of hanging when the queue fills', async () => {
    // 200 quads > the AsyncQueue capacity (128): if the inner write fails and
    // its rejection is not linked back to the queue, the producer's push()
    // blocks forever. The transform must abort the queue so this settles.
    const many = Array.from({ length: 200 }, (_unused, index) =>
      quad(
        namedNode(`http://example.org/s${index}`),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      ),
    );
    const runWriter: RunWriter = {
      write: vi.fn().mockRejectedValue(new Error('destination down')),
      flush: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const passThrough: PipelinePlugin = {
      name: 'pass-through',
      async *beforeDatasetWrite(quads) {
        yield* quads;
      },
    };
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(makeDataset()),
      stages: [writingStage('s', many)],
      writers: { openRun: async () => runWriter },
      distributionResolver: makeResolver(makeResolvedDistribution()),
      plugins: [passThrough],
    });

    // Settles (no hang) and the failure is isolated to the dataset: the run
    // still commits rather than aborting.
    await pipeline.run();
    expect(runWriter.commit).toHaveBeenCalledOnce();
    expect(runWriter.abort).not.toHaveBeenCalled();
  }, 10_000);

  it('isolates a per-dataset writer failure so the run continues', async () => {
    const bad = makeDataset('http://example.org/bad');
    const good = makeDataset('http://example.org/good');
    const written: Quad[] = [];
    const runWriter: RunWriter = {
      async write(ds, items) {
        if (ds.iri.toString() === bad.iri.toString()) {
          // Drain then fail, as a real writer would when its destination rejects.
          for await (const _item of items) void _item;
          throw new Error('destination down');
        }
        for await (const item of items) written.push(item);
      },
      flush: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const passThrough: PipelinePlugin = {
      name: 'pass-through',
      async *beforeDatasetWrite(quads) {
        yield* quads;
      },
    };
    const pipeline = new Pipeline({
      datasetSelector: makeDatasetSelector(bad, good),
      stages: [writingStage('s', [q1])],
      writers: { openRun: async () => runWriter },
      distributionResolver: makeResolver(makeResolvedDistribution()),
      plugins: [passThrough],
    });

    await pipeline.run();

    // The good dataset still produced output and the run committed; the bad
    // dataset's failure did not abort the run.
    expect(written).toEqual([q1]);
    expect(runWriter.commit).toHaveBeenCalledOnce();
    expect(runWriter.abort).not.toHaveBeenCalled();
  });
});
