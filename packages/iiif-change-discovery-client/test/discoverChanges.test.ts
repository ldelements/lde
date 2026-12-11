import { describe, expect, it, vi } from 'vitest';
import { type Change, discoverChanges } from '../src/index.js';

const STREAM = 'https://example.org/activity/all-changes';

type Activity = Record<string, unknown>;

/**
 * Build a fake `fetch` serving a stream whose pages hold the given activities,
 * oldest page first, linked by `prev` as the spec lays them out.
 */
function streamOf(
  pages: Activity[][],
  overrides: Record<string, unknown> = {},
): typeof globalThis.fetch {
  const pageUrl = (index: number) => `${STREAM}/page-${index}`;
  return documents(
    Object.fromEntries([
      [
        STREAM,
        {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: STREAM,
          type: 'OrderedCollection',
          last: {
            id: pageUrl(pages.length - 1),
            type: 'OrderedCollectionPage',
          },
          ...overrides,
        },
      ],
      ...pages.map((orderedItems, index): [string, unknown] => [
        pageUrl(index),
        {
          id: pageUrl(index),
          type: 'OrderedCollectionPage',
          ...(index > 0 ? { prev: { id: pageUrl(index - 1) } } : {}),
          orderedItems,
        },
      ]),
    ]),
  );
}

/**
 * Build a fake `fetch` serving the given documents by URL.
 */
function documents(byUrl: Record<string, unknown>): typeof globalThis.fetch {
  return (async (input: string | URL | Request) => {
    const document =
      byUrl[input instanceof Request ? input.url : String(input)];
    return document === undefined
      ? new Response('Not found', { status: 404 })
      : Response.json(document);
  }) as typeof globalThis.fetch;
}

function activity(type: string, id: string, endTime: string): Activity {
  return { type, object: { id, type: 'Manifest' }, endTime };
}

/**
 * A caller’s store: it records each change’s time, as the interface asks.
 * Seed it with the times of resources it already has, by their last path
 * segment.
 */
function store(seed: Record<string, string> = {}) {
  const processed = new Map<string, Date>(
    Object.entries(seed).map(([id, time]) => [
      `https://example.org/${id}`,
      new Date(time),
    ]),
  );
  return {
    processed,
    lastProcessed: async (ids: readonly string[]) =>
      new Map(
        ids.flatMap((id): [string, Date][] => {
          const at = processed.get(id);
          return at === undefined ? [] : [[id, at]];
        }),
      ),
    apply(batch: readonly Change[]) {
      for (const change of batch) {
        processed.set(change.id, change.time);
      }
    },
  };
}

/**
 * Run a walk to its end, applying every batch to the store, and return the
 * changes in the order they came.
 */
async function harvest(
  fetch: typeof globalThis.fetch,
  target = store(),
  since?: Date,
) {
  const changes = discoverChanges(STREAM, {
    fetch,
    since,
    lastProcessed: target.lastProcessed,
  });
  const batches: (readonly Change[])[] = [];
  for await (const batch of changes) {
    batches.push(batch);
    target.apply(batch);
  }
  return { batches, checkpoint: changes.checkpoint };
}

const brief = (batches: (readonly Change[])[]) =>
  batches.map((batch) =>
    batch.map((change) => `${change.kind} ${change.id.split('/').pop()}`),
  );

describe('discoverChanges', () => {
  it('yields the newest change per resource, page by page and newest first', async () => {
    const fetch = streamOf([
      [
        activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z'),
        activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z'),
      ],
      [
        activity('Update', 'https://example.org/a', '2026-01-03T00:00:00Z'),
        activity('Update', 'https://example.org/a', '2026-01-04T00:00:00Z'),
        activity('Create', 'https://example.org/c', '2026-01-05T00:00:00Z'),
      ],
    ]);

    const { batches, checkpoint } = await harvest(fetch);

    expect(brief(batches)).toEqual([['update c', 'update a'], ['update b']]);
    expect(batches[0][1].time).toEqual(new Date('2026-01-04T00:00:00Z'));
    expect(checkpoint).toEqual(new Date('2026-01-05T00:00:00Z'));
  });

  it('skips older activities on later pages for a resource the store has', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
      [activity('Delete', 'https://example.org/a', '2026-01-02T00:00:00Z')],
      [activity('Create', 'https://example.org/a', '2026-01-03T00:00:00Z')],
    ]);

    const { batches } = await harvest(fetch);

    // The resource was recreated: the older delete must not remove it.
    expect(brief(batches)).toEqual([['update a']]);
  });

  it('keeps a delete that is newer than every earlier activity', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
      [activity('Delete', 'https://example.org/a', '2026-01-02T00:00:00Z')],
    ]);

    expect(brief((await harvest(fetch)).batches)).toEqual([['delete a']]);
  });

  it('stops paging at the first page wholly older than the previous checkpoint', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/x', '2026-01-01T00:00:00Z')],
      [activity('Create', 'https://example.org/z', '2026-01-01T02:00:00Z')],
      [
        activity('Create', 'https://example.org/a', '2026-01-01T12:00:00Z'),
        activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z'),
      ],
      [activity('Update', 'https://example.org/c', '2026-01-03T00:00:00Z')],
    ]);
    const target = store({
      z: '2026-01-01T02:00:00Z',
      a: '2026-01-01T12:00:00Z',
    });

    const { batches, checkpoint } = await harvest(
      fetch,
      target,
      new Date('2026-01-02T00:00:00Z'),
    );

    // b, at the checkpoint itself, is read again: the spec stops only before
    // it. The page of z, wholly older than the checkpoint, is read; the page
    // of x is not: x, missing from the store, does not come up.
    expect(brief(batches)).toEqual([['update c'], ['update b']]);
    expect(checkpoint).toEqual(new Date('2026-01-03T00:00:00Z'));
  });

  it('reads past a page holding only an activity stamped too early', async () => {
    const target = store({
      p: '2026-01-01T10:00:00Z',
      old: '2026-01-01T09:00:00Z',
    });

    // After the previous harvest, q was appended to the then-last page, and a
    // new page opened with r, stamped before the checkpoint.
    const fetch = streamOf([
      [activity('Update', 'https://example.org/old', '2026-01-01T09:00:00Z')],
      [
        activity('Update', 'https://example.org/p', '2026-01-01T10:00:00Z'),
        activity('Update', 'https://example.org/q', '2026-01-01T10:00:01Z'),
      ],
      [activity('Update', 'https://example.org/r', '2026-01-01T09:59:59Z')],
    ]);

    const { batches } = await harvest(
      fetch,
      target,
      new Date('2026-01-01T10:00:00Z'),
    );

    expect(brief(batches)).toEqual([['update r'], ['update q']]);
  });

  it('catches an activity stamped before the checkpoint but published after it', async () => {
    const target = store();
    const first = await harvest(
      streamOf([
        [activity('Update', 'https://example.org/p', '2026-01-01T00:00:05Z')],
      ]),
      target,
    );

    // r was published after the first harvest, but stamped a second earlier
    // than p, as Getty’s stream does.
    const { batches } = await harvest(
      streamOf([
        [
          activity('Update', 'https://example.org/p', '2026-01-01T00:00:05Z'),
          activity('Update', 'https://example.org/q', '2026-01-01T00:00:06Z'),
          activity('Update', 'https://example.org/r', '2026-01-01T00:00:04Z'),
        ],
      ]),
      target,
      first.checkpoint,
    );

    expect(brief(batches)).toEqual([['update r', 'update q']]);
  });

  it('keeps the checkpoint when nothing new happened', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
    ]);
    const since = new Date('2026-02-01T00:00:00Z');
    const target = store({ a: '2026-01-01T00:00:00Z' });

    const { batches, checkpoint } = await harvest(fetch, target, since);

    expect(batches).toEqual([]);
    expect(checkpoint).toEqual(since);
  });

  it('skips what the store already has from a previous harvest', async () => {
    const fetch = streamOf([
      [
        activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z'),
        activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z'),
      ],
    ]);
    const target = store({ a: '2026-01-01T00:00:00Z' });

    expect(brief((await harvest(fetch, target)).batches)).toEqual([
      ['update b'],
    ]);
  });

  it('stops at a Refresh on a first harvest', async () => {
    const fetch = streamOf([
      [
        activity('Create', 'https://example.org/old', '2026-01-01T00:00:00Z'),
        { type: 'Refresh', startTime: '2026-01-02T00:00:00Z' },
        activity('Update', 'https://example.org/a', '2026-01-03T00:00:00Z'),
      ],
    ]);

    const { batches, checkpoint } = await harvest(fetch);

    expect(brief(batches)).toEqual([['update a']]);
    expect(checkpoint).toEqual(new Date('2026-01-03T00:00:00Z'));
  });

  it('reads past a Refresh for deletes only on a later harvest', async () => {
    const fetch = streamOf([
      [
        activity('Update', 'https://example.org/b', '2026-01-02T00:00:00Z'),
        activity('Delete', 'https://example.org/c', '2026-01-03T00:00:00Z'),
        { type: 'Refresh', startTime: '2026-01-04T00:00:00Z' },
        activity('Update', 'https://example.org/a', '2026-01-05T00:00:00Z'),
      ],
    ]);

    const { batches } = await harvest(
      fetch,
      store(),
      new Date('2026-01-01T00:00:00Z'),
    );

    expect(brief(batches)).toEqual([['update a', 'delete c']]);
  });

  it('follows Add and Remove for this stream only, and Move to its target', async () => {
    const fetch = streamOf([
      [
        {
          type: 'Add',
          object: 'https://example.org/added',
          target: { id: STREAM },
          endTime: '2026-01-01T00:00:00Z',
        },
        {
          type: 'Add',
          object: 'https://example.org/elsewhere',
          target: 'https://example.org/other-stream',
          endTime: '2026-01-02T00:00:00Z',
        },
        {
          type: 'Remove',
          object: 'https://example.org/removed',
          origin: STREAM,
          endTime: '2026-01-03T00:00:00Z',
        },
        {
          type: 'Remove',
          object: 'https://example.org/kept',
          origin: 'https://example.org/other-stream',
          endTime: '2026-01-04T00:00:00Z',
        },
        {
          type: 'Move',
          object: 'https://example.org/before',
          target: 'https://example.org/after',
          endTime: '2026-01-05T00:00:00Z',
        },
        {
          type: 'Move',
          object: 'https://example.org/gone',
          endTime: '2026-01-06T00:00:00Z',
        },
        {
          type: 'Like',
          object: 'https://example.org/liked',
          endTime: '2026-01-07T00:00:00Z',
        },
        { type: 'Update', endTime: '2026-01-08T00:00:00Z' },
        {
          type: 'Update',
          object: { type: 'Manifest' },
          endTime: '2026-01-09T00:00:00Z',
        },
      ],
    ]);

    expect(brief((await harvest(fetch)).batches)).toEqual([
      [
        'delete gone',
        'delete before',
        'update after',
        'delete removed',
        'update added',
      ],
    ]);
  });

  it('takes the collection URL as the stream’s id when it names none', async () => {
    const fetch = streamOf(
      [
        [
          {
            type: 'Add',
            object: 'https://example.org/added',
            target: STREAM,
            endTime: '2026-01-01T00:00:00Z',
          },
        ],
      ],
      { id: undefined },
    );

    expect(brief((await harvest(fetch)).batches)).toEqual([['update added']]);
  });

  it('reads past an empty page', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
      [],
      [activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z')],
    ]);

    expect(brief((await harvest(fetch)).batches)).toEqual([
      ['update b'],
      ['update a'],
    ]);
  });

  it('leaves the checkpoint unset when the walk is stopped half-way', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
      [activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z')],
    ]);
    const changes = discoverChanges(STREAM, {
      fetch,
      lastProcessed: store().lastProcessed,
    });

    for await (const batch of changes) {
      expect(batch).toHaveLength(1);
      break;
    }

    expect(changes.checkpoint).toBeUndefined();
  });

  it('refuses a stream without a last page', async () => {
    const fetch = streamOf([[]], { last: undefined });

    await expect(harvest(fetch)).rejects.toThrow('it has no last page');
  });

  it('refuses a page without orderedItems', async () => {
    const fetch = documents({
      [STREAM]: { last: `${STREAM}/page` },
      [`${STREAM}/page`]: {},
    });

    await expect(harvest(fetch)).rejects.toThrow('it has no orderedItems');
  });

  it('refuses an activity without a time', async () => {
    const fetch = streamOf([
      [{ type: 'Update', object: 'https://example.org/a' }],
    ]);

    await expect(harvest(fetch)).rejects.toThrow('without a valid endTime');
  });

  it('refuses a page that names itself as its previous page', async () => {
    const fetch = documents({
      [STREAM]: { last: `${STREAM}/a` },
      [`${STREAM}/a`]: { prev: `${STREAM}/a`, orderedItems: [] },
    });

    await expect(harvest(fetch)).rejects.toThrow('prev links loop');
  });

  it('refuses prev links that loop over several pages', async () => {
    const page = (prev: string) => ({
      prev: `${STREAM}/${prev}`,
      orderedItems: [],
    });
    const fetch = documents({
      [STREAM]: { last: `${STREAM}/a` },
      [`${STREAM}/a`]: page('b'),
      [`${STREAM}/b`]: page('c'),
      [`${STREAM}/c`]: page('d'),
      [`${STREAM}/d`]: page('b'),
    });

    await expect(harvest(fetch)).rejects.toThrow('prev links loop');
  });

  it('follows relative links to pages', async () => {
    const fetch = documents({
      [STREAM]: { last: 'all-changes/page-2' },
      [`${STREAM}/page-2`]: {
        prev: '/activity/page-1',
        orderedItems: [
          activity('Update', 'https://example.org/b', '2026-01-02T00:00:00Z'),
        ],
      },
      ['https://example.org/activity/page-1']: {
        orderedItems: [
          activity('Update', 'https://example.org/a', '2026-01-01T00:00:00Z'),
        ],
      },
    });

    expect(brief((await harvest(fetch)).batches)).toEqual([
      ['update b'],
      ['update a'],
    ]);
  });

  it('places a Refresh by its startTime', async () => {
    const fetch = streamOf([
      [
        activity('Create', 'https://example.org/old', '2026-01-01T00:00:00Z'),
        {
          type: 'Refresh',
          startTime: '2026-01-02T00:00:00Z',
          endTime: '2026-01-09T00:00:00Z',
        },
        activity('Update', 'https://example.org/a', '2026-01-03T00:00:00Z'),
      ],
    ]);

    expect((await harvest(fetch)).checkpoint).toEqual(
      new Date('2026-01-03T00:00:00Z'),
    );
  });

  it('refuses an activity other than a Refresh that has only a startTime', async () => {
    const fetch = streamOf([
      [
        {
          type: 'Update',
          object: 'https://example.org/a',
          startTime: '2026-01-01T00:00:00Z',
        },
      ],
    ]);

    await expect(harvest(fetch)).rejects.toThrow('without a valid endTime');
  });

  it('keeps the checkpoint of a complete walk when a later one stops half-way', async () => {
    const fetch = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
      [activity('Create', 'https://example.org/b', '2026-01-02T00:00:00Z')],
    ]);
    const changes = discoverChanges(STREAM, {
      fetch,
      lastProcessed: store().lastProcessed,
    });

    for await (const batch of changes) {
      expect(batch).toHaveLength(1);
    }
    for await (const batch of changes) {
      expect(batch).toHaveLength(1);
      break;
    }

    expect(changes.checkpoint).toEqual(new Date('2026-01-02T00:00:00Z'));
  });

  it('tolerates activities slightly out of order within a page', async () => {
    const fetch = streamOf([
      [
        activity('Update', 'https://example.org/a', '2026-01-01T00:00:00Z'),
        activity('Update', 'https://example.org/b', '2026-01-02T00:00:02Z'),
        activity('Update', 'https://example.org/c', '2026-01-02T00:00:01Z'),
      ],
    ]);

    const target = store({ a: '2026-01-01T00:00:00Z' });

    const { batches, checkpoint } = await harvest(
      fetch,
      target,
      new Date('2026-01-02T00:00:00Z'),
    );

    // c sorts before b although it is older, and a, from the previous harvest,
    // lies before the checkpoint: the walk reads the whole page, so neither b
    // nor c is missed.
    expect(brief(batches)).toEqual([['update c', 'update b']]);
    expect(checkpoint).toEqual(new Date('2026-01-02T00:00:02Z'));
  });

  it('reads a time without a zone as UTC', async () => {
    const fetch = streamOf([
      [
        activity('Create', 'https://example.org/a', '2026-01-01'),
        activity('Create', 'https://example.org/b', '2026-11-24T01:03:36'),
      ],
    ]);

    const { batches, checkpoint } = await harvest(fetch);

    expect(batches[0][1].time).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(checkpoint).toEqual(new Date('2026-11-24T01:03:36Z'));
  });

  it('reports a page that cannot be fetched', async () => {
    const fetch = streamOf([[]], { last: `${STREAM}/missing` });

    await expect(harvest(fetch)).rejects.toThrow(
      `${STREAM}/missing answered HTTP 404`,
    );
  });

  it('gives up on a page that does not answer in time, after trying it again', async () => {
    vi.useFakeTimers();
    const timeout = new AbortController();
    const timeoutFor = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeout.signal);
    let attempts = 0;
    const fetch = ((_input: unknown, init?: RequestInit) => {
      attempts++;
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
        }
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }) as typeof globalThis.fetch;

    try {
      const walk = expect(harvest(fetch)).rejects.toThrow('Timed out');
      timeout.abort(new DOMException('Timed out', 'TimeoutError'));

      // Tried again after 1, 2 and 4 seconds: at 1, 3 and 7 s.
      let elapsed = 0;
      for (const [elapsedMs, expected] of [
        [999, 1],
        [1_000, 2],
        [2_999, 2],
        [3_000, 3],
        [6_999, 3],
        [7_000, 4],
      ]) {
        await vi.advanceTimersByTimeAsync(elapsedMs - elapsed);
        elapsed = elapsedMs;
        expect(attempts).toBe(expected);
      }

      await walk;
      expect(timeoutFor).toHaveBeenCalledWith(60_000);
    } finally {
      timeoutFor.mockRestore();
      vi.useRealTimers();
    }
  });

  it('tries a page again after a broken connection or a busy publisher', async () => {
    vi.useFakeTimers();
    const stream = streamOf([
      [activity('Create', 'https://example.org/a', '2026-01-01T00:00:00Z')],
    ]);
    const failures = [
      () => Promise.reject(new TypeError('fetch failed')),
      () =>
        Promise.resolve(
          new Response('Busy', {
            status: 503,
            headers: { 'Retry-After': '5' },
          }),
        ),
      () => Promise.resolve(new Response('Bad gateway', { status: 502 })),
    ];
    const fetch = ((input: string, init?: RequestInit) =>
      failures.shift()?.() ?? stream(input, init)) as typeof globalThis.fetch;

    try {
      const walk = harvest(fetch);
      // The first retry waits a second, the second as long as Retry-After
      // asks, and the third four seconds, doubling the first.
      await vi.advanceTimersByTimeAsync(999);
      expect(failures).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(failures).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(failures).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(failures).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(4_000);

      expect(brief((await walk).batches)).toEqual([['update a']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not try again after an error that will not pass', async () => {
    let attempts = 0;
    const fetch = (async () => {
      attempts++;
      throw new TypeError('Invalid URL');
    }) as typeof globalThis.fetch;

    await expect(harvest(fetch)).rejects.toThrow('Invalid URL');
    expect(attempts).toBe(1);
  });

  it('gives up at once on a publisher that asks to wait more than a minute', async () => {
    let attempts = 0;
    const fetch = (async () => {
      attempts++;
      return new Response('Slow down', {
        status: 429,
        headers: { 'Retry-After': '3600' },
      });
    }) as typeof globalThis.fetch;

    await expect(harvest(fetch)).rejects.toThrow('answered HTTP 429');
    expect(attempts).toBe(1);
  });

  it('refuses a document that is not a JSON object', async () => {
    const fetch = (async () => Response.json([])) as typeof globalThis.fetch;

    await expect(harvest(fetch)).rejects.toThrow('is not a JSON object');
  });
});
