# LDE – Linked Data Elements

**Coherent, composable building blocks for your Linked Data apps and pipelines.**

[![CI](https://github.com/ldelements/lde/actions/workflows/ci.yml/badge.svg)](https://github.com/ldelements/lde/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

📖 **[Documentation](https://ldelements.org/)** – guide, package reference and design decisions.

Every organization working with Linked Data ends up building the same infrastructure from scratch:
endpoint management, data import, transformation pipelines, dataset discovery.

**LDE** covers the **full Linked Data lifecycle** – from discovery and ingestion through transformation to publication –
as an **open-source toolkit of composable building blocks** for Node.js.

Data transformations are expressed as plain SPARQL queries: portable, transparent and free of vendor lock-in.

## Key capabilities

- **Discover** datasets from DCAT-AP 3.0 registries.
- **Download** and import data dumps to a local SPARQL endpoint for querying.
- **Transform** datasets with pure SPARQL CONSTRUCT queries: composable stages with fan-out item selection.
- **Analyze** datasets with VoID statistics and SPARQL monitoring.
- **Publish** results to SPARQL endpoints or local files.
- **Serve** RDF data over HTTP with content negotiation (Fastify plugin).

## Standards

| Standard                                                              | Usage                                                                                                                                         |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [DCAT-AP 3.0](https://semiceu.github.io/DCAT-AP/releases/3.0.0/) (EU) | Dataset discovery and registry queries                                                                                                        |
| [SPARQL 1.1](https://www.w3.org/TR/sparql11-query/)                   | Data transformations, dataset queries and endpoint management                                                                                 |
| [SHACL](https://www.w3.org/TR/shacl/)                                 | Per-class sampling (`@lde/pipeline-shacl-sampler`), validation (`@lde/pipeline-shacl-validator`) and documentation generation (`@lde/docgen`) |
| [VoID](https://www.w3.org/TR/void/)                                   | Statistical analysis of RDF datasets (`@lde/pipeline-void`)                                                                                   |
| [RDF/JS](https://rdf.js.org/)                                         | Internal data model (N3)                                                                                                                      |
| [LDES](https://semiceu.github.io/LinkedDataEventStreams/) (EU)        | Event stream consumption and publication (planned)                                                                                            |

## Quick example

```typescript
import {
  Pipeline,
  Stage,
  SparqlConstructReader,
  SparqlItemSelector,
  SparqlUpdateWriter,
  ManualDatasetSelection,
} from '@lde/pipeline';

const pipeline = new Pipeline({
  datasetSelector: new ManualDatasetSelection([dataset]),
  stages: [
    new Stage({
      name: 'per-class',
      itemSelector: new SparqlItemSelector({
        query: 'SELECT DISTINCT ?class WHERE { ?s a ?class }',
      }),
      readers: new SparqlConstructReader({
        query:
          'CONSTRUCT { ?class a <http://example.org/Class> } WHERE { ?s a ?class }',
      }),
    }),
  ],
  writers: new SparqlUpdateWriter({
    endpoint: new URL('http://localhost:7200/repositories/lde/statements'),
  }),
});

await pipeline.run();
```

## Packages

<table>
<tr><th colspan="2" align="left">Discovery – Find and retrieve dataset descriptions from registries</th></tr>
<tr>
  <td><a href="packages/dataset">@lde/dataset</a><br><a href="https://www.npmjs.com/package/@lde/dataset"><img src="https://img.shields.io/npm/v/@lde/dataset" alt="npm"></a></td>
  <td>Core dataset and distribution objects</td>
</tr>
<tr>
  <td><a href="packages/dataset-registry-client">@lde/dataset-registry-client</a><br><a href="https://www.npmjs.com/package/@lde/dataset-registry-client"><img src="https://img.shields.io/npm/v/@lde/dataset-registry-client" alt="npm"></a></td>
  <td>Retrieve dataset descriptions from DCAT-AP 3.0 registries</td>
</tr>
<tr><th colspan="2" align="left">Processing – Transform, enrich and analyse datasets with SPARQL pipelines</th></tr>
<tr>
  <td><a href="packages/pipeline">@lde/pipeline</a><br><a href="https://www.npmjs.com/package/@lde/pipeline"><img src="https://img.shields.io/npm/v/@lde/pipeline" alt="npm"></a></td>
  <td>Build pipelines that query, transform and enrich Linked Data</td>
</tr>
<tr>
  <td><a href="packages/pipeline-shacl-sampler">@lde/pipeline-shacl-sampler</a><br><a href="https://www.npmjs.com/package/@lde/pipeline-shacl-sampler"><img src="https://img.shields.io/npm/v/@lde/pipeline-shacl-sampler" alt="npm"></a></td>
  <td>Per-class sampling stages derived from SHACL shapes</td>
</tr>
<tr>
  <td><a href="packages/pipeline-shacl-validator">@lde/pipeline-shacl-validator</a><br><a href="https://www.npmjs.com/package/@lde/pipeline-shacl-validator"><img src="https://img.shields.io/npm/v/@lde/pipeline-shacl-validator" alt="npm"></a></td>
  <td>SHACL validation for pipeline stages</td>
</tr>
<tr>
  <td><a href="packages/pipeline-void">@lde/pipeline-void</a><br><a href="https://www.npmjs.com/package/@lde/pipeline-void"><img src="https://img.shields.io/npm/v/@lde/pipeline-void" alt="npm"></a></td>
  <td>VoID statistical analysis for RDF datasets</td>
</tr>
<tr>
  <td><a href="packages/distribution-downloader">@lde/distribution-downloader</a><br><a href="https://www.npmjs.com/package/@lde/distribution-downloader"><img src="https://img.shields.io/npm/v/@lde/distribution-downloader" alt="npm"></a></td>
  <td>Download distributions for local processing</td>
</tr>
<tr>
  <td><a href="packages/distribution-health">@lde/distribution-health</a><br><a href="https://www.npmjs.com/package/@lde/distribution-health"><img src="https://img.shields.io/npm/v/@lde/distribution-health" alt="npm"></a></td>
  <td>Derive distribution usability from reachability and RDF validity</td>
</tr>
<tr>
  <td><a href="packages/distribution-probe">@lde/distribution-probe</a><br><a href="https://www.npmjs.com/package/@lde/distribution-probe"><img src="https://img.shields.io/npm/v/@lde/distribution-probe" alt="npm"></a></td>
  <td>Probe distributions for availability and metadata</td>
</tr>
<tr>
  <td><a href="packages/iiif-change-discovery-client">@lde/iiif-change-discovery-client</a><br><a href="https://www.npmjs.com/package/@lde/iiif-change-discovery-client"><img src="https://img.shields.io/npm/v/@lde/iiif-change-discovery-client" alt="npm"></a></td>
  <td>Harvest a IIIF Change Discovery stream incrementally, in bounded memory</td>
</tr>
<tr>
  <td><a href="packages/iiif-image">@lde/iiif-image</a><br><a href="https://www.npmjs.com/package/@lde/iiif-image"><img src="https://img.shields.io/npm/v/@lde/iiif-image" alt="npm"></a></td>
  <td>Find a IIIF manifest’s painted images and read their image services’ dimensions, limits and sizes</td>
</tr>
<tr>
  <td><a href="packages/iiif-validator">@lde/iiif-validator</a><br><a href="https://www.npmjs.com/package/@lde/iiif-validator"><img src="https://img.shields.io/npm/v/@lde/iiif-validator" alt="npm"></a></td>
  <td>Validate that a URL resolves to a valid IIIF Presentation Manifest</td>
</tr>
<tr>
  <td><a href="packages/resolver">@lde/resolver</a><br><a href="https://www.npmjs.com/package/@lde/resolver"><img src="https://img.shields.io/npm/v/@lde/resolver" alt="npm"></a></td>
  <td>Resolve external references with a durable store, bounds, retry and isolation</td>
</tr>
<tr>
  <td><a href="packages/sparql-importer">@lde/sparql-importer</a><br><a href="https://www.npmjs.com/package/@lde/sparql-importer"><img src="https://img.shields.io/npm/v/@lde/sparql-importer" alt="npm"></a></td>
  <td>Import data dumps to a local SPARQL endpoint for querying</td>
</tr>
<tr>
  <td><a href="packages/sparql-anything">@lde/sparql-anything</a><br><a href="https://www.npmjs.com/package/@lde/sparql-anything"><img src="https://img.shields.io/npm/v/@lde/sparql-anything" alt="npm"></a></td>
  <td>Convert tabular and other non-RDF sources to RDF with the SPARQL Anything CLI</td>
</tr>
<tr>
  <td><a href="packages/date-normalization">@lde/date-normalization</a><br><a href="https://www.npmjs.com/package/@lde/date-normalization"><img src="https://img.shields.io/npm/v/@lde/date-normalization" alt="npm"></a></td>
  <td>Repair date literals: keep valid dates in their own datatype and read catalogue notations such as ‘ca. 1548’ as ISO 8601 or EDTF</td>
</tr>
<tr><th colspan="2" align="left">Publication – Serve and document your data</th></tr>
<tr>
  <td><a href="packages/change-detection">@lde/change-detection</a><br><a href="https://www.npmjs.com/package/@lde/change-detection"><img src="https://img.shields.io/npm/v/@lde/change-detection" alt="npm"></a></td>
  <td>Tell whether an RDF document changed since its last write, so writers can skip the unchanged ones</td>
</tr>
<tr>
  <td><a href="packages/fastify-rdf">@lde/fastify-rdf</a><br><a href="https://www.npmjs.com/package/@lde/fastify-rdf"><img src="https://img.shields.io/npm/v/@lde/fastify-rdf" alt="npm"></a></td>
  <td>Fastify plugin for RDF content negotiation and request body parsing</td>
</tr>
<tr>
  <td><a href="packages/docgen">@lde/docgen</a><br><a href="https://www.npmjs.com/package/@lde/docgen"><img src="https://img.shields.io/npm/v/@lde/docgen" alt="npm"></a></td>
  <td>Generate documentation from RDF such as SHACL shapes</td>
</tr>
<tr>
  <td><a href="packages/search">@lde/search</a><br><a href="https://www.npmjs.com/package/@lde/search"><img src="https://img.shields.io/npm/v/@lde/search" alt="npm"></a></td>
  <td>The search core: projects RDF into engine-agnostic search documents (framing + a declarative field spec)</td>
</tr>
<tr>
  <td><a href="packages/search-api-graphql">@lde/search-api-graphql</a><br><a href="https://www.npmjs.com/package/@lde/search-api-graphql"><img src="https://img.shields.io/npm/v/@lde/search-api-graphql" alt="npm"></a></td>
  <td>Engine- and domain-agnostic GraphQL surface for search: builds an executable GraphQL schema from a SearchSchema at runtime and serves it as a framework-agnostic fetch handler with a self-contained playground</td>
</tr>
<tr>
  <td><a href="packages/search-api-rest">@lde/search-api-rest</a><br><a href="https://www.npmjs.com/package/@lde/search-api-rest"><img src="https://img.shields.io/npm/v/@lde/search-api-rest" alt="npm"></a></td>
  <td>Engine- and domain-agnostic REST surface for search, following NDE’s Integration Layer API specification: serves a SearchSchema as collections, entities and facets in JSON-LD, with a context and OpenAPI description generated from the schema</td>
</tr>
<tr>
  <td><a href="packages/search-api-server">@lde/search-api-server</a><br><a href="https://www.npmjs.com/package/@lde/search-api-server"><img src="https://img.shields.io/npm/v/@lde/search-api-server" alt="npm"></a></td>
  <td>The served search API as a bootable process and prebuilt Docker image: mounts a schema-declaration module, binds the GraphQL and REST handlers to a Typesense engine, and serves /graphql, the REST API and /health from environment config</td>
</tr>
<tr>
  <td><a href="packages/search-indexer">@lde/search-indexer</a><br><a href="https://www.npmjs.com/package/@lde/search-indexer"><img src="https://img.shields.io/npm/v/@lde/search-indexer" alt="npm"></a></td>
  <td>The search indexer as a bootable process and prebuilt Docker image: mounts the same schema-declaration module as the API server, selects datasets from a registry, and rebuilds the Typesense collections from environment config</td>
</tr>
<tr>
  <td><a href="packages/search-pipeline">@lde/search-pipeline</a><br><a href="https://www.npmjs.com/package/@lde/search-pipeline"><img src="https://img.shields.io/npm/v/@lde/search-pipeline" alt="npm"></a></td>
  <td>Applies the @lde/search projection inside an @lde/pipeline run, fanning each document out to the transactional engine writer for its type’s collection (owns no projection itself)</td>
</tr>
<tr>
  <td><a href="packages/search-typesense">@lde/search-typesense</a><br><a href="https://www.npmjs.com/package/@lde/search-typesense"><img src="https://img.shields.io/npm/v/@lde/search-typesense" alt="npm"></a></td>
  <td>Typesense engine adapter: transactional Blue/green (build fresh, swap atomically) and In-place (update the live index) rebuild writers</td>
</tr>
<tr>
  <td><a href="packages/cql2">@lde/cql2</a><br><a href="https://www.npmjs.com/package/@lde/cql2"><img src="https://img.shields.io/npm/v/@lde/cql2" alt="npm"></a></td>
  <td>Reader and builder for a subset of CQL2 JSON filters: checks a filter against the properties it may name, tests records against it, and describes and builds it as conditions and groups</td>
</tr>
<tr>
  <td><a href="packages/text-normalization">@lde/text-normalization</a><br><a href="https://www.npmjs.com/package/@lde/text-normalization"><img src="https://img.shields.io/npm/v/@lde/text-normalization" alt="npm"></a></td>
  <td>Text folding (diacritic stripping and transliteration) for search index and query normalization</td>
</tr>
<tr><th colspan="2" align="left">Monitoring – Observe pipeline runs and endpoint health</th></tr>
<tr>
  <td><a href="packages/distribution-monitor">@lde/distribution-monitor</a><br><a href="https://www.npmjs.com/package/@lde/distribution-monitor"><img src="https://img.shields.io/npm/v/@lde/distribution-monitor" alt="npm"></a></td>
  <td>Monitor DCAT distributions (SPARQL endpoints and data dumps) with periodic probes</td>
</tr>
<tr>
  <td><a href="packages/pipeline-console-reporter">@lde/pipeline-console-reporter</a><br><a href="https://www.npmjs.com/package/@lde/pipeline-console-reporter"><img src="https://img.shields.io/npm/v/@lde/pipeline-console-reporter" alt="npm"></a></td>
  <td>Console progress reporter for pipelines</td>
</tr>
<tr>
  <td><a href="packages/pipeline-logger-reporter">@lde/pipeline-logger-reporter</a><br><a href="https://www.npmjs.com/package/@lde/pipeline-logger-reporter"><img src="https://img.shields.io/npm/v/@lde/pipeline-logger-reporter" alt="npm"></a></td>
  <td>Reporter that logs pipeline events to a structured logger of your choice</td>
</tr>
<tr><th colspan="2" align="left">Infrastructure – Manage SPARQL servers and run tasks</th></tr>
<tr>
  <td><a href="packages/host-limiter">@lde/host-limiter</a><br><a href="https://www.npmjs.com/package/@lde/host-limiter"><img src="https://img.shields.io/npm/v/@lde/host-limiter" alt="npm"></a></td>
  <td>Concurrent map bounded by a global cap and an adaptive per-host limit</td>
</tr>
<tr>
  <td><a href="packages/public-fetch">@lde/public-fetch</a><br><a href="https://www.npmjs.com/package/@lde/public-fetch"><img src="https://img.shields.io/npm/v/@lde/public-fetch" alt="npm"></a></td>
  <td>Fetch URLs from other people’s data without reaching internal addresses</td>
</tr>
<tr>
  <td><a href="packages/local-sparql-endpoint">@lde/local-sparql-endpoint</a><br><a href="https://www.npmjs.com/package/@lde/local-sparql-endpoint"><img src="https://img.shields.io/npm/v/@lde/local-sparql-endpoint" alt="npm"></a></td>
  <td>Quickly start a local SPARQL endpoint for testing and development</td>
</tr>
<tr>
  <td><a href="packages/sparql-server">@lde/sparql-server</a><br><a href="https://www.npmjs.com/package/@lde/sparql-server"><img src="https://img.shields.io/npm/v/@lde/sparql-server" alt="npm"></a></td>
  <td>Start, stop and control SPARQL servers</td>
</tr>
<tr>
  <td><a href="packages/sparql-qlever">@lde/sparql-qlever</a><br><a href="https://www.npmjs.com/package/@lde/sparql-qlever"><img src="https://img.shields.io/npm/v/@lde/sparql-qlever" alt="npm"></a></td>
  <td>QLever SPARQL adapter for importing and serving data</td>
</tr>
<tr>
  <td><a href="packages/wait-for-sparql">@lde/wait-for-sparql</a><br><a href="https://www.npmjs.com/package/@lde/wait-for-sparql"><img src="https://img.shields.io/npm/v/@lde/wait-for-sparql" alt="npm"></a></td>
  <td>Wait for a SPARQL endpoint to become available</td>
</tr>
<tr>
  <td><a href="packages/task-runner">@lde/task-runner</a><br><a href="https://www.npmjs.com/package/@lde/task-runner"><img src="https://img.shields.io/npm/v/@lde/task-runner" alt="npm"></a></td>
  <td>Task runner core classes and interfaces</td>
</tr>
<tr>
  <td><a href="packages/task-runner-docker">@lde/task-runner-docker</a><br><a href="https://www.npmjs.com/package/@lde/task-runner-docker"><img src="https://img.shields.io/npm/v/@lde/task-runner-docker" alt="npm"></a></td>
  <td>Run tasks in Docker containers</td>
</tr>
<tr>
  <td><a href="packages/task-runner-native">@lde/task-runner-native</a><br><a href="https://www.npmjs.com/package/@lde/task-runner-native"><img src="https://img.shields.io/npm/v/@lde/task-runner-native" alt="npm"></a></td>
  <td>Run tasks natively on the host system</td>
</tr>
<tr>
  <td><a href="packages/task-runner-http">@lde/task-runner-http</a><br><a href="https://www.npmjs.com/package/@lde/task-runner-http"><img src="https://img.shields.io/npm/v/@lde/task-runner-http" alt="npm"></a></td>
  <td>Run tasks in another container of the pod, such as a sidecar</td>
</tr>
</table>

## Architecture

See the [architecture documentation](https://ldelements.org/guide/architecture) for how the packages fit together, including the full dependency diagram.

## Who uses LD Elements

<a href="https://netwerkdigitaalerfgoed.nl/en/"><img src="https://github.com/netwerk-digitaal-erfgoed.png?size=40" width="20" valign="middle"></a>&ensp;<a href="https://netwerkdigitaalerfgoed.nl/en/">Netwerk Digitaal Erfgoed</a> – Dutch national digital heritage infrastructure, commissioned by the Ministry of Education, Culture and Science

<a href="https://dc4eu.nl"><img src="https://dc4eu.nl/wp-content/uploads/2022/01/logo.png" width="20" valign="middle"></a>&ensp;<a href="https://dc4eu.nl">DC4EU</a> – Dutch Collections for Europe, the accredited national aggregator connecting Dutch heritage institutions with Europeana

<a href="https://linkedopenlimburg.nl">Linked Open Limburg</a> – Coöperatie Erfgoed Limburg’s regional heritage programme, built on LDE’s pipeline components

## Comparison

See [when to use LDE](https://ldelements.org/guide/when-to-use-lde) for how LDE compares to TriplyETL, rdf-connect and OpenLDES/LDI.

## Development

Prerequisites: Node.js (LTS) and npm.

```sh
npm install
npx nx run-many -t build
npx nx run-many -t test
npx nx affected -t lint test typecheck build  # only changed packages
```

The documentation site lives in [docs/](docs); serve it locally with `npm run docs:dev`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full development workflow.

## License

MIT – see [LICENSE](LICENSE).

## Acknowledgements

LD Elements originated at the [Dutch national infrastructure for digital heritage](https://netwerkdigitaalerfgoed.nl/en/) (NDE).
