# @lde/dataset

Classes for working with DCAT Datasets and Distributions.

## Installation

```sh
npm install @lde/dataset
```

## API

The package exports:

- `Dataset` – a DCAT dataset with `iri`, `title`, `description`, `language`, `license`, `creator`, `publisher` and its `distributions`. `distributionsConformingTo(profiles)` returns the distributions that declare one of `profiles` in `conformsTo` if any does, otherwise all of them; resolvers in [`@lde/pipeline`](./pipeline#profiles) use it to read only the distributions in a given data model. `getDownloadDistributions(profiles)` returns the downloadable (non-SPARQL) distributions among those, compressed ones first, then by access URL, so their order does not depend on the order the dataset lists them in. The static `Dataset.localFile(path)` creates a dataset of one local file, identified by the file’s URL.
- `DatasetArguments` – the options object the `Dataset` constructor takes; only `iri` and `distributions` are required.
- `Creator` and `Publisher` – an agent’s `iri` plus its language-mapped `name`.
- `Distribution` – a DCAT distribution with `accessUrl`, `mediaType` (an IANA media type URI per DCAT-AP 3.0, or a plain content type for convenience), `mimeType`, `compressFormat`, `byteSize`, `lastModified` and more. The static `Distribution.sparql(endpoint, namedGraph?)` creates a SPARQL distribution, and `Distribution.localFile(path)` one read from a file on this machine.
  - `localPath` – the read-only absolute path of the file, set only by `Distribution.localFile(path)`, which derives the format from the extension: `.nt`, `.nq`, `.ttl`, `.trig`, `.jsonld` or `.rdf`, optionally followed by `.gz` or `.zip`. A `file:` `accessUrl` alone grants no filesystem access, so a distribution described by a registry cannot make the process read its files.
  - `conformsTo` – the specifications the distribution conforms to, such as the protocol it is accessed with and the application profiles of its data; `conformsToAny(specifications)` tells whether it declares any of them, comparing IRIs exactly.
  - `isSparql()` – `true` when the distribution’s `conformsTo` includes the SPARQL 1.1 Protocol URI (`SPARQL_URI`, `https://www.w3.org/TR/sparql11-protocol/`) or its `mimeType` is `application/sparql-query` or `application/sparql-results+json`.
  - `compressMimeType` – plain content type derived from `compressFormat` (e.g. `application/gzip`), or `undefined` when no compression format is declared.
  - `compressedMimeType` – the full content type a server is expected to send for the compressed download: `mimeType` with the compression suffix appended (e.g. `application/n-quads+gzip`), or `undefined` when no media type or no recognised compression format is declared.
  - `namedGraph` and `subjectFilter` – optional fields narrowing a SPARQL distribution: the named graph to query, and a SPARQL pattern fragment that pipeline queries splice in to restrict the subjects they select. A SPARQL distribution whose access URL names one absolute graph IRI with the SPARQL 1.1 Protocol’s `default-graph-uri` parameter takes `namedGraph` from it; other graph parameters stay in the URL for the server.
  - `queryUrl` – the URL to send queries to: while `namedGraph` is set, `accessUrl` without the `default-graph-uri` parameter it came from; otherwise `accessUrl` itself. `accessUrl` keeps identifying the distribution.
- `IANA_MEDIA_TYPE_PREFIX` – the `https://www.iana.org/assignments/media-types/` prefix that turns a plain content type into a DCAT-AP 3.0 media type URI.
- `RdfFormat` and `rdfFormatToFileExtension()` – RDF serialization formats and their file extensions.
- `rdfMediaTypes`, `sparqlMediaTypes` and `compressionMediaTypes` – media type constants for matching distributions. Note that `compressionMediaTypes` includes `application/octet-stream`: servers commonly label compressed bodies as opaque bytes, so consumers matching a declared RDF media type should ignore it like the gzip/zip types.
- `skolemIri()` and `hashSuffix()` – mint deterministic IRIs for otherwise-anonymous structural nodes, instead of blank nodes whose labels are not preserved across separately serialised documents.
- `assertSafeIri()` – throw if an IRI contains characters that could break out of a SPARQL `<…>` IRI reference.

Most exports carry JSDoc, so your editor shows inline documentation as you use them.
