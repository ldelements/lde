## 0.30.0 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.56.0

## 0.29.2 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.55.1

## 0.29.1 (2026-12-11)

### 🩹 Fixes

- **pipeline-shacl-sampler:** fetch every target shape's path chains in each sample ([#1172](https://github.com/ldelements/lde/pull/1172))

## 0.29.0 (2026-12-11)

### 🚀 Features

- ⚠️  **pipeline:** reprocess datasets when shapes or stage queries change ([#1170](https://github.com/ldelements/lde/pull/1170))

### ⚠️  Breaking Changes

- **pipeline:** reprocess datasets when shapes or stage queries change  ([#1170](https://github.com/ldelements/lde/pull/1170))
  Validator requires fingerprint(): Promise<string>; custom
  validators must implement it. The first run after upgrading reprocesses every dataset.
  * test(pipeline-shacl-sampler): build fingerprint variants in parallel
  - Keep the test within the default timeout on slower CI runners
  * feat(pipeline): leave package versions out of the logic hash
  - Drop the @lde/pipeline, sampler and validator versions from the stored logic hash,
    so a dependency bump no longer reprocesses every dataset
  - Keep shapes, queries and options as what decides reprocessing
  - Document rotating pipelineVersion for an upgrade that changes output,
    and record the rejected alternative in the ADR
  - Lower the sampler coverage thresholds to match the removed lines
  * fix(pipeline): hash the stage tree in order and load shapes once
  - Hash stages in run order with their sub-stages and each stage's validator fingerprint,
    so reordering, nesting or moving a validator reprocesses
  - Cache the shapes load itself, so concurrent fingerprints share one load
  - Treat an empty excludeResources fragment like none in the sampler fingerprint
  - Correct docs and JSDoc that still listed package versions in the hash
  - Document that a long-lived process needs a new ShaclValidator per run
  - Name canonicalHash in CanonicalizationLimitError and place it above private symbols
  * test(pipeline-shacl-sampler): build the fingerprint baseline once and test each variant alone
  - Each shaclSampleStages call parses the shapes file and takes about a second on CI,
    so seven calls in one test exceeded the timeout
  - Cover an empty excludeResources fragment matching none"
  A	docs/decisions/0049-derive-the-stored-pipeline-version-from-what-decides-the-output.md
  M	docs/guide/skip-unchanged-datasets.md
  M	docs/guide/validate-pipeline-output.md
  M	docs/reference/change-detection.md
  M	docs/reference/pipeline-shacl-sampler.md
  M	docs/reference/pipeline-shacl-validator.md
  M	docs/reference/pipeline.md
  M	package-lock.json
  M	packages/change-detection/src/detectChange.ts
  M	packages/change-detection/test/detectChange.test.ts
  M	packages/pipeline-shacl-sampler/src/sampleStages.ts
  M	packages/pipeline-shacl-sampler/test/sampleStages.test.ts
  M	packages/pipeline-shacl-sampler/vite.config.ts
  M	packages/pipeline-shacl-validator/package.json
  M	packages/pipeline-shacl-validator/src/shacl-validator.ts
  M	packages/pipeline-shacl-validator/test/shacl-validator.test.ts
  M	packages/pipeline-shacl-validator/tsconfig.lib.json
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/provenance/record.ts
  M	packages/pipeline/src/stage.ts
  M	packages/pipeline/src/validator.ts
  M	packages/pipeline/test/pipeline.test.ts
  M	packages/pipeline/test/stage.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-pipeline/test/search-indexer-pipeline.test.ts

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.55.0

## 0.28.1 (2026-12-11)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.54.1

## 0.28.0 (2026-12-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.54.0
- Updated @lde/dataset to 0.11.0

## 0.27.0 (2026-12-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.53.0

## 0.26.1 (2026-12-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.52.1

## 0.26.0 (2026-12-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.52.0

## 0.25.3 (2026-11-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.51.2

## 0.25.2 (2026-11-24)

### 🩹 Fixes

- **pipeline-shacl-sampler:** sample instances that use the shape’s paths first ([#1115](https://github.com/ldelements/lde/pull/1115))

## 0.25.1 (2026-11-20)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.51.1

## 0.25.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.51.0

## 0.24.3 (2026-11-16)

### 🩹 Fixes

- **search-pipeline:** order the roots selectByClass pages through ([#1076](https://github.com/ldelements/lde/pull/1076))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.50.3

## 0.24.2 (2026-11-15)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.50.2

## 0.24.1 (2026-11-14)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.50.1

## 0.24.0 (2026-11-14)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.50.0

## 0.23.0 (2026-11-13)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.49.0

## 0.22.0 (2026-11-13)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.48.0

## 0.21.0 (2026-11-11)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.47.0

## 0.20.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.46.0

## 0.19.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.45.0

## 0.18.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.44.0

## 0.17.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.43.0

## 0.16.1 (2026-11-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.42.1
- Updated @lde/dataset to 0.10.1

## 0.16.0 (2026-11-05)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.42.0

## 0.15.0 (2026-11-03)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.41.0
- Updated @lde/dataset to 0.10.0

## 0.14.1 (2026-10-31)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.40.1

## 0.14.0 (2026-10-30)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.40.0
- Updated @lde/dataset to 0.9.0

## 0.13.3 (2026-10-28)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.39.3

## 0.13.2 (2026-10-27)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.39.2

## 0.13.1 (2026-10-27)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.39.1

## 0.13.0 (2026-10-26)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.39.0

## 0.12.1 (2026-10-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.38.1

## 0.12.0 (2026-10-16)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.38.0

## 0.11.0 (2026-10-15)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.37.0
- Updated @lde/dataset to 0.8.0

## 0.10.9 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.9
- Updated @lde/dataset to 0.7.10

## 0.10.8 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.8

## 0.10.7 (2026-09-21)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.7

## 0.10.6 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.6

## 0.10.5 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.5

## 0.10.4 (2026-08-31)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.4

## 0.10.3 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.3

## 0.10.2 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.2

## 0.10.1 (2026-08-21)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.1

## 0.10.0 (2026-08-14)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.36.0

## 0.9.6 (2026-08-07)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.6

## 0.9.5 (2026-08-07)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.5

## 0.9.4 (2026-07-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.4

## 0.9.3 (2026-07-24)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.3
- Updated @lde/dataset to 0.7.9

## 0.9.2 (2026-07-24)

### 🩹 Fixes

- **pipeline:** count fetched rows for selector pagination ([#653](https://github.com/ldelements/lde/pull/653))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.2

## 0.9.1 (2026-07-24)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.1

## 0.9.0 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.35.0

## 0.8.4 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.4

## 0.8.3 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.3

## 0.8.2 (2026-07-17)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.2

## 0.8.1 (2026-07-12)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.1

## 0.8.0 (2026-07-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.0

## 0.7.4 (2026-07-08)

### 🚀 Features

- **pipeline-void:** merge namespace-alias variants into one VoID partition ([#568](https://github.com/ldelements/lde/pull/568), [#334](https://github.com/ldelements/lde/issues/334))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.4

## 0.7.3 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.3

## 0.7.2 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.2

## 0.7.1 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.1

## 0.7.0 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.0

## 0.6.0 (2026-07-07)

### 🚀 Features

- ⚠️  **pipeline:** transaction-aware Writer and the Executor→Reader rename ([#559](https://github.com/ldelements/lde/pull/559))

### ⚠️  Breaking Changes

- **pipeline:** transaction-aware Writer and the Executor→Reader rename  ([#559](https://github.com/ldelements/lde/pull/559))
  ‘Executor’ is now ‘Reader’ and its ‘execute()’ method
  is ‘read()’. Renamed accordingly: SparqlConstructExecutor →
  SparqlConstructReader, SparqlConstructExecutorOptions →
  SparqlConstructReaderOptions, ExecuteOptions → ReadOptions,
  ExecutorContext → ReaderContext, AttachedExecutor → AttachedReader (its
  ‘executor’ property → ‘reader’), StageExecutors → StageReaders, and
  StageOptions.executors → StageOptions.readers. @lde/pipeline-void
  re-exports the renamed types.
  * feat(pipeline)!: make the Writer transaction-aware
  A Writer is now a factory of per-run transactions: Pipeline.run opens
  one run (openRun(context) → RunWriter), writes every dataset through it,
  and ends it with exactly one commit() or abort(error) – the home of
  run-level lifecycle such as alias swaps, deletion sweeps and cross-pod
  locks. The pipeline never branches on the writer’s update mode. Stages
  write through the narrower DatasetWriter, so a stage can never commit or
  abort the run. RunContext carries runId, startedAt, selectedSources()
  (complete by commit time, including datasets skipped as unchanged) and
  the provenance store. Lifecycle-free destinations wrap a per-dataset
  write with the new perDatasetWriter() helper.
  FileWriter and SparqlUpdateWriter keep per-run state (open files,
  cleared graphs) in the run, so re-running a pipeline on the same writer
  instance replaces output instead of appending – previously a latent bug.
  FileWriter.commit finalizes files still open; abort discards temp
  output. Chained (sub-stage) scratch FileWriters are now flushed before
  their output is resolved. ShaclValidator opens one long-lived run per
  report writer. See docs/decisions/0006.
  BREAKING CHANGE: Writer’s per-dataset write/flush/reset moved to the
  RunWriter returned by the new openRun(context); custom writers implement
  openRun or wrap their per-dataset write with perDatasetWriter(). Generic
  payload: Writer<Item = Quad>. Stage.run now takes a DatasetWriter.
  * refactor(pipeline): tighten the run-transaction internals
  Review cleanups on the transactional Writer:
  - Fan-out commits run concurrently (mirroring abort): destinations are
    independent, so their alias swaps and sweeps – the slowest part of a
    run – no longer queue behind each other. Both share one
    settleBranches helper that rethrows the first failure after every
    branch had its chance.
  - A chained stage’s scratch run is now bracketed like any other run:
    committed on success, aborted on failure – so a failing chained stage
    no longer leaves a stale temp file behind.
  - RunWriter.commit documents the driver contract: every written dataset
    is flushed before commit, so commit-time unflushed writes only occur
    under direct use and should be finalized non-destructively.
  - perDatasetWriter forwards flush/reset with bind instead of manual
    wrapper closures.
  * refactor(pipeline)!: drop the unused perDatasetWriter helper
  No production caller existed – every in-repo destination turned out to
  want real run lifecycle behaviour – so the helper was pure API surface.
  A destination without run-level state implements the same contract with
  a five-line openRun returning no-op commit/abort, as SparqlUpdateWriter
  shows. Coverage thresholds re-baselined after removing fully covered
  code. See docs/decisions/0006."
  M	README.md
  A	docs/decisions/0006-make-the-writer-transaction-aware.md
  M	packages/pipeline-shacl-sampler/src/sampleStages.ts
  M	packages/pipeline-shacl-validator/README.md
  M	packages/pipeline-shacl-validator/src/shacl-validator.ts
  M	packages/pipeline-shacl-validator/test/shacl-validator.test.ts
  M	packages/pipeline-void/README.md
  M	packages/pipeline-void/src/index.ts
  M	packages/pipeline-void/src/stage.ts
  M	packages/pipeline-void/src/uriSpaceTransform.ts
  M	packages/pipeline-void/src/vocabularyTransform.ts
  M	packages/pipeline-void/test/uriSpaceTransform.test.ts
  M	packages/pipeline-void/test/vocabularyTransform.test.ts
  M	packages/pipeline-void/test/voidStages.test.ts
  M	packages/pipeline/README.md
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/provenance/fileLoadedSparqlProvenanceStore.ts
  M	packages/pipeline/src/sparql/index.ts
  R088	packages/pipeline/src/sparql/executor.ts	packages/pipeline/src/sparql/reader.ts
  M	packages/pipeline/src/sparql/selector.ts
  M	packages/pipeline/src/sparql/values.ts
  M	packages/pipeline/src/stage.ts
  M	packages/pipeline/src/writer/fileWriter.ts
  M	packages/pipeline/src/writer/sparqlUpdateWriter.ts
  M	packages/pipeline/src/writer/writer.ts
  M	packages/pipeline/test/pipeline.test.ts
  R088	packages/pipeline/test/sparql/executor.test.ts	packages/pipeline/test/sparql/reader.test.ts
  M	packages/pipeline/test/sparql/selector.test.ts
  M	packages/pipeline/test/stage.test.ts
  M	packages/pipeline/test/writer/fileWriter.test.ts
  M	packages/pipeline/test/writer/sparqlUpdateWriter.test.ts
  M	packages/pipeline/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.32.0

## 0.5.5 (2026-06-26)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.5
- Updated @lde/dataset to 0.7.8

## 0.5.4 (2026-06-26)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.4

## 0.5.3 (2026-06-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.3

## 0.5.2 (2026-06-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.2

## 0.5.1 (2026-06-25)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.1

## 0.5.0 (2026-06-22)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.31.0

## 0.4.23 (2026-06-19)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.22

## 0.4.22 (2026-06-18)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.21

## 0.4.21 (2026-06-18)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.20

## 0.4.20 (2026-06-17)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.19

## 0.4.19 (2026-06-17)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.18

## 0.4.18 (2026-06-17)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.17

## 0.4.17 (2026-06-16)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.16

## 0.4.16 (2026-06-15)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.15

## 0.4.15 (2026-06-15)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.14
- Updated @lde/dataset to 0.7.7

## 0.4.14 (2026-06-15)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.13
- Updated @lde/dataset to 0.7.6

## 0.4.13 (2026-06-11)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.12

## 0.4.12 (2026-06-11)

### 🚀 Features

- **pipeline-shacl-sampler:** add excludeResources hook to subtract resources from samples ([#453](https://github.com/ldelements/lde/pull/453))

## 0.4.11 (2026-06-11)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.11

## 0.4.10 (2026-06-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.10

## 0.4.9 (2026-06-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.9
- Updated @lde/dataset to 0.7.5

## 0.4.8 (2026-06-10)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.8

## 0.4.7 (2026-06-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.7

## 0.4.6 (2026-06-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.6

## 0.4.5 (2026-06-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.5

## 0.4.4 (2026-06-01)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.4

## 0.4.3 (2026-05-28)

### 🚀 Features

- **pipeline:** adaptive per-endpoint SPARQL timeouts ([#421](https://github.com/ldelements/lde/pull/421), [#419](https://github.com/ldelements/lde/issues/419))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.3

## 0.4.2 (2026-05-27)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.2

## 0.4.1 (2026-05-27)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.1

## 0.4.0 (2026-05-27)

### 🚀 Features

- ⚠️  **pipeline-shacl-validator:** composable reportWriters in place of reportDir ([#408](https://github.com/ldelements/lde/pull/408))

### ⚠️  Breaking Changes

- **pipeline-shacl-validator:** composable reportWriters in place of reportDir  ([#408](https://github.com/ldelements/lde/pull/408))
  reportDir is no longer accepted and was required; pass
  `reportWriters: [new FileWriter({ outputDir: ... })]` to preserve the
  previous on-disk behaviour.
  * fix(pipeline-shacl-validator): restore ValidationResult.message and document writer ergonomics
  Address findings from a recall-biased code review of #408.
  - Restore ValidationResult.message when violations are routed to reportWriters,
    so the halt-mode error in Stage.validateBuffer (stage.ts:302) still points at
    the report destination instead of degrading to a context-free count.
  - README: actionable guidance for SparqlUpdateWriter named graphs (no per-call
    override exists, so route to a separate endpoint or wrap the writer).
  - README: warn about FileWriter filesystem collisions when main writer and
    report writer share outputDir; the old .validation.<ext> infix prevented this
    implicitly, the new ergonomics do not.
  - README: flag that an empty reportWriters default silently discards violation
    detail, so the trade-off is deliberate rather than surprising.

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.30.0

## 0.3.2 (2026-05-22)

### 🚀 Features

- **pipeline-shacl-sampler:** support namespace aliases ([#398](https://github.com/ldelements/lde/pull/398))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.29.2

## 0.3.1 (2026-05-21)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.29.1
- Updated @lde/dataset to 0.7.4

## 0.3.0 (2026-05-18)

### 🩹 Fixes

- **pipeline-shacl-sampler:** cap samples per class via maxResults ([c7c9fe8](https://github.com/ldelements/lde/commit/c7c9fe8))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.29.0

## 0.2.0 (2026-05-15)

### 🚀 Features

- **pipeline-shacl-sampler:** add per-class sampling stages derived from SHACL ([#381](https://github.com/ldelements/lde/pull/381))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.28.14