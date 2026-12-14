# @lde/search-api-rest

A REST surface for [`@lde/search`](../search), following NDE’s [Integration Layer API specification](https://docs.nde.nl/integration-layer-api). It serves a whole `SearchSchema` as curated collections, pages, entities and facets, in JSON-LD by default. The JSON-LD context and an OpenAPI description are generated from the schema.

## Installation

```sh
npm install @lde/search-api-rest
```

## Usage

```ts
import { createSearchRestHandler } from '@lde/search-api-rest';

const handler = createSearchRestHandler({ engine, apiVersion: '1.0.0' });
// GET /v1/collections, /v1/entities/{IRI}, /v1/context.json, …
const response = await handler(request);
```

## Documentation

See the [full documentation](https://ldelements.org/reference/search-api-rest).
