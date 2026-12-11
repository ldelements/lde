# 49. Derive the stored pipeline version from what decides the output

Date: 2026-12-11

## Status

Proposed

## Context

A pipeline with a provenance store skips a dataset when its source fingerprint
and its `pipelineVersion` both match the record of its last run. The consumer
declares `pipelineVersion` and rotates it on releases that change output.

Two inputs decide the output without a consumer release
([#1165](https://github.com/ldelements/lde/issues/1165)):

- shapes loaded at run time, such as a `shacl.ttl` read from a branch;
- the `@lde/*` packages, which a dependency bump updates without a release.

Neither rotates the version, so an unchanged dataset keeps the output of
older logic indefinitely. In the Dataset Knowledge Graph, 37 of 48 datasets
kept SHACL reports with violations that current shapes and packages no longer
find.

## Decision

The pipeline stores `pipelineVersion` followed by `+logic=` and a SHA-256 over
the stage tree in run order, sub-stages included. For each stage it covers:

- its name;
- its optional `fingerprint`, a string the code that builds the stage sets;
- its validator’s `fingerprint()`, a method every `Validator` must implement.

Keeping the tree and its order means that reordering or nesting stages, or
moving a validator to another stage, also reprocesses.

`shouldReprocess`, `ProcessingRecord` and the stores stay as they were: the
combined value goes into the existing `pipelineVersion` field, keeping the
declared version readable at its start.

The pipeline computes the value once per run, before selecting datasets, so
the skip check and the record write use the same one. A validator that cannot
fingerprint fails the run, like a store whose `check` fails: comparing against
a partial value would either skip wrongly or reprocess everything.

`ShaclValidator` hashes its loaded shapes with RDFC-1.0, through the
`canonicalHash` that `@lde/change-detection` now exports, together with
`conformanceDisallows`. It hashes the shapes it
validates with, so a file that changes during a run cannot be hashed in one
version and applied in another. `shaclSampleStages` sets each stage’s
fingerprint from the queries it generates, the sample size, the namespace
aliases and `onInvalid`.

No package version goes into the hash. A fingerprint describes the logic a
stage or validator applies – its shapes, queries and options – not the code
that applies them.

`fingerprint()` is required rather than optional so that a decorator, such as
the sampler’s alias-normalizing wrapper, cannot drop it without the compiler
noticing.

## Consequences

- Changing shapes, or a sampler’s queries or options, reprocesses every
  dataset on the next run, without a consumer release. Packages that generate
  stages without a fingerprint, such as `@lde/pipeline-void` and
  `@lde/search-pipeline`, still need a `pipelineVersion` rotation when their
  queries change, until they set one.
- Upgrading an `@lde/*` package reprocesses nothing. When a release changes
  output for the same shapes and queries – a fix in validation or
  serialization – the consumer rotates `pipelineVersion` to apply it to
  unchanged datasets.
- A shapes graph that RDFC-1.0 cannot canonicalize within its work limit fails
  the run. The alternative, a hash that changes on every load, would silently
  reprocess everything on every run.
- Adding, removing or renaming a stage reprocesses every dataset, as it should.
- The first run after upgrading reprocesses every dataset once, because the
  stored versions lack the hash.
- A custom `Validator` must implement `fingerprint()`; a breaking change.
- Rejected: hashing the shapes file’s bytes. Reformatting would reprocess
  everything, and it would mean fetching the file a second time.
- Rejected: fingerprinting package versions only. A shapes change would then
  still need a release.
- Rejected: adding package versions to the hash. `@lde/pipeline` alone released
  about four times a week in late 2026, and most releases do not change a
  given consumer’s output, so every dependency bump would reprocess every
  dataset of every consumer.
