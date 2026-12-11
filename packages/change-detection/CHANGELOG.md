## 0.2.0 (2026-12-11)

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

## 0.1.0 (2026-12-10)

### 🧱 Updated Dependencies

- Updated @lde/dataset to 0.11.0

## 0.0.3 (2026-11-09)

### 🚀 Features

- **change-detection:** throw CanonicalizationLimitError for a document too costly to hash ([#1014](https://github.com/ldelements/lde/pull/1014))

## 0.0.2 (2026-11-09)

### 🧱 Updated Dependencies

- Updated @lde/dataset to 0.10.1

## 0.0.1 (2026-11-08)

### 🚀 Features

- **change-detection:** add package to skip writing unchanged RDF documents ([#1009](https://github.com/ldelements/lde/pull/1009))