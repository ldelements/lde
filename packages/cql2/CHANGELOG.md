## 0.1.0 (2026-12-11)

### 🚀 Features

- ⚠️  **cql2:** build a filter from its description ([#1168](https://github.com/ldelements/lde/pull/1168))

### ⚠️  Breaking Changes

- **cql2:** build a filter from its description  ([#1168](https://github.com/ldelements/lde/pull/1168))
  compileFilter now refuses a filter with a blank or
  whitespace-only value, which it used to accept. Remove such values from stored
  filters.
  * test(search): expect the non-blank value problems from cql2"
  M	README.md
  M	docs/reference/cql2.md
  M	packages/cql2/README.md
  M	packages/cql2/package.json
  A	packages/cql2/src/build.ts
  M	packages/cql2/src/filter.ts
  M	packages/cql2/src/index.ts
  A	packages/cql2/test/build.test.ts
  M	packages/cql2/test/filter.test.ts
  M	packages/search/test/stored-filter.test.ts

## 0.0.2 (2026-12-06)

### 🚀 Features

- **cql2:** describe a filter as conditions and groups ([#1144](https://github.com/ldelements/lde/pull/1144))

## 0.0.1 (2026-11-26)

### 🚀 Features

- **search:** mark a document with the stored filters it matches ([#1119](https://github.com/ldelements/lde/pull/1119))