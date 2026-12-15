# 50. Serve the search schema as the Integration Layer REST API

Date: 2026-12-14

## Status

Proposed

## Context

NDE’s [Integration Layer API specification](https://docs.nde.nl/integration-layer-api/rest/)
defines a REST API over linked data: curated collections paged by number,
simple search, entities, facets, JSON-LD with a context, one language per
response. Its consumers want that API, not our GraphQL one, and the
specification fixes the shapes. We follow it as of commit `eebc48a`
(10 December 2026).

The search schema already holds what such an API needs: the Root Types, which
fields are served, which are facets, which are labels. Two things were missing.
A type had no name to show a person, and a field that reads no single
property (a `derive`, a `from`, a property path) had no property to map to in a
JSON-LD context.

## Decision

A new package, `@lde/search-api-rest`, serves the schema over any
`SearchEngine` as a Fetch handler, the way `@lde/search-api-graphql` does. A
separate package, so a REST-only consumer carries no GraphQL. The server hosts
both and serves the ones `SEARCH_API_SURFACES` lists: GraphQL by default, REST
on request, so REST’s demands on a schema never stop a GraphQL-only deployment
from starting.

- **`@lde/search` gains `label` on a type and an optional `iri` on a field.**
  The REST handler refuses at startup a served field that reads no single
  property and declares no `iri`. The rule lives in REST, not in
  `searchSchema`, because GraphQL doesn’t need it: the core should not carry a
  rule that exists for one surface, and one that follows a spec LDE doesn’t
  control.
- **Ids are built from a configured `baseUrl`**, never from the request’s
  `Host` header, which a client controls.
- **Link confirmation runs at most `maxLinkSearches` searches per request**
  (10 by default), because the number of links grows with the page size a
  client asks for. Links left unconfirmed lose their `id`. A resource’s own
  searches aren’t capped: their number is fixed by the schema.
- **The context is generated from the schema when the handler is built, and
  served at `/v1/context.json`.** Not at build time through a CLI: the schema
  module is loaded at boot anyway, and an artifact could drift from it. A schema
  the context cannot map is refused at startup.
- **Activity Streams where it has the term, our own namespace otherwise.**
  The specification names `Collection`, `items`, `next` and `partOf` but publishes
  no vocabulary. Activity Streams 2.0 has most of the paging terms; the rest
  (`FacetItem`, `pageUriTemplate`, …) go to a configurable namespace, LDE’s
  (`https://ldelements.org/reference/search-api-rest#`) by default. LDE doesn’t
  mint terms in a namespace it doesn’t control, and a fixed namespace per
  publisher keeps responses comparable: NDE’s deployments all pass NDE’s, so
  they share IRIs. The capability URIs stay the specification’s own. The
  source IRI is `sourceId`, mapped to `owl:sameAs`.
- **Text is `{ "value", "language" }`.** A context scoped to each text field
  maps the two keys to `@value` and `@language`, so the value expands to a
  language-tagged literal. Each response is in one language; where a document
  lacks it, a value in another language is served, tagged as such.
- **`name` is a plain string.** The specification’s `name` is a display name in
  the response language, so it is the label field’s value, untagged. The label
  field also appears under its own term as tagged text, unless it is itself
  called `name`.
- **The languages come from the schema**: every locale a text field declares,
  without `und`, in declaration order, the first being the default.
- **Each Root Type is one curated collection**, at a path made from its name as
  the engine names its collection (`CreativeWork` → `creative-works`).
- **An entity is found by asking every Root Type.** The URL carries only the
  IRI, and the `SearchEngine` port has no lookup across types, so a request runs
  one id search per Root Type, in parallel.
- **A facet counts the whole collection.** On a facet collection, `q` searches
  the facet’s values and `size` caps them. The specification has not settled how
  a facet takes the search it counts within, so `context` and `search` are 400
  rather than guessed.
- **An OpenAPI 3.1 document is generated at `/v1/openapi.json`**, with each
  type’s entity schema from its fields.

## Consequences

- One schema and one engine serve both surfaces, so they cannot disagree about
  a document. The server applies the same per-type `queryDefaults` and limits to
  both.
- A response that links to other entities asks each referenced Root Type
  which of them it serves, one batched search per type, so every `id`
  dereferences. Neither a label nor anything else the engine returns says
  whether a referent is indexed.
- An entity request costs one search per Root Type. With two or three types
  that is cheap; a cross-type lookup in the port would make it one.
- [Stored filters](0045-mark-a-document-with-the-stored-filters-it-matches.md)
  are LDE’s own curated subsets, and they are not served as collections yet.
  Because each Root Type is one collection at `/collections/{collection}`, a
  stored filter can later become a sub-collection under it without moving any
  existing resource.
- The package follows one organisation’s specification, which is still
  changing, yet lives in LDE under a generic name. Both production users want
  it, and the monorepo’s CI tests the indexer, `@lde/search` and both surfaces
  together, which a package in another repository would lose until LDE
  promises a stable index layout. A revision of the specification releases
  only this package. Moving it out is worth reconsidering when the search
  family reaches 1.0.
- Advanced search (CQL2 `search`, `context`), queryables and suggestions are
  not served yet.
- Names the API invents (“Collections”, “Facets”) are English for
  now, as are Problem Details.
