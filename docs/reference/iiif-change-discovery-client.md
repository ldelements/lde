# @lde/iiif-change-discovery-client

Harvest a [IIIF Change Discovery](https://iiif.io/api/discovery/1.0/) stream incrementally: read it newest first, skip what you already have, and get the changes page by page in bounded memory.

## Installation

```sh
npm install @lde/iiif-change-discovery-client
```

## Usage

```ts
import { discoverChanges } from '@lde/iiif-change-discovery-client';

const changes = discoverChanges('https://example.org/activity/all-changes', {
  since: await store.readCheckpoint(),
  lastProcessed: (ids) => store.lastProcessed(ids),
});
for await (const batch of changes) {
  await Promise.all(batch.map((change) => store.apply(change)));
}
await store.writeCheckpoint(changes.checkpoint);
```

A Change Discovery stream names the resources that changed; it does not carry them. Each change tells you which resource to fetch again or drop:

```ts
interface Change {
  id: string; // the resource’s URI
  kind: 'update' | 'delete';
  time: Date; // when it changed, by the publisher’s clock
}
```

Fetching the resources is up to you: which headers to send, how fast to go and what to store are yours to decide. [`@lde/host-limiter`](./host-limiter) keeps the requests within a publisher’s rate limit.

## How the walk works

The walk follows the spec’s processing algorithm. It starts at the stream’s last page, the newest, and follows `prev` links back in time. Because a stream only points at resources, fetching one always gets its current state, so only the newest activity per resource matters: older activities for a resource you already processed are skipped.

| Activity                                 | Change                                     |
| ---------------------------------------- | ------------------------------------------ |
| `Create`, `Update`                       | `update`                                   |
| `Delete`                                 | `delete`                                   |
| `Add` with this stream as `target`       | `update`                                   |
| `Remove` with this stream as `origin`    | `delete`                                   |
| `Move`                                   | `delete` of `object`, `update` of `target` |
| `Refresh`                                | see below                                  |
| anything else, or without an `object.id` | none                                       |

A `Refresh` marks the point where the publisher re-issued an activity for every resource. A first harvest, without `since`, stops there, since it has seen every resource by then. A later harvest reads on, but only for deletes.

## Your store does the remembering

The spec’s algorithm keeps a list of every resource it has processed, which grows with the stream. This client asks you instead. For each page, before yielding its changes, it calls `lastProcessed` with the page’s resource URIs; you answer with the `time` of the change you last processed for each, a `delete` included. Changes no newer than your answer are skipped.

So before taking the next batch, store each change’s `time` with its resource. Store the change’s `time`, not your own clock’s: both sides of the comparison then come from the publisher, and clock drift between you and the publisher cannot hide an update.

Skipping across pages matters for more than speed. A resource that was deleted and later created again has a `Create` newer than its `Delete`. Reading back, the client reports the `Create` first; when it reaches the older `Delete`, your answer shows the resource was processed later, and the `Delete` is skipped instead of removing a resource that exists.

Remember a `delete` as well: keep its `time` after you drop the resource. A resource that was removed from the stream or moved away still resolves, so if you forget its `delete`, an older `Add` or `Create` brings it back.

## Checkpoint

`checkpoint` holds the time of the newest activity in the stream. Pass it as `since` next time, and the walk reads back only about that far. It is set by the last iteration that ran to its end: if you stop half-way, or the walk fails, it does not change, and the next harvest reads the older part again. What was already processed is then skipped through `lastProcessed`.

When nothing changed since `since`, the checkpoint stays at `since`.

Save the checkpoint only once you have applied every change the walk yielded. A change that failed – a resource that could not be fetched, say – lies before the checkpoint, so a later harvest never reads it again; the resource stays stale until it changes once more. If some changes failed, keep the old checkpoint, or retry them before you save it.

## Bounds

Memory is bounded by one page of the stream: the walk holds one page, the newest change per resource on it, and your answer for those resources. Pages are fetched through [`@lde/public-fetch`](./public-fetch), which reads at most 20 MiB per page and refuses internal addresses. An attempt at a page that takes longer than a minute is abandoned, so a publisher that stops answering cannot hold the walk forever: with the retries below, one page holds it for at most about seven minutes. Pass your own `fetch` to set a `User-Agent` or rate-limit the requests; it is used underneath `@lde/public-fetch`.

## Tolerance

Publishers order and stamp their activities only roughly: Getty’s can be a second apart in the wrong order. So `since` only decides where the walk stops paging, and not at the first older activity: a page just opened may hold nothing but one activity stamped too early, with newer ones on the page before it. The walk stops after the first page whose activities are all more than a minute older than `since`. Activities older than `since` on the pages it reads are not dropped for that: `lastProcessed` tells which ones you already have. An activity published after your previous harvest but stamped a little before its checkpoint is therefore not missed.

For the same reason, the client does not check the order of activities across pages: one stamped too early on a newly opened page would make any such check refuse a valid stream. It does assume the spec’s order – oldest first, newest on the last page. A stream in the opposite order, as ActivityPub outboxes have, is not detected: a later harvest of it stops after one page. What it does catch is a chain of `prev` links that loops, however long the loop, while remembering only one page.

It does not check a stream’s `@context`: Getty’s stream declares only the Activity Streams context, not the IIIF one. A time without a zone, as Getty publishes them, is read as UTC.

A full harvest reads thousands of pages, and a walk that fails half-way starts again at the newest page. So a page that fails in a way that may pass – it times out, the connection breaks, or the publisher answers 429 or 5xx – is tried again up to three times: after 1, 2 and 4 seconds, or after as long as its `Retry-After` asks, if that is longer. A publisher that asks to wait more than a minute fails the walk at once.

## Errors

`discoverChanges` throws, from the iteration, when:

- a page cannot be fetched, even after trying it again, or is not a JSON object;
- the stream has no last page, or a page has no `orderedItems`;
- an activity has no valid `endTime` (or `startTime`, for a `Refresh`): without times a stream cannot be read incrementally;
- the stream’s `prev` links loop.
