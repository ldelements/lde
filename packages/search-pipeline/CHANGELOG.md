## 0.72.0 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.74.0
- Updated @lde/pipeline to 0.56.0

## 0.71.1 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.73.1
- Updated @lde/pipeline to 0.55.1

## 0.71.0 (2026-12-11)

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

- Updated @lde/search-typesense to 0.73.0
- Updated @lde/pipeline to 0.55.0

## 0.70.0 (2026-12-11)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.72.0
- Updated @lde/search to 0.53.0

## 0.69.1 (2026-12-11)

### 🚀 Features

- **search-indexer:** skip unchanged datasets in a blue-green rebuild ([#1158](https://github.com/ldelements/lde/pull/1158))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.71.1
- Updated @lde/pipeline to 0.54.1

## 0.69.0 (2026-12-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.71.0
- Updated @lde/pipeline to 0.54.0
- Updated @lde/dataset to 0.11.0

## 0.68.0 (2026-12-10)

### 🚀 Features

- ⚠️  **pipeline:** support dataset and user-provided bindings ([#885](https://github.com/ldelements/lde/pull/885))

### ⚠️  Breaking Changes

- **pipeline:** support dataset and user-provided bindings  ([#885](https://github.com/ldelements/lde/pull/885))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.70.0
- Updated @lde/pipeline to 0.53.0

## 0.67.1 (2026-12-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.69.1
- Updated @lde/pipeline to 0.52.1

## 0.67.0 (2026-12-08)

### 🚀 Features

- ⚠️  **pipeline:** order distribution sources in ImportResolver ([#1151](https://github.com/ldelements/lde/pull/1151))

### ⚠️  Breaking Changes

- **pipeline:** order distribution sources in ImportResolver  ([#1151](https://github.com/ldelements/lde/pull/1151))
  ImportResolverOptions.strategy is replaced by sources. Migrate
  'sparqlWithImportFallback' to the default (['endpoint', 'imported']) and 'import' to
  ['imported']. 'sparql' has no equivalent: the default now imports the dump when an endpoint
  fails a stage. The search-indexer’s IMPORT_STRATEGY is replaced by DISTRIBUTION_SOURCES
  (e.g. imported,endpoint) and is rejected when set.
  * docs(search-pipeline): use ImportResolver’s sources in the example
  * feat(pipeline)!: rename source kind imported to dump
  - Rename SourceKind 'imported' to 'dump', so a source names the distribution it
    reads, as 'endpoint' does
  - Rename the matching batchSize key and DISTRIBUTION_SOURCES value
  BREAKING CHANGE: SourceKind 'imported' is now 'dump': write batchSize as
  { endpoint, dump }, sources as ['dump', 'endpoint'] and DISTRIBUTION_SOURCES as dump,endpoint."
  M	docs/guide/import-data-dumps.md
  M	docs/reference/pipeline.md
  M	docs/reference/search-indexer.md
  M	docs/reference/search-pipeline.md
  M	packages/pipeline/src/distribution/importResolver.ts
  M	packages/pipeline/src/distribution/index.ts
  M	packages/pipeline/src/distribution/resolver.ts
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/sparql/selector.ts
  M	packages/pipeline/src/stage.ts
  M	packages/pipeline/test/distribution/importResolver.test.ts
  M	packages/pipeline/test/pipeline.test.ts
  M	packages/pipeline/test/sparql/selector.test.ts
  M	packages/pipeline/test/stage.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-indexer/src/composition.ts
  M	packages/search-indexer/src/config.ts
  M	packages/search-indexer/test/composition.test.ts
  M	packages/search-indexer/test/config.test.ts
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-indexer-pipeline.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.69.0
- Updated @lde/pipeline to 0.52.0

## 0.66.1 (2026-12-06)

### 🚀 Features

- **search:** let a stored filter carry metadata ([#1143](https://github.com/ldelements/lde/pull/1143))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.68.1
- Updated @lde/search to 0.52.1

## 0.66.0 (2026-12-02)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.68.0
- Updated @lde/search to 0.52.0

## 0.65.2 (2026-12-02)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.67.2
- Updated @lde/search to 0.51.2

## 0.65.1 (2026-11-29)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.67.1
- Updated @lde/search to 0.51.1

## 0.65.0 (2026-11-29)

### 🚀 Features

- ⚠️  **search:** declare where a reference’s values come from, so its facet is searched by label ([#1132](https://github.com/ldelements/lde/pull/1132))

### ⚠️  Breaking Changes

- **search:** declare where a reference’s values come from, so its facet is searched by label  ([#1132](https://github.com/ldelements/lde/pull/1132))
  a facet over from: 'dataset', or over an inline reference’s local
  identity, is now searched by the labels its documents store instead of the target types’
  search: alternate names stop matching, and a query finds nothing until the collection is
  reindexed. ReferenceField.from and KeywordField.from take a ProjectionSource, which may be
  { dataset: '…' } as well as a ProjectionValue."
  A	docs/decisions/0046-declare-where-a-references-values-come-from.md
  M	docs/reference/search.md
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search-typesense/test/identity-facet.integration.test.ts
  M	packages/search/src/adapter.ts
  M	packages/search/src/index.ts
  M	packages/search/src/label-match.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  A	packages/search/test/declared-sources.test.ts
  M	packages/search/test/label-match.test.ts
  M	packages/search/test/qualified-relation.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.67.0
- Updated @lde/search to 0.51.0

## 0.64.4 (2026-11-26)

### 🚀 Features

- **search:** mark a document with the stored filters it matches ([#1119](https://github.com/ldelements/lde/pull/1119))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.66.4
- Updated @lde/search to 0.50.2

## 0.64.3 (2026-11-25)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.66.3
- Updated @lde/pipeline to 0.51.2

## 0.64.2 (2026-11-24)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.66.2

## 0.64.1 (2026-11-20)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.66.1
- Updated @lde/search to 0.50.1

## 0.64.0 (2026-11-20)

### 🩹 Fixes

- ⚠️  **search:** select a reference facet query’s matches by the labels its documents carry ([#1109](https://github.com/ldelements/lde/pull/1109))

### ⚠️  Breaking Changes

- **search:** select a reference facet query’s matches by the labels its documents carry  ([#1109](https://github.com/ldelements/lde/pull/1109))
  a facet query on a reference matches the labels its documents store, not
  the target type’s free-text search, so alternate names and labels only enrichment supplies no
  longer find a value. Reindex every collection (rebuild an in-place one) before facet queries
  find anything. isQueryableFacet refuses inline-reference identity facets, faceted leaves and
  derived-label sources, so their GraphQL facets lose the query argument.
  maxFacetQueryCandidates caps the matching values step one returns instead of the referents
  per target type. referentHopFields takes the schema; facetQueryCostExtensions drops targets.
  * fix(search): match typed punctuation and every node’s labels in a facet query
  - Split a facet query’s text into words as the label-match companion stores them, so a label
    typed as shown matches; text with no word in it matches nothing
  - Merge the labels of every local-lookup endpoint keyed to one id, not only the first’s
  - Read and transform referents’ labels for a facet only on the root type’s own references,
    the only place the companion is written
  - Describe matching on the documents’ labels in the facetQueries JSDoc and GraphQL argument
  - Let the engine contract check a reference facet query by what matches, and give the
    Typesense fixture’s publisher a path so the contract exercises one"
  A	docs/decisions/0043-select-a-reference-facets-matches-by-the-labels-its-documents-carry.md
  M	docs/reference/search-api-graphql.md
  M	docs/reference/search-pipeline.md
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-api-graphql/src/query-cost.ts
  M	packages/search-api-graphql/test/build-schema.test.ts
  M	packages/search-api-graphql/test/handler.test.ts
  M	packages/search-api-graphql/test/query-cost.test.ts
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/extraction.test.ts
  M	packages/search-pipeline/test/registry-extraction.integration.test.ts
  M	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/query-compiler.ts
  M	packages/search-typesense/src/search.ts
  M	packages/search-typesense/test/facet-policy.test.ts
  M	packages/search-typesense/test/facet-query.integration.test.ts
  M	packages/search-typesense/test/facet-query.test.ts
  M	packages/search-typesense/test/identity-facet.integration.test.ts
  M	packages/search-typesense/test/polymorphic-lookup.test.ts
  M	packages/search-typesense/test/search-engine.test.ts
  M	packages/search/src/adapter.ts
  A	packages/search/src/label-match.ts
  M	packages/search/src/project.ts
  M	packages/search/src/query.ts
  M	packages/search/src/schema.ts
  M	packages/search/src/testing.ts
  M	packages/search/test/facet-queries.test.ts
  A	packages/search/test/label-match.test.ts
  M	packages/search/test/polymorphic-lookup.test.ts
  M	packages/search/test/project.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.66.0
- Updated @lde/search to 0.50.0

## 0.63.2 (2026-11-20)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.65.2
- Updated @lde/pipeline to 0.51.1

## 0.63.1 (2026-11-17)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.65.1
- Updated @lde/search to 0.49.1

## 0.63.0 (2026-11-17)

### 🚀 Features

- ⚠️  **search:** filter and facet a root document on whether a referent’s leaf has a value ([#1101](https://github.com/ldelements/lde/pull/1101))

### ⚠️  Breaking Changes

- **search:** filter and facet a root document on whether a referent’s leaf has a value  ([#1101](https://github.com/ldelements/lde/pull/1101))
  GraphQL facet objects are renamed and reshaped. The
  ‹Type›‹Reference›Facets and ‹Type›‹Field›Facets objects become
  ‹Type›‹Field›Facet, and a presence leaf’s ‹…›‹Leaf›Facets becomes
  ‹Type›‹Field›‹Leaf›Facet. A field whose facet also counts its presence or a
  leaf is served as ‹Type›‹Field›Facet { buckets totalValues exists ‹leaf› }
  instead of IRIFacet or ValueFacet; select its buckets as
  facetField(limit) { buckets { … } }. A reference counting faceted or presence
  leaves takes ‹Type›‹Field›Filter, with ‹Type›‹Field›Where, instead of
  ‹Edge›Filter or ‹Target›Filter, and ‹Edge›JoinedFilter becomes
  ‹Type›‹Field›JoinedFilter; variables typed with the old names stop
  validating, and adding leaves to a reference later changes its filter type
  the same way. In @lde/search, PhysicalFields.leafExists covers a lookup’s
  presence leaves too, PresenceCriterion takes an optional leaf, and the
  SearchTypeIssue reasons presence-with-facetable, presence-leaves-not-inline,
  presence-leaves-with-facetable and presence-leaf-faceted are gone, replaced
  by presence-leaves-on-id-only, presence-leaves-with-several-targets,
  presence-leaves-with-joinable, presence-leaves-with-literal,
  presence-leaf-reserved-name and presence-leaf-without-path. A target type’s
  transform also receives referents seeded as <referent> rdf:type <class>."
  M	AGENTS.md
  M	docs/decisions/0040-filter-and-facet-a-field-on-whether-it-has-a-value.md
  M	docs/decisions/0041-filter-and-facet-a-root-document-on-whether-an-entrys-leaf-has-a-value.md
  A	docs/decisions/0042-count-a-referents-leaf-and-a-fields-facets-in-one-object.md
  M	docs/reference/search-api-graphql.md
  M	docs/reference/search-pipeline.md
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	package-lock.json
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-api-graphql/test/faceted-leaves.test.ts
  M	packages/search-api-graphql/test/leaf-presence.test.ts
  A	packages/search-api-graphql/test/lookup-presence.test.ts
  M	packages/search-api-graphql/test/presence.test.ts
  M	packages/search-api-graphql/test/query-cost.test.ts
  M	packages/search-api-graphql/vite.config.ts
  M	packages/search-pipeline/package.json
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/extraction.test.ts
  A	packages/search-pipeline/test/fixtures/lookup-presence-sample.ttl
  A	packages/search-pipeline/test/lookup-presence.integration.test.ts
  M	packages/search-typesense/src/query-compiler.ts
  A	packages/search-typesense/test/lookup-presence.integration.test.ts
  M	packages/search-typesense/test/query-compiler.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/src/project.ts
  M	packages/search/src/query.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/faceted-leaves.test.ts
  M	packages/search/test/leaf-presence.test.ts
  A	packages/search/test/lookup-presence.test.ts
  M	packages/search/test/presence.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.65.0
- Updated @lde/search to 0.49.0

## 0.62.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.64.0
- Updated @lde/search to 0.48.0

## 0.61.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.63.0
- Updated @lde/search to 0.47.0

## 0.60.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.62.0
- Updated @lde/pipeline to 0.51.0

## 0.59.0 (2026-11-16)

### 🚀 Features

- ⚠️  **search-pipeline:** apply a label source’s transforms to its referents ([#1096](https://github.com/ldelements/lde/pull/1096))

### ⚠️  Breaking Changes

- **search-pipeline:** apply a label source’s transforms to its referents  ([#1096](https://github.com/ldelements/lde/pull/1096))
  a root type’s transforms also run on its referents in
  the stages of types whose searchable references name it, receiving
  nodes that carry only the key and label field. Make such a transform
  cope with that input, or drop searchable from the referring reference.
  * fix(search-pipeline): pass an endpoint stated without its edge
  - Route the referents of an inline reference whose graph leaves the edge
    out, read off the inline node itself, through the endpoint’s target
  - Key the referents’ transforms by class, as the schema resolves a
    class-equal lookalike
  - Append routed quads in place instead of copying the array per quad
  - Move referentHopFields above the private helpers and restore
    keyedFieldOf’s doc comment"
  A	docs/decisions/0039-apply-a-label-sources-transforms-to-its-referents.md
  M	docs/reference/search.md
  M	package-lock.json
  M	packages/search-pipeline/package.json
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/keyed-roots.integration.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.61.2
- Updated @lde/search to 0.46.1

## 0.58.1 (2026-11-16)

### 🩹 Fixes

- **search-pipeline:** order the roots selectByClass pages through ([#1076](https://github.com/ldelements/lde/pull/1076))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.61.1
- Updated @lde/pipeline to 0.50.3

## 0.58.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.61.0
- Updated @lde/search to 0.46.0

## 0.57.0 (2026-11-16)

### 🚀 Features

- ⚠️  **search:** search a reference by its referents’ labels ([#1093](https://github.com/ldelements/lde/pull/1093))

### ⚠️  Breaking Changes

- **search:** search a reference by its referents’ labels  ([#1093](https://github.com/ldelements/lde/pull/1093))
  a searchable reference naming a label source now holds
  its referents’ folded labels in ${name}_search, not their IRIs, and
  searchSchema refuses it when the label source’s label field has no
  path. Give the label field a path, or drop searchable from the
  reference."
  A	docs/decisions/0038-search-a-document-by-its-referents-labels.md
  M	docs/reference/search.md
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/test/extraction.test.ts
  M	packages/search-pipeline/test/keyed-roots.integration.test.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.60.0
- Updated @lde/search to 0.45.0

## 0.56.0 (2026-11-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.59.0
- Updated @lde/search to 0.44.0

## 0.55.0 (2026-11-15)

### 🩹 Fixes

- ⚠️  **sparql-qlever:** require dataDir in docker mode ([#1072](https://github.com/ldelements/lde/pull/1072))

### ⚠️  Breaking Changes

- **sparql-qlever:** require dataDir in docker mode  ([#1072](https://github.com/ldelements/lde/pull/1072))
  createQlever({ mode: 'docker' }) now requires dataDir.
  Pass an absolute host directory, e.g. dataDir: '/data'.
  * fix(sparql-qlever): resolve a relative docker dataDir and reject an empty one
  Docker reads a relative bind source as a named volume while the downloader resolves it
  against the working directory, so docker mode now resolves dataDir to an absolute path
  for both. A missing or empty dataDir throws a clear error for untyped callers.
  Type-check the test directory so the @ts-expect-error tests actually check, declare
  the docker dataDir once, and use ./data in the examples.
  * test(sparql-qlever): update coverage thresholds"
  M	docs/reference/search-pipeline.md
  M	docs/reference/sparql-qlever.md
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/sparql-qlever/README.md
  M	packages/sparql-qlever/src/createQlever.ts
  M	packages/sparql-qlever/test/createQlever.test.ts
  M	packages/sparql-qlever/tsconfig.spec.json
  M	packages/sparql-qlever/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.58.0
- Updated @lde/search to 0.43.0

## 0.54.3 (2026-11-15)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.57.3
- Updated @lde/pipeline to 0.50.2

## 0.54.2 (2026-11-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.57.2

## 0.54.1 (2026-11-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.57.1
- Updated @lde/pipeline to 0.50.1

## 0.54.0 (2026-11-14)

### 🚀 Features

- ⚠️  **search-indexer:** batch imported extraction at 100 roots ([#1081](https://github.com/ldelements/lde/pull/1081))

### ⚠️  Breaking Changes

- **search-indexer:** batch imported extraction at 100 roots  ([#1081](https://github.com/ldelements/lde/pull/1081))
  IndexerConfig has a required extraction field; a config
  built by hand must add one (extraction: { byType: {} } keeps the defaults).
  Search stages that set no batchSize now batch 100 roots from an imported
  dump; pass batchSize: 10 to keep the old size.
  * fix(search-pipeline): apply a tuned batch size to imported dumps only
  - Keep live endpoints, the registry included, at 10 roots per extraction
    query when tuning or tuningByType sets a batch size
  - Document EXTRACTION_BATCH_SIZE and EXTRACTION_TUNING as import-only"
  M	docs/reference/pipeline.md
  M	docs/reference/search-indexer.md
  M	docs/reference/search-pipeline.md
  M	docs/reference/sparql-qlever.md
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/stage.ts
  M	packages/pipeline/test/pipeline.test.ts
  M	packages/pipeline/test/stage.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-indexer/src/composition.ts
  M	packages/search-indexer/src/config.ts
  M	packages/search-indexer/src/index.ts
  M	packages/search-indexer/src/indexer.ts
  M	packages/search-indexer/test/config.test.ts
  M	packages/search-indexer/test/indexer.test.ts
  M	packages/search-indexer/test/qlever-server-options.test.ts
  M	packages/search-pipeline/src/index.ts
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-indexer-pipeline.test.ts
  M	packages/sparql-qlever/src/server.ts
  M	packages/sparql-qlever/test/server-command.test.ts
  M	packages/sparql-qlever/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.57.0
- Updated @lde/pipeline to 0.50.0

## 0.53.0 (2026-11-13)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.56.0
- Updated @lde/pipeline to 0.49.0

## 0.52.0 (2026-11-13)

### 🚀 Features

- ⚠️  **search:** filter and facet an identity on its nested leaf ([#1068](https://github.com/ldelements/lde/pull/1068))

### ⚠️  Breaking Changes

- **search:** filter and facet an identity on its nested leaf  ([#1068](https://github.com/ldelements/lde/pull/1068))
  an inline reference’s identity no longer writes ${name}_id;
  filters and facets read its nested leaf, so every deployment with an identity
  needs a full reindex (the in-place rebuild refuses the old collection). The
  field an identity names must be filterable, and can no longer be an array. The
  narrowed facet companion is renamed to ${name}_facet."
  M	docs/decisions/0024-carry-data-on-a-reference-edge.md
  A	docs/decisions/0037-filter-and-facet-an-identity-on-its-nested-leaf.md
  M	docs/reference/search-api-graphql.md
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-pipeline/test/extraction-roundtrip.integration.test.ts
  M	packages/search-pipeline/test/extraction.test.ts
  M	packages/search-pipeline/test/nested-fanout.integration.test.ts
  M	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/src/documents.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/query-compiler.ts
  M	packages/search-typesense/src/search.ts
  A	packages/search-typesense/test/identity-facet.integration.test.ts
  M	packages/search-typesense/test/polymorphic-lookup.test.ts
  M	packages/search-typesense/test/qualified-lookup.test.ts
  M	packages/search-typesense/test/qualified-relation.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/literal-referent.test.ts
  M	packages/search/test/polymorphic-lookup.test.ts
  M	packages/search/test/qualified-relation.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.55.0
- Updated @lde/search to 0.42.0

## 0.51.0 (2026-11-13)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.54.0
- Updated @lde/pipeline to 0.48.0

## 0.50.0 (2026-11-11)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.53.0
- Updated @lde/pipeline to 0.47.0

## 0.49.2 (2026-11-11)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.52.2
- Updated @lde/search to 0.41.3

## 0.49.1 (2026-11-11)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.52.1
- Updated @lde/search to 0.41.2

## 0.49.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.52.0
- Updated @lde/pipeline to 0.46.0

## 0.48.1 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.51.1

## 0.48.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.51.0
- Updated @lde/pipeline to 0.45.0

## 0.47.1 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.50.1
- Updated @lde/search to 0.41.1

## 0.47.0 (2026-11-10)

### 🚀 Features

- ⚠️  **search-pipeline:** infer the dataset type from its dcat:Dataset class ([#1036](https://github.com/ldelements/lde/pull/1036))

### ⚠️  Breaking Changes

- **search-pipeline:** infer the dataset type from its dcat:Dataset class  ([#1036](https://github.com/ldelements/lde/pull/1036))
  searchStages and searchIndexerPipeline no longer take
  datasetType; a schema with a dcat:Dataset root type gets the handover without it."
  M	docs/reference/search-pipeline.md
  M	docs/reference/search.md
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search/src/project.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.50.0
- Updated @lde/search to 0.41.0

## 0.46.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.49.0
- Updated @lde/search to 0.40.0

## 0.45.0 (2026-11-10)

### 🚀 Features

- ⚠️  **pipeline:** support structured event by reworking event logging ([df86a6de3](https://github.com/ldelements/lde/commit/df86a6de3))

### ⚠️  Breaking Changes

- **pipeline:** support structured event by reworking event logging  ([df86a6de3](https://github.com/ldelements/lde/commit/df86a6de3))
  ProgressReporter and combineReporters are replaced by
  Reporter, whose onEvent receives a PipelineEvent. Durations are renamed to
  durationMs, including ImportDetails.durationMs, and
  ResolveCallbacks.onImportFailed now receives an Error instead of a string."
  M	README.md
  M	docs/.vitepress/config.mts
  A	docs/decisions/0034-emit-pipeline-events-as-one-levelled-union.md
  M	docs/guide/architecture.md
  M	docs/guide/core-concepts.md
  M	docs/guide/observe-a-run-with-a-reporter.md
  M	docs/guide/validate-pipeline-output.md
  M	docs/reference/packages.md
  M	docs/reference/pipeline-console-reporter.md
  A	docs/reference/pipeline-logger-reporter.md
  M	docs/reference/pipeline.md
  M	docs/reference/search-typesense.md
  M	package-lock.json
  M	packages/pipeline-console-reporter/package.json
  M	packages/pipeline-console-reporter/src/consoleReporter.ts
  M	packages/pipeline-console-reporter/test/consoleReporter.test.ts
  M	packages/pipeline-console-reporter/vite.config.ts
  A	packages/pipeline-logger-reporter/README.md
  A	packages/pipeline-logger-reporter/eslint.config.mjs
  A	packages/pipeline-logger-reporter/package.json
  A	packages/pipeline-logger-reporter/src/index.ts
  A	packages/pipeline-logger-reporter/src/loggerReporter.ts
  A	packages/pipeline-logger-reporter/test/loggerReporter.test.ts
  A	packages/pipeline-logger-reporter/tsconfig.json
  A	packages/pipeline-logger-reporter/tsconfig.lib.json
  A	packages/pipeline-logger-reporter/tsconfig.spec.json
  A	packages/pipeline-logger-reporter/vite.config.ts
  D	packages/pipeline/src/combineReporters.ts
  M	packages/pipeline/src/distribution/importResolver.ts
  M	packages/pipeline/src/distribution/resolver.ts
  M	packages/pipeline/src/index.ts
  M	packages/pipeline/src/pipeline.ts
  A	packages/pipeline/src/pipelineEvent.ts
  D	packages/pipeline/src/progressReporter.ts
  A	packages/pipeline/src/reporter.ts
  M	packages/pipeline/src/sparql/reader.ts
  M	packages/pipeline/src/stage.ts
  M	packages/pipeline/src/unreadValueTally.ts
  M	packages/pipeline/src/writer/writer.ts
  D	packages/pipeline/test/combineReporters.test.ts
  M	packages/pipeline/test/distribution/importResolver.test.ts
  M	packages/pipeline/test/pipeline.test.ts
  A	packages/pipeline/test/pipelineEvent.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-pipeline/src/search-indexer-pipeline.ts
  M	packages/search-pipeline/test/joins.integration.test.ts
  M	packages/search-pipeline/test/search-indexer-pipeline.integration.test.ts
  M	tsconfig.json

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.48.0
- Updated @lde/pipeline to 0.44.0

## 0.44.1 (2026-11-10)

### 🚀 Features

- **search-pipeline:** copy fields of the dataset onto the documents indexed from it ([#1031](https://github.com/ldelements/lde/pull/1031))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.47.1
- Updated @lde/search to 0.39.1

## 0.44.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.47.0
- Updated @lde/search to 0.39.0

## 0.43.0 (2026-11-10)

### 🚀 Features

- ⚠️  **search:** report and drop the values a typed field cannot read ([#1028](https://github.com/ldelements/lde/pull/1028))
- **search-indexer:** restrict which roots a deployment indexes ([#1027](https://github.com/ldelements/lde/pull/1027))

### ⚠️  Breaking Changes

- **search:** report and drop the values a typed field cannot read  ([#1028](https://github.com/ldelements/lde/pull/1028))
  a period field no longer stores a value that states no
  period. To display such values, declare a keyword field over the same path.
  Reindex to drop the values already stored.
  * fix(search)!: leave out a boolean value outside true/false/1/0
  - A boolean field over ja or yes stored false; it now leaves the value out
    and reports it, as every other typed field does
  BREAKING CHANGE: a boolean field no longer stores false for a value outside
  the xsd:boolean lexical space. The API still serves such a document as false,
  but it no longer matches an is: false filter or counts in the false facet
  bucket. Reindex to apply.
  * fix(search): report each unreadable value once, and no blank ones
  - Report a value on a fanned-out referent once per node, not once per entry
    it was copied into
  - Skip a blank value: it states nothing to correct at the source
  - Collapse whitespace around a boolean literal, as xsd:boolean does
  - Say what UnreadValue.id names: the node read from, not the document key
  * fix(pipeline-console-reporter): shorten a long unread example
  - Cut an example value at 80 characters, so a literal where a date belongs
    cannot flood the run log
  * refactor(search): simplify the unread-value plumbing
  - Let runStages own each attempt’s tally and return it, so the dump fallback
    needs no second reset beside the writer’s
  - Read the document key once, drop the periodCovering cast, name the Unread
    callback type, and create a referent’s dedupe set only on its first report
  - Keep UnreadableValue off the package index: no caller imports it there"
  M	docs/decisions/0032-index-a-period-as-the-stretch-it-covers.md
  A	docs/decisions/0033-report-the-values-a-typed-field-could-not-read.md
  M	docs/reference/pipeline.md
  M	docs/reference/search.md
  M	packages/pipeline-console-reporter/src/consoleReporter.ts
  M	packages/pipeline-console-reporter/test/consoleReporter.test.ts
  M	packages/pipeline-console-reporter/vite.config.ts
  M	packages/pipeline/src/combineReporters.ts
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/progressReporter.ts
  M	packages/pipeline/src/stage.ts
  A	packages/pipeline/src/unreadValueTally.ts
  M	packages/pipeline/test/combineReporters.test.ts
  M	packages/pipeline/test/pipeline.test.ts
  M	packages/pipeline/test/stage.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search-typesense/test/period.integration.test.ts
  M	packages/search/src/period.ts
  M	packages/search/src/project.ts
  M	packages/search/test/period.test.ts
  M	packages/search/test/qualified-relation.test.ts
  A	packages/search/test/unreadable.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.46.0
- Updated @lde/pipeline to 0.43.0
- Updated @lde/search to 0.38.0

## 0.42.0 (2026-11-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.45.0
- Updated @lde/search to 0.37.0

## 0.41.3 (2026-11-09)

### 🚀 Features

- **search:** read a literal stated in place of a nested node ([#1013](https://github.com/ldelements/lde/pull/1013))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.44.2
- Updated @lde/search to 0.36.4

## 0.41.2 (2026-11-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.44.1
- Updated @lde/pipeline to 0.42.1
- Updated @lde/dataset to 0.10.1

## 0.41.1 (2026-11-05)

### 🩹 Fixes

- **search-pipeline:** read a node’s plain fields in one branch ([#1003](https://github.com/ldelements/lde/pull/1003))

## 0.41.0 (2026-11-05)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.44.0
- Updated @lde/pipeline to 0.42.0

## 0.40.3 (2026-11-05)

### 🚀 Features

- **search:** read an edge the graph may leave out ([#996](https://github.com/ldelements/lde/pull/996))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.43.3
- Updated @lde/search to 0.36.3

## 0.40.2 (2026-11-05)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.43.2
- Updated @lde/search to 0.36.2

## 0.40.1 (2026-11-05)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.43.1
- Updated @lde/search to 0.36.1

## 0.40.0 (2026-11-05)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.43.0
- Updated @lde/search to 0.36.0

## 0.39.0 (2026-11-04)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.42.0
- Updated @lde/search to 0.35.0

## 0.38.0 (2026-11-03)

### 🚀 Features

- ⚠️  **search-indexer:** index local RDF files beside registered datasets ([#985](https://github.com/ldelements/lde/pull/985))

### ⚠️  Breaking Changes

- **search-indexer:** index local RDF files beside registered datasets  ([#985](https://github.com/ldelements/lde/pull/985))
  IndexerConfig.registryEndpoint is optional, undefined
  when DATASETS names only local data. Code reading it must handle
  undefined.
  * fix: re-copy restored local files and isolate combined selections
  - Record a local file’s size and modification time beside its copy and
    copy again whenever either changes, so a same-size replacement restored
    with an older time reaches the index
  - Cancel a local copy when the download signal aborts
  - Give each iteration of a CombinedSelector selection its own stream, so
    overlapping or restarted loops never skip or repeat datasets
  - Stop Dataset.localFile sharing one URL object between the IRI and the
    access URL
  - Test RegistrySelector
  - Argue the full directory listing against ADR 12 in ADR 31, and note
    that an own IRI counts as registered for registry-sourced types"
  A	docs/decisions/0031-import-local-files-through-the-data-dump-path.md
  M	docs/guide/import-data-dumps.md
  M	docs/guide/what-is-lde.md
  M	docs/reference/dataset.md
  M	docs/reference/distribution-downloader.md
  M	docs/reference/distribution-probe.md
  M	docs/reference/pipeline.md
  M	docs/reference/search-indexer.md
  M	docs/reference/search-pipeline.md
  M	package-lock.json
  M	packages/dataset/src/dataset.ts
  M	packages/dataset/src/distribution.ts
  A	packages/dataset/test/dataset.test.ts
  M	packages/dataset/test/distribution.test.ts
  M	packages/distribution-downloader/src/download.ts
  A	packages/distribution-downloader/test/localFile.test.ts
  M	packages/distribution-downloader/vite.config.ts
  M	packages/distribution-probe/src/probe.ts
  A	packages/distribution-probe/test/localFile.test.ts
  M	packages/distribution-probe/vite.config.ts
  M	packages/pipeline/src/selector.ts
  A	packages/pipeline/test/directorySelector.test.ts
  A	packages/pipeline/test/distribution/localFile.test.ts
  A	packages/pipeline/test/selector.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-indexer/package.json
  M	packages/search-indexer/src/cli.ts
  M	packages/search-indexer/src/composition.ts
  M	packages/search-indexer/src/config.ts
  M	packages/search-indexer/src/indexer.ts
  M	packages/search-indexer/test/composition.test.ts
  M	packages/search-indexer/test/config.test.ts
  M	packages/search-indexer/tsconfig.lib.json
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-stages.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.41.0
- Updated @lde/pipeline to 0.41.0
- Updated @lde/dataset to 0.10.0

## 0.37.1 (2026-10-31)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.40.1
- Updated @lde/pipeline to 0.40.1

## 0.37.0 (2026-10-30)

### 🧱 Updated Dependencies

- Updated @lde/local-sparql-endpoint to 0.4.0
- Updated @lde/search-typesense to 0.40.0
- Updated @lde/pipeline to 0.40.0
- Updated @lde/dataset to 0.9.0
- Updated @lde/search to 0.34.0

## 0.36.0 (2026-10-28)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.39.0
- Updated @lde/search to 0.33.0

## 0.35.5 (2026-10-28)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.5
- Updated @lde/search to 0.32.3

## 0.35.4 (2026-10-28)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.4
- Updated @lde/pipeline to 0.39.3
- Updated @lde/search to 0.32.2

## 0.35.3 (2026-10-27)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.3
- Updated @lde/pipeline to 0.39.2

## 0.35.2 (2026-10-27)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.2
- Updated @lde/pipeline to 0.39.1

## 0.35.1 (2026-10-26)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.1
- Updated @lde/search to 0.32.1

## 0.35.0 (2026-10-26)

### 🚀 Features

- ⚠️  **search-typesense:** skip and report documents a collection cannot index ([#954](https://github.com/ldelements/lde/pull/954))

### ⚠️  Breaking Changes

- **search-typesense:** skip and report documents a collection cannot index  ([#954](https://github.com/ldelements/lde/pull/954))
  a document Typesense refuses no longer fails its dataset; the
  dataset goes live without it unless more than maxRejectedShare of its documents
  are left out. Set maxRejectedShare: 0 to fail a dataset on its first rejection."
  M	docs/reference/pipeline.md
  M	docs/reference/search-typesense.md
  M	packages/pipeline-console-reporter/src/consoleReporter.ts
  M	packages/pipeline-console-reporter/test/consoleReporter.test.ts
  M	packages/pipeline-console-reporter/vite.config.ts
  M	packages/pipeline/src/combineReporters.ts
  M	packages/pipeline/src/pipeline.ts
  M	packages/pipeline/src/progressReporter.ts
  M	packages/pipeline/src/writer/writer.ts
  M	packages/pipeline/test/combineReporters.test.ts
  M	packages/pipeline/test/pipeline.test.ts
  M	packages/pipeline/vite.config.ts
  M	packages/search-pipeline/src/search-index-writer.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  M	packages/search-typesense/src/blue-green-rebuild.ts
  M	packages/search-typesense/src/documents.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/rebuild-support.ts
  M	packages/search-typesense/test/blue-green-rebuild.test.ts
  M	packages/search-typesense/test/documents.test.ts
  M	packages/search-typesense/test/in-place-rebuild.test.ts
  M	packages/search-typesense/test/rebuild-support.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/src/adapter.ts
  M	packages/search/src/project.ts
  A	packages/search/test/missing-required-fields.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.38.0
- Updated @lde/pipeline to 0.39.0
- Updated @lde/search to 0.32.0

## 0.34.0 (2026-10-25)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.37.0
- Updated @lde/search to 0.31.0

## 0.33.1 (2026-10-25)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.36.1
- Updated @lde/pipeline to 0.38.1

## 0.33.0 (2026-10-23)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.36.0
- Updated @lde/search to 0.30.0

## 0.32.0 (2026-10-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.35.0
- Updated @lde/pipeline to 0.38.0

## 0.31.0 (2026-10-16)

### 🚀 Features

- ⚠️  **search:** resolve a reference across several targets ([#848](https://github.com/ldelements/lde/pull/848))

### ⚠️  Breaking Changes

- **search:** resolve a reference across several targets  ([#848](https://github.com/ldelements/lde/pull/848))
  labelSourceNameOf, labelTargetNameOf, localLookupTypeOf
  and inheritedFacetKeys are replaced by labelSourceNamesOf,
  labelTargetNamesOf, localLookupTargetsOf and inheritedFacetPolicies,
  which return lists (or a map) rather than a single value; _target is a
  reserved field name.
  * test(search): cover the polymorphic lookup where CI found it bare
  - Drop the GraphQL fixture that named one field at two referents: the
    schema now rejects that pairing, so the interface builder no longer
    re-checks it and the branch threshold is re-anchored.
  - Cover a single-target lookup skipping an id-only selection, an empty
    stored referent field, a single-valued polymorphic nesting and a
    cut descent that still declares its discriminator.
  * test(search-typesense): reach the edge with no endpoint through the local lookup
  The empty-endpoint case is read one level in, by the stored lookup,
  not by the inline entry above it – so the test states an edge without
  a creator rather than a work without edges.
  * fix(search): close review gaps in lookups over several targets
  - Rebuild an unanswered stored referent against its target’s levels, so its lookups nest
  - Ask each target’s collection only for the lookup fields that target declares
  - Reject an empty target or labelSource list with a new empty-target issue
  - Refuse a type whose filter name collides with a multi-target lookup’s, output or not
  - Read rdf:type and key hops as UNION branches of one OPTIONAL, so no row cross product
  - Stop tracking a generated coverage summary and ignore coverage directories everywhere
  - Drop a stale coverage-threshold comment and a duplicated GraphQL test
  * fix(search-api-graphql): serve an untyped referent as an unresolved reference
  - Resolve a referent no collection holds to ‹Set›UnresolvedReference, not the first target
  - Make every interface field nullable, since the unresolved type carries only its id
  - Record the choice, and why dropping the referent was rejected, in ADR 28
  * test(search-api-graphql): cover the nullable id of a local lookup over several targets"
  M	.gitignore
  A	docs/decisions/0028-resolve-a-reference-across-several-targets.md
  M	docs/reference/search-api-graphql.md
  M	docs/reference/search-pipeline.md
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-api-graphql/src/projection.ts
  A	packages/search-api-graphql/test/polymorphic-lookup.test.ts
  M	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/test/extraction.test.ts
  A	packages/search-pipeline/test/polymorphic-extraction.test.ts
  M	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/src/lookup.ts
  M	packages/search-typesense/src/query-compiler.ts
  M	packages/search-typesense/src/search.ts
  A	packages/search-typesense/test/polymorphic-lookup.test.ts
  M	packages/search-typesense/test/qualified-relation.test.ts
  M	packages/search/src/adapter.ts
  M	packages/search/src/engine.ts
  M	packages/search/src/index.ts
  M	packages/search/src/join-graph.ts
  M	packages/search/src/project.ts
  M	packages/search/src/query.ts
  M	packages/search/src/schema.ts
  M	packages/search/src/testing.ts
  A	packages/search/test/polymorphic-lookup.test.ts
  M	packages/search/test/qualified-relation.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.34.0
- Updated @lde/search to 0.29.0

## 0.30.1 (2026-10-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.33.1
- Updated @lde/search to 0.28.1

## 0.30.0 (2026-10-15)

### 🔥 Performance

- **search-pipeline:** select distinct roots in selectByClass ([#902](https://github.com/ldelements/lde/pull/902))

### 🧱 Updated Dependencies

- Updated @lde/local-sparql-endpoint to 0.3.0
- Updated @lde/search-typesense to 0.33.0
- Updated @lde/pipeline to 0.37.0
- Updated @lde/dataset to 0.8.0
- Updated @lde/search to 0.28.0

## 0.29.4 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/local-sparql-endpoint to 0.2.16
- Updated @lde/search-typesense to 0.32.4
- Updated @lde/pipeline to 0.36.9
- Updated @lde/dataset to 0.7.10
- Updated @lde/search to 0.27.2

## 0.29.3 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.32.3
- Updated @lde/pipeline to 0.36.8

## 0.29.2 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.32.2
- Updated @lde/search to 0.27.1

## 0.29.1 (2026-09-21)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.32.1
- Updated @lde/pipeline to 0.36.7

## 0.29.0 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.32.0
- Updated @lde/search to 0.27.0

## 0.28.2 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.31.2
- Updated @lde/pipeline to 0.36.6

## 0.28.1 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.31.1
- Updated @lde/pipeline to 0.36.5

## 0.28.0 (2026-09-09)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.31.0
- Updated @lde/search to 0.26.0

## 0.27.0 (2026-09-04)

### 🩹 Fixes

- ⚠️  **search:** fan out a qualified edge into one entry per tuple ([#801](https://github.com/ldelements/lde/pull/801))

### ⚠️  Breaking Changes

- **search:** fan out a qualified edge into one entry per tuple  ([#801](https://github.com/ldelements/lde/pull/801))
  a nested field may no longer declare both “filterable” and
  “array”; searchSchema refuses it. Declare the leaf single-valued – the
  projection now emits one entry per combination.
  * fix(search): type a nested identity companion by the arity of its path
  Three defects found reviewing the fan-out, two of them introduced by it and
  each invisible without a live engine.
  - restore the already-a-list case when widening a nested leaf. Only Reference
    Types are held to the single-valued rule, and the same path declares the
    fields of the Root Type a local lookup nests, where array and filterable meet
    on an ordinary facet – the leaf was emitted with no type at all, which the
    engine refuses outright
  - declare a nested identity companion by what its path yields rather than
    always as a list. Under a single-valued edge the parent is an object, nothing
    flattens, and Typesense rejects the scalar the projection writes against a
    declared list: the whole import fails
  - expand every tuple the cap keeps. Stopping mid-expansion left the remaining
    weldable leaves holding their lists, and a single-valued leaf then kept the
    first value and dropped the rest – losing data quietly rather than fanning it
    out
  Two existing tests asserted the arity rule inverted, stating that a companion is
  always a list and that a single value is what the engine rejects. A live import
  says the opposite, so both now read the other way.
  An identity on a Reference Type's field is already refused, and a nested
  filterable lookup can no longer be an array, so a nested companion never holds
  more than one id; no change was needed there. The entry budget is per node
  carrying the reference rather than per document, so nested edges compound it –
  documented rather than changed.
  * docs(search): record what a companion's declared type follows, and the arity 30.2 will not weld
  Two limitations found verifying the fan-out against a live engine, neither
  visible from a collection definition alone.
  - a nested identity companion is typed by the path that reaches it rather than
    by what one entry holds, and Typesense enforces that wherever nothing widens
    the path
  - the weld hangs on 30.2 against a single-valued edge whatever its leaves hold,
    which is a different defect from the array one and is not addressed by fanning
    out. It costs nothing today, because a qualified relation is multi-valued by
    nature
  * fix(search): decide nesting from where a node is projected, not from its type
  A Root Type reached by a local lookup is nested exactly as a Reference Type is;
  it just happens to have a collection of its own elsewhere. Reading that from the
  type made the projection treat a locally-nested root as a root, so it wrote a
  list where the collection declared a single value – and Typesense rejects the
  document at import, for every document carrying such a reference.
  - thread the nesting flag from the call site into projectFields, rather than
    deriving it from whether the declaring type declares a class
  - declare a nested identity companion by both routes to a list, the field's own
    array as well as a flattening ancestor, as every sibling declaration in that
    function already does
  - reject a maxEntries that is not a positive integer. The budget is counted off
    one entry at a time, so a fractional or non-positive cap is never reached and
    the fan-out grows with the data – the unbounded case the cap exists to
    prevent. Compare with >= rather than ==, so no cap can be stepped over
  - export DEFAULT_MAX_ENTRIES beside DEFAULT_LABEL_FIELD, and state the number in
    the option's own documentation, so the default is legible without it
  Left alone deliberately: a single-valued inline reference still fans out up to
  the full budget before keeping one entry. Capping it at one would change which
  entry survives when the first projects empty, and the waste is bounded.
  * fix(search): spend the fan-out budget only on what fans out, and on what survives
  Three ways the entry budget took data it was never meant to touch, each verified
  against the projection before and after.
  - cap only a reference that CAN fan out. The budget bounds the multiplication
    this decision introduces, but it was applied to every inline reference: a
    display-only nesting of 300 entries silently became 100, shortening a list
    that has always been stored whole
  - charge it against the entries that SURVIVE, not the framed values considered.
    A run of values the reference type reads nothing from – dirty source data,
    which the emptiness filter exists for – spent the budget and left the real
    referents behind them with nowhere to go, dropping the reference entirely
  - narrow a nested companion only where fan-out underwrites it. An identity is
    earned by filterable OR facetable, and only a weldable leaf is ever split, so
    a facetable-only companion kept its first id and dropped the rest – silently,
    because the collection declared it a single value too
  The declared type follows the same rule, so the two agree again.
  Also drop an unreachable guard: tuplesOf is handed what remains of the budget
  and never returns more, so the inner loop cannot overshoot it.
  The ADR claimed entries past the cap are “dropped and reported”. There is no
  reporting channel and inventing one for data that should never arise is not
  worth the seam, so it now says the drop is silent, that truncation follows
  declaration order rather than being representative, and why a local lookup is
  uncapped.
  * refactor(search): drop the entry cap, which guarded the wrong end
  The fan-out needs a bound – a cartesian product over an edge's own values is no
  bound at all – but capping the entries a document stores is not it. By the time
  the projection runs every cost has been paid: the CONSTRUCT matched those values
  and the endpoint paid for it, they crossed the wire, the subject index holds
  them, and framing has materialised them into one node. Capping the product
  declines the last and cheapest step while keeping all the expensive ones, and
  bounds nothing framing did not already hold.
  It also missed the case that predates fan-out entirely: a wide edge, or a
  display-only nesting of ten thousand entries, is linear rather than
  multiplicative and was never bounded either.
  - remove maxEntries, its default, its validation and its export
  - remove the budget from the projection, and with it the survivor-charging and
    part-way expansion the cap alone made necessary
  - record in ADR 26 why the bound belongs at the framing seam instead, and that
    the fan-out is unbounded until it lands
  The bound is tracked separately, where it can be decided on its own evidence:
  capping values per leaf where they enter memory makes the product k^(weldable
  leaves), and leaf count is a schema constant – a bound in the schema's own units
  rather than a number written against the data's.
  Lower the branch threshold by 0.01 to match: the tests that raised it existed
  only to exercise the cap, and the code they covered has gone with it.
  * fix(search): treat an inline reference's identity field as a tuple position
  Nothing welds the identity field by name, so fan-out passed over it – but the
  flat companion harvested FROM it is the leaf a weld uses to name the endpoint.
  An entry whose identity field held three ids therefore stood for three
  endpoints at once, and the companion kept the first and dropped the rest: a
  filter on either of the others missed a document that genuinely carried it,
  with the entry beside it still listing all three.
  The same tuple problem the fan-out exists to remove, one field further in, so
  it takes the same answer: the identity field is a tuple position like any
  weldable leaf, and multiplicity moves to the entry list. Three endpoints now
  make three entries holding one endpoint each, and every id stays reachable.
  This is what the narrowing in setIdentity always assumed. It justified itself
  with "fan-out splits weldable leaves only", which was true of `filterable`
  fields and not of the one the companion actually reads.
  * fix(search): dedupe fanned entries, and say what a single-valued edge drops
  Fan-out splits RAW framed values, and two distinct ones can still collapse
  downstream – a transform mapping two spellings onto one canonical value, or a
  keyed target re-keying two referent IRIs to the same document key. Before
  fan-out those values met inside one entry and were deduped there; split across
  entries they reached the index and the API as byte-identical duplicates.
  - dedupe the projected entries by content, restoring the guarantee the
    pre-fan-out shape had
  - document what a single-valued edge now drops. It stores one entry, so an edge
    the graph gave two endpoints indexes the first where the old single entry
    listed both. The old shape was never answerable by a weld, so this is the
    ordinary single-valued rule meeting data that outgrew the declaration – but it
    changes what a filter matches, and nothing can refuse it at startup because
    the declaration is only wrong once the data has more than one value
  - correct the justification shared by setIdentity and nestedIdentityFields.
    Both claimed a facetable-only identity is never split, which stopped being
    true when the identity field became a tuple position: it is always split, and
    `filterable` decides only whether the companion is worth the narrower declared
    type. The arity was right; the reason given for it was not
  Also fixes the reference docs promising that nothing is dropped, which held only
  for an array edge, and counting two consequences before listing three."
  A	docs/decisions/0026-fan-out-a-qualified-edge-into-one-entry-per-tuple.md
  M	docs/reference/search.md
  M	packages/search-pipeline/test/extraction-roundtrip.integration.test.ts
  M	packages/search-pipeline/test/extraction.test.ts
  M	packages/search-pipeline/test/nested-fanout.integration.test.ts
  M	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/test/qualified-relation.test.ts
  A	packages/search-typesense/test/welded-filter.integration.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/qualified-relation.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.30.0
- Updated @lde/search to 0.25.0

## 0.26.4 (2026-09-04)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.29.4
- Updated @lde/search to 0.24.4

## 0.26.3 (2026-09-04)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.29.3
- Updated @lde/search to 0.24.3

## 0.26.2 (2026-08-31)

### 🩹 Fixes

- **search:** sort a document that has no title in the reader’s language ([1e39d9fa](https://github.com/ldelements/lde/commit/1e39d9fa))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.29.2
- Updated @lde/search to 0.24.2

## 0.26.1 (2026-08-31)

### 🩹 Fixes

- **search-pipeline:** read a local lookup's own fields off the referent ([#788](https://github.com/ldelements/lde/pull/788))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.29.1
- Updated @lde/search to 0.24.1

## 0.26.0 (2026-08-31)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.29.0

## 0.25.0 (2026-08-31)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.28.0
- Updated @lde/pipeline to 0.36.4
- Updated @lde/search to 0.24.0

## 0.24.4 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.27.4
- Updated @lde/pipeline to 0.36.3

## 0.24.3 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.27.3
- Updated @lde/pipeline to 0.36.2
- Updated @lde/search to 0.23.2

## 0.24.2 (2026-08-22)

### 🚀 Features

- **search:** key a root type on a declared field ([#764](https://github.com/ldelements/lde/pull/764))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.27.2
- Updated @lde/search to 0.23.1

## 0.24.1 (2026-08-21)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.27.1
- Updated @lde/pipeline to 0.36.1

## 0.24.0 (2026-08-20)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.27.0

## 0.23.0 (2026-08-20)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.26.0
- Updated @lde/search to 0.23.0

## 0.22.1 (2026-08-20)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.25.1
- Updated @lde/search to 0.22.1

## 0.22.0 (2026-08-17)

### 🚀 Features

- ⚠️  **search:** replace labelOnly with a lookup strategy naming its target ([#739](https://github.com/ldelements/lde/pull/739))

### ⚠️  Breaking Changes

- **search:** replace labelOnly with a lookup strategy naming its target  ([#739](https://github.com/ldelements/lde/pull/739))
  strategy 'labelOnly' is now 'lookup', taking 'target'
  instead of 'labelSource' plus 'ref.typeName'.
  * test(search): cover the lookup strategy and the resolve projection
  - labelSourceNameOf across lookup, idOnly and a reference resolving none
  - labelSource rejected on a lookup; a lookup target that serves no labels
  - projection validated at this type's level: unknown and non-lookup fields
  * refactor(search)!: validate a query's projection at every level
  validateQuery and assertValidQuery take the schema, so each projection
  level is checked against the target the level above names – the guard's
  promise held a hole exactly where the newest feature is. Both production
  call sites are schema-bound already.
  BREAKING CHANGE: validateQuery and assertValidQuery take the SearchSchema
  as a third argument.
  * refactor(search-typesense): resolve label sources through labelSourceNameOf
  One reading for a lookup's target and an idOnly's labelSource, so the
  adapter never branches on strategy to find a collection. Fixtures that
  declared a typeName and a labelSource for the same type now name it
  once; the emitted collection schema is unchanged.
  * test(search-pipeline): declare lookup targets in the extraction fixtures
  The reference that resolved no labels becomes idOnly; the rest name the
  target they already declared twice.
  * feat(search-api-graphql)!: serve a lookup reference as its target's fields
  - a lookup's emitted type derives from its target and carries that root
    type's output fields, the rule inline already followed; its id is
    non-null, since a lookup resolves a document by IRI
  - a target's own references are registered in turn, so a cycle between
    two targets terminates on the memo rather than recursing
  - an output idOnly reference must name its emitted type: it is the one
    strategy that derives no name, and graphql-js failed cryptically on it
  BREAKING CHANGE: a labelOnly reference becomes a lookup naming its
  target, and is served with the target's output fields rather than a
  resolved label alone.
  * refactor(search-api-graphql)!: drop the id-plus-label reference shape
  Rebasing onto the IRI-typed filters made an idOnly reference a bare IRI,
  which leaves no reference emitting an id-plus-label object: a lookup
  carries its target's fields, an inline reference its Reference Type's.
  So labelKeyOf and the label-word agreement check go, and with them the
  missing-ref-type-name rule – an idOnly reference names no emitted type
  because it emits none.
  Fixtures that declared a labelOnly reference to a type nothing indexes
  were serving a label no engine could fill; they are bare IRIs now, or
  lookups where the target really is a root type.
  * feat(search-typesense)!: fetch a lookup's fields from its target's collection
  resolveProjection walks a query's projection level by level: the IRIs of
  each level are deduped across the whole page, grouped by the collection
  they live in and fetched in one batched multi_search with include_fields
  holding exactly what the level asked for. One round-trip per level, not
  per document, and a level that cannot be fetched degrades its references
  to bare ids rather than failing the search.
  The referents reconstruct through the same path a hit does, read through
  the target's own declaration, so a consumer cannot tell a projected
  referent from an inline one. The facet path is untouched: a bucket
  carries one label and stays on the cacheable label lookup.
  * docs(search): describe the lookup strategy and its projection
  - the strategy table, the reference prose and three examples described the
    removed labelOnly; copied today they threw
  - a section on projecting what a lookup carries, since what it fetches is
    named per query rather than declared
  - CONTEXT.md gains Target and Reference Projection, and marks labelOnly as
    a word to avoid
  - corrects a JSDoc claim that an output idOnly reference must name a type:
    it surfaces as a bare IRI, so there is no type to name
  * fix(search): require a ref typeName on an inline reference alone
  A lookup derives its emitted name from the target it already names, and an
  idOnly reference is served as a bare IRI, so neither can be nameless.
  * fix(search-api-graphql): project only the fields a target serves
  Every GraphQL client injects __typename into each selection set, and it
  was carried into the projection verbatim: the port's guard then reported
  it as an unknown field of the target and threw, failing the whole search
  for any query selecting a lookup. The projection now asks only for what
  the target declares as output.
  Two more, from the same review:
  - one lookup selected twice (two fragments spreading it) merged its
    deeper levels shallowly, so the second selection replaced the first and
    a field the client asked for was never fetched
  - a lookup declaring no target passed validation, since the type-name
    rule had been narrowed to inline alone
  * fix(search): reject a lookup declared inside a Reference Type
  A lookup resolves level by level from the hit's projection, and a nested
  document is read back with its referent – so nothing resolves a lookup
  inside one. It was accepted, emitting a type whose every field served
  null; now it fails at schema construction, naming the field."
  A	docs/decisions/0020-resolve-a-references-fields-from-the-targets-own-collection.md
  M	docs/reference/search.md
  M	packages/search-api-graphql/src/build-schema.ts
  A	packages/search-api-graphql/src/projection.ts
  M	packages/search-api-graphql/test/__snapshots__/generator-stability.test.ts.snap
  M	packages/search-api-graphql/test/build-schema.test.ts
  M	packages/search-api-graphql/test/generator-stability.test.ts
  A	packages/search-api-graphql/test/projection.test.ts
  M	packages/search-api-graphql/vite.config.ts
  M	packages/search-pipeline/test/extraction-roundtrip.integration.test.ts
  M	packages/search-pipeline/test/extraction.test.ts
  M	packages/search-pipeline/test/joins.integration.test.ts
  M	packages/search-pipeline/test/registry-extraction.integration.test.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  A	packages/search-typesense/src/lookup.ts
  M	packages/search-typesense/src/search.ts
  M	packages/search-typesense/test/blue-green-rebuild.test.ts
  M	packages/search-typesense/test/collection-name.test.ts
  M	packages/search-typesense/test/generator-stability.test.ts
  M	packages/search-typesense/test/in-place-rebuild.test.ts
  M	packages/search-typesense/test/label-sources.test.ts
  M	packages/search-typesense/test/parse-response.test.ts
  A	packages/search-typesense/test/projected-lookup.test.ts
  M	packages/search-typesense/test/search-engine.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/CONTEXT.md
  M	packages/search/src/adapter.ts
  M	packages/search/src/index.ts
  M	packages/search/src/join-graph.ts
  M	packages/search/src/query.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/query.test.ts
  M	packages/search/test/schema.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.25.0
- Updated @lde/search to 0.22.0

## 0.21.1 (2026-08-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.24.1
- Updated @lde/search to 0.21.1

## 0.21.0 (2026-08-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.24.0
- Updated @lde/search to 0.21.0

## 0.20.0 (2026-08-14)

### 🚀 Features

- ⚠️  **search:** filter across collections through declared joins ([#719](https://github.com/ldelements/lde/pull/719))

### ⚠️  Breaking Changes

- **search:** filter across collections through declared joins  ([#719](https://github.com/ldelements/lde/pull/719))
  the Typesense rebuild and collection-definition options
  take `collectionNameFor: (searchType) => string` instead of `name: string`.
  Pass `collectionNameFor: () => 'x'` where a single name was passed before.
  * fix(search): close four gaps the review found in the join implementation
  - never abort a member of a partly-committed join component: the half-built
    collection it would drop is what the member that DID commit references by
    concrete name, so dropping it broke every join through the live index
    permanently. An orphaned collection is the lesser evil
  - reject `joinable` on an inline reference: the collection definition emitted
    the nesting and silently dropped the reference, so the join validated,
    compiled and only then failed at the engine
  - reject a `collectionNameFor` that gives a join target this type's own
    collection – the trap in migrating a constant from the old `name` option,
    which made the reference point the collection at itself
  - name the empty joined `where` inside an `or` on its own terms; it crashed on
    the missing clause instead of reporting anything
  * fix(pipeline): let a coordinating caller end a run without discarding its output
  - add the optional `RunWriter.abandon(error)`: finalize and release run-level
    resources, keep what was built. It falls back to `abort`, which is already
    right for a writer whose abort discards nothing
  - implement it on the Typesense blue/green rebuild as a lock release without
    the collection drop, and use it for the uncommitted peers of a committed
    member. Skipping them instead held the rebuild lock for its whole TTL and
    failed the next run outright
  - count `joinable` as a Role, so a join-only reference is stored rather than
    pruned as an Internal Field and then joined against a column that is not there
  - tell a lookalike search type apart from a missing schema when a joinable
    reference cannot be resolved
  * fix(search-api-graphql): key a join's `in` arm on IRI like every other identity filter
  - the arm asks what `‹Target›Filter` asks – which of the target's ids the
    field holds – so it must accept the same `[IRI!]` variable a consumer
    declares. Typing it `String` left the join the one place identity was not
    IRI-keyed"
  M	AGENTS.md
  A	docs/decisions/0019-filter-across-collections-through-declared-joins.md
  M	docs/reference/pipeline.md
  M	docs/reference/search-api-graphql.md
  M	docs/reference/search-pipeline.md
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	packages/pipeline/src/writer/writer.ts
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-api-graphql/src/facet-batch.ts
  M	packages/search-api-graphql/test/facet-batch.test.ts
  A	packages/search-api-graphql/test/joins.test.ts
  M	packages/search-api-graphql/vite.config.ts
  M	packages/search-indexer/src/composition.ts
  M	packages/search-pipeline/src/search-index-writer.ts
  A	packages/search-pipeline/test/fixtures/joins-sample.ttl
  A	packages/search-pipeline/test/joins.integration.test.ts
  M	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  M	packages/search-typesense/src/blue-green-rebuild.ts
  M	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/index.ts
  M	packages/search-typesense/src/lock.ts
  M	packages/search-typesense/src/query-compiler.ts
  M	packages/search-typesense/src/rebuild-support.ts
  M	packages/search-typesense/src/search.ts
  M	packages/search-typesense/test/blue-green-rebuild.test.ts
  M	packages/search-typesense/test/collection-definition.test.ts
  M	packages/search-typesense/test/collection-name.test.ts
  M	packages/search-typesense/test/generator-stability.test.ts
  M	packages/search-typesense/test/in-place-rebuild.test.ts
  A	packages/search-typesense/test/joins.test.ts
  M	packages/search-typesense/test/rebuild-error-paths.test.ts
  M	packages/search-typesense/test/rebuild-support.test.ts
  A	packages/search-typesense/test/reference-backfill.integration.test.ts
  M	packages/search-typesense/test/search-engine.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/src/adapter.ts
  M	packages/search/src/index.ts
  A	packages/search/src/join-graph.ts
  M	packages/search/src/query.ts
  M	packages/search/src/schema.ts
  A	packages/search/test/join-graph.test.ts
  M	packages/search/test/query.test.ts
  M	packages/search/test/schema.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.23.0
- Updated @lde/pipeline to 0.36.0
- Updated @lde/search to 0.20.0

## 0.19.0 (2026-08-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.22.0
- Updated @lde/search to 0.19.0

## 0.18.4 (2026-08-14)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.21.3
- Updated @lde/search to 0.18.3

## 0.18.3 (2026-08-12)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.21.2
- Updated @lde/search to 0.18.2

## 0.18.2 (2026-08-12)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.21.1
- Updated @lde/search to 0.18.1

## 0.18.1 (2026-08-12)

### 🚀 Features

- **search-indexer:** add a transform without forking the composition ([#720](https://github.com/ldelements/lde/pull/720))

## 0.18.0 (2026-08-07)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.21.0
- Updated @lde/search to 0.18.0

## 0.17.0 (2026-08-07)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.20.0
- Updated @lde/search to 0.17.0

## 0.16.0 (2026-08-07)

### 🚀 Features

- ⚠️  **search:** declare a field over the indexed dataset ([#708](https://github.com/ldelements/lde/pull/708))

### ⚠️  Breaking Changes

- **search:** declare a field over the indexed dataset  ([#708](https://github.com/ldelements/lde/pull/708))
  `staleDocumentsFilter`, `sourceDocumentsFilter`,
  `thisRunDocumentsFilter` and `membershipSweepFilters` now take the provenance
  field name as their first argument. Callers filtering on the private
  bookkeeping field pass the exported `SOURCE_FIELD`.
  * fix(search): reject a projection value carried by an inline reference
  An inline reference is stored as a nested object and carries a referent's
  projected fields; a projection value is a bare IRI with no referent. Declared
  together they passed validation, so the collection definition declared an
  object field that the projection filled with a string – and every document
  import failed. Also soften datasetField's JSDoc: it is the only such field for
  a type that reached a SearchSchema, not for a hand-built one that skipped
  validation.
  * docs(search-typesense): state what adopting a declared dataset field requires
  - InPlaceRebuild leaves an existing collection alone, so a type that gains a
    `from: 'dataset'` field keeps the old `source` column and has no field for
    the new one: the run imports, then commit fails faceting a field the
    collection does not declare. Say so, and say to rebuild the collection.
  - Note that the writer's stamp reasserts the sweep's column only, never the
    folded search companion a searchable declared field also fans out to –
    folding is the projection's convention, and restating it in the writer would
    put it in two places."
  M	docs/reference/search-typesense.md
  M	docs/reference/search.md
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search-typesense/src/blue-green-rebuild.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/rebuild-support.ts
  M	packages/search-typesense/src/sweep.ts
  M	packages/search-typesense/test/blue-green-rebuild.test.ts
  M	packages/search-typesense/test/in-place-rebuild.test.ts
  M	packages/search-typesense/test/rebuild-support.test.ts
  M	packages/search-typesense/test/sweep.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/CONTEXT.md
  M	packages/search/src/adapter.ts
  M	packages/search/src/index.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/schema.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.19.0
- Updated @lde/search to 0.16.0

## 0.15.2 (2026-08-07)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.18.2
- Updated @lde/pipeline to 0.35.6

## 0.15.1 (2026-08-07)

### 🚀 Features

- **search-pipeline:** extract root types from the dataset registry ([#698](https://github.com/ldelements/lde/pull/698))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.18.1
- Updated @lde/pipeline to 0.35.5

## 0.15.0 (2026-07-31)

### 🚀 Features

- ⚠️  **search:** serve a surfaced inline reference as a nested document ([#689](https://github.com/ldelements/lde/pull/689))

### ⚠️  Breaking Changes

- **search:** serve a surfaced inline reference as a nested document  ([#689](https://github.com/ldelements/lde/pull/689))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.18.0
- Updated @lde/search to 0.15.0

## 0.14.0 (2026-07-31)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.17.0
- Updated @lde/search to 0.14.0

## 0.13.0 (2026-07-30)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.16.0
- Updated @lde/search to 0.13.0

## 0.12.6 (2026-07-27)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.6
- Updated @lde/search to 0.12.3

## 0.12.5 (2026-07-25)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.5
- Updated @lde/pipeline to 0.35.4

## 0.12.4 (2026-07-24)

### 🧱 Updated Dependencies

- Updated @lde/local-sparql-endpoint to 0.2.15
- Updated @lde/search-typesense to 0.15.4
- Updated @lde/pipeline to 0.35.3
- Updated @lde/dataset to 0.7.9
- Updated @lde/search to 0.12.2

## 0.12.3 (2026-07-24)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.3
- Updated @lde/pipeline to 0.35.2

## 0.12.2 (2026-07-24)

### 🚀 Features

- **search-pipeline:** add searchIndexerPipeline convenience ([#647](https://github.com/ldelements/lde/pull/647))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.2
- Updated @lde/pipeline to 0.35.1

## 0.12.1 (2026-07-23)

### 🩹 Fixes

- **search-pipeline:** exclude blank-node subjects from selectByClass ([ee2ca3c](https://github.com/ldelements/lde/commit/ee2ca3c))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.1
- Updated @lde/search to 0.12.1

## 0.12.0 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.15.0
- Updated @lde/pipeline to 0.35.0

## 0.11.2 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.14.2
- Updated @lde/pipeline to 0.34.4

## 0.11.1 (2026-07-23)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.14.1
- Updated @lde/pipeline to 0.34.3

## 0.11.0 (2026-07-22)

### 🚀 Features

- ⚠️  **search:** generate extraction CONSTRUCTs from the search schema ([#630](https://github.com/ldelements/lde/pull/630))

### ⚠️  Breaking Changes

- **search:** generate extraction CONSTRUCTs from the search schema  ([#630](https://github.com/ldelements/lde/pull/630))
  the projection now reads each value under its field’s IR
  alias, not its source path; a reader must emit values under irAlias(type,
  field). path no longer keys the framed node.
  * feat(search-pipeline)!: generate extraction CONSTRUCTs from the search schema
  - Add extractionQuery / extractionQueryString: a pure SearchType →
    QueryConstruct generator (Traqula AstFactory) that mints one IR-Alias
    template triple per path-bearing field, a UNION branch per field reading its
    source path as a SPARQL property path, a free subject for the pipeline’s
    VALUES injection, and a nested template for inline references (recursing to
    the schema’s declared depth).
  - Default a stage’s reader to this generated Extraction CONSTRUCT: readers on
    SearchStageType is now optional, so a SPARQL deployment need not hand-write
    the query, and reader and projection agree by construction on the alias set.
  - Add a schema↔CONSTRUCT contract test (the minted alias set equals the field
    set the projection reads) and an end-to-end round-trip against a local SPARQL
    endpoint (generate → read → frame → project).
  - Drop the stale sparqljs entry from AGENTS.md Key Dependencies and register
    the round-trip endpoint port.
  BREAKING CHANGE: SearchStageType.readers is now optional and defaults to the
  generated Extraction CONSTRUCT; a stage relying on the default must declare its
  fields’ source paths in SPARQL property-path grammar.
  * docs(search-pipeline): explain extraction queries are well-formed for non-deduplicating engines
  - Document that the generated extraction CONSTRUCTs (UNION-per-field, given
    roots, single-subject template, no projected-away constant triple) emit one
    triple per genuine solution on a non-deduplicating engine such as QLever, so
    there is no multiplicative CONSTRUCT inflation.
  - Note that this removes the need for a client-side post-processing dedup pass,
    which would defeat the batch-bounded streaming memory model; the residual
    linear duplication from duplicate input roots is absorbed by the streaming
    per-quad subject index as a cheap backstop."
  M	AGENTS.md
  M	packages/search-pipeline/README.md
  M	packages/search-pipeline/package.json
  A	packages/search-pipeline/src/extraction.ts
  M	packages/search-pipeline/src/index.ts
  M	packages/search-pipeline/src/search-stages.ts
  A	packages/search-pipeline/test/extraction-roundtrip.integration.test.ts
  A	packages/search-pipeline/test/extraction.test.ts
  A	packages/search-pipeline/test/fixtures/drapo-sample.ttl
  M	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search-pipeline/tsconfig.lib.json
  M	packages/search/src/adapter.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.14.0
- Updated @lde/search to 0.12.0

## 0.10.0 (2026-07-21)

### 🚀 Features

- ⚠️  **search:** implement inline references and class-less reference types ([#629](https://github.com/ldelements/lde/pull/629))

### ⚠️  Breaking Changes

- **search:** implement inline references and class-less reference types  ([#629](https://github.com/ldelements/lde/pull/629))
  class is now optional on SearchType (a reference type declares
  none); an inline ref.typeName is resolved and cycle-checked at searchSchema
  construction.
  * feat(search): prune internal fields recursively through surfaced inline referents
  - Prune internal (no-role) fields at every depth: a surfaced (output)
    inline reference now has its referent's internal helper fields removed
    before the writer, so the "a field without a role reaches neither the
    engine nor the API" invariant holds inside nested documents, not just
    at the root.
  - Pruning runs as one post-order pass after all projection, so a derive
    at any depth still reads a helper field before it is removed.
  - Mark ADR 11 Accepted."
  M	docs/decisions/0011-decouple-rdf-depth-from-the-api-surface.md
  M	packages/search-api-graphql/src/build-schema.ts
  M	packages/search-api-graphql/src/facet-batch.ts
  M	packages/search-api-graphql/test/build-schema.test.ts
  M	packages/search-pipeline/src/search-index-writer.ts
  M	packages/search-pipeline/src/search-stages.ts
  M	packages/search-pipeline/src/typed-search-document.ts
  M	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  M	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search-typesense/src/search.ts
  M	packages/search-typesense/test/collection-name.test.ts
  M	packages/search/README.md
  M	packages/search/src/adapter.ts
  M	packages/search/src/engine.ts
  M	packages/search/src/frame-by-type.ts
  M	packages/search/src/index.ts
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/src/testing.ts
  M	packages/search/test/frame-by-type.test.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/schema.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.13.0
- Updated @lde/search to 0.11.0

## 0.9.0 (2026-07-19)

### 🚀 Features

- ⚠️  **search:** make path the whole statement of what projection reads ([#628](https://github.com/ldelements/lde/pull/628))

### ⚠️  Breaking Changes

- **search:** make path the whole statement of what projection reads  ([#628](https://github.com/ldelements/lde/pull/628))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.12.0
- Updated @lde/search to 0.10.0

## 0.8.0 (2026-07-18)

### 🚀 Features

- ⚠️  **search-pipeline:** project inside the batch, per root type (ADR 13) ([#627](https://github.com/ldelements/lde/pull/627))

### ⚠️  Breaking Changes

- **search-pipeline:** project inside the batch, per root type (ADR 13)  ([#627](https://github.com/ldelements/lde/pull/627))
  @lde/search no longer exports projectGraph or TypedSearchDocument, and
  buildSubjectIndex takes only the quad source (no rootTypes).
  * feat(search-pipeline)!: per-type projecting stages, retire the buffering writer
  Compose a search pipeline as one terminal and N per-type stages. searchStages
  builds one projecting Stage per root type: each selects its roots, extracts each
  root's quads, and projects the root-complete batch (projectRoots) into documents
  tagged with their SearchType, so memory is bounded by batchSize roots, not the
  dataset. selectByClass is a convenience selector for the object grain.
  searchIndexWriter becomes a Writer<TypedSearchDocument>: it keeps ADR 9's
  per-collection fan-out and run lifecycle but stops projecting and stops
  buffering, routing each tagged document straight to its type's engine run.
  TypedSearchDocument now lives here, the glue that needs it.
  BREAKING CHANGE: searchIndexWriter now consumes TypedSearchDocument, not Quad,
  and no longer projects; compose it with searchStages.
  * fix(search-pipeline): fail clearly when a selector omits the stage's rootVariable
  The batch project closure dereferenced binding[rootVariable].value directly, so a
  config mismatch (the stage's rootVariable differs from the selector's projected
  variable) threw an opaque TypeError. Guard the deref and throw a named error that
  points at the type and the unbound variable.
  * docs(search): fix the GraphQL indexing example and drop the tag metaphor
  The search-api-graphql README credited searchSchema with indexing (it only builds
  a schema, and the line was an unassigned no-op); clarify that the pipeline indexes
  the superset schema while the GraphQL API serves a subset. Reword the frameSubjects
  comment, which still referenced the removed rootType. Rename the document-SearchType
  relationship from tag to pair throughout (TypedSearchDocument is literally a pair);
  BCP-47 language-tag wording is left untouched."
  M	package-lock.json
  M	packages/search-api-graphql/README.md
  M	packages/search-pipeline/README.md
  M	packages/search-pipeline/package.json
  M	packages/search-pipeline/src/index.ts
  M	packages/search-pipeline/src/search-index-writer.ts
  A	packages/search-pipeline/src/search-stages.ts
  A	packages/search-pipeline/src/typed-search-document.ts
  M	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  A	packages/search-pipeline/test/search-stages.test.ts
  M	packages/search/README.md
  M	packages/search/package.json
  M	packages/search/src/engine.ts
  M	packages/search/src/frame-by-type.ts
  M	packages/search/src/index.ts
  M	packages/search/src/project.ts
  M	packages/search/test/frame-by-type.test.ts
  M	packages/search/test/project.test.ts
  M	packages/search/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.11.0
- Updated @lde/search to 0.9.0

## 0.7.2 (2026-07-18)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.10.2
- Updated @lde/search to 0.8.1

## 0.7.1 (2026-07-17)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.10.1
- Updated @lde/pipeline to 0.34.2

## 0.7.0 (2026-07-16)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.10.0
- Updated @lde/search to 0.8.0

## 0.6.1 (2026-07-16)

### 🚀 Features

- **search-typesense:** derive collection names from the search type ([#604](https://github.com/ldelements/lde/pull/604))

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.9.1
- Updated @lde/search to 0.7.1

## 0.6.0 (2026-07-15)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.9.0
- Updated @lde/search to 0.7.0

## 0.5.0 (2026-07-13)

### 🚀 Features

- ⚠️  **search:** rename to de-overload “schema” in the search family ([#595](https://github.com/ldelements/lde/pull/595))

### ⚠️  Breaking Changes

- **search:** rename to de-overload “schema” in the search family  ([#595](https://github.com/ldelements/lde/pull/595))
  @lde/search SearchType.type is renamed to .class, and
  @lde/search-typesense buildCollectionSchema / CollectionSchemaOptions become
  buildCollectionDefinition / CollectionDefinitionOptions. @lde/search-pipeline
  and @lde/search-api-graphql adapt internally; their own public APIs are
  unchanged."
  M	docs/decisions/0003-search-api-core-query-model.md
  M	docs/decisions/0004-search-api-graphql-surface.md
  M	docs/decisions/0008-resolve-reference-labels-from-per-reference-label-sources.md
  M	docs/decisions/0009-route-a-whole-schema-projection-to-per-type-collections.md
  M	packages/search-api-graphql/test/build-schema.test.ts
  M	packages/search-api-graphql/test/facet-batch.test.ts
  M	packages/search-api-graphql/test/generator-stability.test.ts
  M	packages/search-pipeline/README.md
  M	packages/search-pipeline/src/search-index-writer.ts
  M	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  M	packages/search-typesense/README.md
  M	packages/search-typesense/src/blue-green-rebuild.ts
  R096	packages/search-typesense/src/collection-schema.ts	packages/search-typesense/src/collection-definition.ts
  M	packages/search-typesense/src/in-place-rebuild.ts
  M	packages/search-typesense/src/index.ts
  M	packages/search-typesense/src/rebuild-support.ts
  M	packages/search-typesense/src/search.ts
  M	packages/search-typesense/test/__snapshots__/generator-stability.test.ts.snap
  M	packages/search-typesense/test/blue-green-rebuild.test.ts
  R093	packages/search-typesense/test/collection-schema.test.ts	packages/search-typesense/test/collection-definition.test.ts
  M	packages/search-typesense/test/generator-stability.test.ts
  M	packages/search-typesense/test/in-place-rebuild.test.ts
  M	packages/search-typesense/test/label-sources.test.ts
  M	packages/search-typesense/test/parse-response.test.ts
  M	packages/search-typesense/test/query-compiler.test.ts
  M	packages/search-typesense/test/rebuild-error-paths.test.ts
  M	packages/search-typesense/test/rebuild-support.test.ts
  M	packages/search-typesense/test/search-engine.test.ts
  M	packages/search/README.md
  M	packages/search/src/project.ts
  M	packages/search/src/schema.ts
  M	packages/search/src/testing.ts
  M	packages/search/test/engine.test.ts
  M	packages/search/test/project.test.ts
  M	packages/search/test/query.test.ts
  M	packages/search/test/schema.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.8.0
- Updated @lde/search to 0.6.0

## 0.4.1 (2026-07-12)

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.7.1
- Updated @lde/pipeline to 0.34.1

## 0.4.0 (2026-07-10)

### 🚀 Features

- ⚠️  **search:** route a whole-schema projection to per-type collections ([#592](https://github.com/ldelements/lde/pull/592))

### ⚠️  Breaking Changes

- **search:** route a whole-schema projection to per-type collections  ([#592](https://github.com/ldelements/lde/pull/592))
  projectGraph yields TypedSearchDocument, not SearchDocument. Read
  .document for the projected document.
  * feat(search-pipeline)!: route a whole-schema projection to per-type collections
  searchIndexWriter now fans one mixed projection stream out to the engine writer for
  each root type's collection, instead of streaming to a single writer. It takes a
  writerFor(searchType) factory, opens one engine run per type, and dispatches each
  projected document to the run for its type. A single-collection deployment is the N=1
  case; the pipeline never branches on the multi-collection shape.
  Each type is an independent blue/green rebuild (own collection, alias, lock), so the
  collections commit, sweep and fail in isolation: an empty projection for one type
  touches only its own collection; commit finalizes every collection independently and
  throws an AggregateError if any fails, so a label-collection failure never blocks the
  datasets index going live; abort finalizes only the collections that did not already
  go live (aborting a committed rebuild would drop its now-live collection).
  - add a Typesense-container integration test for independent swaps, one-type failure
    isolation, empty projection and abort cleanup
  - add ADR 9; update the READMEs
  BREAKING CHANGE: searchIndexWriter takes writerFor(searchType) instead of a single
  writer option.
  * fix(search-typesense): make BlueGreenRebuild.commit atomic at the alias swap
  The alias swap is the commit point: once it lands the new collection is live.
  The lock release that followed was unguarded, so a transient failure there
  rejected commit AFTER the swap. A caller that aborts on a rejected commit (the
  pipeline does) would then drop the collection the alias now points at, leaving
  the index pointed at a deleted collection.
  - swallow a post-swap lock-release failure (the lock is reclaimed on its TTL),
    matching the already-guarded superseded-collection delete
  - regression test: commit stays resolved when releasing the lock fails"
  M	README.md
  A	docs/decisions/0009-route-a-whole-schema-projection-to-per-type-collections.md
  M	package-lock.json
  M	packages/search-pipeline/README.md
  M	packages/search-pipeline/package.json
  M	packages/search-pipeline/src/search-index-writer.ts
  A	packages/search-pipeline/test/multi-collection.integration.test.ts
  M	packages/search-pipeline/test/search-index-writer.test.ts
  A	packages/search-pipeline/test/typesense-container.ts
  M	packages/search-pipeline/tsconfig.lib.json
  M	packages/search-pipeline/tsconfig.spec.json
  M	packages/search-typesense/src/blue-green-rebuild.ts
  M	packages/search-typesense/test/rebuild-error-paths.test.ts
  M	packages/search-typesense/vite.config.ts
  M	packages/search/README.md
  M	packages/search/src/index.ts
  M	packages/search/src/project.ts
  M	packages/search/test/project.test.ts

### 🧱 Updated Dependencies

- Updated @lde/search-typesense to 0.7.0
- Updated @lde/search to 0.5.0

## 0.3.1 (2026-07-10)

### 🧱 Updated Dependencies

- Updated @lde/search to 0.4.1

## 0.3.0 (2026-07-09)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.34.0

## 0.2.0 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/search to 0.4.0

## 0.1.2 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.4

## 0.1.1 (2026-07-08)

### 🚀 Features

- **search-pipeline:** compose search indexing as a pipeline instance ([#565](https://github.com/ldelements/lde/pull/565))

### 🧱 Updated Dependencies

- Updated @lde/pipeline to 0.33.3
- Updated @lde/search to 0.3.1