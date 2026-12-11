import { describe, expect, it, vi } from 'vitest';
import type { Client } from 'typesense';
import type { SearchType } from '@lde/search';
import { Readable } from 'node:stream';
import { BlueGreenRebuild } from '../src/blue-green-rebuild.js';
import { copyDocuments } from '../src/documents.js';
import { InPlaceRebuild } from '../src/in-place-rebuild.js';
import { makeRunContext, typesenseError } from './helpers.js';

// Error-path specs that would need fault injection against a real server:
// the writers must release the cross-pod lock when opening the run fails
// midway, and must not sweep blind when the source facet hits its cap.

const searchType: SearchType = {
  name: 'Object',
  class: 'https://example.org/Object',
  fields: [{ name: 'title', kind: 'keyword' }],
};

/**
 * A fake of the client surface the writers use. The lock always acquires;
 * spies record lock releases and document deletions.
 */
function fakeClient(behaviour: {
  /** Creating a data collection (the blue collection / in-place collection). */
  createDataCollection?: () => Promise<unknown>;
  /** Retrieving a data collection (in-place existence probe). */
  retrieveDataCollection?: () => Promise<unknown>;
  /** The `source` facet counts a search returns. */
  facetCounts?: { value: string; count: number }[];
  /** The collection the index alias points at; none when omitted. */
  aliasTarget?: string;
}) {
  const releasedLocks = vi.fn().mockResolvedValue({});
  const deletedFilters = vi.fn().mockResolvedValue({});
  let lockDocument: unknown;
  const client = {
    aliases: () => ({
      retrieve: () =>
        behaviour.aliasTarget === undefined
          ? Promise.reject(typesenseError(404))
          : Promise.resolve({ collection_name: behaviour.aliasTarget }),
      upsert: () => Promise.resolve({}),
    }),
    collections: (name?: string) => {
      if (name === undefined) {
        return {
          create: (schema: { name: string }) =>
            schema.name === 'rebuild_locks'
              ? Promise.resolve({})
              : (
                  behaviour.createDataCollection ?? (() => Promise.resolve({}))
                )(),
        };
      }
      if (name === 'rebuild_locks') {
        return {
          retrieve: () => Promise.resolve({}),
          documents: (id?: string) =>
            id === undefined
              ? {
                  create: (document: unknown) => {
                    lockDocument = document;
                    return Promise.resolve({});
                  },
                }
              : {
                  retrieve: () => Promise.resolve(lockDocument),
                  delete: releasedLocks,
                },
        };
      }
      return {
        retrieve:
          behaviour.retrieveDataCollection ?? (() => Promise.resolve({})),
        delete: () => Promise.resolve({}),
        documents: (id?: string) =>
          id === undefined
            ? {
                import: () => Promise.resolve([]),
                search: () =>
                  Promise.resolve({
                    facet_counts: [{ counts: behaviour.facetCounts ?? [] }],
                  }),
                delete: deletedFilters,
              }
            : { delete: releasedLocks },
      };
    },
  } as unknown as Client;
  return { client, releasedLocks, deletedFilters };
}

describe('BlueGreenRebuild error paths', () => {
  it('releases the lock when creating the fresh collection fails', async () => {
    const { client, releasedLocks } = fakeClient({
      createDataCollection: () => Promise.reject(typesenseError(500)),
    });
    const writer = new BlueGreenRebuild(client, searchType, {
      collectionNameFor: () => 'datasets',
    });

    await expect(writer.openRun(makeRunContext())).rejects.toThrow('HTTP 500');
    expect(releasedLocks).toHaveBeenCalledOnce();
  });

  it('surfaces the setup failure, not a failed release', async () => {
    const { client, releasedLocks } = fakeClient({
      createDataCollection: () => Promise.reject(typesenseError(500)),
    });
    releasedLocks.mockRejectedValue(typesenseError(503));
    const writer = new BlueGreenRebuild(client, searchType, {
      collectionNameFor: () => 'datasets',
    });

    await expect(writer.openRun(makeRunContext())).rejects.toThrow('HTTP 500');
  });

  it('aborts without throwing when releasing the lock fails', async () => {
    const { client, releasedLocks } = fakeClient({});
    releasedLocks.mockRejectedValue(typesenseError(503));
    const writer = new BlueGreenRebuild(client, searchType, {
      collectionNameFor: () => 'datasets',
    });

    const run = await writer.openRun(makeRunContext());
    // The caller aborts over an error of its own, which must stay the one it sees.
    await expect(run.abort(new Error('extraction failed'))).resolves.toBe(
      undefined,
    );
    expect(releasedLocks).toHaveBeenCalledOnce();
  });

  it('stays committed when releasing the lock fails after the alias swap', async () => {
    const { client, releasedLocks } = fakeClient({});
    // The alias has already swapped (the new collection is live); only the
    // post-swap lock release then fails.
    releasedLocks.mockRejectedValue(typesenseError(500));
    const writer = new BlueGreenRebuild(client, searchType, {
      collectionNameFor: () => 'datasets',
    });

    const run = await writer.openRun(makeRunContext());
    // commit must not reject: a caller that aborts on a rejected commit (the
    // pipeline does) would otherwise drop the collection the alias now points
    // at. The lock is left to its TTL reclaim instead.
    await expect(run.commit()).resolves.toBeUndefined();
    expect(releasedLocks).toHaveBeenCalledOnce();
  });

  it('creates no collection when the live one cannot be read for a copy', async () => {
    const createDataCollection = vi.fn().mockResolvedValue({});
    const { client, releasedLocks } = fakeClient({
      aliasTarget: 'datasets_1',
      retrieveDataCollection: () => Promise.reject(typesenseError(500)),
      createDataCollection,
    });
    const writer = new BlueGreenRebuild(client, searchType, {
      collectionNameFor: () => 'datasets',
    });

    await expect(
      writer.openRun({
        ...makeRunContext(),
        provenance: { get: async () => null, set: async () => undefined },
      }),
    ).rejects.toThrow('HTTP 500');
    // Nothing was created, so nothing is left behind.
    expect(createDataCollection).not.toHaveBeenCalled();
    expect(releasedLocks).toHaveBeenCalledOnce();
  });
});

describe('InPlaceRebuild error paths', () => {
  it('releases the lock when probing the collection fails', async () => {
    const { client, releasedLocks } = fakeClient({
      retrieveDataCollection: () => Promise.reject(typesenseError(500)),
    });
    const writer = new InPlaceRebuild(client, searchType, {
      collectionNameFor: () => 'objects',
    });

    await expect(writer.openRun(makeRunContext())).rejects.toThrow('HTTP 500');
    expect(releasedLocks).toHaveBeenCalledOnce();
  });

  it('aborts without throwing when releasing the lock fails', async () => {
    const { client, releasedLocks } = fakeClient({});
    releasedLocks.mockRejectedValue(typesenseError(503));
    const writer = new InPlaceRebuild(client, searchType, {
      collectionNameFor: () => 'objects',
    });

    const run = await writer.openRun(makeRunContext());
    await expect(run.abort(new Error('extraction failed'))).resolves.toBe(
      undefined,
    );
    expect(releasedLocks).toHaveBeenCalledOnce();
  });

  // The writer requests `maxSweepableSources + 1` buckets, so the facet
  // returning that many proves more sources exist than it can enumerate and
  // the sweep would miss departed ones. Configured small here so the boundary
  // is exact: a full-but-not-over result must proceed, one-over must throw.
  const sources = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      value: `http://example.org/dataset/${index}`,
      count: 1,
    }));

  it('sweeps when the source count is exactly the cap (not truncated)', async () => {
    const { client, deletedFilters } = fakeClient({ facetCounts: sources(2) });
    const writer = new InPlaceRebuild(client, searchType, {
      collectionNameFor: () => 'objects',
      maxSweepableSources: 2,
    });

    const run = await writer.openRun(makeRunContext());
    // Selection is empty, so both indexed sources departed and are swept.
    await expect(run.commit()).resolves.toBeUndefined();
    expect(deletedFilters).toHaveBeenCalled();
  });

  it('refuses a membership sweep when the facet is truncated (one over the cap)', async () => {
    const { client, deletedFilters } = fakeClient({ facetCounts: sources(3) });
    const writer = new InPlaceRebuild(client, searchType, {
      collectionNameFor: () => 'objects',
      maxSweepableSources: 2,
    });

    const run = await writer.openRun(makeRunContext());
    await expect(run.commit()).rejects.toThrow(/beyond 2 distinct datasets/);
    expect(deletedFilters).not.toHaveBeenCalled();
  });
});

describe('copyDocuments error paths', () => {
  it('refuses a copy that received fewer documents than its source holds', async () => {
    // An export cut short ends the stream like a complete one.
    const exported = Readable.from([Buffer.from('{"id":"a"}\n')], {
      objectMode: false,
    });
    const destroyed = vi.spyOn(exported, 'destroy');
    const client = {
      collections: (name: string) => ({
        retrieve: () =>
          Promise.resolve({ num_documents: name === 'live' ? 2 : 1 }),
        documents: () => ({
          exportStream: () => Promise.resolve(exported),
          import: () => Promise.resolve('{"success":true}'),
        }),
      }),
    } as unknown as Client;

    await expect(copyDocuments(client, 'live', 'fresh', 100)).rejects.toThrow(
      'Copying “live” into “fresh” failed: 1 of 2 documents arrived',
    );
    expect(destroyed).toHaveBeenCalled();
  });

  it('splits the export on newlines only, wherever its chunks are cut', async () => {
    // Typesense exports U+2028 and U+2029 unescaped; neither ends a document.
    const lines = [
      '{"id":"a","title":"caf\u00e9 line\u2028separator"}',
      '{"id":"b","title":"paragraph\u2029separator \u00e9\u00e9n"}',
      '{"id":"c","title":"last, without a closing newline"}',
    ];
    const bytes = Buffer.from(lines.join('\n'));
    // Three bytes at a time: cut mid-line and inside multi-byte characters.
    const chunks = Array.from(
      { length: Math.ceil(bytes.length / 3) },
      (_, index) => bytes.subarray(index * 3, index * 3 + 3),
    );
    const imported: string[] = [];
    const client = {
      collections: () => ({
        retrieve: () => Promise.resolve({ num_documents: lines.length }),
        documents: () => ({
          exportStream: () =>
            Promise.resolve(Readable.from(chunks, { objectMode: false })),
          import: (batch: string) => {
            imported.push(batch);
            return Promise.resolve(
              batch
                .split('\n')
                .map(() => '{"success":true}')
                .join('\n'),
            );
          },
        }),
      }),
    } as unknown as Client;

    await copyDocuments(client, 'live', 'fresh', 2);

    expect(imported).toEqual([lines.slice(0, 2).join('\n'), lines[2]]);
  });
});
