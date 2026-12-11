import { parseRetryAfter } from '@lde/host-limiter';
import { fetchPublic } from '@lde/public-fetch';

/**
 * One resource that changed, and what to do about it.
 */
export interface Change {
  /** The resource’s URI, as the stream names it. */
  readonly id: string;
  /**
   * `update`: fetch the resource and store it – it was created, updated, added
   * to the stream or moved here. `delete`: drop your copy – it was deleted,
   * removed from the stream or moved away.
   */
  readonly kind: 'update' | 'delete';
  /**
   * When the change happened, by the publisher’s clock. Store it with the
   * resource and answer it from {@link DiscoverChangesOptions.lastProcessed}.
   */
  readonly time: Date;
}

/**
 * Options for {@link discoverChanges}.
 */
export interface DiscoverChangesOptions {
  /**
   * The {@link ChangeDiscovery.checkpoint} of the previous complete harvest.
   * Leave it out to harvest the whole stream.
   */
  since?: Date;
  /**
   * Answer, for the given resource URIs, the {@link Change.time} of the change
   * you last processed for each – a `delete` included – and leave out those you
   * never processed. Asked once per page, before its changes are yielded; a
   * change no newer than your answer is skipped. This is what lets the walk
   * forget the resources it has seen: your store remembers them instead.
   */
  lastProcessed: (ids: readonly string[]) => Promise<ReadonlyMap<string, Date>>;
  /**
   * The `fetch` to request the stream’s pages with, for example one that sets
   * a `User-Agent` or keeps to a rate limit. Every request still goes through
   * `@lde/public-fetch`, so it reaches public addresses only and reads at most
   * 20 MiB per page. Defaults to the global `fetch`.
   */
  fetch?: typeof globalThis.fetch;
}

/**
 * A walk over a Change Discovery stream. Iterate it to get the changes in
 * batches, one per page of the stream, newest first. Each iteration walks the
 * stream anew.
 */
export interface ChangeDiscovery extends AsyncIterable<readonly Change[]> {
  /**
   * The time of the newest activity in the stream, to pass as
   * {@link DiscoverChangesOptions.since} next time. Set by the last iteration
   * that ran to its end: a walk that was stopped or failed half-way does not
   * change it, so its older part is read again next time.
   *
   * Save it only once you have applied every change: a change you failed to
   * apply lies before it, and a later walk does not read it again.
   */
  readonly checkpoint: Date | undefined;
}

/**
 * Harvest a [IIIF Change Discovery](https://iiif.io/api/discovery/1.0/) stream
 * incrementally, as its processing algorithm prescribes: start at the newest
 * page and read back until {@link DiscoverChangesOptions.since}, acting only on
 * the newest activity per resource. A stream only names the resources that
 * changed: fetching them is up to you.
 *
 * Memory is bounded by one page of the stream. Rather than remembering every
 * resource it has seen, the walk asks {@link DiscoverChangesOptions.lastProcessed}
 * per page which changes your store already has. So before taking the next
 * batch, store each change’s {@link Change.time} with its resource.
 *
 * ```ts
 * const changes = discoverChanges('https://example.org/activity/all-changes', {
 *   since: await store.readCheckpoint(),
 *   lastProcessed: (ids) => store.lastProcessed(ids),
 * });
 * for await (const batch of changes) {
 *   await Promise.all(batch.map((change) => store.apply(change)));
 * }
 * await store.writeCheckpoint(changes.checkpoint);
 * ```
 *
 * Throws when the stream cannot be read, has no last page, holds an activity
 * without a time, or has `prev` links that loop.
 */
export function discoverChanges(
  collection: string,
  options: DiscoverChangesOptions,
): ChangeDiscovery {
  let checkpoint: Date | undefined;
  return {
    get checkpoint() {
      return checkpoint;
    },
    async *[Symbol.asyncIterator]() {
      checkpoint = yield* walkStream(collection, options);
    },
  };
}

/**
 * How far a publisher’s timestamps may run out of order, in milliseconds.
 */
const MAX_SKEW_MS = 60_000;

/**
 * How long fetching and reading one page of the stream may take.
 */
const PAGE_TIMEOUT_MS = 60_000;

/**
 * Walk the stream from its last page back, yield each page’s changes that the
 * caller does not have yet, and return the checkpoint.
 */
async function* walkStream(
  collection: string,
  { since, lastProcessed, fetch }: DiscoverChangesOptions,
): AsyncGenerator<readonly Change[], Date | undefined> {
  const root = await fetchObject(collection, fetch);
  const streamId = idOf(root.id) ?? collection;
  let pageUrl = linkOf(root.last, collection);
  if (pageUrl === undefined) {
    throw new Error(
      `${collection} is not a Change Discovery stream: it has no last page`,
    );
  }

  let newest: Date | undefined;
  let onlyDeletes = false;
  // Brent’s cycle detection: one remembered page, replaced at doubling
  // intervals, catches a `prev` chain that loops, in constant memory.
  let rememberedPage: string | undefined = pageUrl;
  let pagesSinceRemembered = 0;
  let rememberInterval = 1;
  let reachedEnd = false;
  // Publishers order and stamp their activities only roughly – Getty’s can be a
  // second apart in the wrong order – so the checkpoint only decides where to
  // stop paging, and not on the first older activity: a page just opened may
  // hold nothing but one stamped too early, with newer activities on the page
  // before it. The walk stops at the first page wholly older than the
  // checkpoint by more than this skew. Activities older than the checkpoint
  // are not dropped: the caller’s store tells which it already has.
  const stopBefore =
    since === undefined ? undefined : new Date(since.getTime() - MAX_SKEW_MS);

  while (pageUrl !== undefined && !reachedEnd) {
    const page = await fetchObject(pageUrl, fetch);
    if (!Array.isArray(page.orderedItems)) {
      throw new Error(
        `${pageUrl} is not a Change Discovery page: it has no orderedItems`,
      );
    }

    // The newest change per resource on this page; older ones are covered by it.
    const changes = new Map<string, Change>();
    let pageNewest: Date | undefined;
    for (const activity of [...page.orderedItems].reverse()) {
      const time = timeOf(activity, pageUrl);
      if (pageNewest === undefined || time > pageNewest) {
        pageNewest = time;
      }

      if (activity.type === 'Refresh') {
        // Every resource was re-issued after this point. A first harvest has
        // them all; a later one still has to catch older deletes.
        if (since === undefined) {
          reachedEnd = true;
          break;
        }
        onlyDeletes = true;
        continue;
      }
      for (const change of changesOf(activity, streamId, time)) {
        if (
          changes.has(change.id) ||
          (onlyDeletes && change.kind === 'update')
        ) {
          continue;
        }
        changes.set(change.id, change);
      }
    }

    if (pageNewest !== undefined) {
      if (newest === undefined || pageNewest > newest) {
        newest = pageNewest;
      }
      if (stopBefore !== undefined && pageNewest < stopBefore) {
        reachedEnd = true;
      }
    }

    const fresh = await withoutProcessed([...changes.values()], lastProcessed);
    if (fresh.length > 0) {
      yield fresh;
    }

    const previousPage = linkOf(page.prev, pageUrl);
    if (previousPage === rememberedPage) {
      throw new Error(
        `${pageUrl} leads back to ${previousPage}: the stream’s prev links loop`,
      );
    }
    if (++pagesSinceRemembered === rememberInterval) {
      rememberedPage = previousPage;
      pagesSinceRemembered = 0;
      rememberInterval *= 2;
    }
    pageUrl = previousPage;
  }

  return newest !== undefined && (since === undefined || newest > since)
    ? newest
    : since;
}

/**
 * Drop the changes the caller has already processed, or something newer for.
 */
async function withoutProcessed(
  changes: Change[],
  lastProcessed: DiscoverChangesOptions['lastProcessed'],
): Promise<Change[]> {
  if (changes.length === 0) {
    return changes;
  }
  const processed = await lastProcessed(changes.map((change) => change.id));
  return changes.filter((change) => {
    const processedAt = processed.get(change.id);
    return processedAt === undefined || change.time > processedAt;
  });
}

/**
 * Translate an activity into the changes it makes to resources, following the
 * spec’s processing algorithm. Activities that change no resource of this
 * stream, or name none, make none.
 */
function changesOf(
  activity: Record<string, unknown>,
  streamId: string,
  time: Date,
): Change[] {
  const object = idOf(activity.object);
  if (object === undefined) {
    return [];
  }
  const update: Change = { id: object, kind: 'update', time };
  const remove: Change = { id: object, kind: 'delete', time };
  switch (activity.type) {
    case 'Create':
    case 'Update':
      return [update];
    case 'Delete':
      return [remove];
    case 'Add':
      return idOf(activity.target) === streamId ? [update] : [];
    case 'Remove':
      return idOf(activity.origin) === streamId ? [remove] : [];
    case 'Move': {
      const target = idOf(activity.target);
      return target === undefined
        ? [remove]
        : [remove, { id: target, kind: 'update', time }];
    }
    default:
      return [];
  }
}

/**
 * Read when an activity happened: its `endTime`, or for a `Refresh` its
 * `startTime`. A time without a zone, as Getty publishes them, is read as UTC
 * rather than as the local time of whatever machine runs the harvest.
 */
function timeOf(activity: Record<string, unknown>, pageUrl: string): Date {
  // A Refresh is placed by its startTime, so that it sorts before the
  // activities it re-issues.
  const value =
    activity?.type === 'Refresh' ? activity.startTime : activity?.endTime;
  const time =
    typeof value === 'string'
      ? new Date(
          /T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(value) ? `${value}Z` : value,
        )
      : undefined;
  if (time === undefined || Number.isNaN(time.getTime())) {
    throw new Error(
      `${pageUrl} holds an activity without a valid endTime (or startTime, for a Refresh), so the stream cannot be read incrementally`,
    );
  }
  return time;
}

/**
 * Read the URL of a link to another page, resolved against the document it
 * appears in.
 */
function linkOf(reference: unknown, base: string): string | undefined {
  const id = idOf(reference);
  return id === undefined ? undefined : new URL(id, base).href;
}

/**
 * Read the URI of a reference, given either as a string or as an object with
 * an `id`.
 */
function idOf(reference: unknown): string | undefined {
  if (typeof reference === 'string') {
    return reference;
  }
  if (typeof reference === 'object' && reference !== null) {
    const id = (reference as Record<string, unknown>).id;
    return typeof id === 'string' ? id : undefined;
  }
  return undefined;
}

/**
 * How many times to try a document again after a failure that may pass.
 */
const RETRIES = 3;

/**
 * How long to wait before the first retry, when the publisher does not say;
 * doubled before each next one.
 */
const RETRY_DELAY_MS = 1_000;

/**
 * The longest wait a publisher may ask for with `Retry-After`. One that asks
 * for longer fails the walk, as the next harvest will come round anyway.
 */
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * A failure that may pass: the publisher is busy or briefly unavailable.
 */
class TransientError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | undefined,
  ) {
    super(message);
  }
}

/**
 * Fetch a JSON document of the stream and check that it is an object. A
 * timeout, a broken connection, a 429 or a 5xx is tried again a few times: one
 * hiccup half-way a long walk would otherwise end it, and the next walk starts
 * again at the newest page.
 */
async function fetchObject(
  url: string,
  fetch: typeof globalThis.fetch | undefined,
): Promise<Record<string, unknown>> {
  for (let retry = 0; ; retry++) {
    try {
      return await fetchObjectOnce(url, fetch);
    } catch (error) {
      const waitMs = retry < RETRIES ? retryDelayOf(error, retry) : undefined;
      if (waitMs === undefined) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/**
 * How long to wait before trying again after `error`, or `undefined` if trying
 * again would not help.
 */
function retryDelayOf(error: unknown, retry: number): number | undefined {
  const backoffMs = RETRY_DELAY_MS * 2 ** retry;
  if (error instanceof TransientError) {
    // A Retry-After shorter than the backoff would hurry a busy publisher.
    return error.retryAfterMs === undefined
      ? backoffMs
      : error.retryAfterMs <= MAX_RETRY_AFTER_MS
        ? Math.max(error.retryAfterMs, backoffMs)
        : undefined;
  }
  // fetch fails with ‘fetch failed’ when it cannot reach the publisher – a
  // failed DNS lookup included, which is often brief – and with ‘terminated’
  // when the connection breaks mid-response; the page timeout with a
  // TimeoutError. Other TypeErrors, such as an invalid URL, will not pass.
  const transient =
    (error instanceof TypeError &&
      (error.message === 'fetch failed' || error.message === 'terminated')) ||
    (error instanceof DOMException && error.name === 'TimeoutError');
  return transient ? backoffMs : undefined;
}

async function fetchObjectOnce(
  url: string,
  fetch: typeof globalThis.fetch | undefined,
): Promise<Record<string, unknown>> {
  const response = await fetchPublic(url, {
    fetch,
    // Without it, a publisher that stops answering mid-response holds the walk
    // forever.
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    headers: {
      Accept:
        'application/ld+json, application/activity+json, application/json',
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    const message = `${url} answered HTTP ${response.status}`;
    if (response.status === 429 || response.status >= 500) {
      throw new TransientError(
        message,
        parseRetryAfter(response.headers.get('Retry-After')),
      );
    }
    throw new Error(message);
  }
  const document: unknown = await response.json();
  if (
    typeof document !== 'object' ||
    document === null ||
    Array.isArray(document)
  ) {
    throw new Error(`${url} is not a JSON object`);
  }
  return document as Record<string, unknown>;
}
