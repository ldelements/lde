# @lde/iiif-change-discovery-client

Harvest a [IIIF Change Discovery](https://iiif.io/api/discovery/1.0/) stream incrementally: read it newest first, skip what you already have, and get the changes page by page in bounded memory.

## Installation

```sh
npm install @lde/iiif-change-discovery-client
```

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

## Documentation

See the [full documentation](https://ldelements.org/reference/iiif-change-discovery-client).
