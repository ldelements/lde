## 0.10.0 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.10.0

## 0.9.1 (2026-12-16)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.9.1

## 0.9.0 (2026-12-10)

### 🚀 Features

- ⚠️  **dataset:** select distributions by profile and read the graph from the access URL ([#1157](https://github.com/ldelements/lde/pull/1157))

### ⚠️  Breaking Changes

- **dataset:** select distributions by profile and read the graph from the access URL  ([#1157](https://github.com/ldelements/lde/pull/1157))
  Distribution.conformsTo is a readonly URL[] instead of
  an optional URL, and the constructor takes an array. Replace
  new Distribution(url, mediaType, conformsTo) with
  new Distribution(url, mediaType, [conformsTo]), and compare with
  distribution.conformsToAny([new URL(iri)]) instead of
  distribution.conformsTo?.toString() === iri.
  * feat(pipeline): read only the distributions that declare a profile
  When a publisher offers the same data in several data models, the
  distributions that declare the profile a consumer needs are the ones
  to read. SparqlDistributionResolver and ImportResolver take a profiles
  option and use only the distributions that
  Dataset.distributionsConformingTo() returns, as source and as
  fallback, across endpoints and dumps.
  A SPARQL distribution is queried at its queryUrl, so a graph named in
  the access URL is scoped with FROM rather than a protocol parameter,
  which some servers ignore."
  M	docs/reference/dataset.md
  M	docs/reference/distribution-monitor.md
  M	docs/reference/pipeline.md
  M	packages/dataset-registry-client/src/client.ts
  M	packages/dataset-registry-client/src/schema.ts
  M	packages/dataset-registry-client/test/client.test.ts
  M	packages/dataset-registry-client/test/fixtures/registry.ttl
  M	packages/dataset/src/dataset.ts
  M	packages/dataset/src/distribution.ts
  M	packages/dataset/test/dataset.test.ts
  M	packages/dataset/test/distribution.test.ts
  M	packages/distribution-monitor/src/config.ts
  M	packages/distribution-monitor/test/config.test.ts
  M	packages/distribution-monitor/vite.config.ts
  M	packages/pipeline/src/distribution/importResolver.ts
  M	packages/pipeline/src/distribution/resolver.ts
  M	packages/pipeline/src/sparql/reader.ts
  M	packages/pipeline/src/sparql/selector.ts
  M	packages/pipeline/test/distribution/importResolver.test.ts
  M	packages/pipeline/test/distribution/resolver.test.ts
  M	packages/pipeline/test/sparql/reader.test.ts
  M	packages/pipeline/test/sparql/selector.test.ts
  M	packages/pipeline/vite.config.ts

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.9.0
- Updated @lde/dataset to 0.11.0

## 0.8.1 (2026-11-25)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.8.1

## 0.8.0 (2026-11-13)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.8.0

## 0.7.0 (2026-11-11)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.7.0

## 0.6.0 (2026-11-10)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.6.0

## 0.3.2 (2026-10-28)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.3.2

## 0.3.1 (2026-10-27)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.3.1

## 0.2.10 (2026-10-14)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.10
- Updated @lde/dataset to 0.7.10

## 0.2.9 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.9

## 0.2.8 (2026-08-24)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.8

## 0.2.7 (2026-07-24)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.7
- Updated @lde/dataset to 0.7.9

## 0.2.6 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.6

## 0.2.5 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.5

## 0.2.4 (2026-07-08)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.4

## 0.2.3 (2026-06-26)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.2.3
- Updated @lde/dataset to 0.7.8

## 0.1.16 (2026-06-19)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.13

## 0.1.15 (2026-06-18)

### 🩹 Fixes

- **distribution-monitor:** maintain latest observations by upsert, not a materialized view ([#493](https://github.com/ldelements/lde/pull/493))

## 0.1.14 (2026-06-18)

### 🩹 Fixes

- **distribution-monitor:** tolerate lock timeout on boot-time index check ([#492](https://github.com/ldelements/lde/pull/492))

## 0.1.13 (2026-06-18)

### 🚀 Features

- **distribution-monitor:** set lock and statement timeouts on the DB connection ([#490](https://github.com/ldelements/lde/pull/490))

## 0.1.12 (2026-06-18)

### 🩹 Fixes

- **distribution-monitor:** reconcile schema via pushSchema diff, not full DDL each boot ([#489](https://github.com/ldelements/lde/pull/489))

## 0.1.11 (2026-06-18)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.12

## 0.1.10 (2026-06-17)

### 🚀 Features

- **distribution-probe:** retry transport errors before reporting unavailable ([#487](https://github.com/ldelements/lde/pull/487))

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.11

## 0.1.9 (2026-06-15)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.10
- Updated @lde/dataset to 0.7.7

## 0.1.8 (2026-06-15)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.9
- Updated @lde/dataset to 0.7.6

## 0.1.7 (2026-06-10)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.8
- Updated @lde/dataset to 0.7.5

## 0.1.6 (2026-06-08)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.7

## 0.1.5 (2026-06-08)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.6

## 0.1.4 (2026-06-01)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.5

## 0.1.3 (2026-05-27)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.4

## 0.1.2 (2026-05-21)

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.3
- Updated @lde/dataset to 0.7.4

## 0.1.1 (2026-04-23)

### 🚀 Features

- consolidate probing, rename sparql-monitor to distribution-monitor ([#358](https://github.com/ldelements/lde/pull/358))

### 🧱 Updated Dependencies

- Updated @lde/distribution-probe to 0.1.2
- Updated @lde/dataset to 0.7.3

## 0.5.13 (2026-02-27)

### 🩹 Fixes

- **sparql-monitor:** resolve stream type incompatibility with @types/node 25 ([f839619](https://github.com/ldelements/lde/commit/f839619))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.5.12 (2026-02-16)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.11 (2026-02-13)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.10 (2026-02-13)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.9 (2026-02-11)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.8 (2026-02-11)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.7 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.6 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.5 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.4 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.3 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.2 (2026-02-09)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.5.1 (2026-02-09)

### 🩹 Fixes

- include vite.config.ts in tsconfig.spec.json for all packages ([#64](https://github.com/ldelements/lde/pull/64))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.5.0 (2026-02-07)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.4.1 (2026-02-06)

This was a version bump only for @lde/sparql-monitor to align it with other projects, there were no code changes.

## 0.4.0 (2026-01-26)

### 🚀 Features

- **sparql-monitor:** support Basic auth credentials in endpoint URLs ([#44](https://github.com/ldelements/lde/pull/44))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.3.0 (2026-01-23)

### 🚀 Features

- **sparql-monitor:** export SparqlMonitor class and options type ([#43](https://github.com/ldelements/lde/pull/43))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.2.2 (2026-01-23)

### 🩹 Fixes

- **sparql-monitor:** use generateMigration instead of broken pushSchema ([#40](https://github.com/ldelements/lde/pull/40))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.2.1 (2026-01-23)

### 🩹 Fixes

- **sparql-monitor:** upgrade Drizzle to fix ESM compatibility ([#39](https://github.com/ldelements/lde/pull/39))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.2.0 (2026-01-22)

### 🚀 Features

- **sparql-monitor:** add CLI with TypeScript config support ([#38](https://github.com/ldelements/lde/pull/38))

### ❤️ Thank You

- David de Boer @ddeboer

## 0.1.0 (2026-01-20)

### 🚀 Features

- add @lde/sparql-monitor package ([#37](https://github.com/ldelements/lde/pull/37))

### ❤️ Thank You

- David de Boer @ddeboer