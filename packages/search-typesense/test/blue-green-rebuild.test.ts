import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Client } from 'typesense';
import type { RunContext, RunWriter } from '@lde/pipeline';
import {
  defineSearchType,
  searchSchema,
  type RootType,
  type SearchType,
} from '@lde/search';
import { Dataset } from '@lde/dataset';
import { BlueGreenRebuild } from '../src/blue-green-rebuild.js';
import { RebuildAlreadyRunning } from '@lde/search';
import { TypesenseContainer } from './typesense-container.js';
import {
  LOCK_COLLECTION,
  makeRunContext,
  seedLock,
  stream,
} from './helpers.js';

const NAME = 'datasets';

const datasetType: SearchType = {
  name: 'Dataset',
  class: 'https://example.org/Dataset',
  fields: [
    { name: 'title', kind: 'keyword', output: true },
    { name: 'year', kind: 'integer', facetable: true },
  ],
};

const dataset = new Dataset({
  iri: new URL('http://example.org/dataset/1'),
  distributions: [],
});

async function liveIds(client: Client): Promise<string[]> {
  const response = await client
    .collections(NAME)
    .documents()
    .search({ q: '*', query_by: 'title', per_page: 250 });
  return (response.hits ?? [])
    .map((hit) => (hit.document as { id: string }).id)
    .sort();
}

async function aliasTarget(client: Client): Promise<string | undefined> {
  try {
    return (await client.aliases(NAME).retrieve()).collection_name;
  } catch {
    return undefined;
  }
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

describe('BlueGreenRebuild', () => {
  const container = new TypesenseContainer();
  let client: Client;

  beforeAll(async () => {
    client = await container.start();
  }, 120_000);

  afterAll(async () => {
    await container.stop();
  });

  beforeEach(async () => {
    await reset(client);
  });

  it('publishes a versioned collection and points the index alias at it on commit', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const run = await writer.openRun(makeRunContext());
    await run.write(
      dataset,
      stream([{ id: 'a', title: 'Verhaal van Utrecht', year: 2024 }]),
    );
    await run.commit();

    const live = await aliasTarget(client);
    expect(live).toMatch(/^datasets_\d+$/);
    // The alias resolves for queries just like a collection name.
    const stored = await client.collections(NAME).documents('a').retrieve();
    expect((stored as Record<string, unknown>).title).toBe(
      'Verhaal van Utrecht',
    );
  });

  it('keeps the live collection unswapped until commit', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const run = await writer.openRun(makeRunContext());
    await run.write(dataset, stream([{ id: 'a', title: 'A', year: 2024 }]));

    expect(await aliasTarget(client)).toBeUndefined();

    await run.commit();
    expect(await aliasTarget(client)).toBeDefined();
  });

  it('swaps the alias to the new collection and drops the previous one', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const first = await writer.openRun(makeRunContext());
    await first.write(dataset, stream([{ id: 'a', title: 'Old', year: 2023 }]));
    await first.commit();
    const previous = await aliasTarget(client);

    const second = await writer.openRun(makeRunContext());
    await second.write(
      dataset,
      stream([{ id: 'a', title: 'New', year: 2024 }]),
    );
    await second.commit();

    const live = await aliasTarget(client);
    expect(live).not.toBe(previous);
    expect(await client.collections(previous ?? '').exists()).toBe(false);
    const stored = await client.collections(NAME).documents('a').retrieve();
    expect((stored as Record<string, unknown>).title).toBe('New');
  });

  it('batches documents within and across write calls', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
      batchSize: 2,
    });

    const run = await writer.openRun(makeRunContext());
    for (let index = 0; index < 5; index++) {
      await run.write(
        dataset,
        stream([{ id: `d${index}`, title: `Title ${index}`, year: 2024 }]),
      );
    }
    await run.commit();

    expect((await client.collections(NAME).retrieve()).num_documents).toBe(5);
  });

  it('refuses to open a run while another rebuild holds the index lock', async () => {
    await seedLock(client, NAME, Date.now());
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    await expect(writer.openRun(makeRunContext())).rejects.toThrow(
      RebuildAlreadyRunning,
    );
    expect(await aliasTarget(client)).toBeUndefined();
  });

  it('reclaims a stale lock and rebuilds', async () => {
    await seedLock(client, NAME, Date.now() - 10_000);
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
      lockTtlMs: 1_000,
    });

    const run = await writer.openRun(makeRunContext());
    await run.write(dataset, stream([{ id: 'a', title: 'A', year: 2024 }]));
    await run.commit();

    expect(await aliasTarget(client)).toBeDefined();
  });

  it('keeps its lock while a run outlives the lock TTL', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
      lockTtlMs: 300,
    });

    const run = await writer.openRun(makeRunContext());
    await new Promise((resolve) => setTimeout(resolve, 600));

    await expect(writer.openRun(makeRunContext())).rejects.toThrow(
      RebuildAlreadyRunning,
    );
    await run.write(dataset, stream([{ id: 'a', title: 'A', year: 2024 }]));
    await run.commit();
    expect(await aliasTarget(client)).toBeDefined();
  });

  it('does not go live once another run took its lock over', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });
    const run = await writer.openRun(makeRunContext());
    await run.write(dataset, stream([{ id: 'a', title: 'A', year: 2024 }]));
    // Another run reclaims the lock, as it would after a missed heartbeat.
    await client
      .collections(LOCK_COLLECTION)
      .documents()
      .upsert({ id: NAME, owner: 'another run', acquired_at: Date.now() });

    await expect(run.commit()).rejects.toThrow(/Another run took over/);
    expect(await aliasTarget(client)).toBeUndefined();

    // Aborting leaves the other run’s lock alone.
    await run.abort(new Error('lost the lock'));
    await expect(writer.openRun(makeRunContext())).rejects.toThrow(
      RebuildAlreadyRunning,
    );
  });

  it('abort drops the half-built collection and leaves the live alias intact', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const first = await writer.openRun(makeRunContext());
    await first.write(
      dataset,
      stream([{ id: 'a', title: 'Live', year: 2024 }]),
    );
    await first.commit();
    const live = await aliasTarget(client);
    const collectionCount = (await client.collections().retrieve()).length;

    const second = await writer.openRun(makeRunContext());
    await second.write(dataset, stream([{ id: 'b', title: 'B', year: 2025 }]));
    await second.abort(new Error('run failed elsewhere'));

    // Nothing swapped, no orphaned half-built collection left behind.
    expect(await aliasTarget(client)).toBe(live);
    expect((await client.collections().retrieve()).length).toBe(
      collectionCount,
    );

    // The lock was released: a subsequent run proceeds.
    const third = await writer.openRun(makeRunContext());
    await third.write(dataset, stream([{ id: 'c', title: 'C', year: 2026 }]));
    await third.commit();
    expect(await aliasTarget(client)).not.toBe(live);
  });

  it('abandon keeps the half-built collection but still releases the lock', async () => {
    // The half-way house between commit and abort, for the one case where
    // undoing is the more destructive choice: a peer that already went live
    // references this fresh collection by its concrete name, so dropping it
    // would break that peer’s joins. The lock must still go, or the next run
    // cannot rebuild the index at all (ADR 19).
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const first = await writer.openRun(makeRunContext());
    await first.write(
      dataset,
      stream([{ id: 'a', title: 'Live', year: 2024 }]),
    );
    await first.commit();
    const live = await aliasTarget(client);
    const collectionCount = (await client.collections().retrieve()).length;

    const second = await writer.openRun(makeRunContext());
    await second.write(dataset, stream([{ id: 'b', title: 'B', year: 2025 }]));
    await second.abandon?.(new Error('a peer went live already'));

    // The alias never moved, and – unlike abort – the fresh collection stays.
    expect(await aliasTarget(client)).toBe(live);
    expect((await client.collections().retrieve()).length).toBe(
      collectionCount + 1,
    );

    // And the lock was released, so the next run proceeds rather than
    // throwing RebuildAlreadyRunning for the whole TTL.
    const third = await writer.openRun(makeRunContext());
    await third.write(dataset, stream([{ id: 'c', title: 'C', year: 2026 }]));
    await third.commit();
    expect(await aliasTarget(client)).not.toBe(live);
  });

  it('leaves out a document Typesense refuses, reports it, and ships the rest', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });
    const rejections: unknown[] = [];
    const run = await writer.openRun({
      ...makeRunContext(),
      itemsRejected: (_dataset, rejection) => rejections.push(rejection),
    });

    // `year` must be an int; a string is a hard validation failure.
    await run.write(
      dataset,
      stream([
        { id: 'good', title: 'One', year: 2024 },
        { id: 'bad', title: 't', year: 'nope' },
      ]),
    );
    await run.flush?.(dataset, 'success');
    await run.commit();

    expect(await liveIds(client)).toEqual(['good']);
    expect(rejections).toEqual([
      {
        target: 'Dataset',
        written: 2,
        rejected: 1,
        reasons: [
          {
            reason: expect.stringContaining('year'),
            count: 1,
            examples: ['bad'],
          },
        ],
      },
    ]);
  });

  it('fails and rolls back a dataset that left out more than its share', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
      maxRejectedShare: 0,
    });

    const run = await writer.openRun(makeRunContext());
    await run.write(
      dataset,
      stream([
        { id: 'good', title: 'One', year: 2024 },
        { id: 'bad', title: 't', year: 'nope' },
      ]),
    );
    await expect(run.flush?.(dataset, 'success')).rejects.toThrow(
      /left out 1 of 2 documents/,
    );
    await run.commit();

    // The accepted document went with the rest of its dataset.
    expect(await liveIds(client)).toEqual([]);
  });

  it('publishes an empty collection for an empty run', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const run = await writer.openRun(makeRunContext());
    await run.commit();

    expect((await client.collections(NAME).retrieve()).num_documents).toBe(0);
  });

  it('rolls a failed dataset out of the collection so the swap never ships it', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });
    const datasetB = new Dataset({
      iri: new URL('http://example.org/dataset/2'),
      distributions: [],
    });

    const run = await writer.openRun(makeRunContext());
    await run.write(
      dataset,
      stream([
        { id: 'a1', title: 'A one', year: 2024 },
        { id: 'a2', title: 'A two', year: 2024 },
      ]),
    );
    await run.flush?.(dataset, 'failed');
    await run.write(
      datasetB,
      stream([{ id: 'b1', title: 'B one', year: 2024 }]),
    );
    await run.flush?.(datasetB, 'success');
    await run.commit();

    // The failed dataset contributes nothing to the swapped collection.
    expect(await liveIds(client)).toEqual(['b1']);
  });

  it('reset discards a dataset’s documents before a re-run', async () => {
    const writer = new BlueGreenRebuild(client, datasetType, {
      collectionNameFor: () => NAME,
    });

    const run = await writer.openRun(makeRunContext());
    // First pass (e.g. endpoint-sourced) writes a3 that the re-run will drop.
    await run.write(
      dataset,
      stream([
        { id: 'a1', title: 'One', year: 2024 },
        { id: 'a2', title: 'Two', year: 2024 },
        { id: 'a3', title: 'Gone', year: 2024 },
      ]),
    );
    await run.reset?.(dataset);
    // Second pass (e.g. dump-sourced) rebuilds the dataset without a3.
    await run.write(
      dataset,
      stream([
        { id: 'a1', title: 'One', year: 2024 },
        { id: 'a2', title: 'Two', year: 2024 },
      ]),
    );
    await run.flush?.(dataset, 'success');
    await run.commit();

    expect(await liveIds(client)).toEqual(['a1', 'a2']);
  });

  it('rejects a SearchType that declares the reserved source field', () => {
    expect(
      () =>
        new BlueGreenRebuild(
          client,
          {
            name: 'Dataset',
            class: 'https://example.org/Dataset',
            fields: [{ name: 'source', kind: 'keyword' }],
          },
          { collectionNameFor: () => NAME },
        ),
    ).toThrow(/source/);
  });

  it('stamps and rolls back on a declared dataset field, without a private source', async () => {
    const withDataset = {
      name: 'Dataset',
      class: 'https://example.org/Dataset',
      fields: [
        { name: 'title', kind: 'keyword', output: true },
        // Not facetable: Blue/green rolls back by a known IRI rather than
        // enumerating the indexed datasets, so it needs no facet.
        {
          name: 'dataset',
          kind: 'reference',
          from: 'dataset',
          output: true,
          ref: { strategy: 'idOnly', typeName: 'Dataset' },
        },
      ],
    } satisfies SearchType;
    const writer = new BlueGreenRebuild<{ id: string; title: string }>(
      client,
      withDataset,
      { collectionNameFor: () => NAME },
    );

    const failing = new Dataset({
      iri: new URL('http://example.org/dataset/2'),
      distributions: [],
    });
    const run = await writer.openRun(makeRunContext([dataset.iri.toString()]));
    await run.write(dataset, stream([{ id: 'a1', title: 'One' }]));
    await run.flush?.(dataset, 'success');
    await run.write(failing, stream([{ id: 'b1', title: 'Bee' }]));
    // A failed dataset is rolled back by its dataset IRI.
    await run.flush?.(failing, 'failed');
    await run.commit();

    const stored = (await client
      .collections(NAME)
      .documents('a1')
      .retrieve()) as Record<string, unknown>;
    expect(stored.dataset).toBe(dataset.iri.toString());
    expect(stored).not.toHaveProperty('source');
    await expect(
      client.collections(NAME).documents('b1').retrieve(),
    ).rejects.toThrow();
  });

  describe('skipping unchanged datasets', () => {
    const datasetB = new Dataset({
      iri: new URL('http://example.org/dataset/2'),
      distributions: [],
    });

    /** The context of a run whose pipeline skips unchanged datasets. */
    function skippingRunContext(selected: readonly Dataset[]): RunContext {
      return {
        ...makeRunContext(
          selected.map((selection) => selection.iri.toString()),
        ),
        provenance: { get: async () => null, set: async () => undefined },
      };
    }

    function makeWriter(searchType: SearchType = datasetType) {
      return new BlueGreenRebuild(client, searchType, {
        collectionNameFor: () => NAME,
      });
    }

    /** Take a first run live: `a1` and `a2` of one dataset, `b1` of another. */
    async function seed(writer = makeWriter()): Promise<string | undefined> {
      const run = await writer.openRun(skippingRunContext([dataset, datasetB]));
      await run.write(
        dataset,
        stream([
          { id: 'a1', title: 'A one', year: 2024 },
          { id: 'a2', title: 'A two', year: 2024 },
        ]),
      );
      await run.flush?.(dataset, 'success');
      await run.write(
        datasetB,
        stream([{ id: 'b1', title: 'B one', year: 2024 }]),
      );
      await run.flush?.(datasetB, 'success');
      await run.commit();
      return aliasTarget(client);
    }

    it('builds from zero on a first run, with no live collection to copy', async () => {
      await seed();

      expect(await liveIds(client)).toEqual(['a1', 'a2', 'b1']);
    });

    it('keeps a skipped dataset’s documents across the swap', async () => {
      const previous = await seed();

      // Neither dataset is written: the pipeline skipped both as unchanged.
      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.commit();

      expect(await aliasTarget(client)).not.toBe(previous);
      expect(await client.collections(previous ?? '').exists()).toBe(false);
      expect(await liveIds(client)).toEqual(['a1', 'a2', 'b1']);
    });

    it('replaces a reprocessed dataset’s documents and keeps the skipped one’s', async () => {
      await seed();

      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([
          { id: 'a1', title: 'A one, revised', year: 2025 },
          { id: 'a3', title: 'A three', year: 2025 },
        ]),
      );
      await run.flush?.(dataset, 'success');
      await run.commit();

      // `a2` was not rewritten, so the dataset’s sweep took it.
      expect(await liveIds(client)).toEqual(['a1', 'a3', 'b1']);
      const stored = await client.collections(NAME).documents('a1').retrieve();
      expect((stored as Record<string, unknown>).title).toBe('A one, revised');
    });

    it('keeps a failed dataset’s previous documents', async () => {
      await seed();

      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([{ id: 'a3', title: 'A three', year: 2025 }]),
      );
      await run.flush?.(dataset, 'failed');
      await run.commit();

      // Unswept: what the dataset had stays, beside what the run got to write.
      expect(await liveIds(client)).toEqual(['a1', 'a2', 'a3', 'b1']);
    });

    it('rebuilds a dataset reset before its dump re-run on top of its previous documents', async () => {
      await seed();

      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([{ id: 'a3', title: 'From the endpoint', year: 2025 }]),
      );
      await run.reset?.(dataset);
      await run.write(
        dataset,
        stream([{ id: 'a1', title: 'From the dump', year: 2025 }]),
      );
      await run.flush?.(dataset, 'success');
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1', 'b1']);
    });

    it('drops a dataset that left the selection', async () => {
      await seed();

      const run = await makeWriter().openRun(skippingRunContext([dataset]));
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1', 'a2']);
    });

    it('rebuilds from zero when the collection definition changed', async () => {
      await seed();
      const redefined: SearchType = {
        ...datasetType,
        fields: [
          ...datasetType.fields,
          { name: 'creator', kind: 'keyword', facetable: true },
        ],
      };

      // Only one dataset is written. Nothing is copied, so the other is gone:
      // a changed definition has to come with every dataset reprocessed.
      const run = await makeWriter(redefined).openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([{ id: 'a1', title: 'A one', year: 2024, creator: 'Ann' }]),
      );
      await run.flush?.(dataset, 'success');
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1']);
      const { fields } = await client.collections(NAME).retrieve();
      expect(fields?.map((field) => field.name)).toContain('creator');
    });

    it('rebuilds from zero on top of a collection built without a definition hash', async () => {
      // A live collection from before the hash was recorded: nothing says it
      // has the shape this run creates.
      await client.collections().create({
        name: 'datasets_1',
        fields: [{ name: 'title', type: 'string' }],
      });
      await client
        .collections('datasets_1')
        .documents()
        .create({ id: 'legacy', title: 'Legacy' });
      await client.aliases().upsert(NAME, { collection_name: 'datasets_1' });

      const run = await makeWriter().openRun(skippingRunContext([dataset]));
      await run.write(dataset, stream([{ id: 'a1', title: 'A', year: 2024 }]));
      await run.flush?.(dataset, 'success');
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1']);
    });

    it('rolls a failed dataset back when it builds from zero', async () => {
      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(dataset, stream([{ id: 'a1', title: 'A', year: 2024 }]));
      await run.flush?.(dataset, 'failed');
      await run.write(datasetB, stream([{ id: 'b1', title: 'B', year: 2024 }]));
      await run.flush?.(datasetB, 'success');
      await run.commit();

      expect(await liveIds(client)).toEqual(['b1']);
    });

    it('abort drops the copy and leaves the live collection untouched', async () => {
      const live = await seed();
      const collectionCount = (await client.collections().retrieve()).length;

      const run = await makeWriter().openRun(skippingRunContext([dataset]));
      await run.write(
        dataset,
        stream([{ id: 'a1', title: 'Never live', year: 2025 }]),
      );
      await run.flush?.(dataset, 'success');
      await run.abort(new Error('run failed elsewhere'));

      expect(await aliasTarget(client)).toBe(live);
      expect((await client.collections().retrieve()).length).toBe(
        collectionCount,
      );
      expect(await liveIds(client)).toEqual(['a1', 'a2', 'b1']);
      const stored = await client.collections(NAME).documents('a1').retrieve();
      expect((stored as Record<string, unknown>).title).toBe('A one');
    });

    it('says its abort discards the run, with or without a copy', async () => {
      const first = await makeWriter().openRun(makeRunContext());
      expect(first.discardsOnAbort).toBe(true);
      await first.commit();

      const second = await makeWriter().openRun(skippingRunContext([dataset]));
      expect(second.discardsOnAbort).toBe(true);
      await second.abort(new Error('done'));
    });

    it('says it starts empty unless it copied the live collection', async () => {
      const first = await makeWriter().openRun(skippingRunContext([dataset]));
      expect(first.startsEmpty).toBe(true);
      await first.abort(new Error('done'));

      await seed();
      const second = await makeWriter().openRun(skippingRunContext([dataset]));
      expect(second.startsEmpty).toBe(false);
      await second.abort(new Error('done'));
    });

    it('copies in batches, without restamping the run that wrote a document', async () => {
      const writer = new BlueGreenRebuild(client, datasetType, {
        collectionNameFor: () => NAME,
        batchSize: 2,
      });
      await seed(writer);
      const { last_seen: writtenBy } = (await client
        .collections(NAME)
        .documents('b1')
        .retrieve()) as { last_seen: string };

      const run = await writer.openRun(skippingRunContext([dataset, datasetB]));
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1', 'a2', 'b1']);
      const copied = (await client
        .collections(NAME)
        .documents('b1')
        .retrieve()) as Record<string, unknown>;
      expect(copied.last_seen).toBe(writtenBy);
      expect(copied.source).toBe(datasetB.iri.toString());
    });

    it('copies a collection larger than the export sends at once', async () => {
      // Enough data for the export to wait on the imports it is read between.
      const writer = new BlueGreenRebuild(client, datasetType, {
        collectionNameFor: () => NAME,
        batchSize: 100,
      });
      const padding = 'x'.repeat(4000);
      const first = await writer.openRun(skippingRunContext([dataset]));
      await first.write(
        dataset,
        stream(
          Array.from({ length: 3000 }, (_, index) => ({
            id: `a${index}`,
            title: `${padding} ${index}`,
            year: 2024,
          })),
        ),
      );
      await first.flush?.(dataset, 'success');
      await first.commit();

      const second = await writer.openRun(skippingRunContext([dataset]));
      await second.commit();

      expect((await client.collections(NAME).retrieve()).num_documents).toBe(
        3000,
      );
    });

    it('keeps another dataset’s membership of a shared document across the swap', async () => {
      // Keyed on a canonical identifier: both datasets reference `shared`.
      const keyed = {
        name: 'Dataset',
        class: 'https://example.org/Dataset',
        key: { field: 'title' },
        fields: [{ name: 'title', kind: 'keyword', output: true }],
      } as RootType;
      const writer = makeWriter(keyed);
      const first = await writer.openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await first.write(
        dataset,
        stream([
          { id: 'shared', title: 'Shared' },
          { id: 'own', title: 'Own' },
        ]),
      );
      await first.flush?.(dataset, 'success');
      await first.write(datasetB, stream([{ id: 'shared', title: 'Shared' }]));
      await first.flush?.(datasetB, 'success');
      await first.commit();

      // The first dataset comes back empty-handed; the second is skipped.
      const second = await writer.openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await second.write(dataset, stream([]));
      await second.flush?.(dataset, 'success');
      await second.commit();

      expect(await liveIds(client)).toEqual(['shared']);
    });

    it('refuses a dataset field the membership sweep cannot enumerate', async () => {
      const unfacetable = {
        name: 'Dataset',
        class: 'https://example.org/Dataset',
        fields: [
          { name: 'title', kind: 'keyword', output: true },
          {
            name: 'dataset',
            kind: 'reference',
            from: 'dataset',
            output: true,
            ref: { strategy: 'idOnly', typeName: 'Dataset' },
          },
        ],
      } satisfies SearchType;

      await expect(
        makeWriter(unfacetable).openRun(skippingRunContext([dataset])),
      ).rejects.toThrow(/not facetable/);
      // Refused before the lock was taken.
      await expect(
        client.collections(LOCK_COLLECTION).documents(NAME).retrieve(),
      ).rejects.toThrow();
    });

    it('drops the fresh collection and releases the lock when the copy fails', async () => {
      await seed();
      const live = await aliasTarget(client);
      // A document the current definition refuses: `year` must be an integer.
      await client
        .collections(live ?? '')
        .update({ fields: [{ name: 'year', drop: true }] } as never);
      await client
        .collections(live ?? '')
        .documents()
        .create({
          id: 'broken',
          title: 'Broken',
          year: 'nope',
          source: dataset.iri.toString(),
          last_seen: 'an earlier run',
        } as never);
      const collectionCount = (await client.collections().retrieve()).length;

      await expect(
        makeWriter().openRun(skippingRunContext([dataset])),
      ).rejects.toThrow(/Copying “datasets_\d+” into “datasets_\d+” failed/);

      expect(await aliasTarget(client)).toBe(live);
      expect((await client.collections().retrieve()).length).toBe(
        collectionCount,
      );
      const run = await makeWriter().openRun(makeRunContext());
      await run.abort(new Error('done'));
    });

    it('copies a document holding a line or paragraph separator', async () => {
      // Typesense exports both unescaped, and neither ends a document.
      const title = 'line\u2028separator, paragraph\u2029separator';
      const writer = makeWriter();
      const first = await writer.openRun(skippingRunContext([dataset]));
      await first.write(dataset, stream([{ id: 'a1', title, year: 2024 }]));
      await first.flush?.(dataset, 'success');
      await first.commit();

      const second = await writer.openRun(skippingRunContext([dataset]));
      await second.commit();

      const stored = await client.collections(NAME).documents('a1').retrieve();
      expect((stored as Record<string, unknown>).title).toBe(title);
    });

    it('sweeps a successful dataset at commit, not at its flush', async () => {
      await seed();

      const context = skippingRunContext([dataset, datasetB]);
      const run = await makeWriter().openRun(context);
      await run.write(
        dataset,
        stream([{ id: 'a1', title: 'A one, revised', year: 2025 }]),
      );
      await run.flush?.(dataset, 'success');

      // Still there: a collection this one goes live with may yet fail the
      // dataset, and its earlier documents are then what the swap ships.
      const copy = `${NAME}_${Date.parse(context.startedAt)}`;
      await expect(
        client.collections(copy).documents('a2').retrieve(),
      ).resolves.toMatchObject({ id: 'a2' });

      await run.commit();
      expect(await liveIds(client)).toEqual(['a1', 'b1']);
    });

    it('keeps the previous documents of a dataset flushed again as failed', async () => {
      await seed();

      // What `searchIndexWriter` does when another collection fails a dataset
      // this one had already flushed as successful.
      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([{ id: 'a3', title: 'A three', year: 2025 }]),
      );
      await run.flush?.(dataset, 'success');
      await run.flush?.(dataset, 'failed');
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1', 'a2', 'a3', 'b1']);
    });

    it('does not sweep a dataset reset after a successful flush', async () => {
      await seed();

      const run = await makeWriter().openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await run.write(
        dataset,
        stream([{ id: 'a3', title: 'A three', year: 2025 }]),
      );
      await run.flush?.(dataset, 'success');
      await run.reset?.(dataset);
      await run.commit();

      expect(await liveIds(client)).toEqual(['a1', 'a2', 'b1']);
    });

    it('copies a keyed collection with every dataset’s membership, still sweepable', async () => {
      const keyed = {
        name: 'Dataset',
        class: 'https://example.org/Dataset',
        key: { field: 'title' },
        fields: [{ name: 'title', kind: 'keyword', output: true }],
      } as RootType;
      const writer = makeWriter(keyed);
      const membership = async (id: string) =>
        (
          (await client.collections(NAME).documents(id).retrieve()) as {
            referenced_by: { dataset: string; run: number }[];
          }
        ).referenced_by;
      const first = await writer.openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await first.write(
        dataset,
        stream([
          { id: 'shared', title: 'Shared' },
          { id: 'own', title: 'Own' },
        ]),
      );
      await first.flush?.(dataset, 'success');
      await first.write(datasetB, stream([{ id: 'shared', title: 'Shared' }]));
      await first.flush?.(datasetB, 'success');
      await first.commit();
      const written = await membership('shared');
      expect(written.map((referrer) => referrer.dataset)).toEqual([
        dataset.iri.toString(),
        datasetB.iri.toString(),
      ]);

      // Both datasets skipped: the nested membership arrives as it was written.
      const second = await writer.openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await second.commit();
      expect(await membership('shared')).toEqual(written);

      // The copied membership answers a dataset’s sweep: the first dataset no
      // longer references `shared`, the skipped second one still does.
      const third = await writer.openRun(
        skippingRunContext([dataset, datasetB]),
      );
      await third.write(dataset, stream([{ id: 'own', title: 'Own' }]));
      await third.flush?.(dataset, 'success');
      await third.commit();
      expect(await liveIds(client)).toEqual(['own', 'shared']);
      expect(await membership('shared')).toEqual([written[1]]);

      // And the membership sweep: the second dataset left the selection.
      const fourth = await writer.openRun(skippingRunContext([dataset]));
      await fourth.commit();
      expect(await liveIds(client)).toEqual(['own']);
    });

    it('copies joined collections, their references naming the fresh peers', async () => {
      const label = {
        name: 'label',
        path: 'http://www.w3.org/2000/01/rdf-schema#label',
        kind: 'text',
        locales: ['nl'],
        output: true,
        searchable: { weight: 5 },
      } as const;
      const publisher = defineSearchType({
        name: 'Publisher',
        class: 'https://example.org/Publisher',
        fields: [label],
      });
      const work = defineSearchType({
        name: 'Work',
        class: 'https://example.org/Work',
        fields: [
          label,
          {
            name: 'publisher',
            path: 'https://example.org/publisher',
            kind: 'reference',
            filterable: true,
            labelSource: 'Publisher',
            joinable: true,
          },
        ],
      });
      const schema = searchSchema(publisher, work);
      const publisherWriter = new BlueGreenRebuild(client, publisher, {
        schema,
      });
      const workWriter = new BlueGreenRebuild(client, work, { schema });
      /** One run over both collections, opened referenced first and committed
       *  referrer first, as `searchIndexWriter` does. */
      const rebuild = async (
        write: (
          publishers: RunWriter<{ id: string }>,
          works: RunWriter<{ id: string }>,
        ) => Promise<void>,
      ): Promise<number> => {
        const context = skippingRunContext([dataset]);
        const publishers = await publisherWriter.openRun(context);
        const works = await workWriter.openRun(context);
        await write(publishers, works);
        await works.commit();
        await publishers.commit();
        return Date.parse(context.startedAt);
      };
      await rebuild(async (publishers, works) => {
        await publishers.write(
          dataset,
          stream([
            { id: 'pub1', label: { nl: 'Uitgever een' } },
            { id: 'pub2', label: { nl: 'Uitgever twee' } },
          ]),
        );
        await publishers.flush?.(dataset, 'success');
        await works.write(
          dataset,
          stream([
            { id: 'w1', label: { nl: 'Werk een' }, publisher: 'pub1' },
            { id: 'w2', label: { nl: 'Werk twee' }, publisher: 'pub2' },
          ]),
        );
        await works.flush?.(dataset, 'success');
      });

      // Nothing is written: both collections are copies.
      const version = await rebuild(async () => undefined);

      const collections = (await client.collections().retrieve())
        .map((collection) => collection.name)
        .filter((name) => name !== LOCK_COLLECTION)
        .sort();
      expect(collections).toEqual([
        `publishers_${version}`,
        `works_${version}`,
      ]);
      const { fields } = await client.collections('works').retrieve();
      expect(
        fields?.find((field) => field.name === 'publisher')?.reference,
      ).toBe(`publishers_${version}.id`);
      // The copied references resolve, from either side of the join.
      const joined = async (collection: string, filter: string) =>
        (
          (
            await client
              .collections(collection)
              .documents()
              .search({ q: '*', filter_by: filter })
          ).hits ?? []
        ).map((hit) => (hit.document as { id: string }).id);
      expect(await joined('works', '$publishers(id:=pub1)')).toEqual(['w1']);
      expect(await joined('publishers', '$works(id:=w2)')).toEqual(['pub2']);
    });
  });
});
