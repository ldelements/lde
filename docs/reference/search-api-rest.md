# @lde/search-api-rest

The REST surface for the [`@lde/search`](./search) core. It serves a
`SearchSchema` over any `SearchEngine` as the REST API of NDE’s
[Integration Layer API specification](https://docs.nde.nl/integration-layer-api/rest/),
as of 10 December 2026: JSON-LD by default, with the JSON-LD context
generated from the schema. Like [`@lde/search-api-graphql`](./search-api-graphql),
it names neither your domain nor your engine, and the
[server](./search-api-server) hosts both surfaces from one schema and one
engine.

## Installation

```sh
npm install @lde/search-api-rest
```

## Usage

```ts
import { createSearchRestHandler } from '@lde/search-api-rest';

const rest = createSearchRestHandler({
  engine, // any SearchEngine, bound to your SearchSchema
  apiVersion: '1.0.0',
  baseUrl: 'https://search.example.org',
});

// A Fetch handler: (request: Request) => Promise<Response>.
const response = await rest(new Request('https://search.example.org/v1'));
```

| Option            | Default         | Meaning                                                                                                                  |
| ----------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `engine`          | **required**    | The engine to search; its `schema` is the one served                                                                     |
| `apiVersion`      | **required**    | The full version, `MAJOR.MINOR.PATCH`, sent as `API-Version`; the major version is the path prefix (`/v1`)               |
| `baseUrl`         | **required**    | The public URL every resource `id` is built from; its path is a prefix to the version, so `…/search` serves `/search/v1` |
| `vocabulary`      | LDE’s namespace | The namespace the API’s own terms are minted in, ending in `#` or `/`                                                    |
| `maxPageSize`     | `100`           | The largest `size` a collection page takes                                                                               |
| `maxFacetLimit`   | `100`           | The largest `size` a facet collection takes                                                                              |
| `maxLinkSearches` | `10`            | The most searches one request runs to confirm its links, in batches of 100 IRIs per linked type                          |
| `booleanLabels`   | Yes/No, Ja/Nee  | The names of a boolean facet’s values, by language: `{ en: { true: 'Yes', false: 'No' } }`; otherwise `true` and `false` |
| `types`           | –               | Per-type `queryDefaults`: a function from the built query to the one the engine runs, as in GraphQL                      |

The handler is built once, at startup: it generates the context and refuses
a schema it cannot serve as linked data (see [Fields as RDF](#fields-as-rdf)).
`baseUrl` is required because every `id` is built from it: an `id` taken from
the request’s `Host` header would be whatever the client sent.

## Endpoints

Under `/v{major}`:

| Path                                       | Resource                                                   |
| ------------------------------------------ | ---------------------------------------------------------- |
| `/`                                        | The API root: `availableLanguages` and the collection tree |
| `/collections`                             | The root collection, one curated collection per Root Type  |
| `/collections/{collection}`                | A Root Type’s collection: its first page, or `?page=n`     |
| `/collections/{collection}/facets`         | The facet collections of that collection                   |
| `/collections/{collection}/facets/{facet}` | One facet’s values with their counts                       |
| `/entities/{IRI}`                          | One indexed document, at its URL-encoded IRI               |
| `/context.json`                            | The JSON-LD context generated from the schema              |
| `/openapi.json`                            | The OpenAPI 3.1 description of all of the above            |

A collection’s path identifier is its Root Type’s name in kebab case,
pluralized as the engine names its collection: `CreativeWork` becomes
`creative-works`, `Person` becomes `people`. A name whose identifier the
specification reserves (`collections`, `facets`, `queryables`, `suggestions`,
`search`) is refused.

### Collections and pages

A collection takes `q` (simple search, in the response language), `orderBy`
(`relevance[:desc]` and `value[:asc|:desc]`, comma-separated – `value` sorts on
the label field, which must then be `sortable`), `size` (20 by default) and
`page`. Every parameter except `page` selects the collection, so it is part of
the collection’s `id` and its `pageUriTemplate`. The collection embeds its
first page and links the last; an empty collection carries `items: []` and no
pages. A page past the last is 404.

`context` and `search` belong to advanced search, which this API does not
offer: either is answered with 400.

### Entities

An entity’s `id` is its URL in this API, `/v1/entities/` and its IRI
URL-encoded; the IRI itself is published as `sourceId`. Its `type` is its
Root Type’s name, and `name` its label field’s value in the response language,
as a plain string – or the IRI, for a document without a label. Every `output`
field follows under its own name:

```json
{
  "@context": "https://search.example.org/v1/context.json",
  "id": "https://search.example.org/v1/entities/https%3A%2F%2Fid.example.org%2Fworks%2F1",
  "type": "CreativeWork",
  "name": "The Night Watch",
  "description": [{ "value": "Schutterij", "language": "nl" }],
  "creator": [
    {
      "id": "https://search.example.org/v1/entities/https%3A%2F%2Fid.example.org%2Fpeople%2Frembrandt",
      "type": "Person",
      "name": "Rembrandt",
      "label": { "value": "Rembrandt", "language": "en" },
      "sourceId": "https://id.example.org/people/rembrandt"
    }
  ],
  "dateCreated": "1642",
  "hasImage": true,
  "sourceId": "https://id.example.org/works/1"
}
```

- **Text** is an object `{ "value", "language" }` in the response language.
  Where the document has no value in that language, it falls back to one it
  has, tagged with that language, so the tag is always true. Untagged text
  (`und`) carries no `language`.
- **A lookup reference** is an entity of the type it resolves to, with its
  `sourceId`. Its `id` links to the entity only where the API serves that
  entity: each response asks every referenced Root Type once, in batches of
  100 IRIs and through the type’s `queryDefaults`, which of its referents it
  holds. An unindexed referent keeps its `sourceId`, and its IRI as `name`
  where it has no label. Confirmation runs at most `maxLinkSearches`
  searches; links left unconfirmed lose their `id` too. An **inline** reference is a nested object; an
  **`idOnly`** one the IRI.
- **A boolean** the document lacks is `false`; **a date** keeps its precision
  (`1642`, `1642-06`, `1642-06-01`).

### Facets

A collection with `facetable` fields links its facet collections. A facet
collection is one page of at most `size` values (10 by default, at most
`maxFacetLimit`), with no `next`: ask for more with a larger `size`. `page`
is 400. When fewer values come back than the API asked for, they are all of
them and `totalItems` counts them; otherwise the engine’s count is served as
`estimatedTotalItems`, since an engine may approximate it.

`q` searches a facet’s values where they can be searched, and only such a
facet advertises the simple-search capability. Ordering depends on whether a
facet’s values are a closed set:

- **A boolean, presence or binned facet** is fetched whole, then ordered and
  cut to `size` by the API, so it takes `orderBy` `count` or `value`, each
  `:asc` or `:desc`, and its `totalItems` is exact – unless it has more values
  than `maxFacetLimit`, the most the API fetches. Bins are listed low to
  high by default, booleans by count.
- **Any other facet** is capped by count, so it takes only `count:desc`, its
  default: ordering the cap by value would serve the most frequent values
  sorted, not the first values.

Each item’s `value` follows the facet’s field:

| Field                   | Value                                                                             |
| ----------------------- | --------------------------------------------------------------------------------- |
| a reference with labels | the entity it names, in the response language, linked where the API serves it     |
| a boolean, or presence  | `FacetBooleanValue` with `value` `true`/`false`, named by `booleanLabels`         |
| a binned number or date | `FacetNumberRangeValue` / `FacetDateRangeValue`, `min` inclusive, `max` exclusive |
| anything else           | `FacetValue` named by the value                                                   |

A facet counts the whole collection: it does not narrow to a `q`. The
specification has not settled how a facet takes the search it counts within,
so this waits for it.

## Negotiation

- **Media type.** `application/ld+json` by default and for `*/*`;
  `application/json`, with the same body, when it is the one asked for.
  `application/json, */*` gets JSON-LD, because the wildcard accepts the
  default, as the specification’s JSON-LD rules require. Anything else is 406.
- **Language.** One language per response, named in `Content-Language`,
  negotiated from `Accept-Language` among the languages the schema’s text
  fields declare (without `und`), in declaration order; the first is the
  default. A request accepting none of them is 406. A schema with only
  untagged text serves `und`.
- Every response carries `API-Version`, `Vary: Accept, Accept-Language` and
  `Access-Control-Allow-Origin: *`; `OPTIONS` answers a CORS preflight.
- Errors are Problem Details (`application/problem+json`) with `type`,
  `status`, `title` and `detail`, in English. The `type` is a URI under the
  API naming the kind of problem, such as `/v1/problems/resource-not-found`. An engine failure is logged and answered
  with 500, without its message.

## Fields as RDF

The context maps every term to an IRI, so a response expands to RDF:

- each Root Type’s name to its `class`, with a type-scoped context mapping
  each `output` field to the property it reads – its `path`, or its
  [`iri`](./search#naming-the-property-a-field-serves);
- `sourceId` to `owl:sameAs`, `name` to `as:name`;
- the collection and paging terms to [Activity Streams 2.0](https://www.w3.org/TR/activitystreams-vocabulary/)
  where it has them (`Collection`, `CollectionPage`, `items`, `first`, `next`,
  `partOf`, …) and to the `vocabulary` namespace otherwise
  (`https://ldelements.org/reference/search-api-rest#` by default), until the
  specification publishes a vocabulary of its own. Deployments that follow one
  publisher pass its namespace, so their responses share IRIs;
- `value` and `language` inside a text field to `@value` and `@language`, so a
  text value expands to a language-tagged literal.

The handler refuses a schema it cannot map: a field named `id`, `type` or
`sourceId`, a field named `name` that is not the label field, or a Root Type
named after a resource type (`Page`, `Collection`, …). A label field called
`name` maps `name` to its own property, untagged. It also refuses an `output`
field whose `path` is not one property IRI and that declares no `iri`: a
derived or `from` field, a property path, or one populated outside the
projection. GraphQL doesn’t need the `iri`, so `@lde/search` leaves it
optional.

## Collections and stored filters

[Stored filters](./search#stored-filters) are LDE’s own named subsets of one
index. They are not this API’s curated collections, and do not appear as
collections yet: each Root Type is one collection, at
`/collections/{collection}`. That leaves `/collections/{collection}/…` free
for a stored filter to become a sub-collection later, without moving any
resource that exists today. See
[ADR 50](../decisions/0050-serve-the-search-schema-as-the-integration-layer-rest-api).
