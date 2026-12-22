# @lde/sparql-importer

Import RDF data dumps to a local SPARQL endpoint. This is useful when:

- the dataset does not offer a SPARQL endpoint itself
- or when it does but the endpoint is too slow or unreliable, particularly for more complex SPARQL queries.

## Installation

```sh
npm install @lde/sparql-importer
```

This package is **interface-only**: it defines the `Importer` contract and its
result types (`ImportSuccessful`, `ImportFailed`, `NotSupported`) that pipeline
components program against. It ships no importer of its own.

## The `Importer` contract

`import(distributions)` picks a distribution whose format the importer supports,
downloads it, and indexes it, trying the next one when that fails. It resolves to an `ImportResult`: a plain
object whose `type` tells which of three results it is:

- `ImportSuccessful` (`type: 'successful'`) – with the imported `distribution`,
  an optional `identifier` (e.g. the index name), an optional `tripleCount`, the
  `warnings` collected along the way, and an optional `engine` (`{ name, version }`)
  naming the store engine that built the imported data, when the importer can tell;
- `ImportFailed` (`type: 'failed'`) – with the `distribution` that failed and the
  `error` message;
- `NotSupported` (`type: 'not-supported'`) – when none of the distributions use a
  supported format (`distribution` is then optional).

Check the `type` rather than using `instanceof`, so results still match when
`@lde/sparql-importer` is installed more than once:

```ts
const result = await importer.import(distributions);
if (result.type === 'successful') {
  console.log(`Imported ${result.tripleCount} triples`);
}
```

### Candidates

An importer may declare `candidates(distributions)`: the given distributions it
would try, in the order it tries them, leaving out those it cannot import. Its
`import` then tries them in that order. How it chooses is up to the importer:
by media type, file extension, size or anything else.

Declaring it lets a caller tell in advance which distribution `import` will
pick. `ImportResolver` in [@lde/pipeline](./pipeline#distribution-resolver) uses
it to determine in advance which distribution will be fetched.

```ts
import type { Distribution } from '@lde/dataset';
import type { Importer } from '@lde/sparql-importer';

const mediaTypes = ['application/n-triples', 'text/turtle'];

class MyImporter implements Importer {
  candidates(distributions: Distribution[]) {
    return distributions
      .filter(
        (d) => d.mimeType !== undefined && mediaTypes.includes(d.mimeType),
      )
      .sort(
        (a, b) =>
          mediaTypes.indexOf(a.mimeType!) - mediaTypes.indexOf(b.mimeType!),
      );
  }

  async import(distributions: Distribution[]) {
    for (const distribution of this.candidates(distributions)) {
      // download and index; return the first successful result
    }
    return { type: 'not-supported' } as const;
  }
}
```

## `ImporterOptions`

Store-agnostic options shared by all `Importer` implementations:

- `taskRunner` (required) – the [`@lde/task-runner`](./task-runner) that executes
  the import work;
- `downloader` (optional) – an [`@lde/distribution-downloader`](./distribution-downloader)
  `Downloader` for fetching the distribution; plug in a custom one for different
  caching or authentication;
- `cacheIndex` (optional, default `true`) – cache indices and skip re-indexing
  when source data is unchanged.

The concrete adapter is [`@lde/sparql-qlever`](./sparql-qlever), whose
`Importer` downloads a distribution and builds a
[QLever](https://github.com/ad-freiburg/qlever) index from it, and whose
`createQlever` pairs it with a matching
[`@lde/sparql-server`](./sparql-server) `Server` for use in an
[`@lde/pipeline`](./pipeline) `ImportResolver`.
