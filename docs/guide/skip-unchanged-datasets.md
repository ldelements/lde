# Skip unchanged datasets

A pipeline that runs on a schedule wastes most of its time reprocessing datasets that haven’t changed. This guide shows how to give the pipeline a per-dataset memory – a **provenance store** – so a run skips datasets whose source and pipeline are both unchanged.

## Configure a provenance store

Skipping is opt-in: pass a `provenanceStore` and a `pipelineVersion` to the `Pipeline`. For pipelines that run without a triplestore, `FileProvenanceStore` persists records to a single JSON file:

```typescript
import { FileProvenanceStore, Pipeline } from '@lde/pipeline';

const pipeline = new Pipeline({
  // …
  provenanceStore: new FileProvenanceStore({
    path: './state/provenance.json',
  }),
  pipelineVersion: 'v3',
});
```

The file must sit on a durable volume so it survives across runs, and is safe for a single writer only – concurrent pipeline processes writing the same file lose each other’s updates. Its directory must be writable by the user the pipeline runs as: the pipeline probes this with a real write at the start of the run, so a read-only or root-owned mount fails loudly instead of silently disabling skipping.

## How the skip decision works

For each dataset the pipeline probes its distributions, derives a **source-change fingerprint** – no body download – reads the stored record, and skips **before paying the import cost** when both change fields match:

```
skip iff  recorded.sourceFingerprint === current.sourceFingerprint
     AND  recorded.pipelineVersion   === current.pipelineVersion
```

The fingerprint combines two signals:

- **Modification date**: the most recent of the dataset description’s declared `dct:modified` and the artifact’s HTTP `Last-Modified` collected by the probe. Taking the maximum keeps a stale declared date from masking a newer upload – publishers routinely leave `dct:modified` behind – erring toward reprocessing rather than serving stale output.
- **Byte size**: the probe’s `Content-Length`, falling back to the declared `dcat:byteSize`.

When a dataset offers several data dumps, the fingerprint is that of the dump the import uses, so a change to another dump reprocesses nothing. Which dump that is follows a fixed ranking, not the order the dataset description lists them in: the importer’s format preference, then compression, then the access URL. If a better-ranked dump failed to import, a change to it does reprocess the dataset, as it might import now (see [Source-change fingerprint](../reference/pipeline#source-change-fingerprint)).

A live SPARQL endpoint exposes neither signal, so endpoint-backed datasets are always reprocessed; the same goes for a data dump whose probe yields no usable date or size. Malformed metadata – an unparseable date, a non-numeric length – is treated as absent rather than corrupting the fingerprint.

The downloader reuses the same modification date as its change signal: a cached dump file at least as new as that date is not downloaded again. The skip layer and the download layer agree by construction, so there is no separate cache state to store or invalidate.

A dataset that **failed** but whose source is unchanged is recorded as `'failed'` and skipped on later runs, so a deterministically failing import is not retried every run. With a writer that discards on abort (see below) a failed dataset is retried on every run instead: a build from zero rolls it back, so the destination lacks it.

## When a record is written

A dataset’s record is written when the dataset is done, so a run that stops
halfway keeps what it finished. The exception is a writer whose `abort`
discards everything the run wrote (`RunWriter.discardsOnAbort`), such as a
Blue/green search rebuild: its records are written once the run has committed.
Otherwise an aborted run would leave records for datasets the destination
never received, and the next run would skip them.

## What counts as a pipeline change

The stored version is not only your `pipelineVersion`. The pipeline adds what else decides its output, and a change to any of it reprocesses every dataset on the next run:

- the stages in run order, sub-stages included;
- the name of every stage, and its `fingerprint` when it has one – [`@lde/pipeline-shacl-sampler`](../reference/pipeline-shacl-sampler) sets one from the queries it generates and its options;
- the `fingerprint()` of every stage’s validator – [`ShaclValidator`](../reference/pipeline-shacl-validator) hashes the shapes it loaded, so editing a shapes file you load at run time revalidates every dataset.

So changing the shapes needs no release of your own. Package versions are not part of it: upgrading an `@lde/*` package reprocesses nothing by itself, so a routine dependency bump does not redo every dataset. Other packages that generate stages, such as `@lde/pipeline-void` and `@lde/search-pipeline`, set no fingerprint yet.

## Rotate the pipeline version when your own logic changes

`pipelineVersion` is yours and opaque to LDE: rotate it on releases that change output in ways the list above does not cover: your own readers, queries or transforms, and an upgrade of an `@lde/*` package whose release notes say its output changed. After a rotation, every dataset reprocesses on the next run. The option is required when a `provenanceStore` is configured – a skip-enabled pipeline without a version would silently freeze its output.

## Skip with a Blue/green search rebuild

A [Blue/green rebuild](../reference/search-typesense#skipping-unchanged-datasets)
builds a fresh collection every run, so with skipping enabled it starts from a
copy of the live one. The search indexer needs only `PROVENANCE_FILE` and
`PIPELINE_VERSION` beside `REBUILD_MODE=blue-green`.

## Use a triplestore-backed store

When your pipeline output is bulk-loaded into a read-only triplestore (e.g. [QLever](https://github.com/ad-freiburg/qlever)), use `FileLoadedSparqlProvenanceStore` instead – a _SPARQL_ store whose contents are _file-loaded_: it reads records through SPARQL queries against the live endpoint and writes them as [PROV-O](https://www.w3.org/TR/prov-o/) N-Quads files to be bulk-loaded together with the next run’s output:

```typescript
import { FileLoadedSparqlProvenanceStore } from '@lde/pipeline';

const store = new FileLoadedSparqlProvenanceStore({
  queryEndpoint: new URL('http://localhost:7001/sparql'),
  pipelineIri: new URL('https://example.org/pipelines/my-pipeline'),
  outputDir: './provenance',
});
```

Records are scoped by `pipelineIri` (used as the named graph), so multiple pipelines can share one triplestore without colliding. Because the endpoint is read-only, a run’s records take effect only after the next bulk-load into the triplestore – until then, the skip decision still reads the previously loaded records. See the [@lde/pipeline README](../reference/pipeline#provenance-store) for the full details.
