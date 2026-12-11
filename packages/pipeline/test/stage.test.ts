import { describe, it, expect, vi } from 'vitest';
import { DataFactory } from 'n3';
import type { Quad } from '@rdfjs/types';
import { Stage } from '../src/stage.js';
import type {
  ReaderContext,
  ItemSelector,
  QuadTransform,
  RunOptions,
  SelectOptions,
} from '../src/stage.js';
import type { Reader, ReadOptions } from '../src/sparql/reader.js';
import { NotSupported } from '../src/sparql/reader.js';
import { Dataset, Distribution } from '@lde/dataset';
import { createHostLimiter } from '@lde/host-limiter';
import type { DatasetWriter } from '../src/writer/writer.js';
import type { StagePhases } from '../src/pipelineEvent.js';
import type {
  Validator,
  ValidationResult,
  ValidationReport,
} from '../src/validator.js';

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
const q3 = quad(
  namedNode('http://example.org/s3'),
  namedNode('http://example.org/p'),
  namedNode('http://example.org/o3'),
);

function mockExecutor(quads: Quad[]): Reader {
  return {
    async read(
      _dataset: Dataset,
      _distribution: Distribution,
      _options?: ReadOptions,
    ): Promise<AsyncIterable<Quad> | NotSupported> {
      return (async function* () {
        yield* quads;
      })();
    },
  };
}

function capturingExecutor(quads: Quad[]): Reader & {
  read: ReturnType<typeof vi.fn>;
} {
  const reader = {
    read: vi.fn(
      async (
        _dataset: Dataset,
        _distribution: Distribution,
        _options?: ReadOptions,
      ): Promise<AsyncIterable<Quad> | NotSupported> => {
        return (async function* () {
          yield* quads;
        })();
      },
    ),
  };
  return reader;
}

function notSupportedExecutor(message = 'not supported'): Reader {
  return {
    async read(): Promise<AsyncIterable<Quad> | NotSupported> {
      return new NotSupported(message);
    },
  };
}

function mockItemSelector(
  rows: Record<string, ReturnType<typeof namedNode>>[],
): ItemSelector {
  return {
    async *select() {
      yield* rows;
    },
  };
}

function collectingWriter(): DatasetWriter & { quads: Quad[] } {
  const quads: Quad[] = [];
  return {
    quads,
    async write(_dataset, data) {
      for await (const quad of data) {
        quads.push(quad);
      }
    },
  };
}

const dataset = new Dataset({
  iri: new URL('http://example.org/dataset'),
  distributions: [],
});

const distribution = Distribution.sparql(new URL('http://example.org/sparql'));

describe('Stage', () => {
  it('writes quads from a single reader', async () => {
    const stage = new Stage({
      name: 'test',
      readers: mockExecutor([q1, q2]),
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);
    expect(writer.quads).toEqual([q1, q2]);
  });

  it('returns NotSupported when single reader returns NotSupported', async () => {
    const stage = new Stage({
      name: 'test',
      readers: notSupportedExecutor(),
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).toBeInstanceOf(NotSupported);
    expect((result as NotSupported).message).toBe(
      'All readers returned NotSupported',
    );
    expect(writer.quads).toEqual([]);
  });

  it('writes all quads merged from multiple readers', async () => {
    const stage = new Stage({
      name: 'test',
      readers: [mockExecutor([q1]), mockExecutor([q2, q3])],
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);
    expect(writer.quads).toEqual([q1, q2, q3]);
  });

  it('writes quads only from successful readers when some return NotSupported', async () => {
    const stage = new Stage({
      name: 'test',
      readers: [
        notSupportedExecutor(),
        mockExecutor([q1, q2]),
        notSupportedExecutor(),
      ],
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);
    expect(writer.quads).toEqual([q1, q2]);
  });

  it('returns NotSupported when all readers return NotSupported', async () => {
    const stage = new Stage({
      name: 'test',
      readers: [notSupportedExecutor('a'), notSupportedExecutor('b')],
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).toBeInstanceOf(NotSupported);
    expect((result as NotSupported).message).toBe(
      'All readers returned NotSupported',
    );
    expect(writer.quads).toEqual([]);
  });

  it('passes item selector bindings to readers in a single batch', async () => {
    const reader = capturingExecutor([q1]);
    const bindings = [
      { class: namedNode('http://example.org/Person') },
      { class: namedNode('http://example.org/Book') },
    ];

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: mockItemSelector(bindings),
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);

    expect(reader.read).toHaveBeenCalledOnce();
    expect(reader.read).toHaveBeenCalledWith(
      dataset,
      distribution,
      expect.objectContaining({ bindings }),
    );
  });

  it('batches bindings across multiple reader calls', async () => {
    const reader = capturingExecutor([q1]);
    const bindings = [
      { class: namedNode('http://example.org/A') },
      { class: namedNode('http://example.org/B') },
      { class: namedNode('http://example.org/C') },
    ];

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: mockItemSelector(bindings),
      batchSize: 2,
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.read).toHaveBeenNthCalledWith(
      1,
      dataset,
      distribution,
      expect.objectContaining({ bindings: [bindings[0], bindings[1]] }),
    );
    expect(reader.read).toHaveBeenNthCalledWith(
      2,
      dataset,
      distribution,
      expect.objectContaining({ bindings: [bindings[2]] }),
    );
  });

  it('uses custom batchSize', async () => {
    const reader = capturingExecutor([q1]);
    const bindings = [
      { class: namedNode('http://example.org/A') },
      { class: namedNode('http://example.org/B') },
      { class: namedNode('http://example.org/C') },
    ];

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: mockItemSelector(bindings),
      batchSize: 1,
    });

    const writer = collectingWriter();
    await stage.run(dataset, distribution, writer);

    expect(reader.read).toHaveBeenCalledTimes(3);
  });

  it('returns NotSupported when item selector yields nothing', async () => {
    const reader = capturingExecutor([q1]);

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: mockItemSelector([]),
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).toBeInstanceOf(NotSupported);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('works without an item selector', async () => {
    const reader = capturingExecutor([q1, q2]);

    const stage = new Stage({
      name: 'test',
      readers: reader,
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);
    expect(writer.quads).toEqual([q1, q2]);
    expect(reader.read).toHaveBeenCalledWith(
      dataset,
      distribution,
      expect.objectContaining({}),
    );
  });

  it('forwards distribution to readers', async () => {
    const reader = capturingExecutor([q1]);
    const namedGraphDistribution = Distribution.sparql(
      new URL('http://example.org/sparql'),
      'http://example.org/graph',
    );

    const stage = new Stage({
      name: 'test',
      readers: reader,
    });

    const writer = collectingWriter();
    await stage.run(dataset, namedGraphDistribution, writer);

    expect(reader.read).toHaveBeenCalledWith(
      dataset,
      namedGraphDistribution,
      expect.objectContaining({}),
    );
  });

  it('passes the distribution to the item selector', async () => {
    const reader = capturingExecutor([q1]);
    const bindings = [{ class: namedNode('http://example.org/Person') }];
    const selectFn = vi.fn(async function* () {
      yield* bindings;
    });

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: { select: selectFn },
    });

    const writer = collectingWriter();
    const result = await stage.run(dataset, distribution, writer);
    expect(result).not.toBeInstanceOf(NotSupported);

    expect(selectFn).toHaveBeenCalledWith(
      distribution,
      10,
      expect.objectContaining({}),
    );
    expect(reader.read).toHaveBeenCalledWith(
      dataset,
      distribution,
      expect.objectContaining({ bindings }),
    );
  });

  it.each([
    ['with an item selector', true],
    ['without an item selector', false],
  ])(
    'hands its readers the limiter and skipped-root receiver it runs with, %s',
    async (_name, selects) => {
      const reader = capturingExecutor([q1]);
      const limiter = createHostLimiter(4, 2);
      const onRootSkipped = vi.fn();

      await new Stage({
        name: 'test',
        readers: reader,
        itemSelector: selects
          ? {
              select: async function* () {
                yield { class: namedNode('http://example.org/Person') };
              },
            }
          : undefined,
      }).run(dataset, distribution, collectingWriter(), {
        limiter,
        onRootSkipped,
      });

      expect(reader.read).toHaveBeenCalledWith(
        dataset,
        distribution,
        expect.objectContaining({ limiter, onRootSkipped }),
      );
    },
  );

  it('passes batchSize to item selector', async () => {
    const reader = capturingExecutor([q1]);
    const selectFn = vi.fn(async function* () {
      yield { class: namedNode('http://example.org/Person') };
    });

    const stage = new Stage({
      name: 'test',
      readers: reader,
      itemSelector: { select: selectFn },
      batchSize: 500,
    });

    const writer = collectingWriter();
    await stage.run(dataset, distribution, writer);

    expect(selectFn).toHaveBeenCalledWith(
      distribution,
      500,
      expect.objectContaining({}),
    );
  });

  describe('sub-stages', () => {
    it('stores sub-stages', () => {
      const child1 = new Stage({ name: 'child1', readers: mockExecutor([]) });
      const child2 = new Stage({ name: 'child2', readers: mockExecutor([]) });
      const parent = new Stage({
        name: 'parent',
        readers: mockExecutor([]),
        stages: [child1, child2],
      });

      expect(parent.stages).toEqual([child1, child2]);
    });

    it('defaults to empty stages', () => {
      const stage = new Stage({ name: 'test', readers: mockExecutor([]) });
      expect(stage.stages).toEqual([]);
    });
  });

  describe('concurrent execution', () => {
    function delayExecutor(
      quads: Quad[],
      delayMs: number,
      tracker: { current: number; max: number },
    ): Reader {
      return {
        async read(
          _dataset: Dataset,
          _distribution: Distribution,
          _options?: ReadOptions,
        ): Promise<AsyncIterable<Quad> | NotSupported> {
          tracker.current++;
          tracker.max = Math.max(tracker.max, tracker.current);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          tracker.current--;
          return (async function* () {
            yield* quads;
          })();
        },
      };
    }

    function failingExecutor(failOnCall: number): Reader {
      let callCount = 0;
      return {
        async read(): Promise<AsyncIterable<Quad> | NotSupported> {
          callCount++;
          if (callCount === failOnCall) {
            throw new Error('reader failure');
          }
          return (async function* () {
            yield q1;
          })();
        },
      };
    }

    it('runs multiple readers in parallel within a batch', async () => {
      const tracker = { current: 0, max: 0 };
      const stage = new Stage({
        name: 'test',
        readers: [
          delayExecutor([q1], 30, tracker),
          delayExecutor([q2], 30, tracker),
        ],
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        batchSize: 1,
        maxConcurrency: 1,
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      // Both readers should have run concurrently within the single batch.
      expect(tracker.max).toBe(2);
      expect(writer.quads).toEqual([q1, q2]);
    });

    it('runs reader batches concurrently', async () => {
      const tracker = { current: 0, max: 0 };
      const stage = new Stage({
        name: 'test',
        readers: delayExecutor([q1], 20, tracker),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
          { class: namedNode('http://example.org/D') },
        ]),
        batchSize: 1,
        maxConcurrency: 2,
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      expect(tracker.max).toBe(2);
      expect(writer.quads).toHaveLength(4);
    });

    it('shares maxConcurrency across parallel readers', async () => {
      const tracker = { current: 0, max: 0 };
      // 2 readers with maxConcurrency=4 → 2 concurrent batches × 2 readers = 4 queries.
      const stage = new Stage({
        name: 'test',
        readers: [
          delayExecutor([q1], 30, tracker),
          delayExecutor([q2], 30, tracker),
        ],
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
          { class: namedNode('http://example.org/D') },
        ]),
        batchSize: 1,
        maxConcurrency: 4,
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      // 2 batches × 2 readers = 4 concurrent queries, within maxConcurrency.
      expect(tracker.max).toBeLessThanOrEqual(4);
      expect(writer.quads).toHaveLength(8);
    });

    it('bounds parallelism to maxConcurrency', async () => {
      const tracker = { current: 0, max: 0 };
      const stage = new Stage({
        name: 'test',
        readers: delayExecutor([q1], 10, tracker),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
          { class: namedNode('http://example.org/D') },
          { class: namedNode('http://example.org/E') },
          { class: namedNode('http://example.org/F') },
        ]),
        batchSize: 1,
        maxConcurrency: 3,
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      expect(tracker.max).toBeLessThanOrEqual(3);
      expect(writer.quads).toHaveLength(6);
    });

    it('propagates reader errors', async () => {
      const stage = new Stage({
        name: 'test',
        readers: failingExecutor(2),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
        ]),
        batchSize: 1,
        maxConcurrency: 1,
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        'reader failure',
      );
    });

    it('propagates error when one of multiple parallel readers fails', async () => {
      const stage = new Stage({
        name: 'test',
        readers: [
          mockExecutor([q1]),
          {
            async read(): Promise<AsyncIterable<Quad> | NotSupported> {
              throw new Error('second reader failed');
            },
          },
        ],
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        batchSize: 1,
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        'second reader failed',
      );
    });

    it('stops execution when writer throws', async () => {
      const tracker = { current: 0, max: 0 };
      const stage = new Stage({
        name: 'test',
        readers: delayExecutor([q1, q2], 10, tracker),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
        ]),
        batchSize: 1,
        maxConcurrency: 1,
      });

      let quadsSeen = 0;
      const failingWriter: DatasetWriter = {
        async write(_dataset, quads) {
          for await (const _quad of quads) {
            quadsSeen++;
            if (quadsSeen >= 1) {
              throw new Error('writer failure');
            }
          }
        },
      };

      await expect(
        stage.run(dataset, distribution, failingWriter),
      ).rejects.toThrow('writer failure');
    });

    it('calls onProgress callback', async () => {
      const progressCalls: Array<{
        items: number;
        quads: number;
      }> = [];

      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
          { class: namedNode('http://example.org/C') },
        ]),
        batchSize: 1,
        maxConcurrency: 1,
      });

      const writer = collectingWriter();
      const options: RunOptions = {
        onProgress: (items, quads) => {
          progressCalls.push({ items, quads });
        },
      };

      await stage.run(dataset, distribution, writer, options);

      expect(progressCalls).toHaveLength(3);
      // With maxConcurrency=1, execution is sequential so progress is monotonic.
      expect(progressCalls[0].items).toBe(1);
      expect(progressCalls[1].items).toBe(2);
      expect(progressCalls[2].items).toBe(3);
    });

    it('returns NotSupported when all readers return NotSupported with item selector', async () => {
      const stage = new Stage({
        name: 'test',
        readers: notSupportedExecutor(),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
        ]),
        batchSize: 1,
        maxConcurrency: 2,
      });

      const writer = collectingWriter();
      const result = await stage.run(dataset, distribution, writer);
      expect(result).toBeInstanceOf(NotSupported);
      expect(writer.quads).toEqual([]);
    });
  });

  describe('validation', () => {
    function mockValidator(
      options: { conforms: boolean; violations?: number } = { conforms: true },
    ): Validator {
      const violations = options.violations ?? (options.conforms ? 0 : 1);
      return {
        validate: vi.fn(async (): Promise<ValidationResult> => ({
          conforms: options.conforms,
          violations,
        })),
        report: vi.fn(async (): Promise<ValidationReport> => ({
          conforms: options.conforms,
          violations,
          quadsValidated: 0,
        })),
        fingerprint: async () => 'fake',
      };
    }

    it('writes quads when validation conforms (no selector)', async () => {
      const validator = mockValidator({ conforms: true });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1, q2]),
        validation: { validator },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1, q2]);
      expect(validator.validate).toHaveBeenCalledOnce();
    });

    it('writes quads when validation conforms (with selector)', async () => {
      const validator = mockValidator({ conforms: true });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        validation: { validator },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1]);
      expect(validator.validate).toHaveBeenCalledOnce();
    });

    it('writes quads when validation fails with onInvalid "write" (default)', async () => {
      const validator = mockValidator({ conforms: false });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1, q2]),
        validation: { validator },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1, q2]);
    });

    it('skips quads when validation fails with onInvalid "skip" (no selector)', async () => {
      const validator = mockValidator({ conforms: false });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1, q2]),
        validation: { validator, onInvalid: 'skip' },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([]);
    });

    it('skips quads when validation fails with onInvalid "skip" (with selector)', async () => {
      const validator = mockValidator({ conforms: false });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        validation: { validator, onInvalid: 'skip' },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([]);
    });

    it('throws when validation fails with onInvalid "halt" (no selector)', async () => {
      const validator = mockValidator({ conforms: false, violations: 3 });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        validation: { validator, onInvalid: 'halt' },
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        'Validation failed: 3 violation(s)',
      );
    });

    it('throws when validation fails with onInvalid "halt" (with selector)', async () => {
      const validator = mockValidator({ conforms: false, violations: 2 });
      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        validation: { validator, onInvalid: 'halt' },
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        'Validation failed: 2 violation(s)',
      );
    });

    it('validates combined output of multiple readers', async () => {
      const validator = mockValidator({ conforms: true });
      const stage = new Stage({
        name: 'test',
        readers: [mockExecutor([q1]), mockExecutor([q2])],
        validation: { validator },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      expect(validator.validate).toHaveBeenCalledOnce();
      expect(validator.validate).toHaveBeenCalledWith([q1, q2], dataset);
      expect(writer.quads).toEqual([q1, q2]);
    });

    it('writes quads without waiting for validation when onInvalid is "write" (no selector)', async () => {
      const writeOrder: string[] = [];
      const validator: Validator = {
        validate: vi.fn(async (): Promise<ValidationResult> => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          writeOrder.push('validate');
          return { conforms: true, violations: 0 };
        }),
        report: vi.fn(async (): Promise<ValidationReport> => ({
          conforms: true,
          violations: 0,
          quadsValidated: 2,
        })),
        fingerprint: async () => 'fake',
      };

      const writer: DatasetWriter = {
        async write(_dataset, data) {
          for await (const _quad of data) {
            writeOrder.push('write');
          }
        },
      };

      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1, q2]),
        validation: { validator },
      });

      await stage.run(dataset, distribution, writer);

      // Writes happen before validation completes.
      expect(writeOrder.indexOf('write')).toBeLessThan(
        writeOrder.indexOf('validate'),
      );
      expect(validator.validate).toHaveBeenCalledOnce();
    });

    it('writes quads without waiting for validation when onInvalid is "write" (with selector)', async () => {
      const writeOrder: string[] = [];
      const validator: Validator = {
        validate: vi.fn(async (): Promise<ValidationResult> => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          writeOrder.push('validate');
          return { conforms: false, violations: 1 };
        }),
        report: vi.fn(async (): Promise<ValidationReport> => ({
          conforms: false,
          violations: 1,
          quadsValidated: 1,
        })),
        fingerprint: async () => 'fake',
      };

      const writer: DatasetWriter = {
        async write(_dataset, data) {
          for await (const _quad of data) {
            writeOrder.push('write');
          }
        },
      };

      const stage = new Stage({
        name: 'test',
        readers: mockExecutor([q1]),
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        validation: { validator },
      });

      await stage.run(dataset, distribution, writer);

      // Writes happen before validation completes.
      expect(writeOrder.indexOf('write')).toBeLessThan(
        writeOrder.indexOf('validate'),
      );
      expect(validator.validate).toHaveBeenCalledOnce();
    });

    it('validates combined output of multiple readers (with selector)', async () => {
      const validator = mockValidator({ conforms: true });
      const stage = new Stage({
        name: 'test',
        readers: [mockExecutor([q1]), mockExecutor([q2])],
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
        ]),
        validation: { validator },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);

      expect(validator.validate).toHaveBeenCalledOnce();
      expect(validator.validate).toHaveBeenCalledWith([q1, q2], dataset);
      expect(writer.quads).toEqual([q1, q2]);
    });
  });

  describe('attached transforms', () => {
    const extra = quad(
      namedNode('http://example.org/extra'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );

    function appendTransform(toAppend: Quad): QuadTransform<ReaderContext> {
      return async function* (quads) {
        yield* quads;
        yield toAppend;
      };
    }

    it('applies an attached transform to the reader output', async () => {
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: mockExecutor([q1]),
          transform: appendTransform(extra),
        },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1, extra]);
    });

    it('supplies the ReaderContext to the transform', async () => {
      let seen: ReaderContext | undefined;
      const transform: QuadTransform<ReaderContext> = async function* (
        quads,
        context,
      ) {
        seen = context;
        yield* quads;
      };

      const stage = new Stage({
        name: 'my-stage',
        readers: { reader: mockExecutor([q1]), transform },
      });

      await stage.run(dataset, distribution, collectingWriter());
      expect(seen).toEqual({
        dataset,
        distribution,
        stage: 'my-stage',
        count: expect.any(Function),
      });
    });

    it('applies multiple attached transforms in order', async () => {
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: mockExecutor([q1]),
          transform: [appendTransform(q2), appendTransform(q3)],
        },
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1, q2, q3]);
    });

    it('transforms only the attached reader, not its siblings', async () => {
      const stage = new Stage({
        name: 'test',
        readers: [
          { reader: mockExecutor([q1]), transform: appendTransform(extra) },
          mockExecutor([q2]),
        ],
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads).toEqual([q1, extra, q2]);
    });

    it('does not apply the transform when the reader returns NotSupported', async () => {
      let called = false;
      const transform: QuadTransform<ReaderContext> = async function* (quads) {
        called = true;
        yield* quads;
        yield extra;
      };

      const stage = new Stage({
        name: 'test',
        readers: { reader: notSupportedExecutor(), transform },
      });

      const result = await stage.run(dataset, distribution, collectingWriter());
      expect(result).toBeInstanceOf(NotSupported);
      expect(called).toBe(false);
    });

    it('applies the transform per read() call on a per-class stage', async () => {
      // batchSize 1 → one read() per class → the transform runs per class.
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: mockExecutor([q1]),
          transform: appendTransform(extra),
        },
        itemSelector: mockItemSelector([
          { class: namedNode('http://example.org/A') },
          { class: namedNode('http://example.org/B') },
        ]),
        batchSize: 1,
      });

      const writer = collectingWriter();
      await stage.run(dataset, distribution, writer);
      expect(writer.quads.filter((q) => q.equals(extra))).toHaveLength(2);
      expect(writer.quads.filter((q) => q.equals(q1))).toHaveLength(2);
    });
  });

  describe('expectsOutput', () => {
    it('throws when a supported stage produces no quads', async () => {
      // A scalar aggregate (e.g. COUNT) always returns a row; zero output means
      // the endpoint truncated the response – a hard failure, not an empty result.
      const stage = new Stage({
        name: 'triples-count',
        readers: mockExecutor([]),
        expectsOutput: true,
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        /triples-count/,
      );
    });

    it('does not throw when the stage produces quads', async () => {
      const stage = new Stage({
        name: 'triples-count',
        readers: mockExecutor([q1]),
        expectsOutput: true,
      });

      const writer = collectingWriter();
      const result = await stage.run(dataset, distribution, writer);
      expect(result).not.toBeInstanceOf(NotSupported);
      expect(writer.quads).toEqual([q1]);
    });

    it('tolerates an empty result by default', async () => {
      const stage = new Stage({
        name: 'class-partition',
        readers: mockExecutor([]),
      });

      const writer = collectingWriter();
      const result = await stage.run(dataset, distribution, writer);
      expect(result).not.toBeInstanceOf(NotSupported);
      expect(writer.quads).toEqual([]);
    });

    it('returns NotSupported (not a failure) when the reader is unsupported', async () => {
      // expectsOutput concerns a supported-but-empty response; an unsupported
      // reader is a skip, never a hard failure.
      const stage = new Stage({
        name: 'triples-count',
        readers: notSupportedExecutor(),
        expectsOutput: true,
      });

      const writer = collectingWriter();
      const result = await stage.run(dataset, distribution, writer);
      expect(result).toBeInstanceOf(NotSupported);
    });

    it('throws for an item-selected stage that produces no quads', async () => {
      const stage = new Stage({
        name: 'per-class-count',
        itemSelector: mockItemSelector([{ class: namedNode('http://x') }]),
        readers: mockExecutor([]),
        expectsOutput: true,
      });

      const writer = collectingWriter();
      await expect(stage.run(dataset, distribution, writer)).rejects.toThrow(
        /per-class-count/,
      );
    });
  });

  describe('project seam', () => {
    // A writer over an arbitrary item type, so a projecting stage can be driven
    // without any search dependency.
    function collectingItemWriter<Item>(): DatasetWriter<Item> & {
      items: Item[];
    } {
      const items: Item[] = [];
      return {
        items,
        async write(_dataset, data) {
          for await (const item of data) {
            items.push(item);
          }
        },
      };
    }

    it('projects each batch of quads into output items', async () => {
      const stage = new Stage<string>({
        name: 'project',
        itemSelector: mockItemSelector([{ s: namedNode('http://x') }]),
        readers: mockExecutor([q1, q2]),
        project: (quads) => quads.map((quad) => quad.subject.value),
      });

      const writer = collectingItemWriter<string>();
      const result = await stage.run(dataset, distribution, writer);

      expect(result).not.toBeInstanceOf(NotSupported);
      expect(writer.items).toEqual([
        'http://example.org/s1',
        'http://example.org/s2',
      ]);
    });

    it('hands the batch its selected roots (bindings) in the context', async () => {
      const seen: string[] = [];
      const stage = new Stage<string>({
        name: 'project',
        batchSize: 1,
        itemSelector: mockItemSelector([
          { s: namedNode('http://root/1') },
          { s: namedNode('http://root/2') },
        ]),
        readers: mockExecutor([q1]),
        project: (_quads, context) => {
          for (const row of context.bindings) seen.push(row.s.value);
          return [];
        },
      });

      await stage.run(dataset, distribution, collectingItemWriter<string>());

      expect(seen).toEqual(['http://root/1', 'http://root/2']);
    });

    it('passes the values a projection could not read on to the run’s receiver', async () => {
      const valueUnread = vi.fn();
      const stage = new Stage<string>({
        name: 'project',
        itemSelector: mockItemSelector([{ s: namedNode('http://root/1') }]),
        readers: mockExecutor([q1]),
        project: (_quads, context) => {
          context.valueUnread('Work', 'dateCreated', {
            id: 'http://root/1',
            value: 'onbekend',
          });
          return [];
        },
      });

      await stage.run(dataset, distribution, collectingItemWriter<string>(), {
        valueUnread,
      });

      expect(valueUnread).toHaveBeenCalledWith('Work', 'dateCreated', {
        id: 'http://root/1',
        value: 'onbekend',
      });
    });

    it('lets a projection report unread values when the run has no receiver', async () => {
      const stage = new Stage<string>({
        name: 'project',
        itemSelector: mockItemSelector([{ s: namedNode('http://root/1') }]),
        readers: mockExecutor([q1]),
        project: (_quads, context) => {
          context.valueUnread('Work', 'dateCreated', {
            id: 'http://root/1',
            value: 'onbekend',
          });
          return ['projected'];
        },
      });
      const writer = collectingItemWriter<string>();

      await stage.run(dataset, distribution, writer);

      expect(writer.items).toEqual(['projected']);
    });

    it('invokes project once per batch (ceil(roots / batchSize))', async () => {
      const project = vi.fn((quads: readonly Quad[]) =>
        quads.map((quad) => quad.object.value),
      );
      const stage = new Stage<string>({
        name: 'project',
        batchSize: 2,
        itemSelector: mockItemSelector([
          { s: namedNode('http://root/1') },
          { s: namedNode('http://root/2') },
          { s: namedNode('http://root/3') },
          { s: namedNode('http://root/4') },
          { s: namedNode('http://root/5') },
        ]),
        readers: mockExecutor([q1]),
        project,
      });

      await stage.run(dataset, distribution, collectingItemWriter<string>());

      // 5 roots at batchSize 2 → 3 batches.
      expect(project).toHaveBeenCalledTimes(3);
    });

    it('supports an async-iterable projection', async () => {
      const stage = new Stage<string>({
        name: 'project',
        itemSelector: mockItemSelector([{ s: namedNode('http://x') }]),
        readers: mockExecutor([q1, q2]),
        project: async function* (quads) {
          for (const quad of quads) yield quad.predicate.value;
        },
      });

      const writer = collectingItemWriter<string>();
      await stage.run(dataset, distribution, writer);

      expect(writer.items).toEqual([
        'http://example.org/p',
        'http://example.org/p',
      ]);
    });

    it('projects only quads that pass validation (skip mode)', async () => {
      const nonConforming: ValidationResult = {
        conforms: false,
        violations: 1,
      };
      const stage = new Stage<string>({
        name: 'project',
        itemSelector: mockItemSelector([{ s: namedNode('http://x') }]),
        readers: mockExecutor([q1]),
        project: (quads) => quads.map((quad) => quad.subject.value),
        validation: {
          validator: {
            validate: async (): Promise<ValidationResult> => nonConforming,
            report: async (): Promise<ValidationReport> => ({}) as never,
            fingerprint: async () => 'fake',
          },
          onInvalid: 'skip',
        },
      });

      const writer = collectingItemWriter<string>();
      await stage.run(dataset, distribution, writer);

      // The batch failed validation and was skipped, so nothing is projected.
      expect(writer.items).toEqual([]);
    });

    it('rejects project without an itemSelector at construction', () => {
      expect(
        () =>
          new Stage<string>({
            name: 'no-selector',
            readers: mockExecutor([q1]),
            project: (quads) => quads.map((quad) => quad.subject.value),
          }),
      ).toThrow(/requires an 'itemSelector'/);
    });

    it('rejects project combined with chained stages at construction', () => {
      const child = new Stage({ name: 'child', readers: mockExecutor([]) });
      expect(
        () =>
          new Stage<string>({
            name: 'chained',
            itemSelector: mockItemSelector([{ s: namedNode('http://x') }]),
            readers: mockExecutor([q1]),
            project: (quads) => quads.map((quad) => quad.subject.value),
            stages: [child],
          }),
      ).toThrow(/cannot combine with chained 'stages'/);
    });
  });

  describe('chainOutput', () => {
    it('rejects chainOutput on a stage without chained stages at construction', () => {
      expect(
        () =>
          new Stage({
            name: 'aggregate',
            readers: mockExecutor([q1]),
            chainOutput: 'last',
          }),
      ).toThrow(/'chainOutput' requires chained 'stages'/);
    });
  });

  describe('chain shape', () => {
    const stage = (name: string, stages?: Stage[]) =>
      new Stage({ name, readers: mockExecutor([q1]), stages });

    it('rejects a chained stage that has stages of its own', () => {
      expect(() =>
        stage('parent', [stage('child', [stage('grandchild')])]),
      ).toThrow(/chained stage 'child' declares 'stages'/);
    });

    it('rejects two stages with one name in a chain', () => {
      expect(() => stage('map', [stage('enrich'), stage('enrich')])).toThrow(
        /two stages in the chain are named 'enrich'/,
      );
      expect(() => stage('map', [stage('map')])).toThrow(
        /two stages in the chain are named 'map'/,
      );
    });
  });

  describe('batchSize per source kind', () => {
    /** The batch size a stage hands its item selector when run with `options`. */
    async function selectedBatchSize(
      stageOptions: Partial<ConstructorParameters<typeof Stage>[0]>,
      options?: RunOptions,
    ): Promise<unknown> {
      const selectFn = vi.fn(async function* (
        _distribution: Distribution,
        _batchSize?: number,
      ) {
        yield { class: namedNode('http://example.org/Person') };
      });
      const stage = new Stage({
        name: 'test',
        readers: capturingExecutor([q1]),
        itemSelector: { select: selectFn },
        ...stageOptions,
      });
      await stage.run(dataset, distribution, collectingWriter(), options);
      return selectFn.mock.calls[0][1];
    }

    const batchSize = { endpoint: 10, dump: 100 };

    it('takes the endpoint size when the run names no source', async () => {
      expect(await selectedBatchSize({ batchSize })).toBe(10);
    });

    it('takes the dump size for a dump source', async () => {
      expect(await selectedBatchSize({ batchSize }, { source: 'dump' })).toBe(
        100,
      );
    });

    it('takes the endpoint size for a stage that substitutes its source', async () => {
      // The pipeline resolved – and imported – the dataset’s distribution,
      // not the source the stage substitutes for it.
      expect(
        await selectedBatchSize(
          {
            batchSize,
            sourceFor: () =>
              Distribution.sparql(
                new URL('http://registry.example.org/sparql'),
              ),
          },
          { source: 'dump' },
        ),
      ).toBe(10);
    });

    it('keeps the source kind when sourceFor hands back the resolved distribution', async () => {
      // registrySource does so for a local file, which has no registration.
      expect(
        await selectedBatchSize(
          { batchSize, sourceFor: (_dataset, resolved) => resolved },
          { source: 'dump' },
        ),
      ).toBe(100);
    });

    it('takes a single size for either source', async () => {
      expect(
        await selectedBatchSize({ batchSize: 50 }, { source: 'dump' }),
      ).toBe(50);
    });

    it('tells the item selector which kind of source it reads', async () => {
      const selectFn = vi.fn(async function* (
        _distribution: Distribution,
        _batchSize?: number,
        _options?: SelectOptions,
      ) {
        yield { class: namedNode('http://example.org/Person') };
      });
      const stage = new Stage({
        name: 'test',
        readers: capturingExecutor([q1]),
        itemSelector: { select: selectFn },
      });

      await stage.run(dataset, distribution, collectingWriter(), {
        source: 'dump',
      });

      expect(selectFn.mock.calls[0][2]).toEqual(
        expect.objectContaining({ source: 'dump' }),
      );
    });

    it('cuts batches at the chosen size', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'test',
        readers: reader,
        itemSelector: {
          select: async function* () {
            for (let index = 0; index < 5; index++) {
              yield { class: namedNode(`http://example.org/${index}`) };
            }
          },
        },
        batchSize: { endpoint: 1, dump: 5 },
      });

      await stage.run(dataset, distribution, collectingWriter(), {
        source: 'dump',
      });

      expect(reader.read).toHaveBeenCalledTimes(1);
    });
  });

  describe('sourceFor', () => {
    /** The registry-sourced shape: a fixed endpoint, scoped to the graph the
     *  dataset in hand names. */
    function registrySource(dataset: Dataset): Distribution {
      const source = Distribution.sparql(
        new URL('http://registry.example.org/sparql'),
      );
      source.namedGraph = dataset.iri.toString();
      return source;
    }

    it('hands readers the substituted distribution', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'registry',
        readers: reader,
        sourceFor: registrySource,
      });

      await stage.run(dataset, distribution, collectingWriter());

      const source = reader.read.mock.calls[0][1] as Distribution;
      expect(source.accessUrl.toString()).toBe(
        'http://registry.example.org/sparql',
      );
      expect(source.namedGraph).toBe('http://example.org/dataset');
    });

    it('hands the item selector the same substituted distribution', async () => {
      // Selection and extraction must agree on the source: roots selected from
      // one endpoint and quads read from another join on nothing.
      const seen: Distribution[] = [];
      const selector: ItemSelector = {
        async *select(distribution) {
          seen.push(distribution);
          yield { s: namedNode('http://example.org/s1') };
        },
      };
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'registry',
        readers: reader,
        itemSelector: selector,
        sourceFor: registrySource,
      });

      await stage.run(dataset, distribution, collectingWriter());

      expect(seen[0]).toBe(reader.read.mock.calls[0][1]);
      expect(seen[0].accessUrl.toString()).toBe(
        'http://registry.example.org/sparql',
      );
    });

    it('receives the resolved distribution, so it can defer to it', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'passthrough',
        readers: reader,
        sourceFor: (_dataset, resolved) => resolved,
      });

      await stage.run(dataset, distribution, collectingWriter());

      expect(reader.read.mock.calls[0][1]).toBe(distribution);
    });

    it('rejects a chained child that sources its own data', () => {
      // A child reads its parent’s output as its distribution, so a sourceFor
      // would substitute the chain away – a chain that mysteriously produces
      // nothing, if it were only caught at run time.
      const child = new Stage({
        name: 'child',
        readers: mockExecutor([]),
        sourceFor: registrySource,
      });
      expect(
        () =>
          new Stage({
            name: 'parent',
            readers: mockExecutor([q1]),
            stages: [child],
          }),
      ).toThrow(/chained stage 'child' declares 'sourceFor'/);
    });

    it('allows a chaining parent to source its own data', () => {
      const child = new Stage({ name: 'child', readers: mockExecutor([]) });
      expect(
        () =>
          new Stage({
            name: 'parent',
            readers: mockExecutor([q1]),
            sourceFor: registrySource,
            stages: [child],
          }),
      ).not.toThrow();
    });

    it('reports whether a stage sources its own data', () => {
      expect(
        new Stage({ name: 'plain', readers: mockExecutor([]) }).sourcesOwnData,
      ).toBe(false);
      expect(
        new Stage({
          name: 'registry',
          readers: mockExecutor([]),
          sourceFor: registrySource,
        }).sourcesOwnData,
      ).toBe(true);
    });

    it('reads the dataset’s own distribution when omitted', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({ name: 'plain', readers: reader });

      await stage.run(dataset, distribution, collectingWriter());

      expect(reader.read.mock.calls[0][1]).toBe(distribution);
    });
  });

  describe('phase durations', () => {
    // Real timers, with delays far apart enough that scheduling noise cannot
    // move a phase across the bounds asserted below.
    const DELAY = 60;

    function delay(milliseconds: number): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }

    function slowReader(quads: Quad[], milliseconds: number): Reader {
      return {
        async read() {
          return (async function* () {
            await delay(milliseconds);
            yield* quads;
          })();
        },
      };
    }

    function slowTransform(milliseconds: number): QuadTransform<ReaderContext> {
      return async function* slowEnrich(quads) {
        yield* quads;
        await delay(milliseconds);
      };
    }

    function slowWriter(milliseconds: number): DatasetWriter {
      return {
        async write(_dataset, data) {
          for await (const _quad of data) {
            // Drain, then take time of the writer’s own.
          }
          await delay(milliseconds);
        },
      };
    }

    async function phasesOf(
      stage: Stage<unknown>,
      writer: DatasetWriter<unknown>,
    ): Promise<StagePhases> {
      const onComplete = vi.fn();
      await stage.run(dataset, distribution, writer, { onComplete });
      expect(onComplete).toHaveBeenCalledOnce();
      return onComplete.mock.calls[0][0].phases;
    }

    it('attributes the time of a stage with an item selector to its phases', async () => {
      const stage = new Stage({
        name: 'test',
        itemSelector: {
          async *select() {
            await delay(DELAY);
            yield { s: namedNode('http://example.org/s1') };
          },
        },
        readers: {
          reader: slowReader([q1], DELAY),
          transform: slowTransform(DELAY),
        },
        project: async function* (quads) {
          await delay(DELAY);
          yield* quads;
        },
      });

      const phases = await phasesOf(stage, slowWriter(DELAY));

      expect(phases.selectMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.readMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.readMs).toBeLessThan(2 * DELAY);
      expect(phases.transforms).toEqual([
        { name: 'slowEnrich', durationMs: expect.any(Number) },
      ]);
      expect(phases.transforms[0].durationMs).toBeGreaterThanOrEqual(DELAY - 5);
      // Its own time only: the reader it pulls from is not counted again.
      expect(phases.transforms[0].durationMs).toBeLessThan(2 * DELAY);
      expect(phases.projectMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.projectMs).toBeLessThan(2 * DELAY);
      expect(phases.writeMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.writeMs).toBeLessThan(2 * DELAY);
      expect(phases.validateMs).toBe(0);
    });

    it('does not count a reader’s time against a transform that passes quads through', async () => {
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: slowReader([q1, q2], DELAY),
          transform: async function* passThrough(quads) {
            yield* quads;
          },
        },
      });

      const phases = await phasesOf(stage, collectingWriter());

      expect(phases.readMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.transforms[0].durationMs).toBeLessThan(DELAY / 2);
      // The writer only waited on the reader, which is not its own time.
      expect(phases.writeMs).toBeLessThan(DELAY / 2);
    });

    it('attributes the time of a stage without an item selector to its phases', async () => {
      const stage = new Stage({
        name: 'test',
        readers: [
          { reader: slowReader([q1], DELAY), transform: slowTransform(DELAY) },
          mockExecutor([q2]),
        ],
      });

      const phases = await phasesOf(stage, slowWriter(DELAY));

      expect(phases.selectMs).toBe(0);
      expect(phases.readMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.transforms[0].durationMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.writeMs).toBeGreaterThanOrEqual(DELAY - 5);
      expect(phases.projectMs).toBe(0);
    });

    it('adds up a phase over batches that run at the same time', async () => {
      const stage = new Stage({
        name: 'test',
        batchSize: 1,
        itemSelector: mockItemSelector([
          { s: namedNode('http://example.org/s1') },
          { s: namedNode('http://example.org/s2') },
          { s: namedNode('http://example.org/s3') },
        ]),
        readers: slowReader([q1], DELAY),
      });

      const started = performance.now();
      const phases = await phasesOf(stage, collectingWriter());
      const elapsed = performance.now() - started;

      expect(phases.readMs).toBeGreaterThanOrEqual(3 * (DELAY - 5));
      expect(elapsed).toBeLessThan(2 * DELAY);
    });

    it('names an anonymous transform by its position', async () => {
      const stage = new Stage({
        name: 'test',
        readers: [
          mockExecutor([q1]),
          {
            reader: mockExecutor([q2]),
            transform: [
              (quads) => quads,
              async function* named(quads) {
                yield* quads;
              },
            ],
          },
        ],
      });

      const phases = await phasesOf(stage, collectingWriter());

      expect(phases.transforms.map(({ name }) => name)).toEqual([
        'transform 1',
        'named',
      ]);
    });

    it('adds up a transform attached to several readers as one', async () => {
      async function* shared(quads: AsyncIterable<Quad>) {
        yield* quads;
      }
      const stage = new Stage({
        name: 'test',
        readers: [
          { reader: mockExecutor([q1]), transform: shared },
          { reader: mockExecutor([q2]), transform: shared },
        ],
      });

      const phases = await phasesOf(stage, collectingWriter());

      expect(phases.transforms.map(({ name }) => name)).toEqual(['shared']);
    });

    it('counts a transform’s work before it returns its stream', async () => {
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: mockExecutor([q1]),
          transform: function eager(quads) {
            const until = performance.now() + DELAY;
            while (performance.now() < until) {
              // Busy, as a transform doing its setup synchronously would be.
            }
            return quads;
          },
        },
      });

      const phases = await phasesOf(stage, collectingWriter());

      expect(phases.transforms[0].durationMs).toBeGreaterThanOrEqual(DELAY - 5);
    });

    it('counts the time validation takes', async () => {
      const validator: Validator = {
        async validate(): Promise<ValidationResult> {
          await delay(DELAY);
          return { conforms: true, violations: 0 };
        },
        async report(): Promise<ValidationReport> {
          return { conforms: true, violations: 0, quadsValidated: 1 };
        },
        fingerprint: async () => 'fake',
      };
      const stage = new Stage({
        name: 'test',
        itemSelector: mockItemSelector([
          { s: namedNode('http://example.org/s1') },
        ]),
        readers: mockExecutor([q1]),
        validation: { validator, onInvalid: 'skip' },
      });

      const phases = await phasesOf(stage, collectingWriter());

      expect(phases.validateMs).toBeGreaterThanOrEqual(DELAY - 5);
    });
  });

  describe('counts', () => {
    async function countsOf(
      stage: Stage<unknown>,
    ): Promise<Readonly<Record<string, number>>> {
      const onComplete = vi.fn();
      await stage.run(dataset, distribution, collectingWriter(), {
        onComplete,
      });
      return onComplete.mock.calls[0][0].counts;
    }

    it('adds up what transforms count over all batches', async () => {
      const stage = new Stage({
        name: 'test',
        batchSize: 1,
        itemSelector: mockItemSelector([
          { s: namedNode('http://example.org/s1') },
          { s: namedNode('http://example.org/s2') },
        ]),
        readers: {
          reader: mockExecutor([q1]),
          transform: async function* (quads, context) {
            context.count('fetched');
            context.count('from store', 2);
            yield* quads;
          },
        },
      });

      expect(await countsOf(stage)).toEqual({ fetched: 2, 'from store': 4 });
    });

    it('adds what a projection counts', async () => {
      const stage = new Stage({
        name: 'test',
        itemSelector: mockItemSelector([
          { s: namedNode('http://example.org/s1') },
        ]),
        readers: mockExecutor([q1]),
        project: function* (quads, context) {
          context.count('projected', quads.length);
          yield* quads;
        },
      });

      expect(await countsOf(stage)).toEqual({ projected: 1 });
    });

    it('counts in a stage without an item selector', async () => {
      const stage = new Stage({
        name: 'test',
        readers: {
          reader: mockExecutor([q1]),
          transform: async function* (quads, context) {
            context.count('seen');
            yield* quads;
          },
        },
      });

      expect(await countsOf(stage)).toEqual({ seen: 1 });
    });

    it('reports no counts when nothing counted', async () => {
      const stage = new Stage({ name: 'test', readers: mockExecutor([q1]) });

      expect(await countsOf(stage)).toEqual({});
    });
  });

  describe('bindingsProvider', () => {
    const datasetRow = { dataset: namedNode('http://example.org/dataset') };
    const customRow = { type: namedNode('http://example.org/CustomType') };
    const bindingsProvider = { bindings: async () => [customRow] };

    it('hands the selector and readers the same dataset bindings, separate from item bindings', async () => {
      const seenOptions: SelectOptions[] = [];
      const item = { s: namedNode('http://example.org/s1') };
      const selector: ItemSelector = {
        async *select(_distribution, _batchSize, options) {
          seenOptions.push(options ?? {});
          yield item;
        },
      };
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'withProvider',
        readers: reader,
        itemSelector: selector,
        bindingsProvider,
      });

      await stage.run(dataset, distribution, collectingWriter());

      const options = reader.read.mock.calls[0][2] as ReadOptions;
      expect(options.bindings).toEqual([item]);
      expect(options.datasetBindings).toContainEqual([customRow]);
      expect(seenOptions[0].datasetBindings).toBe(options.datasetBindings);
    });

    it('passes dataset bindings to the reader when there is no item selector', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({
        name: 'withProvider',
        readers: reader,
        bindingsProvider,
      });

      await stage.run(dataset, distribution, collectingWriter());

      const options = reader.read.mock.calls[0][2] as ReadOptions;
      expect(options.datasetBindings).toContainEqual([customRow]);
    });

    it('passes the predefined bindings without a provider', async () => {
      const reader = capturingExecutor([q1]);
      const stage = new Stage({ name: 'withoutProvider', readers: reader });

      await stage.run(dataset, distribution, collectingWriter());

      const options = reader.read.mock.calls[0][2] as ReadOptions;
      expect(options.datasetBindings).toContainEqual([datasetRow]);
    });
  });
});
