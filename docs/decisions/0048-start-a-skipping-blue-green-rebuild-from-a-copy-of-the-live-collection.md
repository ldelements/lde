# 48. Start a skipping Blue/green rebuild from a copy of the live collection

Date: 2026-12-09

## Status

Proposed

Extends [ADR 6 (Make the Writer transaction-aware)](./0006-make-the-writer-transaction-aware.md):
`RunWriter` gains `discardsOnAbort`.

## Context

A search deployment had to choose
([#933](https://github.com/ldelements/lde/issues/933)):

- **In-place** skips unchanged datasets, but writes into the live collection.
  A failed run leaves it partly updated, and a schema change that adds a
  reference or facet field needs the collections dropped by hand.
- **Blue/green** never serves a partial index and picks up schema changes by
  itself, but starts every run from an empty collection. A dataset skipped as
  unchanged would be missing after the swap, so `@lde/search-indexer` rejected
  `PROVENANCE_FILE` with `REBUILD_MODE=blue-green` and every run reprocessed
  every dataset.

A deployment that runs the indexer as a release hook needs both: a failed run
must leave the live index alone, and a nightly run should not rebuild what did
not change.

## Decision

### Copy the live collection

When the run’s `RunContext` carries a provenance store, `BlueGreenRebuild`
fills its fresh collection with a copy of the live one. On the copy a dataset
is finalized as In-place finalizes it, through code both writers share: a
successful dataset is swept of what the run did not rewrite, a failed one is
left as it was, and `commit` drops the datasets that left the selection before
it swaps the alias. `abort` drops the copy.

One difference: the copy sweeps a successful dataset at `commit`, In-place at
the dataset’s flush. `searchIndexWriter` flushes a dataset in every collection
and, when one of them fails it, flushes the others again as failed. An
In-place collection has swept by then. The copy has not, so every collection
of the swap still holds the dataset’s earlier documents.

No third `REBUILD_MODE` and no writer option: the combination was rejected
before, so allowing it changes no existing deployment.

### Copy only a collection of the same definition

Every collection the writer creates records a hash of its definition
(`collectionDefinitionHash`) in its Typesense `metadata`. The copy is taken
only when the live collection’s hash is the one this run would record.
Otherwise the run builds from zero, as before.

A run that builds from zero must reprocess every dataset, but the skip is the
pipeline’s decision and the copy is the writer’s. So the writer says when it
took no copy: its `RunWriter` sets `startsEmpty`, and the pipeline then skips
no dataset, whatever the records say. That covers a changed definition, a
first run, and a live collection that was dropped or lost while the provenance
file remained.

`@lde/search-indexer` also appends a hash over every root type’s definition to
`PIPELINE_VERSION` in blue-green mode, which was how the two agreed before
`startsEmpty`. A changed definition changes the version, and every record
stops matching.

### Copy by export and import

Typesense 30 clones a collection with its documents
(`POST /collections?src_name=…&copy_documents=true`). Tried against 30.2, the
clone ignores any field given in the request, so its reference fields keep
naming the live peer collections the run is about to supersede, and it drops
the `metadata`. The copy is therefore a fresh collection from the current
definition, filled by streaming the live collection’s JSONL export into
imports of `batchSize` documents. The bookkeeping columns travel unchanged, so
the copy answers every sweep as the original would. On 30.2 the export holds
the stored documents and nothing else: a keyed collection’s `referenced_by`
comes as the nested array without its flattened leaves, and a reference field
as the plain id. U+2028 and U+2029 are exported unescaped, so the lines are
split on `\n` only.

### Persist the records of a discarding writer at commit

The pipeline wrote a dataset’s processing record as soon as the dataset was
done. With a writer that drops its collection on abort, a run that processed a
dataset and then aborted left a record for output the live collection never
received. The next run skipped the dataset: stale documents when the copy was
taken, a missing dataset when the run built from zero after a schema change.

A `RunWriter` now says so with `discardsOnAbort`, and the pipeline holds such
a run’s records until `commit` has succeeded. Other writers keep the
per-dataset records, and with them the progress of a run that stops halfway.

A failed dataset is otherwise recorded under its source’s fingerprint and
skipped until the source changes. A build from zero rolls a failed dataset
back, and the next run would copy a collection that lacks it and skip it. So
for a discarding writer the pipeline records a failed dataset under a `null`
fingerprint, which never matches: it is retried on every run, as Blue/green
did before it could skip.

## Consequences

- `PROVENANCE_FILE` and `REBUILD_MODE=blue-green` can be combined. A change to
  what a `derive` or a transform writes still needs a `PIPELINE_VERSION`
  rotation.
- A run from zero still rolls a failed dataset back. Every run retries it
  while it keeps failing, so a dump that cannot be imported is tried again
  each run.
- A caller wiring `BlueGreenRebuild` and a provenance store by hand needs no
  `collectionDefinitionHash` in its pipeline version: a run that starts from
  zero reprocesses every dataset by itself.
- A Blue/green run that aborts keeps no records, so the next run reprocesses
  every dataset that had changed.
- A collection that exists but lost part of its documents is not noticed: the
  run copies what is there and skips what the file says is unchanged. Drop the
  collection, or rotate the pipeline version.
- In-place does not say when it starts empty. It could in the run that creates
  its collection, but if that run stops halfway, the next finds the collection
  there and skips the datasets the first never reached. After losing an
  In-place collection, rotate the pipeline version.
- Until the swap Typesense holds both collections in memory, as blue/green
  always did, and the copy costs an export and an import of the whole
  collection per run. For a large corpus that changes little, In-place stays
  the better mode.
- A declared dataset field must be facetable for a skipping Blue/green run, as
  for In-place; `openRun` throws otherwise.
- Rejected: holding every writer’s records until commit. It needs no flag, but
  an In-place or file-writing run that dies halfway would lose the records of
  the datasets it had finished, whose output is already at the destination.
- Rejected: letting the writer tell the pipeline to skip nothing this run. It
  would keep the engine’s hash out of the pipeline version, at the cost of a
  second way for a writer to steer the pipeline.
