# @lde/search-indexer

The [@lde/search-pipeline](./search-pipeline) indexer as a bootable process
and prebuilt Docker image: mount a schema-declaration module, point it at a
dataset registry and Typesense, and one run selects the datasets, extracts and
projects each root type per the schema, and rebuilds the engine collections –
then exits. Run it as a cron job; the rebuild writers’ cross-pod lock makes an
overlapping run fail fast instead of corrupting a collection.

This is the write-path counterpart of
[`@lde/search-api-server`](./search-api-server)
([#652](https://github.com/ldelements/lde/issues/652)): the composition layer
that binds the engine-agnostic `searchIndexerPipeline` to the
[`@lde/search-typesense`](./search-typesense) rebuild writers. Mount the
**same schema module** into both images and point both at the same
`TYPESENSE_*` coordinates, and the write and the read side cannot disagree
about the schema. A deployment that needs domain behaviour on top passes a
[transform](#add-a-transform); one that needs a bespoke root selector, per-stage
tuning or another engine [composes it yourself](#compose-it-yourself).

## Installation

```sh
npm install @lde/search-indexer
```

## Run

```sh
docker run --rm \
  --volume ./search-schema.mjs:/config/search-schema.mjs:ro \
  --env REGISTRY_ENDPOINT=https://registry.example.org/sparql \
  --env TYPESENSE_HOST=typesense.internal \
  --env TYPESENSE_API_KEY=admin-key \
  ghcr.io/ldelements/search-indexer
```

Or without Docker (the same environment variables apply):

```sh
npx @lde/search-indexer
```

Dataset IRIs and `file:` URLs can also be passed as arguments, which override
`DATASETS`:

```sh
npx @lde/search-indexer https://example.org/id/dataset/1
```

`--check` validates the configuration and schema module, then exits without
indexing – for CI and init containers.

## The schema module

The mounted module default-exports the deployment’s search type declarations
as **plain data** – see [the API server’s
README](./search-api-server#the-schema-module) for the format and
authoring guidance; both images load the module with the same
`@lde/search/module` loader. The indexer reads only the default export: the
declarations drive one pipeline stage and one engine collection per root type,
and each field’s `path` drives the extraction CONSTRUCT. The read-side extras
(`schemaOptions`, `engineOptions`) are ignored here, so one file serves both
images.

## Configuration

| Variable                 | Default                      | Meaning                                                                                                                                               |
| ------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCHEMA_MODULE`          | `/config/search-schema.mjs`  | Path of the mounted schema-declaration module                                                                                                         |
| `REGISTRY_ENDPOINT`      | **required**                 | SPARQL endpoint of the DCAT dataset registry; not needed when `DATASETS` holds only `file:` URLs                                                      |
| `REGISTRY_ROOT_TYPES`    | none                         | Root types extracted from the registry instead of the dataset’s distribution (see below), by schema type name                                         |
| `DATASETS`               | all registry datasets        | Dataset IRIs and `file:` URLs of local data to index (whitespace- or comma-separated; see below)                                                      |
| `DATASET_CRITERIA`       | all registry datasets        | Search criteria as a JSON object, in [`@lde/dataset-registry-client`](./dataset-registry-client)’s criteria format (mutually exclusive w/ `DATASETS`) |
| `RESTRICT_ROOTS`         | none                         | JSON object mapping root type names to a SPARQL graph pattern over `?root`; only matching roots are indexed (see below)                               |
| `STORED_FILTERS_FILE`    | none                         | Path of a JSON file with stored filters; each document gets the value of every filter it matches (see below)                                          |
| `EXTRACTION_BATCH_SIZE`  | `100`                        | Roots per extraction query from an imported dump, for every type; a live endpoint always takes 10 (see below)                                         |
| `EXTRACTION_CONCURRENCY` | `10`                         | Concurrent queries per type’s stage; also sets how many queries an imported QLever answers at once, up to 4 (see below)                               |
| `EXTRACTION_TUNING`      | none                         | JSON object mapping root type names to `batchSize` and `maxConcurrency`, overriding the two variables above for that type                             |
| `TYPESENSE_HOST`         | **required**                 | Typesense host                                                                                                                                        |
| `TYPESENSE_PORT`         | `8108`                       | Typesense port                                                                                                                                        |
| `TYPESENSE_PROTOCOL`     | `http`                       | `http` or `https`                                                                                                                                     |
| `TYPESENSE_API_KEY`      | **required**                 | An admin key: the indexer creates, writes and swaps collections                                                                                       |
| `REBUILD_MODE`           | `in-place`                   | `in-place` (update the live collection) or `blue-green` (swap on commit)                                                                              |
| `COLLECTION_PREFIX`      | none                         | Prefix for every derived collection name (configure the read side to match)                                                                           |
| `DEFAULT_LOCALE`         | none                         | Stemming language for untagged text, e.g. `nl`. Unset, untagged text is folded but **unstemmed** – `fietsen` will not match `fiets`                   |
| `PROVENANCE_FILE`        | none                         | JSON file remembering per-dataset processing, to skip unchanged datasets                                                                              |
| `PIPELINE_VERSION`       | none                         | Version keying the skip decisions; required with `PROVENANCE_FILE`                                                                                    |
| `QLEVER_MODE`            | `docker` with `QLEVER_IMAGE` | `docker` (sibling containers over the Docker socket) or `remote` (a QLever sidecar in the pod); enables the QLever import path (see below)            |
| `QLEVER_IMAGE`           | none                         | Image for `docker` mode, e.g. `adfreiburg/qlever:latest`; setting it alone enables `docker` mode. Rejected in `remote` mode                           |
| `DISTRIBUTION_SOURCES`   | `endpoint,dump`              | Sources to process a dataset from, in order of preference: `endpoint`, `dump` or both, e.g. `dump,endpoint`; requires the import path                 |
| `DATA_DIR`               | `/data`                      | Directory for downloaded dumps and QLever index caches                                                                                                |
| `QLEVER_NETWORK`         | none                         | Docker network the spawned QLever joins; set when the indexer itself runs containerized (see below). `docker` mode only                               |
| `QLEVER_MEMORY_MAX_SIZE` | `4G`                         | Memory QLever may reserve for queries, e.g. `8G`; raise it when QLever refuses extraction queries (see below). Requires the import path               |

A misconfigured boot reports **all** problems in one error, not one per crash
loop. `PROVENANCE_FILE` must sit on a durable volume. Its directory must be writable by the
image’s runtime user (uid 1000) – the image pre-creates `/provenance` with
that ownership, so a named volume mounted there just works, while a bind
mount must be `chown`ed on the host. A run fails at start when the file is
not writable, instead of silently never skipping.

`PROVENANCE_FILE` works with both rebuild modes. With
`REBUILD_MODE=blue-green`, a run starts from a copy of the live collection
instead of an empty one, so a skipped dataset keeps its documents across the
swap (see [Skipping unchanged datasets](./search-typesense#skipping-unchanged-datasets)).
A schema change that alters a collection’s definition makes the next run
rebuild every dataset from an empty collection, with no rotation of
`PIPELINE_VERSION`: the indexer keys the skips by the collection definitions as
well. A change to what a `derive` or a transform writes still needs the
rotation.

## Local RDF files

A registry is the primary way to select datasets. To add data that has no
registration, name it in `DATASETS` by its `file:` URL, beside any registered
datasets. Mount it into the indexer, read-only is enough, and enable the
[QLever import path](#the-qlever-import-path):

```sh
docker run --rm \
  --volume ./search-schema.mjs:/config/search-schema.mjs:ro \
  --volume ./rdf:/rdf:ro \
  --volume /srv/lde-data:/srv/lde-data \
  --volume /var/run/docker.sock:/var/run/docker.sock \
  --group-add "$(stat -c %g /var/run/docker.sock)" \
  --network myproject_default \
  --env REGISTRY_ENDPOINT=https://registry.example.org/sparql \
  --env DATASETS="https://example.org/dataset/1 https://example.org/dataset/2 file:///rdf/extra.ttl file:///rdf/more/" \
  --env QLEVER_IMAGE=adfreiburg/qlever:latest \
  --env QLEVER_NETWORK=myproject_default \
  --env DATA_DIR=/srv/lde-data \
  --env TYPESENSE_HOST=typesense \
  --env TYPESENSE_API_KEY=admin-key \
  ghcr.io/ldelements/search-indexer
```

Registered and local datasets land in the same collections, so one search covers
them all. A registry is only needed when `DATASETS` names a registered dataset:
`DATASETS=file:///rdf/` on its own works without one. `DATASET_CRITERIA` cannot be
combined with local data.

A `file:` URL names one file, which is one dataset, or a directory if it ends in
`/`, with one dataset per file directly inside it. Other files in a directory are
skipped with a warning, and subdirectories are ignored. Listing a file twice, or
beside its directory, fails at boot. The dataset’s IRI is the
file’s URL inside the container (`file:///rdf/extra.ttl`), so moving the mount
makes it a different dataset, and so does registering it later. The format follows
from the extension: `.nt`, `.nq`, `.ttl`, `.trig`, `.jsonld` or `.rdf`, optionally
followed by `.gz` or `.zip`. A dataset split over several files must be merged or
zipped first.

A local file holds data, not a registration, so a field reaches the index only if
the file states it. A type in `REGISTRY_ROOT_TYPES` reads a local dataset’s own
file: to appear as a `Dataset`, the file must describe itself as a `dcat:Dataset`.
Register a dataset that needs a curated description or a stable identity.

The indexer copies each file into `DATA_DIR`, and QLever reads that copy, so only
the indexer needs the mount, in remote mode too. Budget disk space for the copy.
An unchanged file keeps its copy and its index, and `PROVENANCE_FILE` skips it.

**Each run replaces the collections it writes to.** It removes every dataset it
did not select, so list everything a collection should hold in one `DATASETS`.
Dropping a file from the list, or from a listed directory, removes its documents
on the next run. A separate run that selects only local data deletes what a
registry run wrote to the same collections, and the other way round, unless it has
its own `COLLECTION_PREFIX`.
[ADR 31](../decisions/0031-import-local-files-through-the-data-dump-path) explains
the design.

## Registry-sourced root types

Every root type is extracted from the dataset’s **distribution** by default –
its live SPARQL endpoint, or a dump imported into QLever. That holds while a
type is described by the data the dataset publishes, and it breaks for the
dataset itself: a dataset’s description is governed by a different application
profile from the objects it contains, and it lives in the register. Nothing
obliges a publisher to describe its own dataset inside its dump, so a `Dataset`
type extracted from the distribution yields documents for the few publishers
that self-describe and nothing for the rest.

`REGISTRY_ROOT_TYPES` names the root types to extract from `REGISTRY_ENDPOINT`
instead:

```sh
--env REGISTRY_ROOT_TYPES="Dataset Publisher"
```

Same CONSTRUCT generator, same framing, same projection, same writers – only
the source differs. Each such stage is **scoped to the graph the dataset in
hand names**: a register holds every registration, so an unscoped stage would
re-index the whole catalogue once per dataset processed. Scoped, one pass sees
exactly one registration, and a `selectByClass` finds that dataset’s own roots
inside it – its `dcat:Dataset` node, and the `foaf:Organization` its
`dcterms:publisher` points at. This presumes the register names each
registration’s graph after the dataset IRI, which is how a DCAT register that
crawls per registration stores it.

Routing is deployment topology, so it is configuration and not part of the
schema: a `SearchType` is defined by its `class`, never by where its triples
come from, and the same declaration serves a deployment that sources it
differently. A name that the mounted schema does not declare fails the boot,
rather than shipping an empty collection.

## Extraction batch size and concurrency

Each root type’s stage extracts its roots in batches, one CONSTRUCT query per
batch. A query costs a fixed amount to plan however many roots it binds, so
larger batches finish sooner, up to a point. On a QLever import of 17574
roots, batches of 100 ran 5.5 times faster than batches of 10; past 100 the
query grew faster than it saved. By default a type therefore batches 100 roots
from a dump the indexer imported, and 10 from a live endpoint, which other
users share and which may fail on larger queries.

`EXTRACTION_BATCH_SIZE` and `EXTRACTION_CONCURRENCY` set the batch size and the
concurrent queries for every type, and `EXTRACTION_TUNING` per type. The batch
size applies to imported dumps only; a live endpoint, the registry included,
always takes 10 roots per query:

```sh
--env EXTRACTION_CONCURRENCY=4 \
--env EXTRACTION_TUNING='{"CreativeWork": {"batchSize": 200}}'
```

An imported QLever answers as many queries at once as the busiest stage sends,
up to 4 (its `--num-simultaneous-queries`). The queries share
`QLEVER_MEMORY_MAX_SIZE`; the `4G` default was measured to suffice for 8
queries of 100 roots each. A name the mounted schema does not declare fails the
boot.

## Restricted root types

By default every instance of a root type’s class is indexed. To index only part
of the selected datasets, give `RESTRICT_ROOTS` a SPARQL graph pattern per type,
keyed by the type’s name. The pattern is added to the type’s root selection, so
`?root` binds each candidate:

```sh
--env RESTRICT_ROOTS='{"CreativeWork": "?root <https://schema.org/about> <http://vocab.getty.edu/aat/300000000>"}'
```

Write IRIs in full: the query declares no prefixes, so `schema:about` does not
parse. The restriction applies to that type in every selected dataset. Other types are
indexed whole. A root the pattern leaves out is never extracted, so the
collection, and every facet count over it, holds only matching roots. A kept
document may still reference a left-out root, such as a person who is the
creator of a work.

Restriction is deployment configuration: the same schema module serves a
deployment that indexes everything and one that indexes a subset. A name the
mounted schema does not declare, a type in `REGISTRY_ROOT_TYPES` (it describes
the dataset, not its records), a pattern that does not mention `?root` or one
that does not parse fails the boot. With `PROVENANCE_FILE`, changing a
restriction re-indexes every dataset: the restrictions are part of the version
skips are keyed by.

## Stored filters

To mark the documents that belong to a named subset, mount a JSON file and
name it in `STORED_FILTERS_FILE`:

```json
[
  {
    "type": "CreativeWork",
    "value": "https://example.org/selections/pottery",
    "filter": {
      "op": "a_contains",
      "args": [{ "property": "about" }, ["https://example.org/terms/pottery"]]
    }
  }
]
```

Every `CreativeWork` whose `about` holds that term gets the value in the field
its type declares `from: 'matchedFilters'`. The filter is CQL2 JSON;
[`@lde/search`](./search.md#stored-filters) lists what it may contain.

An entry may also hold a `metadata` key, for what another application shows
with the filter, such as its name:

```json
"metadata": { "name": "Pottery" }
```

The indexer does not read it, and changing it re-indexes nothing.

Unlike `RESTRICT_ROOTS`, this leaves the index whole: one index serves every
subset and the full set. A file that cannot be read, is not JSON, or holds a
filter the mounted schema cannot serve fails the boot. A changed file takes
effect at the next run. With `PROVENANCE_FILE`, it re-indexes every dataset:
the filters are part of the version skips are keyed by.

## The QLever import path

By default the indexer serves only datasets that publish a live SPARQL
endpoint (the pipeline’s endpoint-only default). `QLEVER_MODE` enables the
import path: data dumps are downloaded to `DATA_DIR` and imported into a
QLever instance the **pipeline itself controls**
([ADR 16](../decisions/0016-ship-the-search-indexer-as-a-config-driven-image)
explains why a statically-declared QLever service cannot work). There are two
modes.

### Docker mode

`QLEVER_IMAGE` alone, or `QLEVER_MODE=docker` with it, runs one sibling
container per dataset, spawned over the Docker socket. That requires:

- the Docker socket mounted into the indexer container
  (`--volume /var/run/docker.sock:/var/run/docker.sock`), plus a group grant
  to reach it as the image’s non-root user
  (`--group-add $(stat -c %g /var/run/docker.sock)`);
- `DATA_DIR` on a volume whose **host path is identical** for the indexer and
  the spawned QLever containers – the pipeline passes `DATA_DIR` as a bind
  mount to a sibling container, where it resolves against the host.

How the indexer reaches the QLever it spawned depends on where the indexer
itself runs:

- **On the host** (`npx @lde/search-indexer` with Docker available): leave
  `QLEVER_NETWORK` unset. QLever’s port is published on the host and
  addressed as `localhost`.
- **In a container on a bridge network** (the `docker compose` default): set
  `QLEVER_NETWORK` to a network the indexer is attached to. QLever joins that
  network and is addressed by container name (`qlever-<network>`) instead – a
  containerized indexer’s `localhost` is its own network namespace, so it
  cannot reach a host-published port. Alternatively, run the indexer with
  `network_mode: host` and leave `QLEVER_NETWORK` unset.

`QLEVER_NETWORK` must name a network the indexer container is actually
attached to – for compose, the prefixed name Docker creates (e.g.
`myproject_default`), not the short service-file name. A wrong or unattached
network is not caught at boot: each dataset imports fully, then fails when
the endpoint never becomes reachable. And run at most one indexer per
network – the QLever container name is derived from the network, so two
indexers sharing one would remove each other’s QLever.

This mode does not work on container runtimes without a Docker socket, such
as containerd-based Kubernetes. Use remote mode there.

### Memory for queries

`QLEVER_MEMORY_MAX_SIZE` sets QLever’s `--memory-max-size`: the memory it may
reserve for answering queries, `4G` by default. QLever does not let a query
run past it. It refuses the query with an HTTP 500, such as “Tried to allocate
8 MB, but only 5.8 MB were available”, and the stage that sent it fails for
that dataset.

What a query reserves depends on how QLever plans it, not only on how much it
returns. A plan that evaluates many operations lazily reserves memory for each
of them, so a query can exhaust `4G` while the process uses a fraction of that.
Raise the value when an import succeeds but its stages are refused this way.
In remote mode, keep it below the sidecar’s memory limit, so that QLever
refuses a query instead of being killed for it.

### Remote mode

`QLEVER_MODE=remote` runs QLever in a sidecar of the indexer’s pod, through
the task agent of [`@lde/task-runner-http`](./task-runner-http); see
[remote mode](./sparql-qlever#remote-mode) for why. The pod sets the sidecar’s
image, so `QLEVER_IMAGE` and `QLEVER_NETWORK` are rejected in this mode.

Mount the data volume at `DATA_DIR` in both the indexer and the sidecar. Set
the pod up as in the [Kubernetes example](./task-runner-http#kubernetes), with
the indexer image as the pipeline container and these variables on it:

```yaml
env:
  - { name: QLEVER_MODE, value: remote }
  - { name: DISTRIBUTION_SOURCES, value: 'dump,endpoint' }
  - { name: DATA_DIR, value: /data }
```

The image runs as uid 1000, which matches the example’s `runAsUser`.

## Building the image

The image is built from the workspace’s own outputs – the compiled package,
the same-commit builds of its `@lde/*` dependencies and a pruned lockfile –
never from npm, so it exists for any commit
([ADR 15](../decisions/0015-ship-the-served-search-api-as-a-docker-image-built-from-the-workspace)):

```sh
npx nx run @lde/search-indexer:docker:build   # → packages-search-indexer
npx nx run @lde/search-indexer:docker:smoke   # boots it with --check
```

CI runs `docker:smoke` for affected PRs; each release rebuilds and pushes
`ghcr.io/ldelements/search-indexer:<version>` (`.github/workflows/docker.yml`).

The runtime stage is `gcr.io/distroless/nodejs24-debian12` – the Node binary
and the libraries it links, with no shell, no npm and no package manager – and
the install stage drops npm’s cache and every `*.map` and `*.d.ts` under
`node_modules`, none of which Node reads. Together they take about a third
off the compressed image. The missing shell is the
trade: `docker exec <container> sh` no longer works, so inspect a running
container with `docker cp`, or mount its volumes into a shell-bearing image.
The entrypoint is the CLI itself, so `docker run … --check` reaches it.

## Programmatic use

The bin is a thin wrapper over the exported API, usable in tests or a custom
boot:

```ts
import {
  configFromEnvironment,
  createSearchIndexer,
} from '@lde/search-indexer';

const pipeline = await createSearchIndexer(configFromEnvironment(process.env));
await pipeline.run();
```

The configuration types are exported too: `IndexerConfig` (what
`configFromEnvironment` produces) and its parts `TypesenseConnection`,
`ProvenanceConfig` (`PROVENANCE_FILE` + `PIPELINE_VERSION`) and `QleverConfig`
(the QLever import path).

## Add a transform

The one thing configuration cannot express is domain behaviour: correcting the
data a publisher ships, minting a quad it does not, dropping one it should not.
Pass it as a `QuadTransform` per root type, keyed by the type’s `name`:

```ts
import {
  configFromEnvironment,
  createSearchIndexer,
} from '@lde/search-indexer';

const pipeline = await createSearchIndexer(configFromEnvironment(process.env), {
  transforms: { Object: [dropSelfReferences] },
});
await pipeline.run();
```

That is the whole cost of adding behaviour. Dataset selection, the QLever
import path, registry-sourced root types, collection naming, provenance and the
console reporter stay wired, and the transform is attached to the type’s
generated reader – so the reader’s subject variable and the stage’s root
variable cannot fall out of step. A key the mounted schema does not declare
throws at boot rather than attaching nothing and shipping an unenriched
collection.

One rule the type system cannot state: **a field a transform fills must still
declare a `path`.** Projection skips a field with neither a `path` nor a
`derive`, so a transform-minted IR Alias is otherwise never read and the field
ships empty.

The same rule bites once more where a root type declares a
[document key](./search#document-key): **a transform that replaces a root’s
quads must re-emit the key field.** The key is read off the projected frame like
any other field, so a replaced root that drops it is keyed on its node IRI
instead – and every reference to it, which is keyed independently, then points
at a document that was never written. A transform that only adds quads never
meets _this_ rule.

An adding transform has its own version of the same trap, because **a transform
is attached to one type’s reader**, and a reference’s key is read in the
_referring_ type’s extraction query. Mint key candidates on `Place` – a
reconciliation step adding `schema:sameAs` – and `Place` documents are keyed on
them, while the `CreativeWork` stage’s hop still runs against the untransformed
endpoint, finds nothing, and stores the publisher’s node IRI. Every reference
then points at a document that was never written. Where a transform supplies key
candidates rather than repairing them, attach it to **every type that references
the keyed one** as well, or supply them upstream (in the import, or in a reader
of your own) so both queries see them.

## Replace JSON-LD contexts

The QLever import path converts JSON-LD distributions to N-Quads, fetching
every remote `@context` as it goes. To answer some contexts yourself – for
example Schema.org’s, whose live context no longer types `license` or dates –
pass `replaceJsonLdContext`. It is called with each context URL and returns the
document to use instead, or `undefined` to fetch it:

```ts
import ndeContext from './nde-context.json' with { type: 'json' };

const pipeline = await createSearchIndexer(configFromEnvironment(process.env), {
  replaceJsonLdContext: (url) =>
    new URL(url).host === 'schema.org' ? ndeContext : undefined,
});
```

It has no effect without a configured QLever. When composing the pipeline
yourself, pass the same function as the second argument of
`distributionResolverFrom`. See
[JSON-LD contexts](./sparql-qlever#json-ld-contexts) for the details, including
which cached conversions it does not reach.

## Compose it yourself

Reach for this only when the deployment needs something `createSearchIndexer`
has no answer for – a non-SPARQL reader, a root selector that is not by class,
another engine – and compose `searchStages`, `searchIndexWriter` and `Pipeline`
directly. Adding a transform is **not** such a case; that is `transforms` above.

The three pieces `createSearchIndexer` composes are exported, so this route
costs the bespoke part rather than a copy of the wiring:

- `datasetSelectorFrom(config)` – the dataset selection, from a registry or a local directory;
- `distributionResolverFrom(config, replaceJsonLdContext?)` – the QLever
  import path when `QLEVER_MODE` or `QLEVER_IMAGE` is set, `undefined`
  otherwise (the pipeline’s endpoint-only default);
- `writerFactoryFrom(client, config)` – the rebuild writer per root type, its
  collection named and prefixed as configured and its untagged text stemmed in
  `DEFAULT_LOCALE`.

```ts
import { Pipeline, SparqlConstructReader } from '@lde/pipeline';
import { ConsoleReporter } from '@lde/pipeline-console-reporter';
import { loadSchemaModule } from '@lde/search/module';
import { searchIndexWriter, searchStages } from '@lde/search-pipeline';
import {
  configFromEnvironment,
  datasetSelectorFrom,
  distributionResolverFrom,
  writerFactoryFrom,
} from '@lde/search-indexer';
import { Client } from 'typesense';

const config = configFromEnvironment(process.env);
const { schema } = await loadSchemaModule(config.schemaModulePath);
const client = new Client({
  nodes: [
    {
      host: config.typesense.host,
      port: config.typesense.port,
      protocol: config.typesense.protocol,
    },
  ],
  apiKey: config.typesense.apiKey,
});
const objectType = schema.get('https://example.org/Object')!;

const pipeline = new Pipeline({
  datasetSelector: datasetSelectorFrom(config),
  distributionResolver: distributionResolverFrom(config),
  stages: searchStages({
    schema,
    types: [
      {
        searchType: objectType,
        rootVariable: 'root',
        itemSelector: myBespokeSelector,
        // Own reader: attach transforms to it as data, `{ reader, transform }`.
        readers: { reader: myNonSparqlReader, transform: [myTransform] },
      },
    ],
  }),
  writers: searchIndexWriter({
    schema,
    writerFor: writerFactoryFrom(client, config),
  }),
  // Composing by hand means restating these: they are wired by
  // `searchIndexerPipeline`, which this route bypasses, and silently absent if
  // forgotten.
  reporter: new ConsoleReporter(),
});
await pipeline.run();
```

Note what the last argument buys back. `createSearchIndexer` also passes
`registryTypes` (from `REGISTRY_ROOT_TYPES`), `provenanceStore` and
`pipelineVersion` (from `PROVENANCE_FILE` + `PIPELINE_VERSION`, through
`pipelineVersionFrom`, which adds the collection definitions for a blue-green
rebuild) into `searchIndexerPipeline`. This route bypasses that function, so each is absent
until restated – with no error, just a run that reports nothing, skips nothing
and reads registry types from the wrong place. That is the cost of leaving the
convenience, and the reason `transforms` exists rather than sending every
deployment here.
