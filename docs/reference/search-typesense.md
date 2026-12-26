# @lde/search-typesense

[Typesense](https://typesense.org/) engine adapter for the engine- and
domain-agnostic [`@lde/search`](./search) core. **Engine-specific (Typesense) but
domain-agnostic** – you supply a `SearchType`; this package never names your
domain. It is the Typesense implementation of the `SearchEngine` port: it derives
a collection definition from the field model, compiles the neutral `SearchQuery` into
Typesense search params, runs it, reconstructs the engine-neutral `SearchResult`,
and manages the search index lifecycle as transactional `@lde/pipeline`
writers (Blue/green Rebuild and In-place Rebuild).

## Installation

```sh
npm install @lde/search-typesense
```

## Collection naming

You pass `SearchType`s; this package names the collections. `deriveCollectionName`
turns a type’s logical `name` into a Typesense collection name by Typesense’s own
convention – snake_case, named after the plural of what the collection holds, as
its [collection guide](https://typesense.org/docs/guide/organizing-collections.html)
writes them (`people`, `companies`, `blog_articles`):

| `SearchType.name` | collection       |
| ----------------- | ---------------- |
| `Dataset`         | `datasets`       |
| `CreativeWork`    | `creative_works` |
| `Person`          | `people`         |
| `TVSeries`        | `tv_series`      |
| `DCATDataset`     | `dcat_datasets`  |

The writers and the engine all fall back to this one convention, so documents
cannot be written to `creative_works` and queried from `creativeWorks` – and a
reference’s `labelSource` resolves to its label type’s collection the same way.
Every naming input is therefore optional: `buildCollectionDefinition(type)`,
`new BlueGreenRebuild(client, type)`, `createTypesenseSearchEngine(client, schema)`.

Naming lives here rather than in `@lde/search` because it is engine-specific:
Elasticsearch/OpenSearch index names are kebab-case and
[constrained](https://www.elastic.co/guide/en/elasticsearch/reference/current/indices-create-index.html)
(lowercase only, no `\ / * ? " < > | space , #`, no leading `-` `_` `+`, ≤ 255
bytes), so a future `@lde/search-elasticsearch` formats the same neutral tokens
(`@lde/search`’s `physicalNameTokens`) its own way. The core stays engine-neutral.

Pass `collectionNameFor` to **override** the convention – an env prefix, a
multi-tenant name, a collection that already exists, a migration:

```ts
const writer = new BlueGreenRebuild(client, CREATIVE_WORK, {
  collectionNameFor: (type) => `staging_${deriveCollectionName(type)}`,
});
const engine = createTypesenseSearchEngine(client, schema, {
  collections: { CreativeWork: 'staging_creative_works' },
});
writer.collectionName; // 'staging_creative_works' – read-only, for logs/health checks
engine.collectionNameFor(CREATIVE_WORK); // the same name, resolved once at construction
```

It is a function of the type rather than a bare name because a writer names more
than its own collection: a [joinable reference](#joins-across-collections) is
emitted as a Typesense reference field naming its **peer’s** collection, and a
blue/green build has to name the peer’s _fresh_ collection, not its live alias.
One function covers both.

On the read side, `collections` overrides only the types it names; the rest stay
derived.

Everything the convention cannot do, it refuses to guess at, when the writer or
engine is constructed rather than on the first rebuild or search:

- a name it cannot spell (`Café` would quietly become `cafs`) or turn into a
  legal collection name;
- two types whose names **derive to the same collection** – English collapses
  `Medium` and `Media` onto `media`, `Person` and `People` onto `people` – which
  would land both types’ documents in one collection, each search returning the
  other’s. Name either one explicitly to resolve it. Types that share a
  collection _deliberately_ (say, several label sources in one `labels`
  collection) are fine: name both, and it is your call, not an accident.

## Collection schema and engine

`buildCollectionDefinition(searchType, { collectionNameFor?, schema?, defaultSortingField, … })`
derives a Typesense collection from the unified `SearchField` model – the
Typesense field type comes from each field’s `kind`, and the physical fanout
(per-locale search/sort keys, plus one regex display field per output text
field) matches what the projection writes, via `@lde/search`’s `physicalFields`
and its display helpers, so the index and the documents cannot drift.

A facetable field that declares [`facetRanges`](./search#range-facets) is
indexed for sorting even when it is not `sortable`: Typesense answers a binned
facet only on such a field. This changes the collection definition of a type
with one, so rebuild its collection.

An **inline reference** is stored as a nested object – `object` or `object[]`,
which turns on the collection’s `enable_nested_fields` – with one nested
Physical Field per field of the type it nests (`media.contentUrl`,
`media.caption_<lang>`, via `nestedFieldName`). A nested field is declared
`index: false` unless it opts into a query capability, so a display-only nesting is
weight on disk like the language labels, and only a `filterable`/`searchable`
one costs memory. Pass the `schema` option for a type that carries one – it is
what resolves the nested type; a type declaring one without it throws here,
rather than building a collection whose documents would all fail to import.

Two consequences of how Typesense stores nesting, both verified against 30.2 and
both handled here rather than left to a caller:

- **The parent object is indexed whenever any descendant is.** An indexed child
  under an `index: false` parent is silently ignored – no error, and every query
  answering empty – so the parent’s flag is computed from its children.
- **A value under a multi-valued ancestor arrives as a list**, however
  single-valued its own declaration. Once the parent is indexed, Typesense
  checks every declared child against what is stored, unindexed ones included,
  so each is widened (`int64` → `int64[]`).

An inline reference naming an [`identity`](./search#data-on-the-edge) is
filtered and faceted on that identity’s leaf inside each entry, declared with
`facet: true` where the facet reads it. Typesense flattens a leaf under an
`object[]` into one list per document, so a bucket counts each document once.
A `local` lookup declaring `filterable` or `facetable` emits a flat `${name}_id`
companion beside its endpoints instead, since their own `id` is a level deeper
than a condition on one entry reaches.

A **reference inheriting a [facet policy](./search#facet-policy)** – a facetable
`lookup`/`labelSource` reference to a type declaring `facetKeys` – is declared
as a plain stored field (`facet: false`) plus a `${name}_facet` companion
(`facet: true`, optional) holding the admitted subset, and the query compiler
facets the companion and filters the field itself with the exact `:=`
operator. Only the `schema` option can resolve the policy: built without it,
the field itself is declared the facet and no companion is – the projection
makes the same reading without a schema – so a deployment declaring a policy
passes the schema to its writers, as `createSearchIndexer` does.

A field declaring [presence](./search#filtering-and-faceting-on-presence) gets
a `${name}_exists` companion of type `bool`, indexed and `facet: true`, beside
whatever the field itself stores. Typesense has no filter on a field holding a
value, so `exists` compiles to `${name}_exists:=true` or `:=false`, and the
facet `‹field›.exists` counts the companion. The projection writes it on every
document, `false` included, so the companion is not optional. A field
declaring presence alone is internal, so the companion is all the collection
declares for it. A reference’s presence leaves – an
[inline entry’s](./search#presence-on-an-entry-s-leaf) or a
[lookup’s referents’](./search#on-a-lookup-s-referents) – each get a top-level
`${reference}_${leaf}_exists` of the same kind, true when any entry or
referent holds a value: an `exists` welded alone to an inline reference, and a
lookup’s `{ field, leaf, exists }`, compile to it, never to a condition inside
the nested object.

An `InPlaceRebuild` additionally refuses a type whose declared
[dataset field](#provenance) inherits a policy: it enumerates the indexed
datasets by faceting that field, and a facet narrowed to the admitted keys
would hide every dataset the policy excludes from the membership sweep.

### Joins across collections

A reference declaring [`joinable: true`](./search#filtering-across-collections)
is emitted as a Typesense **reference field**, so a query can filter this
collection by a condition on the referenced one:

```json
{
  "name": "publisher",
  "type": "string",
  "reference": "publishers.id",
  "async_reference": true,
  "cascade_delete": false
}
```

All three are forced, none is a knob:

- **`reference` always targets `.id`.** A reference match hitting more than one
  document is a 400, and `id` is the only field the schema guarantees unique.
- **`async_reference: true`.** Without it, a document whose referent has not been
  indexed yet is rejected with a 400 – and the batch import runs
  `throwOnFail: false`, so those would be silently dropped documents. Documents
  stream per dataset, so out-of-order arrival is normal, and the engine
  back-fills the reference when the referent lands.

  Back-fill is exact only when the two collections are imported one after the
  other: Typesense 30.2 permanently loses a reference written while its
  referent’s collection is being imported. So the writers never import into two
  collections of one join component at once. Imports into one collection still
  run concurrently, and a type outside any join never waits. The writers of a
  component share that lock through the schema, so give them all the same
  `SearchSchema`, as `searchIndexWriter` does. One run resolves every join, in
  place or blue/green. See
  [ADR 39](../decisions/0039-serialise-imports-across-a-join-components-collections).

- **`cascade_delete: false`.** It defaults to `true`, so a sweep removing a
  departed source’s `Publisher` documents would delete other sources’
  `CreativeWork` documents with them. Disabling it requires `async_reference`, so
  the two travel together.

A query’s `on` path compiles to one `$collection(…)` wrapper per hop –
`$datasets($publishers(id:=X))` – with the leaf term compiled against the
_target_ type’s declaration, so a date bound one hop out is still stored as Unix
seconds and a facetable keyword still takes the loose membership. The join graph
names the type; `collections` / `collectionNameFor` names the collection.

The `schema` option is required for a type declaring a joinable reference, as it
is for a surfaced inline one – it is what resolves the target.

**Memory lever.** Typesense keeps the index in RAM (with a raw copy of each
document on disk), so RAM tracks the _indexed_ surface – roughly 2–3× the size
of the fields you search, facet or sort on – not the full document.
`buildCollectionDefinition` keeps that surface minimal: the `output` display
labels land in one `index: false` regex field (`${name}_<lang>`, one value per
present language, or every value of it as a `string[]` for an `array` field),
stored on disk and fetched only for a hit, so they cost no RAM
and preserve every language; only the folded `*_search_${locale}`,
facet/reference and `*_sort_${locale}` companions are indexed. Keeping
retrieval-only fields un-indexed is the lever for holding a large index’s RAM
down.

`createTypesenseSearchEngine(client, schema, { collections? })` is the
`SearchEngine` implementation. Each search:

- validates the query against the search type (the port contract – a
  structurally invalid query is rejected, never sent);
- compiles it into Typesense search params (`buildSearchParams`);
- runs the search;
- resolves reference (and reference-facet) labels **per reference field**
  from the collection of the `SearchType` its `labelSource` names – all
  sources bundled into a single lookup. A reference naming
  [several targets](./search#a-referent-of-several-kinds) sends its IRIs to
  every one of their collections in the same round-trip. An IRI two of them
  hold is labelled by the collection the type’s fields name first – label
  precedence is settled per type, not per field, since one page’s labels are
  one map keyed by IRI. A reference without a
  `labelSource` stays id-only. With `labelCacheTtlMs` set, each label-source
  collection is instead loaded once into an in-memory cache;
- reconstructs the logical `SearchResult` (`parseSearchResponse`) – language
  maps, labelled references, labelled facet buckets, and one nested Search
  Document per referent of a surfaced inline reference (each referent’s values
  grouped, `id` only where the referent had one). Nesting is rebuilt here,
  below every API surface, so a second surface inherits it rather than
  reimplementing it. A projected lookup naming several targets fetches from
  each target’s collection concurrently, still one round-trip per level, and
  marks each nested document with the target whose collection answered for it
  (`NESTED_DOCUMENT_TYPE`, a symbol key, so it never surfaces as a field). A
  stored referent is read through the target its stored discriminator names –
  that target’s collection’s answer where it holds the IRI, what was stored
  where it does not, even if another target’s collection holds the IRI. A bare
  IRI two collections hold takes the target declared first.

A label source is just another `SearchType` in the schema (with an `output`,
`searchable` text field under its
[`labelField`](./search#naming-the-label-field) name, `label` by default), so
its collection is named by the same
convention as any other type’s – a typed entity collection and a ‘labels
collection’ are the same kind of thing.

Skip-own-filter takes one search per own-filtered facet: `search()` sends
the hits search, carrying every facet whose field has no clause of its own,
together with a facet-only search for each facet that has. `searchFacets` –
the port’s batch entry point – does the same for a whole batch of queries.
Either way the searches travel together in one `multi_search` round-trip
(split into concurrent requests of 50, Typesense’s per-request limit), with one
bundled label lookup shared by every facet result. Only a selected value missing
from a capped or policy-narrowed facet costs a second round-trip, to count it. A failed entry fails its own query, which
`searchFacets` reports in place as a per-query outcome, so the other queries’
facets survive.

**Every query travels as a `multi_search` POST** – the root search included, not
just the facet batch and the label lookup. Typesense’s per-collection search
endpoint is a GET, so a long `filter_by` (a batch [lookup by
IRI](./search#lookup-by-iri), or any membership over many IRIs, which URL-encode
to several times their length) would overflow its 4000-character query-string
limit. In the POST body the filter is bounded by the request instead. Because
`multi_search` reports a failure as an inline entry rather than rejecting, the
adapter translates a failed root entry back into a throw: `search()` still
rejects on engine failure.

The pure halves `buildSearchParams` and `parseSearchResponse` are exported for
direct use and testing.

### Facet queries

A query searching a facet’s values ([`facetQueries`](./search#searching-a-facet-s-values))
compiles by what the facet holds.

A **literal** (`keyword`) facet compiles to Typesense’s `facet_query` on the
facet’s own search: Typesense matches the values by prefix, and returns the
matching values with the highest counts. A colon
in the text separates words like a space, because Typesense reads one as the
separator between field and text. Non-matching values cannot crowd the matching ones out, and under `facet_query`
`stats.total_values` counts the matching values only, so `totalValues` is
exact.

Two Typesense defaults are overridden on every `facet_query`, literal or on the
label-match companion below:

- **No typos** (`facet_query_num_typos: 0`). Typesense allows two at any
  length in a facet query, and scales none by word length there, so “rem”
  matched every value with a word starting with “reg”. Someone filtering a
  facet sees a typo as an empty list at once; a wrong match is harder to spot.
- **A prefix expands to up to 1000 words** (`max_candidates`). The default of
  4 keeps only the words a prefix most often starts, so “p” found 9 of the 18
  materials with a word starting with “p”, and under the free text “de” “b”
  found 16 of 76 creators. Measured on 10040 terms, 1000 expands every
  one-letter prefix completely, at up to 190 ms per search. The setting widens
  the free text too. A reference facet’s search for its candidates widens
  anyway, since each candidate is then counted over the documents the hits
  come from; a literal facet, whose search counts it, widens only without free
  text, so under a text query a short prefix there still expands to 4 words.

A **reference** facet’s values are IRIs, which `facet_query` would match
instead of the labels someone types. Its documents therefore carry a
label-match companion, `${name}_match`: one value per referent the facet
counts, holding the labels the referring graph states for it and then its id
([ADR 43](../decisions/0043-select-a-reference-facets-matches-by-the-labels-its-documents-carry.md)).
A query takes two steps:

1. Where the documents carry the companion, run the facet’s search – the query’s documents without the facet’s own
   filter – with `facet_query` on the companion, asking for at most
   `maxFacetQueryCandidates` values. Typesense returns the matching values
   with the highest counts, of referents those documents carry. Their ids are
   the candidates. Where they carry none – a facet whose values the run
   derives, an inline reference’s identity, a faceted leaf – search the
   collection of each type the reference names with the query, with that
   type’s own free-text search, and take at most `maxFacetQueryCandidates`
   ids from each ([ADR 44](../decisions/0044-search-the-target-types-for-a-facet-whose-documents-store-no-labels.md)).
2. Count each candidate with a search of its own: the facet’s search plus that
   candidate selected, asking for no document. The facet keeps the candidates
   that occur, the highest counts first, capped at the limit.

The companion’s own counts are not the answer, because a referent’s label is
whatever each referring graph states. One referent may carry “Boerenbont” on
some documents, “Boerenbont decor” on others and nothing on the rest, which
splits it over several values and leaves some documents out. Counting each
candidate on the facet field makes its count exact anyway. Ranking is the one
place the split shows: when more values match than the cap holds, a referent
spread over several labels can rank below a smaller one labelled the same
everywhere.

Counting each candidate apart also keeps a match from being crowded out. A
single facet search over the documents carrying any candidate would count their
other values too, which can outnumber every candidate – a match on two works
that also carry twenty prolific creators would fall out of a top-ten – and
fetching all of them instead makes the response grow with the data. The counts
travel in `multi_search` requests of 50, so with the default cap of 50 a query
costs step one’s search and one request of counts: on a local index of 19694
works, 50 counts took 13 ms against 10 ms for one facet search.

Each companion value is built so `facet_query` matches its labels and nothing
else. Punctuation in a label becomes a space, so “sphinx” matches
“Regout/Sphinx)”, and the query’s text is split the same way, so “regout/sphinx”
typed as the label shows matches too. The id follows a separator and a guard – digits alternating
with letters – which make it one word no query starts with or comes within a
typo of, so “https” or a path segment does not match every value. The collection declares no
`token_separators` on the companion, as they would split the id into words.

`totalValues` is the number of candidates that occur in the documents. It is
exact only when step one returned every matching value; when it filled its
cap, more referents may match than were found, and `totalValues` is absent.

### Engine options

Beyond `collections`, `TypesenseSearchEngineOptions` carries:

- **`maxFacetValues`** – the cap on buckets returned per facet
  (`max_facet_values`). Left unset, **Typesense defaults to 10**, so a
  high-cardinality facet (publisher, keyword) silently truncates to its top
  ten buckets; a deployment with such facets must raise it. A query’s
  `facetLimits` override it per facet. Range facets
  return one bucket per declared range regardless, but a value larger than
  the range count is still safe. A numeric facet’s extent comes from the
  facet’s `stats`, which cover every matching value whatever the cap, and so
  does every facet’s `totalValues`: the adapter counts facets with
  `facet_strategy: exhaustive`, because under `top_values` – which
  Typesense’s default `automatic` picks for some facets and not others –
  `stats.total_values` is merely the number of buckets returned. A value
  a facet’s own filter selects is reported even past the cap: the adapter
  counts it with one extra search per value – as it does for a value a
  [facet policy](./search#facet-policy) keeps out of the facet – sent
  together in as few `multi_search` requests as Typesense accepts (50
  searches each).
- **`maxFacetQueryCandidates`** – how many candidates each step-one search
  of a query on a reference facet selects: one search of the label-match
  companion, or one per target type where the documents store no labels
  (default 50, at most 250). Each candidate costs a count search. See
  [facet queries](#facet-queries).
- **`onLabelError`** – called when reference-label resolution fails; the
  search then degrades to id-only references (and reference-facet buckets to
  unlabelled ones) rather than failing. Omit it and the degradation is
  silent, so supply it to log the cause.
- **`onIgnoredFilter`** – called for each `where` clause that compiles to
  nothing and is skipped: an empty `in` list, a `range` with no usable bound
  (through the engine, a structurally invalid clause throws up front instead,
  so only the vacuous ones reach this). Omit it and the skip is silent.
- **`labelCacheTtlMs`** – opt-in in-memory label cache. When set, each
  label-source collection is exported **in full** once (the documents export
  endpoint) and held in memory for the process lifetime, refreshed after the
  TTL; each search then resolves labels by in-memory lookup instead of a
  per-search `multi_search` round-trip. Loads are single-flight (concurrent
  first searches share one export), and a **failed load is not cached** – it
  degrades that search to id-only and the next search retries. Size it
  against the label collections’ total size, which the process holds
  resident.

## Indexing

Indexing runs through two transactional writers, one per update mode – the
[NDE Stack](https://docs.nde.nl/stack/patterns) patterns of the same names:

- [**Blue/green Rebuild**](#bluegreen-rebuild): build a fresh index, then swap to
  it atomically;
- [**In-place Rebuild**](#in-place-rebuild): update the live index directly by
  upserting changed sources and sweeping the rest.

Both implement `@lde/pipeline`’s `Writer` – each run is
`openRun(context)` → `write` per dataset → `commit()` or `abort(error)` – so
an `@lde/pipeline` `Pipeline` drives them without branching on the mode. Both
derive the collection definition from your `SearchType` (via
`buildCollectionDefinition`), and their options accept everything
`buildCollectionDefinition` does (`defaultLocale` – the stemming locale for
untagged `und` text, see [Locales](./search#locales) – plus
`defaultSortingField` and `synonymSets`) and the tuning knobs: `batchSize`
(documents imported per Typesense request, default 1000), `lockTtlMs`,
`maxRejectedShare` and `maxSweepableSources`.

### Rejected documents

A document that cannot be indexed is left out, not allowed to fail its whole
dataset. Two things leave one out:

- Typesense refuses it, e.g. a document missing a non-optional field or holding
  a value of the wrong type;
- it lacks a `required` field Typesense cannot check itself (see
  `missingRequiredFields` in `@lde/search/adapter`). A text field spreads over a
  field per language and locale, so no single Typesense field can be made
  mandatory, and a field of an inline reference’s referent is required of every
  referent, which a nested Typesense field cannot express. Left in, such a
  document would fail the GraphQL API at read time.

When the dataset is flushed, the writer reports what it left out through the
pipeline, which reports it as an `itemsRejected` event: per collection, how many documents the
dataset wrote, how many were left out, and each reason with a few example ids.

A dataset that leaves out more than `maxRejectedShare` of its documents (a share
from 0 to 1, default 0.5) fails like any other failed dataset: Blue/green rolls
it back and In-place skips its sweep. A dataset whose every document was left
out always fails, so it can never go live empty. Set `maxRejectedShare: 0` to
fail a dataset on its first rejection.

### Blue/green Rebuild

`BlueGreenRebuild` rebuilds the index from zero and goes live atomically:
`openRun` creates a fresh versioned collection (`${name}_<timestamp>`),
`write` streams documents into it in batches (each recording the dataset it came
from), and `commit` atomically repoints the `name` alias and drops the
collection it superseded. Until commit, the live alias never points at a
partial build; `abort` drops the half-built collection. Deletion is implicit –
whatever a run does not write does not exist in the new collection. A dataset
that fails (or is reset before a dump re-run) is rolled back out of the
not-yet-live collection, so the swap never ships a half-processed dataset; on a
[canonically keyed collection](#documents-several-datasets-share) the rollback
drops that dataset’s **membership**, so a document another dataset also
contributed stays, with that dataset’s references still resolving. Right-sized for small collections (e.g. one document per dataset
description).

```ts
import { Client } from 'typesense';
import { BlueGreenRebuild } from '@lde/search-typesense';

const client = new Client({
  nodes: [{ host, port, protocol: 'https' }],
  apiKey,
});

// The collection is named from the type: `Dataset` → `datasets`.
const writer = new BlueGreenRebuild(client, DATASET);
// Standalone use; under @lde/pipeline the Pipeline drives this lifecycle.
const run = await writer.openRun(context);
await run.write(dataset, documents);
await run.commit();
```

#### Skipping unchanged datasets

A pipeline that [skips unchanged datasets](../guide/skip-unchanged-datasets)
writes nothing for a skipped dataset, so a build from zero would swap that
dataset out of the index. When the run’s `RunContext` carries a provenance
store, `openRun` therefore fills the fresh collection with a copy of the live
one, and the run treats the copy as [In-place](#in-place-rebuild) treats its
collection:

- a skipped dataset keeps its documents;
- a successful dataset is swept of what it had and the run did not rewrite –
  at `commit`, not at its flush as In-place does. A dataset can still fail in
  a collection this one goes live with, and then keeps its documents here too;
- a failed dataset is not swept, so its previous documents stay (a build from
  zero rolls it back instead, leaving the dataset out). Either way the
  next run retries it, changed source or not;
- `commit` drops the datasets that left the selection, then swaps the alias;
- `abort` drops the copy. The live collection is never written to.

The copy is taken only when the live collection has the definition this run
creates. Every collection a `BlueGreenRebuild` creates records a hash of its
definition (`collectionDefinitionHash`) in its Typesense `metadata`; when the
live collection’s hash differs, is missing, or there is no live collection,
the run builds from zero. Then every dataset has to be reprocessed, and the
writer cannot make the pipeline do that. Make the hash part of the pipeline
version:

```ts
import { collectionDefinitionHash } from '@lde/search-typesense';

const pipelineVersion = `${version}+${collectionDefinitionHash(searchType, writerOptions)}`;
```

[`@lde/search-indexer`](./search-indexer) does this for every root type. With
it, a schema change needs no version rotation and no collection dropped by
hand.

- The copy is an export of the live collection imported into a fresh one, in
  batches of `batchSize`, its documents as they were stored – the membership
  a [shared document](#documents-several-datasets-share) records included.
  Typesense can clone a collection with its documents
  (`POST /collections?src_name=…&copy_documents=true`), but on 30.2 the clone
  keeps the source’s reference fields, which name the live peer collections,
  and drops its `metadata`.
- Until the swap Typesense holds both collections in memory, as any blue/green
  build does. For a large corpus that changes little per run the copy costs
  more than it saves; that is what In-place is for.
- A declared [dataset field](#provenance) must be `facetable`, as for In-place:
  the membership sweep enumerates the indexed datasets by faceting it. `openRun`
  throws otherwise.
- The provenance records must describe the live collection. The pipeline only
  persists them once the run has committed, so an aborted run leaves none
  behind. A live collection that is dropped or lost while the records remain
  is the one case left: rotate the pipeline version, as for In-place.

See [ADR 48](../decisions/0048-start-a-skipping-blue-green-rebuild-from-a-copy-of-the-live-collection.md).

### In-place Rebuild

`InPlaceRebuild` maintains one long-lived collection with per-source
atomicity – no swap, no staging – for large, mostly-static corpora (e.g.
millions of objects across many datasets, where a daily run touches only the
changed ones). Every document records the dataset it came from and the run that
last wrote it; deletion is a sweep, never special-cased:

- a successful dataset flush drops what the dataset had and the run did not
  rewrite; a failed dataset is not swept – its output is incomplete – and the
  next successful run reconciles;
- `reset` (the pipeline’s dump-fallback discard) drops only **this run’s**
  writes for the dataset, so the dump re-run rebuilds it cleanly while the
  dataset’s prior-run documents are left for the success sweep to reconcile;
- `commit` drops what belongs to datasets that left the run’s selection (the
  registry-membership sweep over `RunContext.selectedSources()`, which
  includes datasets skipped as unchanged);
- `abort` only releases the lock: upserts are idempotent, so whatever landed
  stays until the next run reconciles.

Unless the type is [canonically keyed](#documents-several-datasets-share),
document ids must be unique per (dataset, entity) – the caller keys them.

`openRun` creates the collection on demand and otherwise leaves an existing one
alone – with one exception. If the collection exists but does not carry every
[reference field](#joins-across-collections) the declaration asks for (a
`joinable` added to a schema whose index predates it), or every
[facet companion](#collection-schema-and-engine) its facets read (a `facetKeys`
policy added to a type this one references, or `presence` added to a field),
the run **fails** at open – after
the lock, before any write – naming the drop-and-rebuild that fixes it. Without
that it would index and commit happily and then fail on every join query, or
on every facet over that reference: the values would be there, the reference
or the facet field would not. A third check covers a collection that predates
its type being keyed – see [Documents several datasets
share](#documents-several-datasets-share). Rotating a pipeline version
reprocesses datasets; it does not recreate collections. Scoped to those three –
every other schema difference is self-correcting.

### The join component is the unit of rebuild

Types connected by a [joinable reference](#joins-across-collections) form a
**join component**, and a component rebuilds as a unit. `searchIndexWriter`
([`@lde/search-pipeline`](./search-pipeline)) opens the runs in join order,
referenced first – an engine cannot create a collection whose reference names
one that does not exist yet – and commits per component, referrers first, so a
blue/green build never drops a collection the still-live referrer points at. The
first failure stops the rest of its component from going live, and the abort
that follows **abandons** that component’s uncommitted collections rather than
dropping them – dropping one would delete exactly what the member that did
commit now references, while abandoning keeps it and still releases the rebuild
lock, so the next run is not locked out.

Two consequences worth planning for:

- a type with **no** joinable reference is a singleton component and behaves
  exactly as it did: its collection still commits, sweeps and fails in
  isolation. The coupling is opt-in, per edge;
- blue/green has a brief inconsistency window at the alias flip. Typesense
  stores the concrete collection name in a reference and re-resolves the alias
  at query time, and there is no atomic multi-alias swap, so a join query can see
  `400 Failed to join on …` for one round trip.

### Provenance

The dataset a document came from is a **private** bookkeeping field (`source`,
beside `last_seen`) when the `SearchType` declares nothing over the dataset
itself; a schema cannot declare a field of either name.

A type that _does_ declare one – a `keyword`/`reference` field with
[`from: 'dataset'`](./search.md#projection-values) – makes that field the
collection’s provenance instead: the writer stamps it, the sweeps filter on it,
and no private `source` column is added beside it. One column then feeds the
facet, the query-time label resolution, any `derive` and the membership sweep,
so they cannot drift the way two copies of one IRI can.

Because the sweep deletes by it, a declared dataset field must be single-valued
and carry no `transform` (the sweep matches the stored value against the run’s
raw dataset IRIs), and – for `InPlaceRebuild`, which enumerates the indexed
datasets by faceting it – must be `facetable`. Each is checked when the writer
is constructed, so a declaration that cannot be swept fails before a run touches
the index. Declaring the dataset as an _internal_ field (no role at all, purely
so a `derive` can read it) is fine: the projection prunes it before the writer,
which falls back to `source`.

**Adopting the field needs a fresh collection.** `InPlaceRebuild` creates a
collection on demand and leaves an existing one alone, so a type that gains a
`from: 'dataset'` field against a collection built without it keeps the old
`source` column and has no field for the new one. Typesense stores the
unindexed value happily, so the run imports; `commit` then fails when the
membership sweep tries to facet a field the collection does not declare, and
the documents already stamped with `source` are no longer reachable by any
sweep. Drop and rebuild the collection when a type adopts the field.
(Blue/green builds a fresh collection every run – from zero when the
definition changed – so it needs nothing.)

### Documents several datasets share

A type [keyed](./search#document-key) on a canonical identifier
(`RootType.key`) can produce **one** document from several datasets – two
datasets referencing the same GeoNames place converge on the same id. Asking
which dataset such a document belongs to has no answer, so a keyed collection
does not ask it: it records **which datasets reference the document**, in a
private `referenced_by: [{ dataset, run }]`. A write adds its dataset, every
sweep above removes one, and the document is deleted only when the last referrer
goes. A dataset skipped as unchanged keeps its membership without any special
case – nobody else’s sweep touches its entry.

Three things follow for a keyed type. It carries no `source` or `last_seen`, and
**may not declare a `from: 'dataset'` field** – that field would hold whichever
dataset wrote last, so a user filtering by any of the others would miss the
document (rejected when the writer is constructed). Its documents’ fields stay
last-writer-wins between the datasets that share them, as
[keying](./search#document-key) already implies. And a write costs one extra
read: Typesense replaces whole documents and cannot append to an array, so the
stored membership is read back per batch. Unkeyed collections keep their single
request and are otherwise untouched by any of this.

**Keying an existing collection needs a fresh one.** `referenced_by` cannot be
added to a live collection, and would be empty on every document already
indexed – so those documents would match no dataset and never be collected.
`InPlaceRebuild` fails at open instead, naming both steps: drop the collection
**and rotate the pipeline version**, since a rebuild without the rotation is
repopulated only by the datasets that changed. (Blue/green needs nothing.)

See [ADR 25](../decisions/0025-record-which-datasets-reference-a-document.md),
which also records why the run is stamped as a timestamp rather than the run id:
Typesense correlates a comparison inside a nested array element but not a
negation, and a sweep written with `!=` silently deletes nothing.

Both writers take a `Client` the caller owns (and reuses for queries), so this
package adds no connection or document type of its own – any object with an `id`
is a valid document, including the `SearchDocument`s `@lde/search` produces.

## Concurrency

Rebuilds are **single-flight per index**: `openRun` takes a lock (a marker
document in a `rebuild_locks` collection, created on demand) via Typesense’s
atomic create, so concurrent runs across pods never rebuild the same index at
once – a run opened while another holds the lock throws
`RebuildAlreadyRunning` from `@lde/search` (catch it to treat a concurrent
rebuild as a graceful skip). This keeps blue/green safe under replication: without it, two
same-millisecond rebuilds would collide on the versioned collection name and
one would delete the other’s in-flight build.

Limitations to design around:

- **Advisory, not a strict mutex.** The lock is built on Typesense, not a
  consensus store. Under a reclaim race two rebuilds can briefly run at
  once; this is safe because blue/green is idempotent (worst case: redundant
  work and a transient orphaned collection) and in-place upserts are
  idempotent.
- **Single-flight, not coalescing.** A run refused with `RebuildAlreadyRunning`
  is _not_ queued. To capture a change made mid-build, request the rebuild
  through [`requestRebuild`](#requesting-a-rebuild) instead of running it
  directly.
- **Lock TTL.** A run refreshes its lock every third of `lockTtlMs` (default
  10 minutes) while it is open, so the TTL does not limit how long a rebuild
  may take: another caller reclaims the lock only once its holder has stopped
  refreshing it – because the process died. The lock records which run holds
  it. A run whose lock was taken over refuses to commit – blue/green does not
  swap the alias, in-place does not sweep – and releasing never deletes
  another run’s lock. `lockTtlMs` must be positive and finite.
- **Ownership is checked, then acted on.** Refreshing, releasing and
  committing first read who holds the lock and then write, delete or go
  live. Typesense has no conditional write that could make this one step, so
  a run whose lock is taken over between the two can still refresh, delete
  or commit once more – the advisory limit above, in another place.
- **An open run holds its lock for as long as its process lives.** The
  heartbeat stops only on `commit`, `abort` or process exit, so a run that is
  opened and then neither committed nor aborted blocks the index until its
  process exits.
- **Mixed-version rollouts.** A pod on a version without the heartbeat
  neither refreshes its lock nor checks who holds it, so until every pod runs
  a version with it, an older pod’s long run can still overlap a newer one,
  and its release can delete the newer run’s lock.
- **Membership-sweep cap.** The membership sweep – of an in-place rebuild, and
  of a blue/green one that started from a copy – enumerates distinct
  sources via a single facet, capped at `maxSweepableSources` (default
  10 000); beyond that the commit throws rather than sweeping blind. Raise the
  option (up to the engine’s `max_facet_values` limit) before an index nears
  the cap so it stays a tunable guard rather than a hard wall.

### Requesting a rebuild

`requestRebuild` from `@lde/search` hands a request to the run holding the
lock instead of dropping it. `TypesenseRebuildRequests` records the requests it
needs: one document per index in a `rebuild_requests` collection, created on
demand. Name it after the index the writer locks on, its `collectionName`:

```ts
import { requestRebuild } from '@lde/search';
import {
  BlueGreenRebuild,
  TypesenseRebuildRequests,
} from '@lde/search-typesense';

const writer = new BlueGreenRebuild(client, DATASET_TYPE);
const requests = new TypesenseRebuildRequests(client, writer.collectionName);

// One full run: open (refused while another run holds the lock), write, commit.
// `source` is the Dataset the documents come from.
async function rebuild(): Promise<void> {
  const startedAt = new Date().toISOString();
  const run = await writer.openRun({
    runId: startedAt,
    startedAt,
    selectedSources: () => [],
  });
  try {
    await run.write(source, readDocuments());
    await run.commit();
  } catch (error) {
    await run.abort(error);
    throw error;
  }
}

// After every write to the source. Resolves once the rebuild ran, or once the
// run holding the lock has the request.
await requestRebuild(rebuild, requests);
```

Every rebuild of the index has to go through `requestRebuild`: a run started
directly never reads the requests, so a request handed to it is lost.

The requests live apart from `rebuild_locks`, because releasing a lock deletes
its document and a request must outlive the release.
