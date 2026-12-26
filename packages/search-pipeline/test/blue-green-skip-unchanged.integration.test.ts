import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { Client } from 'typesense';
import { Dataset, Distribution } from '@lde/dataset';
import {
  DataDumpProbeResult,
  FileProvenanceStore,
  ManualDatasetSelection,
  Pipeline,
  ProbedDistributions,
  ResolvedDistribution,
  Stage,
  type DistributionResolver,
} from '@lde/pipeline';
import { searchSchema, type RootType, type SearchSchema } from '@lde/search';
import {
  BlueGreenRebuild,
  collectionDefinitionHash,
} from '@lde/search-typesense';
import { searchIndexWriter } from '../src/search-index-writer.js';
import type { TypedSearchDocument } from '../src/typed-search-document.js';
import { TypesenseContainer } from './typesense-container.js';

const OBJECT = 'https://example.org/Object';
const LABEL = 'https://example.org/Label';
const COLLECTION = 'objects';

const schema = searchSchema({
  name: 'Object',
  class: OBJECT,
  fields: [{ name: 'title', kind: 'keyword', output: true }],
});

/** The same type with one more field: a changed collection definition. */
const redefinedSchema = searchSchema({
  name: 'Object',
  class: OBJECT,
  fields: [
    { name: 'title', kind: 'keyword', output: true },
    { name: 'creator', kind: 'keyword', facetable: true },
  ],
});

/** The objects beside a second collection, which refuses a label whose `year`
 *  is no integer – and so can fail a dataset the objects took. */
const twoCollectionSchema = searchSchema(
  {
    name: 'Object',
    class: OBJECT,
    fields: [{ name: 'title', kind: 'keyword', output: true }],
  },
  {
    name: 'Label',
    class: LABEL,
    fields: [
      { name: 'title', kind: 'keyword', output: true },
      { name: 'year', kind: 'integer', facetable: true },
    ],
  },
);

const datasetA = new Dataset({
  iri: new URL('http://example.org/dataset/a'),
  distributions: [],
});
const datasetB = new Dataset({
  iri: new URL('http://example.org/dataset/b'),
  distributions: [],
});

const endpoint = Distribution.sparql(new URL('http://example.org/sparql'));

/**
 * What a run of the indexer sees: each dataset’s documents, and the date its
 * data dump was last modified – the source fingerprint a skip is decided on.
 */
interface Sources {
  readonly documents: Map<Dataset, { id: string; title: string }[]>;
  readonly modified: Map<Dataset, string>;
  /** Each dataset’s labels, for a schema that indexes them. */
  readonly labels: Map<Dataset, { id: string; title: string; year: unknown }[]>;
  /** Fail the run – not the dataset – while this dataset is processed. */
  failRunAt?: Dataset;
  /** Fail this dataset’s stage, and with it the dataset – not the run. */
  failStageAt?: Dataset;
}

function makeSources(): Sources {
  return {
    documents: new Map([
      [
        datasetA,
        [
          { id: 'a1', title: 'A one' },
          { id: 'a2', title: 'A two' },
        ],
      ],
      [datasetB, [{ id: 'b1', title: 'B one' }]],
    ]),
    modified: new Map([
      [datasetA, 'Sat, 01 Jun 2024 00:00:00 GMT'],
      [datasetB, 'Sat, 01 Jun 2024 00:00:00 GMT'],
    ]),
    labels: new Map(),
  };
}

/**
 * A Blue/green indexer over the sources, skipping unchanged datasets, wired as
 * `@lde/search-indexer` wires one: the collection definitions are part of the
 * pipeline version. Returns the pipeline and the datasets its stage processed.
 */
function makeIndexer(
  client: Client,
  sources: Sources,
  provenanceFile: string,
  indexedSchema: SearchSchema = schema,
) {
  const searchType = indexedSchema.get(OBJECT) as RootType;
  const labelType = indexedSchema.get(LABEL) as RootType | undefined;
  const processed: Dataset[] = [];
  const stage = new Stage<TypedSearchDocument>({
    name: 'project',
    readers: [],
  });
  vi.spyOn(stage, 'run').mockImplementation(
    async (dataset, _source, writer) => {
      processed.push(dataset);
      if (dataset === sources.failStageAt) {
        throw new Error('The stage failed');
      }
      await writer.write(
        dataset,
        (async function* () {
          for (const document of sources.documents.get(dataset) ?? []) {
            yield { searchType, document };
          }
          if (labelType !== undefined) {
            for (const document of sources.labels.get(dataset) ?? []) {
              yield { searchType: labelType, document };
            }
          }
        })(),
      );
    },
  );
  const resolver: DistributionResolver = {
    probe: async (dataset) => {
      const dump = new Distribution(
        new URL(`${dataset.iri.toString()}/data.nt`),
        'application/n-triples',
      );
      const probeResult = new DataDumpProbeResult(
        dump.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Last-Modified': sources.modified.get(dataset) as string,
          },
        }),
        0,
      );
      return new ProbedDistributions(dataset, [probeResult], {
        distribution: dump,
        probeResult,
      });
    },
    resolve: async () => new ResolvedDistribution(endpoint, []),
    cleanup: async () => {
      if (processed.at(-1) === sources.failRunAt) {
        throw new Error('The run failed');
      }
    },
  };
  const pipeline = new Pipeline<TypedSearchDocument>({
    datasetSelector: new ManualDatasetSelection([...sources.documents.keys()]),
    distributionResolver: resolver,
    stages: [stage],
    writers: searchIndexWriter({
      schema: indexedSchema,
      writerFor: (type) => new BlueGreenRebuild(client, type),
    }),
    provenanceStore: new FileProvenanceStore({ path: provenanceFile }),
    pipelineVersion: `v1+${collectionDefinitionHash(searchType)}`,
  });
  return { pipeline, processed };
}

async function liveTitles(
  client: Client,
  collection = COLLECTION,
): Promise<Record<string, string>> {
  const response = await client
    .collections(collection)
    .documents()
    .search({ q: '*', query_by: 'title', per_page: 250 });
  return Object.fromEntries(
    (response.hits ?? [])
      .map((hit) => hit.document as { id: string; title: string })
      .map(({ id, title }) => [id, title] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

async function reset(client: Client): Promise<void> {
  const { aliases } = await client.aliases().retrieve();
  for (const alias of aliases) {
    await client.aliases(alias.name).delete();
  }
  for (const collection of await client.collections().retrieve()) {
    await client.collections(collection.name).delete();
  }
}

describe('a Blue/green indexer that skips unchanged datasets', () => {
  const container = new TypesenseContainer();
  let client: Client;
  let directory: string;
  let provenanceFile: string;

  beforeAll(async () => {
    client = await container.start();
    directory = await mkdtemp(join(tmpdir(), 'blue-green-skip-'));
  }, 120_000);

  afterAll(async () => {
    await container.stop();
    await rm(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await reset(client);
    provenanceFile = join(directory, `${crypto.randomUUID()}.json`);
  });

  it('keeps the skipped datasets’ documents across the swap', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();
    const first = (await client.aliases(COLLECTION).retrieve()).collection_name;

    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
    );
    await pipeline.run();

    expect(processed).toEqual([]);
    expect(
      (await client.aliases(COLLECTION).retrieve()).collection_name,
    ).not.toBe(first);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });
  });

  it('reprocesses only the dataset that changed', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();

    sources.modified.set(datasetA, 'Sun, 02 Jun 2024 00:00:00 GMT');
    sources.documents.set(datasetA, [{ id: 'a1', title: 'A one, revised' }]);
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one, revised',
      b1: 'B one',
    });
  });

  it('reprocesses a dataset whose run never went live', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();

    // Both datasets changed. The first is processed, and then the run fails.
    sources.modified.set(datasetA, 'Sun, 02 Jun 2024 00:00:00 GMT');
    sources.modified.set(datasetB, 'Sun, 02 Jun 2024 00:00:00 GMT');
    sources.documents.set(datasetA, [{ id: 'a1', title: 'A one, revised' }]);
    sources.failRunAt = datasetB;
    await expect(
      makeIndexer(client, sources, provenanceFile).pipeline.run(),
    ).rejects.toThrow('The run failed');
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });

    // The next run must not take the first dataset for processed: what the
    // failed run wrote for it was dropped with the run’s collection.
    sources.failRunAt = undefined;
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA, datasetB]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one, revised',
      b1: 'B one',
    });
  });

  it('rebuilds every dataset when the index is gone and its records are not', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();

    // The search engine lost its data; the provenance file is on another
    // volume and still says both datasets are unchanged.
    await reset(client);
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA, datasetB]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });
  });

  it('rebuilds every dataset when the collection definition changed', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();

    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
      redefinedSchema,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA, datasetB]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });
    const { fields } = await client.collections(COLLECTION).retrieve();
    expect(fields?.map((field) => field.name)).toContain('creator');
  });

  it('rebuilds every dataset after a run with a changed definition never went live', async () => {
    const sources = makeSources();
    await makeIndexer(client, sources, provenanceFile).pipeline.run();

    // The first dataset is processed under the new definition, then the run
    // fails: the live collection still has the old one.
    sources.failRunAt = datasetB;
    await expect(
      makeIndexer(
        client,
        sources,
        provenanceFile,
        redefinedSchema,
      ).pipeline.run(),
    ).rejects.toThrow('The run failed');

    // The retry starts from an empty collection again, so it must not skip
    // the dataset the failed run got to.
    sources.failRunAt = undefined;
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
      redefinedSchema,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA, datasetB]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });
  });

  it('retries a dataset that failed while the index was built from zero', async () => {
    const sources = makeSources();
    sources.failStageAt = datasetB;
    await makeIndexer(client, sources, provenanceFile).pipeline.run();
    // Rolled back out of the fresh collection: the index went live without it.
    expect(await liveTitles(client)).toEqual({ a1: 'A one', a2: 'A two' });

    // Its source is unchanged, and the next run starts from a copy that lacks
    // it – so it must not be skipped as unchanged.
    sources.failStageAt = undefined;
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetB]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one',
      a2: 'A two',
      b1: 'B one',
    });
  });

  it('keeps a dataset’s earlier documents in every collection when one collection fails it', async () => {
    const sources = makeSources();
    sources.labels.set(datasetA, [
      { id: 'l1', title: 'Label one', year: 2024 },
    ]);
    await makeIndexer(
      client,
      sources,
      provenanceFile,
      twoCollectionSchema,
    ).pipeline.run();

    // The dataset changed. Its objects are fine, so their collection flushes
    // it as successful; the labels collection refuses its only label, which
    // fails the dataset there – and so as a whole.
    sources.modified.set(datasetA, 'Sun, 02 Jun 2024 00:00:00 GMT');
    sources.documents.set(datasetA, [{ id: 'a1', title: 'A one, revised' }]);
    sources.labels.set(datasetA, [
      { id: 'l2', title: 'Label two', year: 'not a year' },
    ]);
    await makeIndexer(
      client,
      sources,
      provenanceFile,
      twoCollectionSchema,
    ).pipeline.run();

    // Unswept in both: `a2` is still there, beside what the run rewrote.
    expect(await liveTitles(client)).toEqual({
      a1: 'A one, revised',
      a2: 'A two',
      b1: 'B one',
    });
    expect(await liveTitles(client, 'labels')).toEqual({ l1: 'Label one' });

    // The next run retries the dataset, its source unchanged, and reconciles.
    sources.labels.set(datasetA, [
      { id: 'l2', title: 'Label two', year: 2025 },
    ]);
    const { pipeline, processed } = makeIndexer(
      client,
      sources,
      provenanceFile,
      twoCollectionSchema,
    );
    await pipeline.run();

    expect(processed).toEqual([datasetA]);
    expect(await liveTitles(client)).toEqual({
      a1: 'A one, revised',
      b1: 'B one',
    });
    expect(await liveTitles(client, 'labels')).toEqual({ l2: 'Label two' });
  });
});
