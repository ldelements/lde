import type { ProjectedNode, ProjectionContext } from './project.js';
import { joinGraph } from './join-graph.js';

/**
 * The engine-neutral kind of a queryable field. It drives every downstream
 * behavior: which physical fields the projection emits, the engine
 * collection-definition type, the `where`/facet/sort semantics, and the GraphQL
 * output/input type. The Typesense-vocabulary types (`string`, `int32`, …) are
 * *derived* from this by the engine adapter, never declared here.
 */
export type FieldKind =
  | 'text'
  | 'keyword'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'date'
  | 'period'
  | 'reference';

/** The `where` operator a kind accepts, or `undefined` when it is not filterable
 *  through `where` (`text` feeds the free-text `query` instead) – and `exists`,
 *  which no kind fixes: a field declaring {@link SearchFieldBase.presence}
 *  takes it beside its kind’s own. */
export type FilterOperator = 'in' | 'range' | 'is' | 'exists';

const OPERATOR_BY_KIND: Readonly<
  Record<FieldKind, Exclude<FilterOperator, 'exists'> | undefined>
> = {
  text: undefined,
  keyword: 'in',
  reference: 'in',
  integer: 'range',
  number: 'range',
  date: 'range',
  period: 'range',
  boolean: 'is',
};

/**
 * The `where` operator a field accepts (per the ADR filter-semantics table),
 * or `undefined` for `text` – which feeds the free-text `query` rather than
 * `where`. Fixed by the field’s kind, except that a lookup reading a literal
 * as a `period` ({@link ReferenceStrategy.literal}) takes a period’s `range`.
 * The ONE source for the surface’s `where` input type, the adapter’s filter
 * compiler and declaration validation, so they cannot drift.
 */
export function filterOperatorFor(field: {
  readonly kind: FieldKind;
  readonly ref?: ReferenceStrategy;
}): FilterOperator | undefined {
  return storesPeriods(field)
    ? OPERATOR_BY_KIND.period
    : OPERATOR_BY_KIND[field.kind];
}

/**
 * One queryable field – the single declarative source that drives all four
 * consumers (projection, engine collection definition, query semantics, and the
 * GraphQL surface).
 *
 * A **discriminated union by `kind`**: each kind declares exactly the
 * properties it can honour (`ref` on references, `locales` on text,
 * `facetRanges` on numerics), so an illegal declaration fails to compile.
 * {@link validateSearchType} enforces the same rules at runtime for
 * declarations built outside TypeScript (a SHACL generator, plain JS).
 *
 * Capability flags (`searchable`/`filterable`/`facetable`/`sortable`/`output`)
 * are independent opt-ins: a field exposes exactly the roles it declares. A
 * field with a {@link SearchFieldBase.derive `derive`} function instead of a
 * `path` is a **derived field** – computed from the document projected so far
 * rather than read from the graph – yet it still carries full query/schema/output
 * behavior (e.g. `status`, the compatibility booleans). A `keyword`/`reference`
 * field may instead declare {@link KeywordField.from `from`}, populating it from
 * a {@link ProjectionValue} – something the run knows and the graph does not.
 * `path`, `derive` and `from` are the three mutually exclusive value sources. A
 * field declaring **no** role at all is an {@link isInternalField **internal
 * field**}: projected so a later derive can read it, then pruned before the
 * writer.
 *
 * The physical field names a declaration fans out to (per-locale search/sort
 * keys) follow one convention, owned by
 * {@link physicalFields} so projection, collection-definition and query compiler
 * cannot disagree.
 *
 * SHACL is one possible *source*, not a dependency: a generator can emit a
 * declaration from a NodeShape + `search:` annotations
 * (`kind`←`sh:datatype`/`sh:nodeKind`, `path`←`sh:path`, `array`←`sh:maxCount`,
 * `locales`←`sh:languageIn` (plus `und` where plain strings are allowed),
 * `ref`←`sh:node`/`sh:class`),
 * and a hand-written declaration is just as valid.
 */
export type SearchField =
  | TextField
  | KeywordField
  | ReferenceField
  | NumericField
  | PeriodField
  | BooleanField;

/** The declaration members every {@link SearchField} kind shares. */
export interface SearchFieldBase {
  /** Logical API name; the physical fanout derives from it. Declare camelCase
   *  where it surfaces in GraphQL. */
  readonly name: string;
  /**
   * What this field means, for whoever queries it. Carried to every API surface
   * with somewhere to put it – GraphQL renders it as the field’s description, so
   * it reaches a consumer in the playground, in introspection and in an editor,
   * rather than in documentation they would have to know to look for.
   *
   * Worth declaring wherever the name is not the whole story: two fields over
   * one property that differ in what they can see, a value that is not what its
   * name suggests, a facet that covers only part of a corpus. Prose, not a type
   * – the shape is already in the declaration.
   */
  readonly description?: string;
  /**
   * Mark the field as on its way out, and say why: what to use instead and
   * when it goes – `'Use image.exists. Removed after 2027-03-01.'`. Carried to
   * every API surface the field produces – GraphQL renders it as
   * `@deprecated(reason: …)` on the output field, its `where` key, its
   * `orderBy` value and its facet key – so a consumer’s playground and editor
   * flag it wherever they use it.
   *
   * Nothing else changes: a deprecated field is indexed, filtered, faceted and
   * served exactly as before, which is what lets it live beside its
   * replacement for a transition period. A non-empty reason is required
   * ({@link validateSearchType}), since a deprecation that names no
   * replacement leaves a consumer nowhere to go.
   */
  readonly deprecated?: string;
  /** Framed-IR predicate IRI to project from. Omit for a field populated by
   *  {@link SearchFieldBase.derive} (or outside the projection entirely). */
  readonly path?: string;
  /**
   * The property IRI this field’s values are statements of, for a field that
   * reads no predicate: one with a {@link SearchFieldBase.derive derive} or a
   * {@link KeywordField.from from} instead of a `path`. A surface that serves
   * linked data maps the field’s name to it – the REST surface’s JSON-LD
   * context does – so every term in a response is a property, not a bare
   * key. Use a property from an existing vocabulary where one fits, or one
   * from the API’s own.
   *
   * Optional: a surface that needs a property for every field it serves
   * checks that itself. Refused beside a `path` that is one IRI, which
   * already says it ({@link validateSearchType}, {@link propertyIriOf}).
   */
  readonly iri?: string;
  /** Multi-valued: the field stores a list. Single-valued (the default) stores
   *  the FIRST value the graph carries, whatever their number – for every kind
   *  alike – so one declaration cannot mean a list to the projection and a
   *  scalar to the collection definition and the API. For localized `text`
   *  the list is per language: an `array` field keeps every value of each
   *  present language, a single-valued one the first of each. */
  readonly array?: boolean;
  /** Always present: a non-null scalar in the API output and
   *  a non-optional field in the engine index. Moot for arrays/booleans/`id`,
   *  which are non-null regardless. */
  readonly required?: boolean;
  /** Appears in the API output type / carries a display label. */
  readonly output?: boolean;
  /** Usable in `where`. */
  readonly filterable?: boolean;
  /** Returned as facet buckets. */
  readonly facetable?: boolean;
  /** Publicly selectable in `orderBy`; localized text also emits a folded sort key. */
  readonly sortable?: boolean;
  /**
   * Filter and facet the field on **whether the document holds a value** –
   * `where: { dateCreated: { exists: true } }` and the facet
   * `dateCreated.exists`, with one bucket for documents that hold a value and
   * one for those that hold none.
   *
   * A document holds a value when its projected field does: what the response
   * would serve, so a non-empty list or a defined scalar. A value the field’s
   * reader cannot read is reported and left out ({@link ProjectionContext.onUnreadable}),
   * so it counts as no value.
   *
   * An engine without a presence filter of its own is served from a boolean
   * companion written on every document, `false` included
   * ({@link PhysicalFields.exists}). Not a Role: the companion is what is
   * queried, so a field declaring presence alone stays an
   * {@link isInternalField internal field} – projected, read for its
   * companion, then pruned, its value stored nowhere.
   *
   * Only on a Root Type’s own field, and not on an inline reference (whose
   * entries’ leaves declare it through
   * {@link ReferenceStrategy.presenceLeaves}), a `text` field or a `boolean`,
   * which states its own absence as `false` ({@link validateSearchType}
   * enforces all of them). A field that is also `facetable` serves both
   * facets.
   */
  readonly presence?: boolean;
  /**
   * Compute this field’s value instead of projecting it from a `path` – a
   * status token, a compatibility boolean, a count over an earlier field.
   * Mutually exclusive with `path`. Runs in declaration order during
   * projection, receiving **only** the document as populated so far – never the
   * graph – so a derived field reads fields declared before it (e.g. a
   * `statusRank` reading the derived `status`, or a count reading an
   * {@link isInternalField internal} field). Return `undefined` to leave the
   * field absent. The field still carries full query/schema/output behaviour
   * like any other. Reading only the document is what keeps `path` the complete
   * statement of what the projection reads from the graph. The node it receives
   * is the search document for a root type, and the referent’s own
   * projected fields for a Reference Type – which carry an `id` only when the
   * referent is a named node, never for a blank-node one.
   *
   * The second argument is the {@link ProjectionContext} – the run’s
   * projection-time values, which are about the *indexing*, not the graph (the
   * dataset being indexed). It is what lets a derive relate a projected value
   * to its provenance: dropping a polymorphic `isPartOf` value that merely
   * points back at the containing dataset, say.
   *
   * The returned value goes through the same storage conversion a read one
   * does, so a derive states its value in the field’s own terms: a `date`
   * derive may return an ISO 8601 string ({@link isoToUnixSeconds} is applied
   * for it) or the stored Unix seconds directly, and a `reference` derive is
   * held to absolute IRIs.
   */
  readonly derive?: (
    document: ProjectedNode,
    context: ProjectionContext,
  ) => unknown;
}

/**
 * A projection-time value a field can be declared **over** – something the run
 * knows that the graph does not say. `dataset` is the IRI of the dataset being
 * indexed: every indexed document comes from exactly one, and for the many
 * entity types that carry no containing-collection property (`Person`,
 * `Organization`, `Place`, …) it is the only available answer to *which dataset
 * does this come from*.
 *
 * A field declaring one is populated by the projection, like a `path`-bearing
 * or `derive`d field, and carries the full range of behaviour: `output`,
 * `filterable`, `facetable`, and – for a `reference` – a
 * {@link ReferenceField.labelSource `labelSource`} that resolves the IRI to a
 * readable label at query time.
 *
 * `matchedFilters` is the value of every stored filter the document matches
 * (`compileStoredFilters`): a run is handed filters kept outside the schema,
 * each naming a value, and a document that passes one is marked with it. So the
 * field is an `array` – a document may pass several – and it is declared after
 * the fields those filters read, because a filter reads the document as
 * populated so far, exactly as a `derive` does.
 */
export type ProjectionValue = 'dataset' | 'matchedFilters';

/**
 * Where a field declaring `from` takes its values: a {@link ProjectionValue},
 * or a field of the dataset being indexed – `{ dataset: 'publisher' }` copies
 * the `publisher` of the dataset’s own document onto every document indexed
 * from it, labels included, so a facet over it is searched by them like any
 * other. The dataset’s document is the one the schema’s `dcat:Dataset` Root
 * Type ({@link datasetTypeOf}) projects for the dataset itself, which must
 * declare the named field with the same `kind`.
 */
export type ProjectionSource = ProjectionValue | { readonly dataset: string };

/** Full-text inclusion with a `query_by` weight (folded; per-locale for
 *  localized text). Presence is what makes a field searchable. A reference
 *  naming a label source is searched by its referents’ labels, read off each
 *  referent at index time; any other reference by its folded values. */
export interface Searchable {
  readonly searchable?: { readonly weight: number };
}

/**
 * Free-running text (prose), always multilingual in shape: projected per
 * locale into display/search/sort companions. `locales` lists the language
 * tags to emit; the reserved locale **`und`** (JSON-LD `@none`, RDF `und`)
 * buckets untagged literals, so a monolingual or untagged corpus declares
 * `locales: ['und']` and mixed data `['nl', 'und']` – one mechanism, and
 * adding a language later is additive (the API output shape never changes).
 * Declaring a real language is RECOMMENDED where the data has one: it drives
 * the engine’s per-locale stemming; `und` is folded but unstemmed (unless the
 * deployment’s `defaultLocale` opts in). Feeds the free-text query rather
 * than `where`/facets, so it is deliberately not filterable or facetable. Use
 * {@link KeywordField} only for exact-match tokens, never for prose.
 */
export interface TextField extends SearchFieldBase, Searchable {
  readonly kind: 'text';
  /** The locales to emit (per-locale fanout); at least one. `und` = untagged. */
  readonly locales: readonly string[];
  readonly filterable?: never;
  readonly facetable?: never;
  readonly facetRanges?: never;
}

/** An exact-match token or free string: filtered by membership, faceted per
 *  value, searchable folded. */
export interface KeywordField extends SearchFieldBase, Searchable {
  readonly kind: 'keyword';
  /** Projection-time value transform (e.g. strip a media-type prefix). */
  readonly transform?: (value: string) => string;
  readonly facetRanges?: never;
  /** Populate from a {@link ProjectionSource} instead of the graph. Mutually
   *  exclusive with `path` and `derive`. */
  readonly from?: ProjectionSource;
}

/**
 * Where a reference’s fields come from – the one axis the three shapes sit on:
 *
 * - `idOnly` carries the bare IRI and nothing else. It emits no type, so it
 *   names none; a {@link ReferenceField.labelSource} still labels its facet
 *   buckets.
 * - `lookup` carries fields read from the **target’s own indexed document**,
 *   resolved at query time from that Root Type’s collection. `target` names it
 *   once – the collection to read and the emitted type name alike (GraphQL:
 *   `‹Target›Reference`, since type names must be unique).
 * - `inline` carries fields denormalised from the **parent’s** RDF framing at
 *   index time, shaped by the declared {@link ReferenceType} `typeName` names –
 *   so its typeName can never name a root type. Pointed at a node the graph put
 *   *between* subject and endpoint, the nested node is the **edge**, and
 *   {@link ReferenceStrategy.identity `identity`} names the nested reference
 *   that carries the endpoint.
 */
export type ReferenceStrategy =
  | {
      readonly strategy: 'idOnly';
      /** Optional, unlike the other strategies – including when the field is
       *  `output`: an `idOnly` reference surfaces as its bare IRI, so there is
       *  no object type to name. It names the reference’s *filter* target
       *  instead, so declare it where the referent’s IRIs form a nameable set a
       *  consumer should be able to tell from IRIs at large; omit it for IRIs
       *  that belong to no such set. */
      readonly typeName?: string;
      readonly target?: never;
      readonly identity?: never;
      readonly facetedLeaves?: never;
      readonly presenceLeaves?: never;
    }
  | {
      readonly strategy: 'lookup';
      /**
       * The Root Type whose collection the fields are read from – or
       * **several**, where the referent may be any of them: a `creator` that
       * is a `Person` or an `Organization`. Each value then resolves against
       * every named collection and reports which one held it, so a surface can
       * type it per value rather than claiming one kind for all of them.
       *
       * Order is precedence. A value that several collections hold – two Root
       * Types whose `class` selections overlap – belongs to the first target
       * declared, and so does a stored referent whose `rdf:type` matches none
       * of them. List the most specific type first.
       */
      readonly target: string | readonly string[];
      /**
       * Also project the target’s **own fields from this document’s frame**, so
       * the reference stores what the referring document states about the
       * referent alongside the id – and the resolved document replaces it at
       * query time rather than being the only source of it.
       *
       * What it buys is one field where there were two. A referent the graph
       * names inline – a literal, a blank node – has no id, so a plain
       * reference stores nothing for it and a deployment needs a second, text
       * field beside this one to show it at all; the two are then parallel
       * arrays that cannot be paired. With `local`, an unidentified referent is
       * an entry like any other, minus its `id`.
       *
       * Stored **unconditionally**, not only where there is no id, because the
       * two failures differ: at index time the question is *is this referent
       * identified*, at query time it is *is that document indexed*. A referent
       * whose document is missing from the target’s collection therefore still
       * carries what this document said about it, instead of degrading to a
       * bare IRI.
       *
       * Opt-in, because it changes what the field stores – a nested object
       * rather than an id – and because framing must reach one step further to
       * read the target’s fields off the referent
       * ({@link inlineFramingDepth}). A schema that declares none pays neither.
       */
      readonly local?: boolean;
      /**
       * Also read a **literal** the graph states in place of a referent, as a
       * value of this kind – for a property a profile lets a publisher state
       * either way: `schema:temporalCoverage "1935/1955"` on one work, a
       * `schema:temporalCoverage` pointing at a named period on the next.
       *
       * What it buys is one field where there were two. Without it, a lookup
       * drops a literal as unreadable, and a deployment serving both forms
       * needs a second field over the same path – which a client then has to
       * know to query beside this one.
       *
       * With `'period'`, the field holds one list in which each entry is a
       * literal, served as stated and read as a {@link PeriodField period}, or
       * a referent, resolved like any lookup’s. A range filter tests the
       * literal entries by overlap, as it tests a `period` field, and sorting
       * orders on them; a referent has no bounds, so it matches no range and
       * sorts as a period no reader can parse does. For that reason the field is filtered by `range` alone
       * ({@link filterOperatorFor}) and is never `facetable`: a facet over the
       * referents would offer buckets no filter selects. Neither `local` nor
       * `joinable`, and only on a Root Type’s own field ({@link searchSchema}
       * enforces all three).
       */
      readonly literal?: LiteralKind;
      readonly identity?: never;
      readonly facetedLeaves?: never;
      /**
       * The `name`s of **leaf fields** of the target the root document is
       * filtered and faceted on by whether **any referent** holds a value –
       * as an inline reference’s {@link presenceLeaves} are, read here from
       * each referent’s own node one hop from the root, after the target’s
       * transforms (`@lde/search-pipeline`). Only a referent named by IRI
       * counts, since a blank node is no id the lookup stores; one the graph
       * names by IRI alone, and no transform describes, holds no value.
       *
       * Only on a lookup naming one `target`, which must declare each leaf,
       * with a `path`; neither on a `joinable` lookup, whose `where` already
       * states a condition on the joined document, nor on one reading its
       * literals as periods ({@link searchSchema} enforces all of it). A
       * criterion selects the leaf by `exists`, naming the reference and the
       * `leaf`: `{ field, leaf, exists }`.
       */
      readonly presenceLeaves?: readonly string[];
    }
  | {
      readonly strategy: 'inline';
      readonly typeName: string;
      /**
       * The `name` of a **nested reference field** of this reference type whose
       * ids identify each entry’s endpoint – required to declare `facetable` on
       * the inline reference itself, and meaningless without `filterable` or
       * `facetable` ({@link searchSchema} enforces both directions). Without
       * one, `filterable` filters by conditions welded to one entry alone, on
       * the reference type’s own filterable fields.
       *
       * A nested object is not something an engine can filter or facet by id,
       * so the engine filters and facets the named field’s **leaf inside each
       * entry** in the nested object’s place ({@link PhysicalFields.filter}).
       * Typesense flattens a leaf under an `object[]` into one list per
       * document, so a facet on it counts each document once, however many of
       * its entries name the same endpoint. The named field must therefore be
       * `filterable`, which is what indexes that leaf.
       *
       * Declared rather than inferred, because a reference type may carry more
       * than one nested reference and only the schema author knows which one
       * identifies the edge. Naming it is also what gives the companion a
       * **target**: the named field’s own `target` is the Root Type whose keys
       * these ids are, which is what a facet policy is inherited through
       * ({@link inheritedFacetPolicies}) and what types the filter at the surface.
       *
       * The leaf holds ids only, so a facet over it is exact and
       * identity-keyed: an entry whose endpoint the graph named inline – a
       * literal, a blank node – contributes no bucket rather than a bucket
       * keyed on a label, so two endpoints that share a label are never merged.
       */
      readonly identity?: string;
      /**
       * The `name`s of **leaf fields** of this reference type that the root
       * document is faceted on, each served as the facet
       * `‹reference›.‹leaf›` (GraphQL: `facets { ‹reference› { ‹leaf› } }`).
       *
       * A bucket counts **root documents**, not entries: a work with three
       * reproductions, two under one licence, counts once under that licence.
       * That is the question such a facet answers – *which works have a
       * reproduction I may reuse?* – and it is how an engine counts a value
       * stored under every entry, so the facet reads the nested path itself
       * and needs no companion.
       *
       * Declared on the reference rather than on the leaf because the count
       * is a fact about the root, and a reference type nested from several
       * places may be faceted from one and not another. Each leaf must be
       * `filterable`, so a bucket selects through a condition on one entry
       * ({@link searchSchema} enforces it), and the reference must be too.
       */
      readonly facetedLeaves?: readonly string[];
      /**
       * The `name`s of **leaf fields** of this reference type the root
       * document is filtered and faceted on by whether **any entry** holds a
       * value: `where: { associatedMedia: { where: { thumbnailUrl: { exists:
       * true } } } }` and the facet `‹reference›.‹leaf›.exists`.
       *
       * One boolean per root document, `${reference}_${leaf}_exists`
       * ({@link PhysicalFields.leafExists}), true when any entry holds a value for
       * the leaf – in the sense of {@link SearchFieldBase.presence} – and false
       * otherwise, a document with no entries included. A boolean inside each
       * entry would not answer the question: an engine flattens it into one
       * list per document, so a work with one entry that has the leaf and one
       * that lacks it would count in both buckets.
       *
       * Declared on the reference, like {@link facetedLeaves}, because the
       * count is a fact about the root. The reference must be `filterable` and
       * sit on a Root Type; each leaf is neither `text`, `boolean`, an inline
       * reference, nor named `buckets`, `totalValues` or `exists`, which name
       * parts of the reference’s facet object ({@link searchSchema} enforces
       * all of it).
       */
      readonly presenceLeaves?: readonly string[];
    };

/** The `literal` kinds a declaration may name, checked at runtime for one
 *  built outside TypeScript. */
const LITERAL_KINDS = ['period'] as const;

/** The kinds a lookup may read a literal stated in place of a referent as
 *  ({@link ReferenceStrategy.literal}). */
export type LiteralKind = (typeof LITERAL_KINDS)[number];

/** The kind a lookup reads a literal stated in place of a referent as
 *  ({@link ReferenceStrategy.literal}), or `undefined` for a field that reads
 *  no literal. */
export function literalKindOf(field: {
  readonly kind: FieldKind;
  readonly ref?: ReferenceStrategy;
}): LiteralKind | undefined {
  return field.kind === 'reference' && field.ref?.strategy === 'lookup'
    ? field.ref.literal
    : undefined;
}

/** Whether a field stores periods – a `period`, or a lookup reading its
 *  literals as periods: the one test its operator, its validation, its range
 *  bounds and its companions ({@link PhysicalFields.period}) all read. */
function storesPeriods(field: {
  readonly kind: FieldKind;
  readonly ref?: ReferenceStrategy;
}): boolean {
  return field.kind === 'period' || literalKindOf(field) === 'period';
}

/** An IRI-valued reference to another entity, resolved at the surface. */
export interface ReferenceField extends SearchFieldBase, Searchable {
  readonly kind: 'reference';
  /** Projection-time value transform. */
  readonly transform?: (value: string) => string;
  readonly facetRanges?: never;
  /** Populate from a {@link ProjectionSource} instead of the graph – a
   *  `dataset` reference is how a type declares the dataset it was indexed
   *  from, resolvable to a label like any other reference, and
   *  `{ dataset: 'publisher' }` copies a reference of that dataset. Mutually
   *  exclusive with `path` and `derive`. */
  readonly from?: ProjectionSource;
  /**
   * Leave out the dataset being indexed, where the path reaches it: a record
   * stating it is part of the dataset that publishes it says nothing a filter
   * on the dataset does not. Only on a reference read from a `path`.
   */
  readonly excludeDataset?: true;
  /**
   * The `name` of the Root Type whose collection labels this reference’s facet
   * buckets – or several, in order of precedence, where the referent may be
   * any of them (the same range a `lookup`’s `target` states). Only an
   * `idOnly` reference declares one: a `lookup` reads its labels from the
   * `target` it already names, and an `inline` reference carries the
   * referent’s own fields. Each named type must declare an `output`,
   * `searchable` text field under its {@link SearchTypeBase.labelField} name
   * (`label` by default; validated by {@link searchSchema}), so an engine can
   * both reconstruct the label and search it (typeahead).
   */
  readonly labelSource?: string | readonly string[];
  /**
   * Turn this reference into an **engine-level join**, so a query can filter
   * this type by a condition on the referent – `“every object published by
   * institution X”` in one round-trip instead of two. Valid only where the
   * reference names the type it resolves against – a `lookup`’s `target` or an
   * `idOnly`’s {@link ReferenceField.labelSource} ({@link labelSourceNamesOf}) –
   * which already asserts that this field’s values are ids of documents in that
   * type’s collection, exactly the fact a join needs.
   *
   * A capability flag in the vocabulary of `filterable`/`facetable`/`sortable`,
   * and deliberately not derived from `labelSource`: an engine may refuse to
   * index a mutual reference, so auto-deriving would make an existing schema
   * silently lose a field. A `labelSource` added for display therefore costs
   * nothing it does not cost today; only a `joinable` edge pays the
   * component-scoped rebuild coupling.
   *
   * Never on an `inline` reference: that carries its referent as a nested
   * object rather than as an id an engine can point a reference field at.
   *
   * At most ONE joinable field per (type, label source) – see
   * {@link joinGraph}.
   */
  readonly joinable?: boolean;
  /**
   * The referenced entity’s shape and where its fields come from. Required when
   * the field is `output` – the strategy is what decides the output shape, so a
   * surfaced reference must state it; optional for a facet- or filter-only
   * reference.
   *
   * A **discriminated union by `strategy`** ({@link ReferenceStrategy}), because
   * what names the referent differs per strategy and is meaningless for the
   * others: a `lookup` names the Root Type it reads from, an `inline` one names
   * a declared {@link ReferenceType}, and an `idOnly` one carries a bare IRI
   * that may belong to no declared type at all (`sameAs` points at a vocabulary
   * nobody indexes). See
   * [ADR 20](../../docs/decisions/0020-resolve-a-references-fields-from-the-targets-own-collection.md).
   */
  readonly ref?: ReferenceStrategy;
}

/**
 * Range-facet bins for a numeric (`integer`/`number`/`date`) facetable field.
 * When set, the field’s range facet buckets into these fixed ranges – half-open
 * `[min, max)` on a number, whole periods on a date ({@link DateFacetRange}) –
 * rather than one bucket per distinct value. They are the per-bucket counts a
 * UI slider draws over the extent the facet reports either way. Changing the bins needs no reindex, though a field’s first bins
 * may (the Typesense adapter indexes a binned field for sorting). Bins are
 * engine-neutral: the Typesense adapter emits a `facet_by` range, an
 * OpenSearch adapter a `range` aggregation. See {@link FacetRange}.
 */
export interface RangeFacetable<Range = FacetRange> {
  readonly facetRanges?: readonly Range[];
}

/**
 * A field the `range` operator applies to: range-filtered, range-faceted,
 * sortable. The kinds share every capability and differ only in how a bound is
 * written, so `field.kind` narrows to the one that tells.
 */
export type NumericField = NumberField | DateField;

/** A number: `integer` a whole number, `number` a float. */
export interface NumberField extends SearchFieldBase, RangeFacetable {
  readonly kind: 'integer' | 'number';
  readonly searchable?: never;
}

/**
 * A point in time: ISO 8601 at the edges, Unix seconds in the index. Its bins
 * are ISO 8601 too ({@link DateFacetRange}), like every other date a caller
 * writes.
 */
export interface DateField
  extends SearchFieldBase, RangeFacetable<DateFacetRange> {
  readonly kind: 'date';
  readonly searchable?: never;
}

/**
 * A stretch of time, stated as an [EDTF](https://www.loc.gov/standards/datetime/)
 * value or an ISO 8601 date: `1935/1955`, `1620~`, `162X`, `1440/..`. Where a
 * `date` holds one instant, a period holds what its source knows – often only
 * that something happened somewhere between two dates.
 *
 * - **Output** is each value as its source stated it, without surrounding
 *   whitespace: `1620~` stays `1620~`, because the qualifier is part of what is known and how to render
 *   it (“c. 1620”) depends on the reader’s language.
 * - **A range filter matches by overlap**: `{ min: '1940', max: '1950' }`
 *   matches `1935/1955`, which a filter on a start date alone would miss. The
 *   bounds are ISO 8601, as a `date` filter’s are, and `max` reaches through
 *   the end of the period it names.
 * - **Sorting** ascending orders on the earliest second a value allows,
 *   descending on the latest, so “newest first” places `1935/1955` by 1955.
 *
 * The bounds are two companions the engine stores beside the values
 * ({@link PhysicalFields.period}), never fields a client sees. An `array`
 * field is stored as the one stretch its values cover between them – the
 * earliest start to the latest end – since that is what an engine can sort on
 * and test in one clause. A value no reader can parse is left out and
 * reported, so every value served is one the bounds account for.
 *
 * Not facetable: a period belongs in every bin it overlaps, which no engine
 * facet counts from two bounds. And filtered only on the document that holds
 * it, never through a nesting or a weld: the two bounds are compared in one
 * clause, which a nested entry has no room for.
 */
export interface PeriodField extends SearchFieldBase {
  readonly kind: 'period';
  readonly searchable?: never;
  readonly facetable?: never;
  readonly facetRanges?: never;
}

/** A boolean flag; absent in a document means `false`. */
export interface BooleanField extends SearchFieldBase {
  readonly kind: 'boolean';
  readonly searchable?: never;
  readonly facetRanges?: never;
}

/**
 * One half-open `[min, max)` range-facet bin: `min` inclusive, `max` exclusive,
 * so contiguous bins partition cleanly with no boundary double-counting. Omit
 * `min` (or `max`) for an open-ended bin (`< max`, resp. `≥ min`). `key` is the
 * bucket’s stable label, echoed back as the {@link FacetBucket} `value`.
 */
export interface FacetRange {
  readonly key: string;
  readonly min?: number;
  readonly max?: number;
}

/**
 * A range-facet bin on a `date` field, its bounds ISO 8601 as the codec reads
 * them ({@link isoToUnixSeconds}). Both bounds are inclusive of the whole
 * period they name, as a `date` range filter’s are: `{ min: '1900', max:
 * '1999' }` is the years 1900 to 1999, and the next bin starts at `2000`.
 * Contiguous periods still partition cleanly, since one ends before the next
 * begins – which is why a date bin need not be half-open like a
 * {@link FacetRange}. A bound the codec cannot read fails
 * {@link validateSearchType}.
 */
export interface DateFacetRange {
  readonly key: string;
  readonly min?: string;
  readonly max?: string;
}

/** The declaration members every {@link SearchType} shares. */
export interface SearchTypeBase {
  /** Logical API name (PascalCase, e.g. `Dataset`) – names the type in the API
   *  surfaces (GraphQL type names, a REST path), the way each field’s
   *  {@link SearchField.name} names that field. Deliberately declared rather
   *  than derived from the `class` IRI, so re-modelling the vocabulary cannot
   *  silently rename the public contract. */
  readonly name: string;
  /**
   * What a reader calls this type’s documents, per language – `{ nl:
   * 'Begrippen', en: 'Concepts' }`. An API surface shows it where it names the
   * type for people: the REST surface as the `name` of the type’s collection,
   * in the response language, the GraphQL surface as the type’s description.
   * Unset, a surface falls back to {@link name}.
   */
  readonly label?: Readonly<Record<string, string>>;
  /** The `name` of this type’s display field, when it serves as a
   *  {@link ReferenceField.labelSource} – the word the API surfaces a resolved
   *  label under. Defaults to `label`; declare another (e.g. `name`, for a
   *  profile that models display names as `schema:name`) so the surface word is
   *  the profile’s, not a role the type happens to play internally. The named
   *  field must be an `output`, `searchable` text field ({@link labelFieldOf}).
   *  Ignored for a type nothing resolves labels from. */
  readonly labelField?: string;
  readonly fields: readonly SearchField[];
}

/**
 * Which declared field of a {@link RootType} holds its **document key**, when
 * that key is not the node’s own IRI. It has the shape of
 * {@link SearchTypeBase.labelField} – *which field is the label* – and says
 * *which field holds the key*: a statement about the search document, never
 * about the world, so the words a deployment reaches for (identity, alignment,
 * canonical, authority) stay in the deployment’s own schema comments.
 *
 * Two things that already hold of keys then hold here too, without a new rule:
 * several nodes sharing a key are **one document** (the writer upserts by `id`,
 * so a deployment that wants particular content on the merged document attaches
 * a transform, and one that does not gets last-writer-wins), and a reference
 * into a keyed type stores the **target’s key** – a `lookup`/`labelSource`
 * already means *this field holds ids of documents in that collection*
 * (ADR 20), which storing the node IRI would break.
 *
 * See [ADR 22](../../docs/decisions/0022-key-a-root-type-on-a-declared-field.md).
 */
export interface KeyField {
  /**
   * The `name` of a declared field of this type whose values are the key
   * candidates: a path-bearing, `array` {@link ReferenceField} that is not
   * `inline` ({@link searchSchema} validates all four). Being an ordinary field
   * is the point – its extraction branch already exists, a reader transform
   * that repairs reference values covers it the day it is declared, and its own
   * {@link ReferenceField.transform} is where IRI normalisation lives, so two
   * spellings of one IRI become one candidate before anything chooses among
   * them.
   *
   * A transform that **replaces** a root’s quads must re-emit this field, the
   * existing rule that *a field the document needs must be in the stream*
   * applied to one more field; a transform that only adds never meets it.
   */
  readonly field: string;
  /**
   * Choose the key among the candidates – the key field’s values after its
   * `transform`, IRI-filtered, deduplicated and sorted, so the default is
   * deterministic whatever order the CONSTRUCT returned them in. Return one of
   * them, or `undefined` to keep the node’s own IRI; anything else throws at
   * projection. Not consulted for a node whose key field is empty.
   *
   * Must be **pure**: the same function keys the document and every reference
   * to it, so a `pick` that consulted the network or the clock could key the
   * two differently and leave a reference dangling. LDE never inspects an
   * IRI’s shape – it asks.
   *
   * @default the first candidate
   */
  readonly pick?: (candidates: readonly string[]) => string | undefined;
}

/**
 * A {@link RootType}’s **facet policy**: which of its documents get a facet
 * bucket, as a predicate over the document key. Declared once, on the type,
 * and inherited by every facetable reference that *names* the type – a
 * `lookup`’s `target`, an `idOnly`’s `labelSource` ({@link labelSourceNamesOf})
 * – because *which of a type’s ids deserve a bucket* is a fact about the type,
 * not about each field that points at it. A per-field policy would be one rule
 * declared N times, and forgetting one would silently reintroduce the buckets
 * on that facet alone.
 *
 * Only the facet narrows. The referring field keeps **every** value: a
 * document still displays the excluded referent, and a `where` filter on its
 * IRI still matches exactly. *Facets are discovery, filters are exact.*
 *
 * The mechanism is a second physical field per inheriting facet –
 * `${name}_facet`, holding the admitted subset ({@link physicalFields}) – which
 * the engine facets instead of the field itself, so the facet is exact under
 * any bucket cap: the engine never sees an excluded value. Declaring a policy
 * therefore changes the collection definition of every type that references
 * this one; an engine adapter that reuses a live collection must notice.
 *
 * **The failure mode is silence.** A predicate that admits none of a type’s
 * keys – a type whose alignments are not what it tests for, or stored values
 * that are still node IRIs because the type was keyed after its references
 * were indexed – empties every facet referencing the type without an error.
 * Give each type its own predicate rather than reuse another’s, and key a type
 * ({@link RootType.key}) before declaring a policy over its keys.
 */
export interface FacetKeys {
  /** Whether a document key gets a bucket. Must be **pure**: it is applied per
   *  document at projection time, so an impure one would bucket one document
   *  and not its twin. */
  readonly only: (id: string) => boolean;
}

/**
 * A **Root Type**: a {@link SearchType} that is indexed. It declares a `class`,
 * roots are selected for it, a Writer owns a collection for it, and the
 * {@link SearchSchema} is keyed by it. A SHACL generator can emit one per
 * NodeShape (`name`←`sh:name`/local name, `class`←`sh:targetClass`,
 * `fields`←its property shapes), but that is a source, not a requirement.
 */
export interface RootType extends SearchTypeBase {
  /** The RDF class IRI its documents are instances of (`sh:targetClass`); the
   *  key a {@link SearchSchema} maps this type under. Its presence is what makes
   *  a type a Root Type – and so what gives it a collection. */
  readonly class: string;
  /** Which declared field holds this type’s document key, when it is not the
   *  node’s own IRI ({@link KeyField}, {@link documentKeyOf}). */
  readonly key?: KeyField;
  /** Which of this type’s documents get a facet bucket, on every facetable
   *  reference that names this type ({@link FacetKeys}). Unset, every
   *  document does. */
  readonly facetKeys?: FacetKeys;
  /** Only a Reference Type is an edge a graph may leave out
   *  ({@link ReferenceType.edgeClass}). */
  readonly edgeClass?: never;
  /** Only a Reference Type is a node a graph may state as a bare literal
   *  ({@link ReferenceType.literalField}). */
  readonly literalField?: never;
}

/**
 * A **Reference Type**: a {@link SearchType} reached only through an
 * {@link ReferenceField.ref inline reference}. It declares **no `class`** –
 * never selected, never framed by type, never indexed; its identity is its
 * `name`, and its type comes from the edge that points at it, not from the node.
 * The absence is load-bearing, not stylistic: a `class` would put it in the
 * {@link SearchSchema} map and silently earn it a collection nobody asked for.
 * The shape an inline reference carries – see
 * [ADR 11](../../docs/decisions/0011-decouple-rdf-depth-from-the-api-surface.md).
 */
export interface ReferenceType extends SearchTypeBase {
  /** A Reference Type declares no class; declaring one makes it a
   *  {@link RootType}. Typed as `never` so the two shapes discriminate the way
   *  {@link SearchField} discriminates by `kind`: an indexed Reference Type
   *  fails to compile, not at run time. */
  readonly class?: never;
  /** A Reference Type has no document key to declare: it is nested inside its
   *  referrer rather than keyed in a collection of its own. `never` for the
   *  same reason `class` is. */
  readonly key?: never;
  /** Nothing references a Reference Type by id, so there is no facet for a
   *  policy to narrow. `never` for the same reason `key` is. */
  readonly facetKeys?: never;
  /**
   * The RDF class of this edge’s **own nodes**, for a graph that may leave
   * the edge out and point at the endpoint directly – `schema:contributor`
   * stated flat on one work and through a `schema:Role` on the next.
   *
   * Declaring it is the opt-in. A node an inline reference reaches is then
   * read as this edge where its `rdf:type` is this class, and as the
   * **endpoint itself** otherwise: an entry carrying that node in the
   * reference’s {@link ReferenceStrategy.identity identity} field and none of
   * the edge’s own fields. So every reference nesting this type must declare
   * an `identity` ({@link searchSchema} enforces it) – and with it
   * `filterable` or `facetable`, on a Root Type’s field – and an edge node the
   * graph left untyped, or typed with a subclass (nothing here reasons over
   * subclasses), is read as an endpoint.
   *
   * Not a `class`: that would make this a {@link RootType}, with a collection
   * of its own.
   */
  readonly edgeClass?: string;
  /**
   * The field a **literal** goes into where an inline reference reaches one in
   * place of this type’s node, for a graph that may state the node’s value
   * bare – `schema:identifier "G11125-19"` on one work, a
   * `schema:PropertyValue` carrying `schema:value "12042"` on the next.
   *
   * Declaring it is the opt-in. A literal the reference reaches is then an
   * entry carrying that literal in this field and none of the type’s other
   * fields, so a consumer reads both shapes as one list; without it, a literal
   * projects to nothing. The field must hold a literal – any kind but
   * `reference`, with no `derive` or `from` – and no other field may be
   * `required`, since a literal never carries one ({@link searchSchema}
   * enforces both). Without a `path`, it is filled from a literal only: the
   * display text of a `schema:size` stated bare, which no `QuantitativeValue`
   * node carries.
   */
  readonly literalField?: string;
}

/**
 * One type’s complete search declaration: its logical API `name`, the queryable
 * `fields` (including {@link SearchField.derive derived} ones), and – for a
 * {@link RootType} – the RDF `class` its documents are instances of. Either a
 * Root Type or a {@link ReferenceType}; the absence of a `class` tells them
 * apart.
 */
export type SearchType = RootType | ReferenceType;

/** The Root Types among a declared tuple – the ones a {@link SearchSchema}
 *  keys and a Writer opens a collection for. Reference Types are excluded, so
 *  no consumer that iterates `schema.values()` ever meets one. */
export type RootTypeOf<Types extends readonly SearchType[]> = Extract<
  Types[number],
  { readonly class: string }
>;

/**
 * Declare a {@link SearchType}, capturing it as a literal: the `const` type
 * parameter preserves the field names and capability flags that the type-level
 * helpers (`FacetFieldsOf`, `OutputFieldsOf`) read off the type –
 * with none of the widening a plain `: SearchType` annotation causes and
 * without having to remember `as const satisfies SearchType`. Identity at
 * runtime.
 */
export function defineSearchType<const Type extends SearchType>(
  searchType: Type,
): Type {
  return searchType;
}

/**
 * The complete search declaration of a deployment: every {@link RootType},
 * keyed by its `class` IRI, plus the {@link ReferenceType}s an inline reference
 * resolves against. Build one with {@link searchSchema}, which captures the
 * declared types as a literal tuple (`Types`), so schema-bound consumers (the
 * engine port) can type their per-type behaviour off it. A plain
 * `: SearchSchema` annotation widens gracefully to `SearchType`.
 *
 * `values()` yields only Root Types – Reference Types are held apart in a name
 * index ({@link referenceTypeNamed}), so a Writer that opens one collection per
 * `values()` entry can never open one for a Reference Type.
 */
/** Brand for {@link SearchSchema}: type-only, no runtime existence. Makes the
 *  schema NOMINAL – a hand-built `Map` is not assignable, so `searchSchema()`
 *  (which validates) is the only way to obtain one and downstream consumers
 *  need no defensive re-validation. */
export declare const validSearchSchema: unique symbol;

export interface SearchSchema<
  Types extends readonly SearchType[] = readonly SearchType[],
> extends ReadonlyMap<string, RootTypeOf<Types>> {
  readonly [validSearchSchema]: true;
}

/**
 * The Reference Type name index each {@link SearchSchema} carries alongside its
 * class-keyed root map, kept out of the map itself so no consumer iterating
 * `values()` ever meets a Reference Type. Held in a `WeakMap` rather than a
 * property, so the schema stays a plain branded `Map` and the index is read only
 * through {@link referenceTypeNamed}.
 */
const referenceTypesBySchema = new WeakMap<
  SearchSchema,
  ReadonlyMap<string, ReferenceType>
>();

/**
 * The Root Type name index each {@link SearchSchema} carries alongside its
 * class-keyed map. A schema is keyed by `class` because that is what a selector
 * and a Writer address it by, while every declaration that points at another
 * type – a `lookup`’s `target`, an `idOnly`’s `labelSource`, a join edge –
 * names it. Kept beside the map rather than rebuilt per consumer, so the
 * projection, the label-source validation and an adapter’s lookup resolve a
 * target the same way ({@link rootTypeNamed}) instead of each maintaining a
 * by-name map of its own.
 */
const rootTypesBySchema = new WeakMap<
  SearchSchema,
  ReadonlyMap<string, RootType>
>();

/** Whether a declared type is a {@link RootType} (declares a `class`) rather
 *  than a {@link ReferenceType}. */
function isRootType(searchType: SearchType): searchType is RootType {
  return searchType.class !== undefined;
}

/**
 * Build a {@link SearchSchema} from type declarations. Its arguments are
 * **partitioned**: {@link RootType}s (those declaring a `class`) key the map –
 * so a Writer opens exactly one collection per Root Type – and
 * {@link ReferenceType}s (no `class`) go into a name index that an inline
 * `ref.typeName` resolves against ({@link referenceTypeNamed}).
 *
 * Every declaration is validated ({@link assertValidSearchType}) – the
 * declaration-time counterpart of the port’s `assertValidQuery` – and the
 * schema-wide invariants are enforced – including the join rules, by building
 * the {@link joinGraph} eagerly: no two Root Types may share a `class` IRI
 * (they would silently overwrite each other in the map) and no two types may
 * share a `name` (names key the API surfaces, across Root and Reference Types
 * alike). Every inline reference must resolve to a declared Reference Type, and
 * the inline reference graph must be acyclic – the only way its depth could be
 * unbounded. Throws on the first invalid declaration, so a bad schema fails at
 * startup, not per document at index time or per query.
 */
export function searchSchema<const Types extends readonly SearchType[]>(
  ...types: Types
): SearchSchema<Types> {
  const typeIris = new Set<string>();
  const names = new Set<string>();
  // First, so a refused presence gets its full sentence rather than the
  // reason `validateSearchType` files it under.
  assertServiceablePresence(types);
  for (const searchType of types) {
    assertValidSearchType(searchType);
    if (isRootType(searchType)) {
      if (typeIris.has(searchType.class)) {
        throw new Error(
          `Duplicate search type IRI “${searchType.class}”; each Root Type must declare a distinct class.`,
        );
      }
      typeIris.add(searchType.class);
    }
    if (names.has(searchType.name)) {
      throw new Error(
        `Duplicate search type name “${searchType.name}”; each SearchType must declare a distinct name.`,
      );
    }
    names.add(searchType.name);
  }
  const referenceTypes = new Map<string, ReferenceType>(
    types
      .filter((searchType) => !isRootType(searchType))
      .map((searchType) => [searchType.name, searchType]),
  );
  assertResolvableInlineReferences(types, referenceTypes);
  assertServiceableNestedFields(referenceTypes);
  // The one blessed cast: only this validated constructor mints the brand. Built
  // BEFORE the schema-wide assertions that resolve a type by name, so they can
  // use `rootTypeNamed` – the same reading the projection and an adapter's
  // lookup use – rather than a by-name map of their own. The schema stays local
  // until every assertion has passed, so an invalid one is never observable.
  const rootTypes = types.filter(isRootType);
  const schema = new Map(
    rootTypes.map((searchType) => [searchType.class, searchType]),
  ) as unknown as SearchSchema<Types>;
  referenceTypesBySchema.set(schema, referenceTypes);
  rootTypesBySchema.set(
    schema,
    new Map(rootTypes.map((searchType) => [searchType.name, searchType])),
  );
  assertResolvableLabelSources(types, schema);
  assertUnnarrowedFacetedLeaves(rootTypes, schema);
  assertCopiedDatasetFields(types, schema);
  // Build the join graph eagerly and discard it: it is cached per schema, and
  // building it is what enforces the schema-wide join rules (one joinable
  // reference per target, every target an indexed Root Type, no cycles). A
  // schema whose joins do not hold up therefore fails HERE, not on the first
  // query or – worse – halfway through the first rebuild.
  joinGraph(schema);
  return schema;
}

/** The class of a Root Type describing the dataset being indexed. */
const DCAT_DATASET = 'http://www.w3.org/ns/dcat#Dataset';

/**
 * The Root Type describing the dataset being indexed – the schema’s
 * `dcat:Dataset` type – or `undefined` where the schema declares none. Its
 * document for the dataset itself is what a field declaring
 * `from: { dataset: … }` copies from ({@link ProjectionSource}).
 */
export function datasetTypeOf(schema: SearchSchema): RootType | undefined {
  return schema.get(DCAT_DATASET);
}

/**
 * The field of the dataset type a field declaring `from: { dataset: … }`
 * copies, or `undefined` for every other field (and where the schema cannot
 * resolve it, which {@link searchSchema} refuses).
 */
export function copiedDatasetFieldOf(
  field: SearchField,
  schema: SearchSchema | undefined,
): KeywordField | ReferenceField | undefined {
  if (
    schema === undefined ||
    (field.kind !== 'keyword' && field.kind !== 'reference') ||
    field.from === undefined ||
    typeof field.from === 'string'
  ) {
    return undefined;
  }
  const datasetType = datasetTypeOf(schema);
  const copied =
    datasetType === undefined
      ? undefined
      : fieldNamed(datasetType, field.from.dataset);
  return copied?.kind === field.kind
    ? (copied as KeywordField | ReferenceField)
    : undefined;
}

/**
 * Every field declaring `from: { dataset: … }` must name a field the schema’s
 * dataset type declares, of the same kind: there is no other document to copy
 * it from, and a kind that changed on the way would store values the field’s
 * collection declaration does not expect.
 */
function assertCopiedDatasetFields(
  types: readonly SearchType[],
  schema: SearchSchema,
): void {
  const datasetType = datasetTypeOf(schema);
  for (const searchType of types) {
    for (const field of searchType.fields) {
      if (
        (field.kind !== 'keyword' && field.kind !== 'reference') ||
        field.from === undefined ||
        typeof field.from === 'string'
      ) {
        continue;
      }
      const where = `Field “${searchType.name}.${field.name}” copies dataset field “${field.from.dataset}”`;
      // A Reference Type is nested in its referrer, and the dataset type
      // would copy from itself: neither has a dataset document to copy from.
      if (!isRootType(searchType) || searchType === datasetType) {
        throw new Error(
          `${where}, but only a Root Type other than the dataset type can copy a field of the dataset.`,
        );
      }
      const copied = copiedDatasetFieldOf(field, schema);
      if (copied === undefined) {
        throw new Error(
          datasetType === undefined
            ? `${where}, but the schema declares no type of class “${DCAT_DATASET}” to copy it from.`
            : `${where}, which the dataset type does not declare as a ${field.kind}.`,
        );
      }
      // A nested field stores objects, not the ids a copy stores.
      if (
        isInlineReference(copied) ||
        localLookupTargetsOf(copied, schema).length > 0
      ) {
        throw new Error(
          `${where}, which stores nested documents rather than ids.`,
        );
      }
      // The copied values are already transformed, as the dataset stores them.
      if (field.transform !== undefined) {
        throw new Error(
          `${where} and declares a “transform”, which the copied field already applied.`,
        );
      }
    }
  }
}

/**
 * The {@link ReferenceType} an inline `ref.typeName` names, or `undefined` when
 * the schema declares none by that name. The read side of the name index
 * {@link searchSchema} partitions the Reference Types into – the projection
 * resolves an inline reference’s referent shape through it.
 */
export function referenceTypeNamed(
  schema: SearchSchema,
  name: string,
): ReferenceType | undefined {
  return referenceTypesBySchema.get(schema)?.get(name);
}

/**
 * The nested reference an endpoint the graph stated without its edge goes into
 * – the inline reference’s {@link ReferenceStrategy.identity identity} – where
 * the Reference Type declares an {@link ReferenceType.edgeClass edge class},
 * and `undefined` where every node the reference reaches is an edge. The one
 * reading the extraction (which then also reads the endpoint at the first hop)
 * and the projection (which wraps a flat endpoint into an edge) share.
 */
export function endpointFieldOf(
  referenceType: ReferenceType,
  identity: string | undefined,
): SearchField | undefined {
  if (referenceType.edgeClass === undefined || identity === undefined) {
    return undefined;
  }
  return fieldNamed(referenceType, identity);
}

/**
 * The {@link RootType} a declaration names – a `lookup`’s `target`, an
 * `idOnly`’s {@link ReferenceField.labelSource} ({@link labelSourceNamesOf}), a
 * join edge – or `undefined` when the schema declares no Root Type by that
 * name. The one reading of *which type does this point at*, so the projection
 * (which re-keys a reference through its target’s {@link KeyField}), the
 * label-source validation and an adapter’s lookup cannot resolve a target
 * differently.
 *
 * Complements {@link referenceTypeNamed}: the two name indexes are disjoint,
 * because {@link searchSchema} rejects a name declared twice.
 */
export function rootTypeNamed(
  schema: SearchSchema,
  name: string,
): RootType | undefined {
  return rootTypesBySchema.get(schema)?.get(name);
}

/** Whether a field is an inline reference – a {@link ReferenceField} whose
 *  `ref` carries its referent’s projected fields ({@link ReferenceType}). */
export function isInlineReference(
  field: SearchField,
): field is ReferenceField & {
  readonly ref: { readonly typeName: string; readonly strategy: 'inline' };
} {
  return field.kind === 'reference' && field.ref?.strategy === 'inline';
}

/**
 * The {@link ReferenceType} an inline reference **stores entries of**, or
 * `undefined` for every other field. The one predicate the collection
 * definition, result reconstruction and the API surfaces share, so they cannot
 * disagree about which fields carry nested Search Documents and which carry a
 * bare IRI: a `labelOnly`/`idOnly` reference stays an id (plus a resolved
 * label).
 *
 * The line is *any Role at all*, not `output`: an inline reference declaring no
 * Role is a reading device, pruned before the writer
 * ({@link isInternalField}), while one that is `filterable` or `facetable`
 * without being `output` still has its entries stored – they are what a nested
 * filter constrains and what a
 * {@link ReferenceStrategy.identity identity} is filtered and faceted on. Only
 * `output` decides whether they are *surfaced*, which is the surfaces’ own
 * question ({@link outputFields}).
 *
 * A schema built by {@link searchSchema} always resolves the reference type of
 * its own types; `undefined` for a type declared against another schema.
 */
export function nestedReferenceType(
  schema: SearchSchema,
  field: SearchField,
): ReferenceType | undefined {
  return isInlineReference(field) && !isInternalField(field)
    ? referenceTypeNamed(schema, field.ref.typeName)
    : undefined;
}

/**
 * The Physical Field name a nested field carries in the engine: the surfaced
 * inline reference’s own name, then the referent’s physical name –
 * `media.contentUrl`, `media.label_nl`, and `media.thumbnail.contentUrl` one
 * hop deeper. The nested counterpart of {@link physicalFields}, and equally the
 * single home of its convention: the collection definition declares these
 * names, so a second consumer (a nested filter compiler) reads them from here
 * rather than restating the separator.
 *
 * The nested Search Document itself is keyed by the referent’s own field names
 * ({@link ProjectedNode}) – the qualification is how an engine that stores
 * nested documents flat addresses them, never what the projection writes.
 */
export function nestedFieldName(parent: string, name: string): string {
  return `${parent}.${name}`;
}

/**
 * The framing depth a Root Type needs: how far the **furthest value it declares**
 * lies from it, in hops. Depth is a property of the declaration, bounded because
 * {@link searchSchema} rejects inline cycles – never a knob or a constant.
 * Framing bounded per batch keeps memory bounded by the unit of work (ADR 12),
 * not the graph.
 *
 * Reach is measured in hops and depth in *intermediate* nodes, so depth is one
 * less: reading `<a>/<b>` off a root needs the root’s own triples plus those of
 * the node `<a>` reaches, which is depth 1. Floored at one, preserving the
 * single-hop embed a non-inline reference has always had.
 *
 * Four things add hops, and counting only the first is what let a value fall
 * outside the frame and be stored as absent, in silence:
 *
 * - **a property path**, which may traverse (`<a>/<b>` is two hops);
 * - **an inline reference**, whose referent’s own fields reach on from wherever
 *   its path landed;
 * - **a {@link ReferenceStrategy.local local} lookup**, whose target’s own
 *   fields reach on from the endpoint in the same way, through a Root Type;
 * - **a reference naming a keyed target**, whose document key is read one hop
 *   past the referent (ADR 22) – so a reference reached through an inline
 *   chain needs its key hop inside the frame too, or it stores an un-keyed id
 *   that matches nothing in the target’s collection. This one is also what a
 *   cut local expansion falls back to, so it is counted there as well.
 */
export function inlineFramingDepth(
  schema: SearchSchema,
  searchType: SearchType,
): number {
  return Math.max(1, framingReach(schema, searchType) - 1);
}

/**
 * The furthest a declared value lies from a node of `searchType`, in hops. A
 * reference the given schema does not declare (e.g. a type framed against
 * another schema) contributes no reach.
 *
 * `visiting` is what makes the walk terminate. {@link searchSchema} rejects
 * *inline* cycles, but a {@link ReferenceStrategy.local local} lookup can reach
 * a Root Type that reaches back – `Work → Person → Work` is a perfectly
 * reasonable schema – and nothing forbids it. A type already on the path
 * contributes no further reach, so a cycle stops rather than being rejected:
 * the depth it would ask for is unbounded, and the useful depth is the acyclic
 * one.
 *
 * The cut is made **where the field is read**, not on entry, because the
 * extraction cuts there too and still emits the key hop it falls back to. A
 * guard on entry would count the cut as reach 0 and nothing else, framing that
 * hop out – and the innermost referent would store a node IRI keying nothing.
 */
function framingReach(
  schema: SearchSchema,
  searchType: SearchType,
  visiting: ReadonlySet<string> = new Set(),
): number {
  const onPath = new Set(visiting).add(searchType.name);
  let furthest = 0;
  for (const field of searchType.fields) {
    if (field.path === undefined) {
      continue;
    }
    const hops = pathHopCount(field.path);
    if (isInlineReference(field)) {
      const referent = referenceTypeNamed(schema, field.ref.typeName);
      furthest = Math.max(
        furthest,
        hops +
          (referent === undefined ? 0 : framingReach(schema, referent, onPath)),
      );
      continue;
    }
    // A `local` lookup reads the target’s OWN fields off the referent, so the
    // target’s reach continues from wherever this field’s path landed – the
    // same accumulation an inline reference makes, through a Root Type.
    //
    // Cut at a type already on the path, exactly where the extraction cuts:
    // there the local expansion contributes nothing and the extraction falls
    // back to the key hop, whose own traversal still has to be framed. Reading
    // the cut as “reach 0, and nothing else to count” left the innermost
    // referent’s key one hop outside the frame, so it stored a node IRI that
    // matches nothing in the target’s collection.
    //
    // Several targets each contribute their own reach: a referent is framed
    // once, and the frame has to hold whichever declaration it turns out to
    // match, so the furthest of them decides.
    // The field’s own traversal counts whatever it names.
    furthest = Math.max(furthest, hops);
    const local = localLookupTargetsOf(field, schema).filter(
      (target) => !onPath.has(target.name),
    );
    for (const target of local) {
      furthest = Math.max(
        furthest,
        hops + framingReach(schema, target, onPath),
      );
    }
    // A keyed target’s key field is itself path-bearing, so its own traversal
    // counts too – the extraction reads it off the referent with that path.
    // Counted for every target that is not locally expanded above, cut ones
    // included: there the extraction falls back to exactly this hop.
    for (const target of referencedTargetsOf(field, schema)) {
      if (local.includes(target)) {
        continue;
      }
      const keyPath = keyPathOf(target);
      furthest = Math.max(
        furthest,
        hops + (keyPath === undefined ? 0 : pathHopCount(keyPath)),
      );
    }
  }
  return furthest;
}

/** The `path` of a Root Type’s key field, when it declares a
 *  {@link RootType.key}. */
function keyPathOf(target: RootType): string | undefined {
  if (target.key === undefined) {
    return undefined;
  }
  // `searchSchema` guarantees a key field that is declared and path-bearing –
  // the same guarantee the extraction’s key hop is built on.
  return (
    fieldNamed(target, target.key.field) as SearchField & { path: string }
  ).path;
}

/**
 * How many hops a `path` traverses: the number of top-level sequence steps.
 * `<a>/<b>` is two; alternation and inverse do not add a hop, and a `/` inside
 * an IRI or a group is not a step.
 *
 * A path that carries no `<` is a **single term** – one IRI – however many `/`
 * its IRI happens to contain (`<https://schema.org/name>` is one hop, not
 * four). That is not a special case but the grammar: a sequence is only
 * expressible with each IRI delimited, since `?s a/b ?o` does not parse.
 * Reading the delimiters is therefore what tells a path apart from an IRI, and
 * it is the whole reason this is safe to scan rather than parse.
 *
 * Deliberately a scanner: the grammar belongs to the reader adapter (which
 * parses it for real), and only the *shape* of the sequence matters here. It is
 * also the safe direction to be approximate in – an over-count frames one hop
 * too wide, which costs a little; an under-count leaves a declared value
 * outside the frame, which is silent.
 */
function pathHopCount(path: string): number {
  if (!path.includes('<')) {
    return 1;
  }
  let steps = 1;
  let nesting = 0;
  for (const character of path) {
    if (character === '<' || character === '(') {
      nesting++;
    } else if (character === '>' || character === ')') {
      nesting--;
    } else if (character === '/' && nesting === 0) {
      steps++;
    }
  }
  return steps;
}

/**
 * Every inline `ref.typeName` must resolve to a **declared Reference Type**, and
 * the inline reference graph must be acyclic. Unlike a `labelOnly` reference –
 * whose `typeName` is just an API name – an inline reference carries its
 * referent’s fields, so it must know their shape, and an inline cycle is the one
 * way framing depth could be unbounded. Checked schema-wide, because a single
 * declaration cannot see its siblings.
 */
function assertResolvableInlineReferences(
  types: readonly SearchType[],
  referenceTypes: ReadonlyMap<string, ReferenceType>,
): void {
  for (const searchType of types) {
    for (const field of searchType.fields) {
      if (!isInlineReference(field)) {
        continue;
      }
      const referenceType = referenceTypes.get(field.ref.typeName);
      if (referenceType === undefined) {
        throw new Error(
          `Inline reference “${searchType.name}.${field.name}” names “${field.ref.typeName}”, which is not a declared reference type; declare a reference type (a SearchType with no class) with that name.`,
        );
      }
      // An inline reference’s stored value is a nested object, which an engine
      // can neither tokenize for free text nor order by. `filterable` and
      // `facetable` it CAN serve – through its identity’s leaf below – so only
      // the roles no leaf could answer are refused here.
      const extraRoles = unserviceableInlineRoles(field);
      if (extraRoles.length > 0) {
        throw new Error(
          `Inline reference “${searchType.name}.${field.name}” declares ${extraRoles
            .map((role) => `“${role}”`)
            .join(
              ', ',
            )}, which it cannot serve: its value is a nested object, not a token an engine can search, sort or join on.`,
        );
      }
      assertIdentity(searchType, field, referenceType);
      assertFacetedLeaves(searchType, field, referenceType);
    }
  }
  for (const searchType of types) {
    for (const field of searchType.fields) {
      assertServiceableLocalLookup(searchType, field);
    }
  }
  assertConsistentIdentities(types);
  for (const referenceType of referenceTypes.values()) {
    assertNoInlineCycle(referenceType, referenceTypes, new Set());
    assertLiteralField(referenceType);
  }
}

/**
 * A Reference Type’s {@link ReferenceType.literalField literal field} can hold
 * the literal it stands for: it is declared, it holds a literal (no `derive` or
 * `from`, which compute a value, and not a `reference`, which reads IRIs), and
 * no other field is `required` – an entry made from a literal carries that one
 * field alone, so any other required one would drop it. A `path` is optional:
 * without one, the field is filled from a literal only, never from a node, so
 * it cannot be `required` itself.
 */
function assertLiteralField(referenceType: ReferenceType): void {
  const { literalField } = referenceType;
  if (literalField === undefined) {
    return;
  }
  const where = `Reference type “${referenceType.name}”`;
  const field = fieldNamed(referenceType, literalField);
  if (field === undefined) {
    throw new Error(
      `${where} names literal field “${literalField}”, which it does not declare.`,
    );
  }
  if (
    field.kind === 'reference' ||
    field.derive !== undefined ||
    ('from' in field && field.from !== undefined)
  ) {
    throw new Error(
      `${where} names literal field “${literalField}”, which reads no literal: declare it with a kind other than “reference”, and no “derive” or “from”.`,
    );
  }
  const required = referenceType.fields.find(
    (other) => other.required === true && other.name !== literalField,
  );
  if (required !== undefined) {
    throw new Error(
      `${where} declares a “literalField” and requires “${required.name}”: an entry made from a literal carries only “${literalField}”, so it would never have “${required.name}”. Drop “required” from “${required.name}”.`,
    );
  }
  // The mirror image: a literal field with no path is filled from a literal
  // only, so an entry made from a node would never have it.
  if (field.path === undefined && field.required === true) {
    throw new Error(
      `${where} requires literal field “${literalField}”, which has no “path”: an entry made from a node never has it. Drop “required”, or give it a “path”.`,
    );
  }
}

/**
 * An inline reference’s {@link ReferenceStrategy.identity identity} holds
 * together in both directions: `facetable` needs an `identity` to point the
 * engine at, and an `identity` with neither Role is a leaf nothing reads.
 * `filterable` without one is served by conditions welded to one entry alone,
 * so it needs a filterable field on the entry instead.
 *
 * The named field must be a nested **reference that names a target** – a
 * `lookup`’s `target` or an `idOnly`’s `labelSource` – because naming one is
 * exactly the claim the identity rests on: *these values are ids of documents
 * in that collection* (ADR 20). That the target resolves to a declared Root
 * Type needs no rule here: {@link assertResolvableLabelSources} walks Reference
 * Types too, so the nested reference this names is resolved with every other.
 */
function assertIdentity(
  searchType: SearchType,
  field: ReferenceField & { readonly ref: { readonly typeName: string } },
  referenceType: ReferenceType,
): void {
  const where = `Inline reference “${searchType.name}.${field.name}”`;
  const identity = field.ref.identity;
  const filters = field.filterable === true || field.facetable === true;
  const { edgeClass } = referenceType;
  if (identity === undefined && edgeClass !== undefined) {
    throw new Error(
      `${where} nests “${field.ref.typeName}”, which declares an “edgeClass”, but names no “identity”: a node that is not of the edge class is the endpoint itself, and the identity field is where it goes. Nest it from a Root Type’s field that names the nested reference identifying the endpoint as “identity” and declares “filterable” or “facetable”.`,
    );
  }
  if (identity === undefined) {
    // Without an identity the entries hold no ids, so a facet has nothing to
    // count. A filter still has something to read: the entry’s own filterable
    // leaves, reached through a condition welded to one entry.
    if (field.facetable === true) {
      throw new Error(
        `${where} declares “facetable” without an “identity”: a nested object is not a value an engine facets, so it needs a nested reference to name the ids to facet in its place.`,
      );
    }
    if (field.filterable !== true) {
      return;
    }
    // A weld is a single level: a condition inside one entry cannot itself be
    // a weld, so an entry filtered this way cannot sit inside another entry.
    if (searchType.class === undefined) {
      throw new Error(
        `${where} declares “filterable” without an “identity”, but “${searchType.name}” is a reference type: a condition on one entry cannot be welded inside another. Declare it on a Root Type’s reference, or drop “filterable”.`,
      );
    }
    // A presence leaf is a key a condition on one entry can name too.
    if (
      filterableFields(referenceType).length === 0 &&
      physicalFields(field).leafExists.length === 0
    ) {
      throw new Error(
        `${where} declares “filterable” without an “identity”, but “${field.ref.typeName}” declares no “filterable” field: a condition on one entry is the only filter it can take, and there is nothing for one to name. Declare “filterable” on a field of “${field.ref.typeName}”, name one in “presenceLeaves”, or name an “identity”.`,
      );
    }
    return;
  }
  if (!filters) {
    throw new Error(
      `${where} declares an “identity” but neither “filterable” nor “facetable”: the leaf it names would be indexed and never read. Declare a Role for it, or drop the “identity”.`,
    );
  }
  // The identity’s leaf is one level in from the Root Type, which is as deep as
  // a facet counts documents and a condition on one entry reaches. Inside a
  // Reference Type it would be two levels in. An edge nested inside another
  // edge is not a shape anything has needed; refusing it is better than
  // serving it wrong.
  if (searchType.class === undefined) {
    throw new Error(
      `${where} declares an “identity”, but “${searchType.name}” is a reference type: a filter and a facet read the identity one level in from a Root Type, and inside a reference type it would be two. Declare the identity on the reference that carries this type.`,
    );
  }
  const identityField = fieldNamed(referenceType, identity);
  if (identityField === undefined) {
    throw new Error(
      `${where} names identity “${identity}”, which “${field.ref.typeName}” does not declare.`,
    );
  }
  if (
    identityField.kind !== 'reference' ||
    labelSourceNamesOf(identityField).length === 0
  ) {
    throw new Error(
      `${where} names identity “${identity}”, which names no target: an identity holds ids of documents in a collection, so the field it names must be a reference declaring a “lookup” target or a label source.`,
    );
  }
  // A filter and a facet on the reference read this field’s leaf inside each
  // entry, which the engine indexes only for a field with a query Role.
  if (identityField.filterable !== true) {
    throw new Error(
      `${where} names identity “${identity}”, which is not “filterable”: the reference filters and facets on that field inside each entry, so it must be indexed. Declare “filterable” on “${field.ref.typeName}.${identity}”.`,
    );
  }
  // An endpoint stated without its edge carries the identity field alone, so
  // any other required field would be missing from it, dropping the document.
  const requiredOnEdge =
    edgeClass === undefined
      ? undefined
      : referenceType.fields.find(
          (edgeField) =>
            edgeField.required === true && edgeField.name !== identity,
        );
  if (requiredOnEdge !== undefined) {
    throw new Error(
      `${where} nests “${field.ref.typeName}”, which declares an “edgeClass” and requires “${requiredOnEdge.name}”: an endpoint the graph states without its edge carries only “${identity}”, so it would never have “${requiredOnEdge.name}”. Drop “required” from “${requiredOnEdge.name}”.`,
    );
  }
}

/** The leaf kinds a root document may be faceted on: values a bucket can key
 *  on, with no range bins ({@link ReferenceStrategy.facetedLeaves}). */
const FACETABLE_LEAF_KINDS: ReadonlySet<FieldKind> = new Set([
  'keyword',
  'boolean',
  'reference',
]);

/**
 * An inline reference’s {@link ReferenceStrategy.facetedLeaves faceted leaves}
 * each name a single-valued leaf of the type it nests that a condition on one
 * entry can select, so every bucket round-trips into a filter. Only a Root
 * Type’s reference may declare them: the facet is a count of root documents,
 * and a reference type has none.
 */
function assertFacetedLeaves(
  searchType: SearchType,
  field: ReferenceField & { readonly ref: { readonly typeName: string } },
  referenceType: ReferenceType,
): void {
  const leaves = facetedLeavesOf(field);
  if (leaves.length === 0) {
    return;
  }
  const where = `Inline reference “${searchType.name}.${field.name}”`;
  if (searchType.class === undefined) {
    throw new Error(
      `${where} declares “facetedLeaves”, but “${searchType.name}” is a reference type: a faceted leaf counts root documents, and an entry is not one. Declare it on the Root Type’s reference instead.`,
    );
  }
  if (field.filterable !== true) {
    throw new Error(
      `${where} declares “facetedLeaves” without “filterable”: a bucket is selected by a condition on one entry, which the reference must accept. Declare “filterable” on it.`,
    );
  }
  const seen = new Set<string>();
  for (const name of leaves) {
    if (seen.has(name)) {
      throw new Error(`${where} names faceted leaf “${name}” twice.`);
    }
    seen.add(name);
    if (RESERVED_LEAF_NAMES.has(name)) {
      throw new Error(
        `${where} names faceted leaf “${name}”: “buckets”, “totalValues” and “exists” name parts of the reference’s facet object.`,
      );
    }
    const leaf = fieldNamed(referenceType, name);
    if (leaf === undefined) {
      throw new Error(
        `${where} names faceted leaf “${name}”, which “${field.ref.typeName}” does not declare.`,
      );
    }
    const storesObject =
      isInlineReference(leaf) ||
      (leaf.kind === 'reference' &&
        leaf.ref?.strategy === 'lookup' &&
        leaf.ref.local === true);
    if (
      !FACETABLE_LEAF_KINDS.has(leaf.kind) ||
      storesObject ||
      literalKindOf(leaf) !== undefined
    ) {
      throw new Error(
        `${where} names faceted leaf “${name}”, ${storesObject ? 'which stores a nested object' : `a “${leaf.kind}”`}: only a “keyword”, “boolean” or “reference” leaf holding ids keys a bucket.`,
      );
    }
    if (leaf.filterable !== true) {
      throw new Error(
        `${where} names faceted leaf “${name}”, which is not “filterable”: a bucket selects through a condition on that leaf. Declare “filterable” on “${field.ref.typeName}.${name}”.`,
      );
    }
  }
}

/**
 * {@link SearchFieldBase.presence Presence} counts what one field of a root
 * document holds, and a reference’s
 * {@link ReferenceStrategy.presenceLeaves presence leaves} what any of its
 * referents holds, each written to a companion. Throws the first refusal
 * {@link presenceIssues} files – resolving each presence leaf against the
 * types the reference names – as a sentence.
 */
function assertServiceablePresence(types: readonly SearchType[]): void {
  const typesByName = new Map(
    types.map((searchType) => [searchType.name, searchType]),
  );
  for (const searchType of types) {
    const [issue] = presenceIssues(searchType, typesByName);
    if (issue === undefined) {
      continue;
    }
    const [name, leaf] = issue.field.split('.');
    const at = `“${searchType.name}.${name}”`;
    const field = `Field ${at} declares “presence”`;
    const leaves = `Reference ${at} declares “presenceLeaves”`;
    const named = `Reference ${at} names presence leaf “${leaf}”`;
    // Only a presence leaf’s issue names a reference whose type it is read
    // through; every sentence below is built, so it is read here alone.
    const owner =
      issue.reason === 'presence-leaf-unknown'
        ? presenceLeafOwnerName(fieldNamed(searchType, name) as SearchField)
        : undefined;
    throw new Error(
      {
        'presence-on-reference-type': `${field}, but “${searchType.name}” is a reference type: presence is counted on a root document. To count whether any entry holds a value for this leaf, name it in the “presenceLeaves” of the Root Type’s inline reference instead.`,
        'presence-with-inline-ref': `${field} on an inline reference, which stores entries rather than a value. To count whether any entry holds a value for one of their leaves, name the leaf in the reference’s “presenceLeaves”.`,
        'presence-on-text': `${field} on a “text” field, which stores its values per language for display and search, so no one stored value says whether it has one. Declare presence on a “keyword” field over the same path.`,
        'presence-on-boolean': `${field} on a “boolean”, which states its own absence as “false”: filter it with “is” instead.`,
        'presence-leaves-on-reference-type': `${leaves}, but “${searchType.name}” is a reference type: presence is counted on a root document, and an entry is not one. Declare it on the Root Type’s reference instead.`,
        'presence-leaves-on-id-only': `${leaves} but names no type its referents are read through: declare it on an “inline” reference or a “lookup”.`,
        'presence-leaves-with-several-targets': `${leaves} and names several targets: a leaf is read through one target’s declaration, so declare presence leaves on a lookup naming one.`,
        'presence-leaves-with-joinable': `${leaves} and is “joinable”: its “where” already states a condition on the joined document, so a leaf’s presence is not offered there yet.`,
        'presence-leaves-with-literal': `${leaves} and reads its literals as periods: a literal has no leaves to count.`,
        'presence-leaves-without-filterable': `${leaves} without “filterable”: a bucket is selected by a condition on the reference, which it must accept. Declare “filterable” on it.`,
        'presence-leaves-duplicate': `${leaves} and names one leaf twice.`,
        'presence-leaf-unknown': `${named}, which “${owner}” does not declare.`,
        'presence-leaf-reserved-name': `${named}: “buckets”, “totalValues” and “exists” name parts of the reference’s facet object.`,
        'presence-leaf-on-text': `${named}, a “text”: it stores its values per language, so no one stored value says whether it has one.`,
        'presence-leaf-on-boolean': `${named}, a “boolean”: it states its own absence as “false”.`,
        'presence-leaf-inline-ref': `${named}, which is itself an inline reference: a leaf of an entry’s entries is not counted.`,
        'presence-leaf-without-path': `${named}, which declares no “path”: a lookup reads its referents’ leaves one hop from the root, so the leaf must be read from the graph.`,
      }[issue.reason as PresenceIssueReason],
    );
  }
}

/** The reasons {@link presenceIssues} files a refused presence under. */
type PresenceIssueReason = Extract<
  SearchTypeIssue['reason'],
  `presence-${string}`
>;

/**
 * The issues a type’s presence declarations carry – a field’s
 * {@link SearchFieldBase.presence presence}, refused wherever a root
 * document’s companion cannot answer it, and a reference’s
 * {@link ReferenceStrategy.presenceLeaves presence leaves}. One issue per
 * field, the first rule it breaks; a presence leaf’s is filed under
 * `‹reference›.‹leaf›`. The leaves are checked against the types the
 * reference names only where `typesByName` resolves them – one declaration
 * cannot see them.
 */
function presenceIssues(
  searchType: SearchType,
  typesByName?: ReadonlyMap<string, SearchType>,
): readonly SearchTypeIssue[] {
  return searchType.fields.flatMap((field): SearchTypeIssue[] => {
    const reason: PresenceIssueReason | undefined =
      field.presence !== true
        ? undefined
        : searchType.class === undefined
          ? 'presence-on-reference-type'
          : field.kind === 'reference' && field.ref?.strategy === 'inline'
            ? 'presence-with-inline-ref'
            : field.kind === 'text'
              ? 'presence-on-text'
              : field.kind === 'boolean'
                ? 'presence-on-boolean'
                : undefined;
    const issues: SearchTypeIssue[] =
      reason === undefined ? [] : [{ field: field.name, reason }];
    return [...issues, ...presenceLeavesIssues(searchType, field, typesByName)];
  });
}

/** The name of the one type the presence leaves of an inline reference or a
 *  lookup are read through: the reference type, or the lookup’s single
 *  target. */
function presenceLeafOwnerName(field: SearchField): string {
  const ref = (field as FlatField).ref as NonNullable<FlatField['ref']>;
  return ref.strategy === 'inline'
    ? ref.typeName
    : (labelSourceNamesOf(field as ReferenceField)[0] as string);
}

/** The leaf names a reference’s facet object holds of its own. */
const RESERVED_LEAF_NAMES: ReadonlySet<string> = new Set([
  'buckets',
  'totalValues',
  'exists',
]);

/** The issues a reference’s
 *  {@link ReferenceStrategy.presenceLeaves presence leaves} carry: the
 *  reference’s own first, then – where the type it names resolves – each
 *  leaf’s. */
function presenceLeavesIssues(
  searchType: SearchType,
  field: SearchField,
  typesByName: ReadonlyMap<string, SearchType> | undefined,
): readonly SearchTypeIssue[] {
  const flat = field as FlatField;
  const leaves = flat.ref?.presenceLeaves;
  if (leaves === undefined || leaves.length === 0) {
    return [];
  }
  const lookup = flat.ref?.strategy === 'lookup';
  const reason: PresenceIssueReason | undefined =
    searchType.class === undefined
      ? 'presence-leaves-on-reference-type'
      : flat.kind !== 'reference' ||
          (flat.ref?.strategy !== 'inline' && !lookup)
        ? 'presence-leaves-on-id-only'
        : lookup && labelSourceNamesOf(field as ReferenceField).length > 1
          ? 'presence-leaves-with-several-targets'
          : flat.joinable === true
            ? 'presence-leaves-with-joinable'
            : literalKindOf(flat) !== undefined
              ? 'presence-leaves-with-literal'
              : field.filterable !== true
                ? 'presence-leaves-without-filterable'
                : new Set(leaves).size !== leaves.length
                  ? 'presence-leaves-duplicate'
                  : undefined;
  if (reason !== undefined) {
    return [{ field: field.name, reason }];
  }
  // The reason checks above leave an inline reference or a lookup.
  const owner = typesByName?.get(presenceLeafOwnerName(field));
  if (owner === undefined) {
    return [];
  }
  return leaves.flatMap((name): SearchTypeIssue[] => {
    const leaf = fieldNamed(owner, name);
    const leafReason: PresenceIssueReason | undefined = RESERVED_LEAF_NAMES.has(
      name,
    )
      ? 'presence-leaf-reserved-name'
      : leaf === undefined
        ? 'presence-leaf-unknown'
        : leaf.kind === 'text'
          ? 'presence-leaf-on-text'
          : leaf.kind === 'boolean'
            ? 'presence-leaf-on-boolean'
            : isInlineReference(leaf)
              ? 'presence-leaf-inline-ref'
              : lookup && leaf.path === undefined
                ? 'presence-leaf-without-path'
                : undefined;
    return leafReason === undefined
      ? []
      : [{ field: `${field.name}.${name}`, reason: leafReason }];
  });
}

/**
 * A faceted leaf facets its nested path as stored, so a facet policy on the
 * leaf’s target ({@link RootType.facetKeys}) would go unapplied: the buckets
 * would offer ids the policy excludes. Refused until a narrowed companion is
 * written inside each entry.
 */
function assertUnnarrowedFacetedLeaves(
  rootTypes: readonly RootType[],
  schema: SearchSchema,
): void {
  for (const searchType of rootTypes) {
    for (const facet of facetsOf(searchType, schema)) {
      if (facet.reference === undefined) {
        continue;
      }
      const narrowing = referencedTargetsOf(facet.field, schema).find(
        (target) => target.facetKeys !== undefined,
      );
      if (narrowing !== undefined) {
        throw new Error(
          `Inline reference “${searchType.name}.${facet.reference.name}” names faceted leaf “${facet.field.name}”, whose target “${narrowing.name}” declares “facetKeys”: a faceted leaf cannot be narrowed by a facet policy yet, so its buckets would offer ids the policy excludes.`,
        );
      }
    }
  }
}

/**
 * A {@link ReferenceStrategy.local local} lookup stores a nested object rather
 * than an id, so it is held to the same Roles an inline reference is: an engine
 * can neither tokenize an object for free text, order by it, nor point a
 * reference field at it.
 *
 * Without this a `joinable` one emits an engine reference over a field holding
 * objects, and fails only at query time.
 *
 * `filterable` and `facetable` it CAN serve, the same way an inline reference
 * does: through a flat `${name}_id` companion beside the stored object
 * ({@link physicalFields}). That is what lets a condition on the endpoint's
 * identity be welded to a condition on the edge's own value – an engine can
 * only weld conditions on an entry's own **leaf** fields, and the endpoint's id
 * is otherwise one level further in – and it holds the endpoints’ document
 * keys, which is what a facet counts.
 */
function assertServiceableLocalLookup(
  searchType: SearchType,
  field: SearchField,
): void {
  if (
    field.kind !== 'reference' ||
    field.ref?.strategy !== 'lookup' ||
    field.ref.local !== true
  ) {
    return;
  }
  const unserviceable = unserviceableInlineRoles(field);
  if (unserviceable.length > 0 || field.joinable === true) {
    const roles = [
      ...unserviceable,
      // `validateSearchType` refuses `joinable` on an INLINE reference, not on
      // a lookup, so a `local` one would otherwise pass: `joinGraph` builds the
      // edge, the collection builder takes the nesting branch and emits no
      // engine reference, and the join fails at query time against a field the
      // collection never declared.
      ...(field.joinable === true ? (['joinable'] as const) : []),
    ];
    throw new Error(
      `Local lookup “${searchType.name}.${field.name}” declares ${roles
        .map((role) => `“${role}”`)
        .join(
          ', ',
        )}, which it cannot serve: a “local” lookup stores the referent’s own document, not an id an engine can search, sort or join on.`,
    );
  }
}

/**
 * Every field nesting one Reference Type must agree about whether it declares
 * an {@link ReferenceStrategy.identity identity}.
 *
 * One reference type yields ONE emitted filter type, shared by every field that
 * nests it, and whether that filter offers an “ids it holds” arm is exactly
 * whether an identity was declared. Left to disagree, the arm would be decided
 * by whichever field a surface happened to build the type from: the
 * identity-bearing field silently loses the ability to filter by id, or the
 * identity-less one gains an arm that filters a nested object an engine cannot
 * read. Both are silent, and which one you get depends on declaration order.
 *
 * The rule is therefore about the *edge type*, not about each field reaching
 * it, and it fails at startup naming both fields.
 */
function assertConsistentIdentities(types: readonly SearchType[]): void {
  const declaredBy = new Map<string, { field: string; identity: boolean }>();
  for (const searchType of types) {
    for (const field of searchType.fields) {
      if (!isInlineReference(field) || isInternalField(field)) {
        continue;
      }
      const identity = field.ref.identity !== undefined;
      const where = `${searchType.name}.${field.name}`;
      const first = declaredBy.get(field.ref.typeName);
      if (first === undefined) {
        declaredBy.set(field.ref.typeName, { field: where, identity });
        continue;
      }
      if (first.identity !== identity) {
        const [with_, without] = first.identity
          ? [first.field, where]
          : [where, first.field];
        throw new Error(
          `References “${with_}” and “${without}” both nest “${field.ref.typeName}” but disagree about “identity”: they share one emitted filter type, so one of them would silently lose the ability to filter by id – or gain one that filters a nested object. Declare an identity on both, or on neither.`,
        );
      }
    }
  }
}

function assertNoInlineCycle(
  referenceType: ReferenceType,
  referenceTypes: ReadonlyMap<string, ReferenceType>,
  onPath: ReadonlySet<string>,
): void {
  if (onPath.has(referenceType.name)) {
    throw new Error(
      `Inline reference cycle through reference type “${referenceType.name}”; an inline reference graph must be acyclic, so its framing depth stays bounded.`,
    );
  }
  const extended = new Set([...onPath, referenceType.name]);
  for (const field of referenceType.fields) {
    if (!isInlineReference(field)) {
      continue;
    }
    // Resolvability is validated before any cycle check, so every inline
    // `typeName` here names a declared reference type.
    const referent = referenceTypes.get(field.ref.typeName) as ReferenceType;
    assertNoInlineCycle(referent, referenceTypes, extended);
  }
}

/**
 * Every field of a {@link ReferenceType} must be one the nesting can actually
 * serve. A nested field carries `output`, `filterable` and `searchable`; it may
 * also be a `lookup`, resolved by descending its entries rather than by a
 * round-trip of its own. `facetable` and `sortable` are refused, and for
 * measured reasons rather than for want of a compiler:
 *
 * - **`facetable`** – an engine’s facet counts over a nested field are
 *   *document-level*. A filter scoped to one entry does not scope the facet, so
 *   a bucket counts every entry of every matching document, including the
 *   entries that did not satisfy the filter. The count is therefore wrong in a
 *   way no work on our side recovers. Facet a qualified edge through its
 *   Root Type’s reference and its {@link ReferenceStrategy.identity identity},
 *   which counts documents.
 * - **`sortable`** – there is no such thing as sorting *into* an element of an
 *   array; a document holds many entries and a sort key is one value.
 *
 * A `labelSource` stays refused: it would need a label lookup no reconstruction
 * runs, and a nested reference that wants its referent’s fields declares a
 * `lookup` instead. A Role-less field stays an {@link isInternalField Internal
 * Field}, the reading device that is the other half of an inline reference’s
 * job.
 *
 * **`filterable` with `array` is refused**, for a reason about meaning rather
 * than about any engine: a weld asks whether ONE entry satisfies every
 * condition, so a leaf a weld can name states one value per entry. A leaf
 * holding a list stands for every combination at once and answers the weld with
 * none of them. Multiplicity belongs to the entry list instead – the projection
 * emits one entry per combination. An `output`-only nested
 * leaf is untouched: nothing welds it, so it may carry a list for display.
 *
 * Checked schema-wide, like the label sources and for the same reason: a single
 * declaration cannot see whether it is a Reference Type at all.
 *
 * See [ADR 24](../../docs/decisions/0024-carry-data-on-a-reference-edge.md) and
 * [ADR 26](../../docs/decisions/0026-fan-out-a-qualified-edge-into-one-entry-per-tuple.md).
 */
function assertServiceableNestedFields(
  referenceTypes: ReadonlyMap<string, ReferenceType>,
): void {
  for (const referenceType of referenceTypes.values()) {
    for (const field of referenceType.fields) {
      const unserviceable = unserviceableNestedRoles(field);
      if (unserviceable.length > 0) {
        throw new Error(
          `Nested field “${referenceType.name}.${field.name}” declares ${unserviceable
            .map((role) => `“${role}”`)
            .join(
              ', ',
            )}, which nesting cannot serve: an engine facets a nested field per document rather than per entry, sorts on one value rather than into an array, and has no collection to join to from inside an entry. Facet the edge through the inline reference’s “identity”, or the root document on this leaf through the reference’s “facetedLeaves”, instead.`,
        );
      }
      if (
        (field as { readonly labelSource?: string }).labelSource !== undefined
      ) {
        throw new Error(
          `Nested field “${referenceType.name}.${field.name}” declares a label source, which an inline reference cannot serve; declare a “lookup” on the nested reference instead of resolving a label for it.`,
        );
      }
      const literalKind = literalKindOf(field);
      if (literalKind !== undefined) {
        throw new Error(
          `Nested field “${referenceType.name}.${field.name}” reads a literal as a “${literalKind}”, which only a Root Type’s own field can: carry the field on the Root Type.`,
        );
      }
      if (field.filterable === true && field.kind === 'period') {
        throw new Error(
          `Nested field “${referenceType.name}.${field.name}” is a filterable “period”, which a weld cannot test: a period is matched by comparing two stored bounds, and a weld compares one value per condition. Declare it “output” only, or carry the period on the Root Type.`,
        );
      }
      if (field.filterable === true && field.array === true) {
        throw new Error(
          `Nested field “${referenceType.name}.${field.name}” declares both “filterable” and “array”: a weld asks whether ONE entry satisfies every condition, and an entry holding a list has no single value to test – it stands for each combination at once, so the weld degenerates into the cross-product it exists to exclude. Declare the field single-valued; the projection emits one entry per combination.`,
        );
      }
    }
  }
}

/** The Roles a **nested** field declares that nesting cannot serve, in
 *  declaration order, so a message names them all at once. */
function unserviceableNestedRoles(
  field: SearchField,
): readonly (typeof UNSERVICEABLE_NESTED_ROLES)[number][] {
  return UNSERVICEABLE_NESTED_ROLES.filter(
    (role) => (field as unknown as Record<string, unknown>)[role] === true,
  );
}

/**
 * The Roles a nested field cannot carry. An engine facets a nested field per
 * document rather than per entry, and cannot sort into an array element.
 *
 * `joinable` is refused for a different reason: a join is a clause about
 * another COLLECTION, and there is none to address from inside an entry.
 * `buildJoinGraph` walks Root Types, so a nested one builds no edge and the
 * collection emits no engine reference – while the surface still offers the
 * filter, whose criterion then degrades to a vacuous `in: []` and matches
 * EVERYTHING. Refusing the declaration is the only place that is one mistake.
 */
const UNSERVICEABLE_NESTED_ROLES = [
  'facetable',
  'sortable',
  'joinable',
] as const;

/** The Roles the **inline reference itself** declares that it cannot serve, in
 *  declaration order. Its value is a nested object, which an engine can neither
 *  tokenize for free text nor order by; `filterable` and `facetable` it serves
 *  through its {@link ReferenceStrategy.identity identity}. */
function unserviceableInlineRoles(
  field: ReferenceField,
): readonly (typeof UNSERVICEABLE_INLINE_ROLES)[number][] {
  return UNSERVICEABLE_INLINE_ROLES.filter((role) =>
    role === 'searchable'
      ? field.searchable !== undefined
      : field[role] === true,
  );
}

/** The Roles an inline reference cannot carry. `joinable` is absent because
 *  {@link validateSearchType} already refuses it on an inline reference, with a
 *  reason of its own; refusing it twice would only make which message appears
 *  depend on validation order. */
const UNSERVICEABLE_INLINE_ROLES = ['searchable', 'sortable'] as const;

/** The label field name a type falls back to when it declares no
 *  {@link SearchTypeBase.labelField}. */
export const DEFAULT_LABEL_FIELD = 'label';

/** The `name` the type serves its label under: its declared
 *  {@link SearchTypeBase.labelField}, else `label`. */
export function labelFieldNameOf(searchType: SearchType): string {
  return searchType.labelField ?? DEFAULT_LABEL_FIELD;
}

/**
 * The text field a label source serves labels from – the label convention in
 * one place: an `output` (something to reconstruct a label from), `searchable`
 * (something to type ahead against) text field named by
 * {@link labelFieldNameOf}. Returns `undefined` when the type declares no such
 * field; a schema built by {@link searchSchema} guarantees it for every type
 * named as a {@link ReferenceField.labelSource}.
 */
export function labelFieldOf(searchType: SearchType): TextField | undefined {
  const field = fieldNamed(searchType, labelFieldNameOf(searchType));
  return field !== undefined &&
    field.kind === 'text' &&
    field.output === true &&
    field.searchable !== undefined
    ? field
    : undefined;
}

/**
 * The Root Types a reference resolves labels from, by name and in order of
 * precedence: a `lookup`’s `target`, an `idOnly`’s
 * {@link ReferenceField.labelSource}, or none when it resolves none. One
 * reading for the two declarations, so a consumer never branches on the
 * strategy to find the collection – and one **shape** for the one-target and
 * the several-target declaration, so a consumer never branches on that either:
 * a single name is the list of one.
 */
export function labelSourceNamesOf(field: ReferenceField): readonly string[] {
  const declared =
    field.ref?.strategy === 'lookup' ? field.ref.target : field.labelSource;
  return declared === undefined
    ? []
    : typeof declared === 'string'
      ? [declared]
      : declared;
}

/**
 * The Root Types a reference resolves against ({@link labelSourceNamesOf}),
 * resolved in the given schema and in order of precedence. A name the schema
 * does not declare as a Root Type is skipped – `searchSchema` rejects such a
 * declaration, so this only happens for a field read against a foreign schema,
 * where it resolves what it can.
 */
export function referencedTargetsOf(
  field: SearchField,
  schema: SearchSchema | undefined,
): readonly RootType[] {
  if (schema === undefined || field.kind !== 'reference') {
    return [];
  }
  return labelSourceNamesOf(field)
    .map((name) => rootTypeNamed(schema, name))
    .filter((target): target is RootType => target !== undefined);
}

/**
 * Every name a reference resolves labels from – a `lookup`’s `target` or an
 * `idOnly`’s {@link ReferenceField.labelSource} – must be a declared type that
 * can actually serve labels ({@link labelFieldOf}). Checked schema-wide,
 * because a single declaration cannot see its siblings.
 *
 * Resolved through {@link rootTypeNamed}, which is exactly the set that has a
 * collection to serve labels from – a Reference Type is nested inside its
 * referrer and has none, so naming one here fails to resolve rather than
 * resolving to something unreadable.
 *
 * Reference Types are walked too, so a **nested** `lookup` has its `target`
 * resolved by the same pass a top-level one does. That is also what validates
 * the target behind an inline reference’s
 * {@link ReferenceStrategy.identity identity}, since the identity names a
 * nested reference that names one.
 */
function assertResolvableLabelSources(
  types: readonly SearchType[],
  schema: SearchSchema,
): void {
  for (const searchType of types) {
    for (const field of searchType.fields) {
      const labelSource = (field as { readonly labelSource?: string })
        .labelSource;
      if (labelSource !== undefined) {
        if (field.kind !== 'reference') {
          throw new Error(
            `Field “${searchType.name}.${field.name}” declares a label source but is a ${field.kind} field; only reference fields resolve labels from a source.`,
          );
        }
        // A lookup reads its labels from the `target` it already names, and an
        // inline reference carries the referent’s own fields – so a second name
        // for the same thing could only disagree with the first.
        if (field.ref !== undefined && field.ref.strategy !== 'idOnly') {
          throw new Error(
            `Reference “${searchType.name}.${field.name}” declares a label source on a ${field.ref.strategy} reference; only an idOnly reference does, for its facet buckets.`,
          );
        }
      }
      if (field.kind !== 'reference') {
        continue;
      }
      const sources: RootType[] = [];
      for (const sourceName of labelSourceNamesOf(field)) {
        const source = rootTypeNamed(schema, sourceName);
        if (source === undefined) {
          // A name that IS declared, just not as a Root Type, is the confusing
          // case: telling the author to declare a type they already declared
          // would send them looking in the wrong place. Only a Root Type has a
          // collection to resolve against, so name that instead.
          throw new Error(
            referenceTypeNamed(schema, sourceName) === undefined
              ? `Reference “${searchType.name}.${field.name}” names unknown label source “${sourceName}”; declare a SearchType with that name.`
              : `Reference “${searchType.name}.${field.name}” names label source “${sourceName}”, which is a Reference Type; a label source must be a Root Type, since a resolved label is read from that type’s own collection.`,
          );
        }
        if (labelFieldOf(source) === undefined) {
          throw new Error(
            `Reference “${searchType.name}.${field.name}” uses label source “${sourceName}”, which must declare an output, searchable text field “${labelFieldNameOf(source)}”.`,
          );
        }
        // A searchable reference read from the graph is searched by its
        // referents’ labels, which the extraction reads off each referent along
        // the label field’s path; a label without one has nothing to read there.
        if (
          field.searchable !== undefined &&
          field.path !== undefined &&
          labelFieldOf(source)?.path === undefined
        ) {
          throw new Error(
            `Reference “${searchType.name}.${field.name}” is searchable, so its label source “${sourceName}” must read its label field “${labelFieldNameOf(source)}” from a path.`,
          );
        }
        sources.push(source);
      }
      assertCompatibleTargets(searchType, field, sources);
    }
  }
}

/**
 * The targets of a reference naming **several** may not disagree about a
 * field they both declare: a stored referent of either kind lands in one
 * nested object, which an engine declares once, so `birthDate` cannot be a
 * `date` on one target and a `keyword` on the other, nor a list on one and a
 * single value on the other – nor an id on one and a nested document on the
 * other, nor indexed on one and stored only on the other. Everything that
 * decides a nested field’s physical shape has to agree: kind, arity, the
 * Roles it opts into, and for a reference the strategy and what it points at.
 * A field only one target declares is fine – the other simply never fills it
 * – and so is a `text` field whose locales differ, since display stores every
 * present language regardless.
 */
function assertCompatibleTargets(
  searchType: SearchType,
  field: ReferenceField,
  targets: readonly RootType[],
): void {
  const seen = new Map<string, { target: RootType; field: SearchField }>();
  for (const target of targets) {
    for (const declared of target.fields) {
      const earlier = seen.get(declared.name);
      if (earlier === undefined) {
        seen.set(declared.name, { target, field: declared });
        continue;
      }
      if (describeShape(earlier.field) !== describeShape(declared)) {
        throw new Error(
          `Reference “${searchType.name}.${field.name}” names targets “${earlier.target.name}” and “${target.name}”, which both declare “${declared.name}” but not alike (${describeShape(earlier.field)} vs ${describeShape(declared)}); a referent of either kind is stored in one shape, so a field the targets share must be declared the same on both.`,
        );
      }
    }
  }
}

/**
 * Everything that decides a field’s physical shape, spelled out for a message
 * comparing two declarations: kind and arity, the Roles it carries, and for a
 * reference its strategy, what it points at, and whether it stores a copy.
 */
function describeShape(field: SearchField): string {
  const roles: string[] = ['filterable', 'facetable', 'sortable'].filter(
    (role) => field[role as 'filterable' | 'facetable' | 'sortable'] === true,
  );
  if (field.searchable !== undefined) {
    roles.push('searchable');
  }
  const ref =
    field.kind === 'reference' && field.ref !== undefined
      ? [
          field.ref.strategy,
          ...labelSourceNamesOf(field),
          ...(field.ref.strategy === 'inline' ? [field.ref.typeName] : []),
          ...(field.ref.strategy === 'lookup' && field.ref.local === true
            ? ['local']
            : []),
        ]
      : [];
  return [
    field.array === true ? `${field.kind} list` : field.kind,
    ...(ref.length > 0 ? [`→ ${ref.join(' ')}`] : []),
    ...(roles.length > 0 ? [`(${roles.join(', ')})`] : []),
  ].join(' ');
}

/**
 * The Root Type a stored referent was projected through, among the targets
 * its lookup names: the one its discriminator names ({@link TARGET_FIELD}),
 * or the first declared where it carries none – a single-target lookup stores
 * none, and the first target is also what an unmatched referent was projected
 * through. The one reading of a stored discriminator, so the projection
 * (which prunes through it) and an engine adapter (which reconstructs through
 * it) cannot read it differently.
 */
export function storedTargetOf(
  entry: Readonly<Record<string, unknown>>,
  targets: readonly RootType[],
): RootType {
  const name = entry[TARGET_FIELD];
  return targets.find((target) => target.name === name) ?? targets[0];
}

/**
 * One structural problem {@link validateSearchType} found: a field declares a
 * capability or property its `kind` cannot honour, or the declaration is
 * internally inconsistent. Each reason names the field-level rule it violates;
 * the rules mirror the per-kind semantics table in the README.
 */
export interface SearchTypeIssue {
  readonly field: string;
  /** The other field a clash is with, for a reason that names a pair –
   *  `display-field-name`: the output text field whose display fields
   *  {@link field} would be read as. */
  readonly clashesWith?: string;
  readonly reason:
    | 'duplicate-field-name'
    | 'invalid-field-name'
    | 'deprecated-without-reason'
    | 'unknown-kind'
    | 'invalid-locale'
    | 'missing-ref'
    | 'missing-ref-type-name'
    | 'ref-not-allowed'
    | 'text-requires-locales'
    | 'locales-not-allowed'
    | 'facet-ranges-not-allowed'
    | 'unparseable-facet-range'
    | 'searchable-not-allowed'
    | 'transform-not-allowed'
    | 'derive-with-path'
    | 'iri-with-path'
    | 'invalid-iri'
    | 'from-not-allowed'
    | 'from-with-path'
    | 'from-with-derive'
    | 'from-with-inline-ref'
    | 'exclude-dataset-without-path'
    | 'matched-filters-not-array'
    | 'unknown-projection-value'
    | 'duplicate-projection-value'
    | 'text-not-filterable'
    | 'text-not-facetable'
    | 'period-not-facetable'
    | 'unknown-literal-kind'
    | 'literal-with-local'
    | 'literal-with-joinable'
    | 'joinable-not-allowed'
    | 'joinable-without-label-source'
    | 'joinable-with-inline-ref'
    | 'joinable-with-several-targets'
    | 'duplicate-target'
    | 'empty-target'
    | 'reserved-field-name'
    | 'display-field-name'
    | 'key-field-unknown'
    | 'key-field-not-reference'
    | 'key-field-without-path'
    | 'key-field-not-array'
    | 'key-field-inline'
    | 'key-pick-not-a-function'
    | 'key-not-allowed'
    | 'facet-keys-only-not-a-function'
    | 'facet-keys-not-allowed'
    | 'presence-on-reference-type'
    | 'presence-with-inline-ref'
    | 'presence-on-text'
    | 'presence-on-boolean'
    | 'presence-leaves-on-reference-type'
    | 'presence-leaves-on-id-only'
    | 'presence-leaves-with-several-targets'
    | 'presence-leaves-with-joinable'
    | 'presence-leaves-with-literal'
    | 'presence-leaves-without-filterable'
    | 'presence-leaves-duplicate'
    | 'presence-leaf-unknown'
    | 'presence-leaf-reserved-name'
    | 'presence-leaf-on-text'
    | 'presence-leaf-on-boolean'
    | 'presence-leaf-inline-ref'
    | 'presence-leaf-without-path';
}

/**
 * The reserved logical name of a document’s IRI – the one field every indexed
 * thing carries, and the only one no {@link SearchType} declares. It is the
 * hit’s identity ({@link SearchHit.id}), not a value in its
 * {@link ResultDocument}, so it is surfaced and filtered by name alone.
 *
 * `id` answers *what the thing is*; a domain field like `schema:identifier`
 * answers *what a source system calls it* (a catalogue or record number). Those
 * are different questions, so a declaration may still carry an `identifier`
 * field of its own – but never an `id` one, which
 * {@link validateSearchType} rejects as `reserved-field-name`.
 */
export const ID_FIELD = 'id';

/**
 * The reserved `where` keys that name a **combinator** rather than a field.
 * Sibling keys in a `where` object already AND, so `or` is what makes a
 * disjunction expressible at all, and `and` is what lets a query carry more
 * than one of them.
 *
 * They live in the same namespace a declaration draws from, so a field called
 * `and` or `or` would shadow the combinator in `where` and silently answer a
 * different question – exactly as a declared `id` would.
 * {@link validateSearchType} rejects all three as `reserved-field-name`.
 * Neither is plausible as an RDF property name; a deployment that needs one
 * anyway can declare it under a different logical name, since the logical name
 * is deliberately not derived from the predicate IRI.
 */
export const AND_KEY = 'and';
export const OR_KEY = 'or';

/**
 * The physical name under which a stored referent of a lookup naming
 * **several** targets records which of them it belongs to: the `name` of the
 * Root Type whose `class` its `rdf:type` matched first, or the first target
 * declared where none did. Written by the projection, read by an engine
 * adapter to reconstruct the referent through the right declaration: when the
 * collection of the target it names does not answer for it – an unidentified
 * referent, or an identified one whose document is not indexed there, even if
 * another target’s collection holds it – and, when that collection does, to
 * take its answer rather than the one declared first. A single-target
 * lookup stores none: there is nothing to tell apart.
 *
 * Reserved schema-wide ({@link validateSearchType} rejects a field of this
 * name), so it can never shadow a declared field of a stored entry.
 */
export const TARGET_FIELD = '_target';

/** The logical field names no {@link SearchType} may declare, each because a
 *  surface already gives that name a meaning of its own. */
const RESERVED_FIELD_NAMES: readonly string[] = [
  ID_FIELD,
  AND_KEY,
  OR_KEY,
  TARGET_FIELD,
];

/** Kinds that can feed full-text search (project a folded search field). */
const SEARCHABLE_KINDS: readonly FieldKind[] = ['text', 'keyword', 'reference'];

/** Kinds whose projection applies the {@link KeywordField.transform}. */
const TRANSFORMABLE_KINDS: readonly FieldKind[] = ['keyword', 'reference'];

/**
 * Kinds a {@link ProjectionValue} can populate: every projection value is an
 * IRI or a token, so only the two string-shaped kinds can hold one. `reference`
 * is what carries a {@link ReferenceField.labelSource}, and so the kind a
 * facet over the dataset wants.
 */
const FROM_KINDS: readonly FieldKind[] = ['keyword', 'reference'];

/** The {@link ProjectionValue}s a declaration may name. */
const PROJECTION_VALUES: readonly string[] = ['dataset', 'matchedFilters'];

/**
 * A safe logical field name: a GraphQL-style identifier. The name is
 * interpolated raw into physical field names AND, for a display text field,
 * into the RE2 collection pattern `${name}_[^_]+` ({@link displayFieldPattern}),
 * so it must contain no regex metacharacter – this charset (letters, digits,
 * `_`) guarantees that, and is exactly what a GraphQL field name allows anyway.
 */
const FIELD_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A safe declared locale: BCP-47-shaped (letters/digits, `-` between subtags),
 * never containing `_`. The `_` is the reserved separator between a text field’s
 * name and its language subtag, so a locale carrying one would collide with the
 * `${name}_search_${locale}` / display naming; incoming data tags are normalised
 * to this shape at projection time.
 */
const LOCALE_PATTERN = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

/**
 * Structurally validate one {@link SearchType} declaration – the
 * declaration-time counterpart of `validateQuery`. Rules:
 *
 * - field names are unique (a duplicate would silently shadow in every
 *   consumer, each picking a different winner) and a metacharacter-free
 *   identifier (the name is interpolated into physical field names and the
 *   display RE2 pattern), and is not the reserved {@link ID_FIELD}, nor the
 *   precision companion a `date` field stores beside itself
 *   ({@link PhysicalFields.precision}), nor matches an `output` text sibling’s
 *   {@link displayFieldPattern} – a field that does would be read back as one
 *   of the sibling’s languages;
 * - a `text` field’s declared locales are BCP-47-shaped (no `_`, which is the
 *   reserved name↔locale separator);
 * - a `reference` field that is `output` declares `ref` (the API surfaces
 *   need the reference type name), and – unless its strategy is `idOnly`, which
 *   emits no type of its own – that `ref` declares a `typeName`; `ref` on any
 *   other kind is meaningless;
 * - `joinable` only on a `reference` field, and only alongside a `labelSource`
 *   – the join addresses the referent’s collection, which is the one the label
 *   source names, so without it the flag states an edge to nowhere – and never
 *   on an `inline` reference, which is stored as a nested object rather than as
 *   an id a reference field can point at. The schema-wide half of the rule (at
 *   most one joinable field per (type, label source), no cycles) is
 *   {@link joinGraph}’s;
 * - a lookup’s {@link ReferenceStrategy.literal `literal`} names a known
 *   {@link LiteralKind}, and is neither `local` nor `joinable`; reading its
 *   literals as periods, it is not `facetable`, as a `period` is not;
 * - a `text` field declares at least one locale (`und` = untagged; projection and
 *   result reconstruction have no representation for unlocalized text – use
 *   `keyword` for untagged strings); `locales` on any other kind is
 *   meaningless;
 * - a kind without a `where` operator (`text` – it feeds the free-text query)
 *   is neither `filterable` nor `facetable`;
 * - `facetRanges` only on the `range`-operator kinds (`integer`/`number`/`date`),
 *   and a `date` bin’s bounds ISO 8601 the codec can read;
 * - `searchable` only on `text`/`keyword`/`reference` (projection emits no
 *   folded search field for the other kinds);
 * - `transform` only on `keyword`/`reference` (the only kinds whose
 *   projection applies it);
 * - `derive` and `path` are mutually exclusive (a field is projected or
 *   computed, never both);
 * - `from` names a known {@link ProjectionValue}, sits on a `keyword`/`reference`
 *   field, excludes `path` and `derive` (the three are the value sources, and a
 *   field has exactly one), is not an `inline` reference (a projection value is
 *   a bare IRI, with no referent to carry fields from), and no two fields
 *   declare the same projection value – which would leave a consumer reading
 *   the dataset off a declaration no rule picks between; one over
 *   `matchedFilters` is an `array`, since a document may pass several filters;
 * - a {@link RootType.key} names a declared, `path`-bearing, `array`,
 *   non-`inline` `reference` field of this type, and its `pick` is a function
 *   ({@link keyIssues}); a {@link ReferenceType} declares no key at all;
 * - a {@link RootType.facetKeys} policy’s `only` is a function
 *   ({@link facetKeysIssues}); a {@link ReferenceType} declares no policy at
 *   all.
 * - {@link SearchFieldBase.presence presence} sits on a Root Type’s own field
 *   that is neither an inline reference, `text`, `boolean` nor `facetable`,
 *   and {@link ReferenceStrategy.presenceLeaves presence leaves} on a Root
 *   Type’s `filterable` inline reference, each named once
 *   ({@link presenceIssues}).
 *
 * Pure and total: returns every issue rather than throwing;
 * {@link assertValidSearchType} is the throwing entry point.
 */
export function validateSearchType(
  searchType: SearchType,
): readonly SearchTypeIssue[] {
  const issues: SearchTypeIssue[] = [];
  const seen = new Set<string>();
  const seenProjectionValues = new Set<string>();
  // A `date` field stores its precision under `${name}_precision`, and a
  // `period` its bounds under `${name}_start` and `${name}_end`, so a declared
  // field of such a name would overwrite one, and be overwritten – as would
  // the `${name}_exists` presence companion. (Text declares no presence.)
  const companionFields = new Set(
    searchType.fields.flatMap((field) => [
      ...companionNames(field),
      ...(field.kind === 'text' || physicalFields(field).exists === undefined
        ? []
        : [physicalFields(field).exists as string]),
      ...(field.kind === 'text'
        ? []
        : physicalFields(field).leafExists.map(({ exists }) => exists)),
    ]),
  );
  // An `output` text field stores its display under every `${name}_${lang}`
  // ({@link displayFieldPattern}), so a sibling of such a name would be read
  // back as one of its languages.
  const displayTextFields = searchType.fields.filter(
    (field): field is TextField =>
      field.kind === 'text' && Boolean(field.output),
  );
  for (const declared of searchType.fields) {
    // Validation guards declarations built OUTSIDE TypeScript (a SHACL
    // generator, plain JS), so it inspects the uniform flat shape rather
    // than trusting the discriminated union.
    const field = declared as FlatField;
    const issue = (reason: SearchTypeIssue['reason'], clashesWith?: string) =>
      issues.push({
        field: field.name,
        reason,
        ...(clashesWith === undefined ? {} : { clashesWith }),
      });
    if (seen.has(field.name)) {
      issue('duplicate-field-name');
    }
    seen.add(field.name);
    // The name is interpolated into physical field names and the display RE2
    // pattern, so it must be a metacharacter-free identifier.
    if (!FIELD_NAME_PATTERN.test(field.name)) {
      issue('invalid-field-name');
    }
    // A deprecation is only worth declaring with somewhere to go, and a
    // non-string would reach the API surface as a reason that is no text.
    if (
      field.deprecated !== undefined &&
      (typeof field.deprecated !== 'string' || field.deprecated.trim() === '')
    ) {
      issue('deprecated-without-reason');
    }
    // `id` is the document’s IRI, surfaced and filtered for every type, and
    // `and`/`or` are the `where` combinators; a declared field of any of those
    // names would shadow it in the API output or in `where`, silently
    // answering a different question.
    if (
      RESERVED_FIELD_NAMES.includes(field.name) ||
      companionFields.has(field.name)
    ) {
      issue('reserved-field-name');
    }
    for (const textField of displayTextFields) {
      if (displayLangOf(textField, field.name) !== undefined) {
        issue('display-field-name', textField.name);
      }
    }
    // Every kind-dependent rule below would silently pass for a kind outside
    // the union, so a typo’d kind in a plain-JS declaration must fail here.
    if (!Object.hasOwn(OPERATOR_BY_KIND, field.kind)) {
      issue('unknown-kind');
      continue;
    }
    if (field.kind === 'reference') {
      if (field.output === true && field.ref === undefined) {
        issue('missing-ref');
      }
      // `typeName` names the emitted type, and only an `inline` reference
      // must declare one: a `lookup` derives its name from the `target` it
      // already names, and an `idOnly` surfaces as a bare IRI, emitting no
      // type at all. Without a name where one is needed, an API surface has
      // nothing to emit – the GraphQL one silently prints `undefined` as the
      // field's type, publishing a contract that is not a schema.
      if (
        field.output === true &&
        ((field.ref?.strategy === 'inline' &&
          field.ref.typeName === undefined) ||
          (field.ref?.strategy === 'lookup' &&
            labelSourceNamesOf(field as ReferenceField).length === 0))
      ) {
        issue('missing-ref-type-name');
      }
      // A join addresses the referent's collection – the one a lookup's
      // `target` or an idOnly's `labelSource` names. With neither, the flag
      // states an edge to nowhere.
      const targets = labelSourceNamesOf(field as ReferenceField);
      if (field.joinable === true && targets.length === 0) {
        issue('joinable-without-label-source');
      }
      // An engine reference names ONE collection, and ids that live in
      // several have no single collection to reference – so a reference whose
      // referent may be any of several types can never be an engine edge. Its
      // labels, facets and id filters all work from this document; a
      // condition on the referent’s own fields does not (#717).
      if (field.joinable === true && targets.length > 1) {
        issue('joinable-with-several-targets');
      }
      // Precedence between targets is declaration order, so a name declared
      // twice would have to mean two different ranks.
      if (new Set(targets).size !== targets.length) {
        issue('duplicate-target');
      }
      // A list of targets names at least one: an empty one would silently
      // read as no target at all – no re-keying, no labels, no facet policy.
      const declaredTargets =
        field.ref?.strategy === 'lookup'
          ? field.ref.target
          : (field as ReferenceField).labelSource;
      if (Array.isArray(declaredTargets) && declaredTargets.length === 0) {
        issue('empty-target');
      }
      // An inline reference is stored as a NESTED OBJECT, not as an id an
      // engine can point a reference field at, so the two cannot both hold:
      // the collection definition would emit the nesting and silently drop the
      // reference, leaving a schema whose joins validate, compile and then fail
      // at the engine. Carry the referent inline or join to it, not both.
      if (field.joinable === true && field.ref?.strategy === 'inline') {
        issue('joinable-with-inline-ref');
      }
      if (field.ref?.strategy === 'lookup' && field.ref.literal !== undefined) {
        // A declaration built outside TypeScript may name any string.
        if (!(LITERAL_KINDS as readonly string[]).includes(field.ref.literal)) {
          issue('unknown-literal-kind');
        }
        // A `local` lookup stores each referent as an object, and a literal
        // read as a period is a string beside it: one stored list cannot be
        // both.
        if (field.ref.local === true) {
          issue('literal-with-local');
        }
        // A join filters on the ids the field holds, and this field is
        // filtered by its literals’ bounds instead.
        if (field.joinable === true) {
          issue('literal-with-joinable');
        }
      }
    } else {
      if (field.ref !== undefined) {
        issue('ref-not-allowed');
      }
      if (field.joinable === true) {
        issue('joinable-not-allowed');
      }
    }
    if (field.kind === 'text') {
      if ((field.locales ?? []).length === 0) {
        issue('text-requires-locales');
      }
      // A locale carrying `_` would collide with the name/locale separator in
      // the physical and display field naming, so declared locales are
      // BCP-47-shaped (data tags are normalised to match at projection time).
      if (
        (field.locales ?? []).some((locale) => !LOCALE_PATTERN.test(locale))
      ) {
        issue('invalid-locale');
      }
    } else if (field.locales !== undefined) {
      issue('locales-not-allowed');
    }
    // Derived from the kind→operator table, so validation, the surfaces and
    // the compilers cannot disagree: a kind without a `where` operator (text)
    // is neither filterable nor facetable, and only `range` kinds bin.
    if (field.filterable === true && filterOperatorFor(field) === undefined) {
      issue('text-not-filterable');
    }
    if (field.facetable === true && filterOperatorFor(field) === undefined) {
      issue('text-not-facetable');
    }
    // A lookup reading its literals as periods is no more facetable than a
    // period field: its referents have no bounds, and a bucket per referent
    // would offer a selection no filter can make.
    const readsPeriods = storesPeriods(field);
    if (field.facetable === true && readsPeriods) {
      issue('period-not-facetable');
    }
    if (
      field.facetRanges !== undefined &&
      (filterOperatorFor(field) !== 'range' || readsPeriods)
    ) {
      issue('facet-ranges-not-allowed');
    }
    if (
      field.kind === 'date' &&
      field.facetRanges?.some((range) =>
        // A number here is a bound written in stored seconds, which a date
        // bin does not take – so it is as unreadable as a malformed string.
        [range.min, range.max].some(
          (bound: unknown) =>
            bound !== undefined &&
            (typeof bound !== 'string' ||
              isoToUnixSeconds(bound) === undefined),
        ),
      )
    ) {
      issue('unparseable-facet-range');
    }
    if (
      field.searchable !== undefined &&
      !SEARCHABLE_KINDS.includes(field.kind)
    ) {
      issue('searchable-not-allowed');
    }
    if (
      field.transform !== undefined &&
      !TRANSFORMABLE_KINDS.includes(field.kind)
    ) {
      issue('transform-not-allowed');
    }
    if (field.derive !== undefined && field.path !== undefined) {
      issue('derive-with-path');
    }
    if (field.iri !== undefined) {
      if (
        field.path !== undefined &&
        singlePropertyOf(field.path) !== undefined
      ) {
        issue('iri-with-path');
      } else if (typeof field.iri !== 'string' || !isAbsoluteIri(field.iri)) {
        issue('invalid-iri');
      }
    }
    if (
      field.kind === 'reference' &&
      field.excludeDataset === true &&
      field.path === undefined
    ) {
      issue('exclude-dataset-without-path');
    }
    if (field.from !== undefined) {
      // A field of the dataset is checked against the schema’s dataset type
      // (`searchSchema`), which one type cannot see.
      if (typeof field.from === 'string') {
        if (!PROJECTION_VALUES.includes(field.from)) {
          issue('unknown-projection-value');
        } else if (seenProjectionValues.has(field.from)) {
          // Two fields over one projection value leaves every consumer that
          // resolves the value back to a declaration – the writer’s provenance
          // field, above all – with no rule to pick between them.
          issue('duplicate-projection-value');
        }
        seenProjectionValues.add(field.from);
      }
      if (!FROM_KINDS.includes(field.kind)) {
        issue('from-not-allowed');
      }
      if (field.path !== undefined) {
        issue('from-with-path');
      }
      if (field.derive !== undefined) {
        issue('from-with-derive');
      }
      // An inline reference carries a referent’s projected fields, and the
      // collection definition declares it as a nested object. A projection
      // value has no referent – it is a bare IRI – so the two together would
      // declare an object field the projection fills with a string, and every
      // document import would fail.
      if (field.ref?.strategy === 'inline') {
        issue('from-with-inline-ref');
      }
      // A document may pass several stored filters, and a single-valued field
      // would keep the value of only the first.
      if (field.from === 'matchedFilters' && field.array !== true) {
        issue('matched-filters-not-array');
      }
    }
  }
  issues.push(
    ...keyIssues(searchType),
    ...facetKeysIssues(searchType),
    ...presenceIssues(searchType),
  );
  return issues;
}

/**
 * The issues a type’s {@link RootType.key} declaration carries, each filed
 * under the field name the declaration names – so a message reads like every
 * other one, naming the field the rule is about rather than a member.
 *
 * The key field must be an ordinary declared field the extraction already
 * reads and the projection already applies a `transform` to: a `reference`
 * (candidates are IRIs), with a `path` (a key read from the graph, not one
 * derived from a document that is keyed already), `array` (a node may offer
 * several candidates, and a single-valued field would drop all but the first
 * before `pick` ever saw them), and not `inline` (which carries the referent’s
 * fields rather than its IRI, so it offers no candidate at all).
 */
function keyIssues(searchType: SearchType): readonly SearchTypeIssue[] {
  const key = (searchType as RootType).key;
  if (key === undefined) {
    return [];
  }
  const issue = (reason: SearchTypeIssue['reason']) => ({
    field: key.field,
    reason,
  });
  // A Reference Type is nested inside its referrer, never keyed in a collection
  // of its own – so a key on one states a rule nothing could apply.
  if (searchType.class === undefined) {
    return [issue('key-not-allowed')];
  }
  const issues: SearchTypeIssue[] = [];
  if (key.pick !== undefined && typeof key.pick !== 'function') {
    issues.push(issue('key-pick-not-a-function'));
  }
  const field = fieldNamed(searchType, key.field);
  if (field === undefined) {
    issues.push(issue('key-field-unknown'));
    return issues;
  }
  if (field.kind !== 'reference') {
    issues.push(issue('key-field-not-reference'));
    return issues;
  }
  if (field.path === undefined) {
    issues.push(issue('key-field-without-path'));
  }
  if (field.array !== true) {
    issues.push(issue('key-field-not-array'));
  }
  if (field.ref?.strategy === 'inline') {
    issues.push(issue('key-field-inline'));
  }
  return issues;
}

/**
 * The issues a type’s {@link RootType.facetKeys} declaration carries, filed
 * under the member’s name: the policy names no field – it is a rule about the
 * type’s own keys, applied through other types’ fields – so there is no field
 * name to file it under.
 */
function facetKeysIssues(searchType: SearchType): readonly SearchTypeIssue[] {
  const facetKeys = (searchType as RootType).facetKeys;
  if (facetKeys === undefined) {
    return [];
  }
  const issue = (reason: SearchTypeIssue['reason']) => ({
    field: 'facetKeys',
    reason,
  });
  // Nothing references a Reference Type by id, so a policy on one narrows no
  // facet – it states a rule nothing could apply.
  if (searchType.class === undefined) {
    return [issue('facet-keys-not-allowed')];
  }
  return typeof facetKeys.only === 'function'
    ? []
    : [issue('facet-keys-only-not-a-function')];
}

/** The union flattened to every possible member – the uniform shape runtime
 *  validation and generic iteration read; never a declaration type. */
interface FlatField extends SearchFieldBase, Searchable, RangeFacetable {
  readonly kind: FieldKind;
  readonly locales?: readonly string[];
  readonly ref?: ReferenceField['ref'];
  readonly transform?: (value: string) => string;
  readonly from?: ProjectionSource;
  readonly excludeDataset?: true;
  readonly labelSource?: string;
  readonly joinable?: boolean;
}

/**
 * Throw when `searchType` is not a member of `schema` – the port membership
 * guard every engine adapter applies before searching, so a query can never
 * meet an index the deployment did not declare. Identity-based: the exact
 * declaration object must be in the schema, not a lookalike.
 */
export function assertTypeInSchema(
  schema: SearchSchema,
  searchType: RootType,
): void {
  if (schema.get(searchType.class) !== searchType) {
    throw new Error(
      `Search type “${searchType.name}” is not in this engine’s schema; it serves ${[
        ...schema.values(),
      ]
        .map((declared) => `“${declared.name}”`)
        .join(', ')}.`,
    );
  }
}

/** Throw on a structurally invalid {@link SearchType} ({@link validateSearchType}),
 *  naming every issue. Called by {@link searchSchema} for each declaration. */
export function assertValidSearchType(searchType: SearchType): void {
  const issues = validateSearchType(searchType);
  if (issues.length > 0) {
    const detail = issues
      .map(
        (issue) =>
          `“${issue.field}” (${issue.reason}${
            issue.clashesWith === undefined
              ? ''
              : `, clashes with “${issue.clashesWith}”`
          })`,
      )
      .join(', ');
    throw new Error(`Invalid search type “${searchType.name}”: ${detail}.`);
  }
}

/**
 * The physical engine fields one {@link SearchField} fans out into, grouped by
 * the role each plays. The single source of truth for the naming convention, so
 * the projection (writes them), the collection definition (declares them) and the
 * query compiler (reads them) cannot disagree.
 */
export interface PhysicalFields {
  /** Folded match fields: `${name}_search_${locale}` per locale (localized) or a
   *  single `${name}_search` (non-localized), when `searchable`. */
  readonly search: readonly string[];
  /** Per-locale folded sort keys `${name}_sort_${locale}` (localized text,
   *  `sortable`); a non-localized field sorts on its own `name` field. */
  readonly sort: readonly string[];
  /** The field a facet on this field reads, when `facetable`: the field a
   *  {@link filter} reads, or the `_facet` companion holding the subset its
   *  target’s {@link FacetKeys facet policy} admits. `undefined` for a field
   *  that is not facetable. */
  readonly facet: string | undefined;
  /**
   * The field a membership filter on this field reads: its own `name`, the
   * {@link identity} companion of a `local` lookup, or – for an inline
   * reference naming an {@link ReferenceStrategy.identity identity} – the
   * nested id leaf of that identity in each entry (`${name}.${leaf}`).
   *
   * A nested object is not a value an engine filters or facets, so this is the
   * field it filters and facets in its place. The logical field keeps one name
   * at the surface; only the physical fanout knows they differ.
   */
  readonly filter: string;
  /**
   * The **identity companion** of a {@link ReferenceStrategy.local local}
   * lookup that is `filterable` or `facetable`: `${name}_id`, a leaf beside the
   * nested endpoints holding their ids, because an endpoint’s own `id` is a
   * level further in than a condition on one entry reaches. `undefined` for
   * every other field.
   */
  readonly identity: string | undefined;
  /**
   * The **precision companion** of a `date` field: `${name}_precision`,
   * holding the {@link DatePrecision} its source gave beside the Unix seconds
   * the field itself stores. Stored, never indexed: sorting and filtering read
   * the seconds alone, and only output reads this, to serve the value in the
   * canonical form of its precision ({@link unixSecondsToIso}). Not part of the
   * field model, so it never reaches a client’s schema. `undefined` for every
   * other kind.
   */
  readonly precision: string | undefined;
  /**
   * The **bound companions** of a `period` field: `${name}_start` and
   * `${name}_end`, the first and last second its values cover, in Unix
   * seconds. The field itself stores the values verbatim for output, so what
   * a filter compares and a sort orders on lives here. Declared for every
   * period, `filterable` and `sortable` or not: a deployment may sort on a
   * field it does not expose as sortable, and two int64 values per document
   * cost less than a sort the engine refuses. `undefined` for every other
   * field.
   *
   * `values` is where the periods themselves are stored: under the field’s
   * own name for a `period`, and in a `${name}_literal` companion for a
   * lookup reading its literals as periods ({@link ReferenceStrategy.literal}),
   * whose own name holds the referents’ ids, as every lookup’s does.
   */
  readonly period:
    | { readonly values: string; readonly start: string; readonly end: string }
    | undefined;
  /**
   * The **presence companion** of a field declaring
   * {@link SearchFieldBase.presence}: `${name}_exists`, a boolean stating
   * whether the document holds a value, written on every document – `false`
   * included, so the facet’s “without” bucket and an `exists: false` filter
   * have something to read. Indexed and faceted; never served. `undefined` for
   * every other field.
   */
  readonly exists: string | undefined;
  /**
   * The **presence leaf companions** of a reference – inline or `lookup` –
   * declaring {@link ReferenceStrategy.presenceLeaves presence leaves}: per
   * leaf, `${name}_${leaf}_exists`, a top-level boolean of the root document
   * stating whether any entry or referent holds a value for the leaf, written
   * on every document – `false` with none. Indexed and faceted; never served.
   * Empty for every other field.
   */
  readonly leafExists: readonly {
    readonly leaf: string;
    readonly exists: string;
  }[];
  /**
   * The **label-match companion** of a reference whose facet is searched by
   * its referents’ labels ({@link facetMatchesLabels}): `${name}_match`, or
   * `${name}_id_match` for a local lookup – one {@link labelMatchValue} per
   * referent the facet counts, pairing the labels the referring graph states
   * for it with its id. Indexed and faceted, so an engine can search a facet’s
   * values by label and still tell which referent each value is; never served.
   * `undefined` for every other field.
   */
  readonly match: string | undefined;
}

/** The physical name of a {@link ReferenceStrategy.local local} lookup’s
 *  {@link PhysicalFields.identity identity companion}. */
export function identityFieldName(name: string): string {
  return `${name}_id`;
}

/**
 * Whether a reference’s facet is searched by its referents’ labels, which the
 * referring document then stores in a {@link PhysicalFields.match label-match
 * companion}. Each way a facetable reference gets its values has a place to
 * get their labels:
 *
 * - **read off the graph** ({@link readsReferentLabels}): the label the
 *   referring graph states for each referent;
 * - **the dataset being indexed** (`from: 'dataset'`): the label of the
 *   dataset’s own document;
 * - **a field of the dataset** (`from: { dataset: … }`): the labels that field
 *   stores on the dataset’s own document, where it does;
 * - **an inline reference’s `local` identity**: the labels its entries’
 *   endpoints carry, read off the graph like any other referent’s.
 *
 * A `derive`d reference computes its values, so nothing states labels for
 * them, and a reference naming no label source has none to match. The one
 * reading the projection (which writes the companion), a collection definition
 * (which declares it) and {@link isQueryableFacet} share.
 */
export function facetMatchesLabels(
  field: SearchField,
  schema: SearchSchema | undefined,
): field is ReferenceField {
  if (
    field.kind !== 'reference' ||
    field.facetable !== true ||
    field.derive !== undefined
  ) {
    return false;
  }
  if (readsReferentLabels(field, schema)) {
    return true;
  }
  // The dataset type’s own documents are projected before any dataset
  // document exists to take labels from.
  const datasetType = schema === undefined ? undefined : datasetTypeOf(schema);
  if (field.from === 'dataset') {
    return (
      datasetType !== undefined &&
      !datasetType.fields.includes(field) &&
      referencedTargetsOf(field, schema).length > 0
    );
  }
  const copied = copiedDatasetFieldOf(field, schema);
  if (copied !== undefined) {
    return (
      referencedTargetsOf(field, schema).length > 0 &&
      facetMatchesLabels(copied, schema)
    );
  }
  // A `local` identity’s endpoints carry their target’s fields, label
  // included; a bare id carries none.
  const identity = identityFieldOf(field, schema);
  return (
    identity !== undefined &&
    localLookupTargetsOf(identity, schema).length > 0 &&
    labelsReadable(identity, schema)
  );
}

/**
 * Whether the extraction reads each referent’s label beside its id, for a
 * facet searched by label ({@link facetMatchesLabels}): a facetable reference
 * read off the graph (a `path`) that stores ids at the top level – a `lookup`,
 * `local` or not, or an `idOnly` naming a `labelSource`, never an inline
 * reference – and whose every label source reads its label from a path.
 */
export function readsReferentLabels(
  field: SearchField,
  schema: SearchSchema | undefined,
): boolean {
  return (
    field.kind === 'reference' &&
    field.facetable === true &&
    field.derive === undefined &&
    !isInlineReference(field) &&
    labelsReadable(field, schema)
  );
}

/** Whether a reference read off a path names label sources that each read
 *  their label from a path, so a referent’s label can be read beside it. */
function labelsReadable(
  field: SearchField,
  schema: SearchSchema | undefined,
): boolean {
  if (field.kind !== 'reference' || field.path === undefined) {
    return false;
  }
  const targets = referencedTargetsOf(field, schema);
  return (
    targets.length > 0 &&
    targets.every((target) => labelFieldOf(target)?.path !== undefined)
  );
}

/**
 * The Root Types whose labels a reference’s **facet buckets** read, by name and
 * in order of precedence – its own label sources, or, for an inline reference,
 * those its {@link ReferenceStrategy.identity identity} points at.
 * Empty for a field that labels no bucket.
 *
 * The same one-level-in reading {@link inheritedFacetPolicies} makes, and for
 * the same reason: the facet counts that field’s ids, so the types that
 * name those ids are the types that can label them. Kept together with it so a
 * facet cannot inherit a policy from one type and its labels from another –
 * or, as happened first, inherit the policy and no labels at all.
 */
export function labelTargetNamesOf(
  field: SearchField,
  schema: SearchSchema | undefined,
): readonly string[] {
  if (field.kind !== 'reference') {
    return [];
  }
  return labelSourceNamesOf(identityFieldOf(field, schema) ?? field);
}

/**
 * The Root Types a {@link ReferenceStrategy.local local} lookup projects its
 * referents through, in order of precedence – or none for every other field.
 * Such a reference stores nested documents shaped by the **target’s own
 * declaration** – so it needs no reference type of its own, and reconstructs
 * through the same path a resolved referent does. With several targets, each
 * referent is projected through the one its `rdf:type` matches
 * ({@link TARGET_FIELD}).
 */
export function localLookupTargetsOf(
  field: SearchField,
  schema: SearchSchema | undefined,
): readonly RootType[] {
  if (
    field.kind !== 'reference' ||
    field.ref?.strategy !== 'lookup' ||
    field.ref.local !== true
  ) {
    return [];
  }
  return referencedTargetsOf(field, schema);
}

/**
 * Whether a field stores entries that hold **no ids**: an inline reference
 * naming no {@link ReferenceStrategy.identity identity}. Membership on it would
 * test the nested object itself, so it is filtered by a condition welded to
 * one entry alone. The one reading a validator and an adapter’s compiler share.
 */
export function holdsNoIds(
  field: SearchField,
  schema: SearchSchema | undefined,
): boolean {
  return (
    schema !== undefined &&
    nestedReferenceType(schema, field) !== undefined &&
    identityFieldOf(field, schema) === undefined
  );
}

/**
 * The nested reference an inline reference’s
 * {@link ReferenceStrategy.identity identity} names, or
 * `undefined` where the field declares none (or the schema cannot resolve its
 * reference type). The one reading of *which nested field identifies the edge*,
 * so the projection (which harvests it), {@link inheritedFacetPolicies} (which
 * reads its target’s facet policy) and an adapter’s filter compiler cannot
 * resolve it differently.
 */
export function identityFieldOf(
  field: SearchField,
  schema: SearchSchema | undefined,
): ReferenceField | undefined {
  if (schema === undefined || !isInlineReference(field)) {
    return undefined;
  }
  const identity = field.ref.identity;
  if (identity === undefined) {
    return undefined;
  }
  const referenceType = referenceTypeNamed(schema, field.ref.typeName);
  if (referenceType === undefined) {
    return undefined;
  }
  // `assertIdentity` guarantees the named field is declared and is a
  // reference, so this is a read rather than a search.
  return fieldNamed(referenceType, identity) as ReferenceField | undefined;
}

/**
 * The display fields of a localized `text` field are pattern-based, not
 * enumerated per declared locale: projection stores `${name}_${lang}` for
 * **every** language present in the data (not only those in `locales`), so a
 * label in an undeclared language or an untagged one still renders rather than
 * collapsing to a bare IRI. `locales` governs only the indexed search/sort
 * fanout ({@link PhysicalFields}); display costs nothing per language (stored
 * `index: false`), so it preserves them all. A deployment that wants fewer
 * display languages restricts them upstream (e.g. in its CONSTRUCT).
 *
 * A language subtag never contains `_`, but the `search_`/`sort_` infixes do,
 * so `${name}_${lang}` with `lang` matching `[^_]+` is unambiguously a display
 * field: `label_nl`, `label_fr`, `label_zh-hant`, `label_und` are display;
 * `label_search_nl` and `label_sort_nl` are not. This trio – the name a value
 * is written under ({@link displayFieldName}), the collection pattern that
 * accepts them all ({@link displayFieldPattern}), and the reader that recovers a
 * key’s language ({@link displayLangOf}) – is the single home of that
 * convention, so projection, collection-definition and result reconstruction
 * cannot disagree.
 */
export function displayFieldName(field: TextField, lang: string): string {
  return `${field.name}_${lang}`;
}

/**
 * The RE2 pattern a collection declares to store every present language’s
 * display value un-indexed, or `undefined` when the field is not `output` (no
 * display at all). Matches `${name}_${lang}` for any underscore-free `lang`, so
 * it never collides with the field’s `${name}_search_${locale}` /
 * `${name}_sort_${locale}` companions.
 */
export function displayFieldPattern(field: TextField): string | undefined {
  return field.output ? `${field.name}_[^_]+` : undefined;
}

/**
 * The language a stored document key carries for `field`’s display, or
 * `undefined` when the key is not one of `field`’s display fields – the inverse
 * of {@link displayFieldName}. A key qualifies when it is `${name}_` followed by
 * an underscore-free remainder, so the `${name}_search_…`/`${name}_sort_…`
 * companions (and unrelated fields) are rejected.
 */
export function displayLangOf(
  field: TextField,
  key: string,
): string | undefined {
  const prefix = `${field.name}_`;
  if (!key.startsWith(prefix)) {
    return undefined;
  }
  const lang = key.slice(prefix.length);
  return lang.length > 0 && !lang.includes('_') ? lang : undefined;
}

/**
 * Full-text searchable fields, highest `query_by` weight first – the order the
 * engine adapter weights `query_by` in. A field is searchable iff it carries a
 * `searchable` weight.
 */
export function searchableFields(
  searchType: SearchType,
): readonly (SearchField & {
  readonly searchable: { readonly weight: number };
})[] {
  return searchType.fields
    .filter(
      (field): field is SearchField & { searchable: { weight: number } } =>
        field.searchable !== undefined,
    )
    .sort((left, right) => right.searchable.weight - left.searchable.weight);
}

/** Fields returned as facet buckets, in declaration order. */
export function facetableFields(
  searchType: SearchType,
): readonly SearchField[] {
  return searchType.fields.filter((field) => field.facetable === true);
}

/**
 * One facet a Root Type serves: a facetable field of its own, a leaf of an
 * inline reference the type is faceted on
 * ({@link ReferenceStrategy.facetedLeaves}), or the presence of a value in a
 * field declaring {@link SearchFieldBase.presence}.
 */
export interface FacetDeclaration {
  /** The logical name a query asks for and a result files buckets under: the
   *  field’s own name, `‹reference›.‹leaf›`, `‹field›.exists`, or
   *  `‹reference›.‹leaf›.exists`. */
  readonly name: string;
  /** The field whose values the buckets are – the facetable field, or the
   *  faceted leaf. Its kind types the buckets, and its label source labels
   *  them – except on a {@link presence} facet, whose buckets are booleans
   *  whatever the field’s kind. */
  readonly field: SearchField;
  /** The inline reference a faceted leaf is reached through; absent for a
   *  field of the type’s own. */
  readonly reference?: SearchField;
  /** The physical field the engine facets ({@link physicalFields}): the field
   *  itself or one of its companions, or the nested path of a leaf. */
  readonly engineField: string;
  /** Set on the facet counting whether {@link field} holds a value – for a
   *  leaf reached through {@link reference}, whether any entry holds one: its
   *  two buckets are `true` and `false`, selected by an `exists` criterion
   *  (welded to one entry, for a leaf), and carry no label or bin. Absent on
   *  every other facet. */
  readonly presence?: true;
}

/**
 * Every facet a Root Type serves, in declaration order: each facetable field,
 * then each reference’s faceted leaves after it, and each field’s presence
 * facet in its place. The one place a logical facet
 * name is mapped to what an engine facets, so a surface, a validator and an
 * adapter enumerate the same facets.
 */
export function facetsOf(
  searchType: SearchType,
  schema?: SearchSchema,
): readonly FacetDeclaration[] {
  if (schema === undefined) {
    return declaredFacets(searchType, schema);
  }
  // Read per facet a query names, on every search: derived once per type.
  let bySchema = facetsBySchema.get(schema);
  if (bySchema === undefined) {
    bySchema = new WeakMap();
    facetsBySchema.set(schema, bySchema);
  }
  const cached = bySchema.get(searchType);
  if (cached !== undefined) {
    return cached;
  }
  const facets = declaredFacets(searchType, schema);
  bySchema.set(searchType, facets);
  return facets;
}

/** The {@link ReferenceStrategy.facetedLeaves faceted leaves} an inline
 *  reference declares, or none – for any other field too. */
function facetedLeavesOf(field: SearchField): readonly string[] {
  return (
    (field as { readonly ref?: { readonly facetedLeaves?: readonly string[] } })
      .ref?.facetedLeaves ?? []
  );
}

const facetsBySchema = new WeakMap<
  SearchSchema,
  WeakMap<SearchType, readonly FacetDeclaration[]>
>();

function declaredFacets(
  searchType: SearchType,
  schema: SearchSchema | undefined,
): readonly FacetDeclaration[] {
  return searchType.fields.flatMap((field): FacetDeclaration[] => {
    const own: FacetDeclaration[] =
      field.facetable === true
        ? [
            {
              name: field.name,
              field,
              engineField: physicalFields(field, schema).facet as string,
            },
          ]
        : [];
    const { exists, leafExists } = physicalFields(field, schema);
    // A presence facet of the field’s own, beside its value facet if any.
    const presence: FacetDeclaration[] =
      exists === undefined
        ? []
        : [
            {
              name: presenceFacetName(field.name),
              field,
              engineField: exists,
              presence: true,
            },
          ];
    // The type a leaf is read through: the nested reference type, or a
    // lookup’s one target (`searchSchema` refuses presence leaves on a lookup
    // naming several).
    const leafOwner: SearchType | undefined =
      schema === undefined
        ? undefined
        : (nestedReferenceType(schema, field) ??
          referencedTargetsOf(field, schema)[0]);
    if (leafOwner === undefined) {
      return [...own, ...presence];
    }
    // `searchSchema` has resolved every faceted and presence leaf against it;
    // only an inline reference declares faceted leaves.
    return [
      ...own,
      ...presence,
      ...facetedLeavesOf(field).map((leafName): FacetDeclaration => {
        const path = nestedFieldName(field.name, leafName);
        return {
          name: path,
          field: fieldNamed(leafOwner, leafName) as SearchField,
          reference: field,
          engineField: path,
        };
      }),
      ...leafExists.map(({ leaf, exists: companion }): FacetDeclaration => ({
        name: presenceFacetName(nestedFieldName(field.name, leaf)),
        field: fieldNamed(leafOwner, leaf) as SearchField,
        reference: field,
        engineField: companion,
        presence: true,
      })),
    ];
  });
}

/** The facet a Root Type serves under `name`, or `undefined`. */
export function facetNamed(
  searchType: SearchType,
  name: string,
  schema?: SearchSchema,
): FacetDeclaration | undefined {
  return facetsOf(searchType, schema).find((facet) => facet.name === name);
}

/**
 * Whether a facet takes a query (`SearchQuery.facetQueries`) – text to
 * search its values with. A facet whose values are text a person can type
 * against does: a `keyword` facet, matched on its values’ own text, and a
 * reference facet whose values have a label source ({@link labelTargetNamesOf}).
 * Where the documents store their referents’ labels ({@link facetMatchesLabels})
 * it is matched on those; elsewhere – a facet whose values the run derives, an
 * inline reference’s identity, a faceted leaf – by the free-text search of the
 * types its values belong to. A reference without a label source holds bare
 * IRIs, which nobody types; a boolean, range or presence facet has no values to
 * search.
 */
export function isQueryableFacet(
  facet: FacetDeclaration,
  schema: SearchSchema | undefined,
): boolean {
  if (facet.presence === true) {
    return false;
  }
  return (
    facet.field.kind === 'keyword' ||
    labelTargetNamesOf(facet.field, schema).length > 0
  );
}

/**
 * The {@link PhysicalFields.match label-match companion} a facet’s query
 * searches, or `undefined` where its documents store none: a facet of the
 * type’s own reference searched by label ({@link facetMatchesLabels}). Any
 * other queryable reference facet is searched through the types it names.
 */
export function facetMatchField(
  facet: FacetDeclaration,
  schema: SearchSchema | undefined,
): string | undefined {
  return facet.reference === undefined && facet.presence !== true
    ? physicalFields(facet.field, schema).match
    : undefined;
}

/** The logical name of the facet counting whether a field declaring
 *  {@link SearchFieldBase.presence} holds a value: `‹field›.exists`. */
export function presenceFacetName(name: string): string {
  return `${name}.exists`;
}

/** Fields usable in `where`, in declaration order. */
export function filterableFields(
  searchType: SearchType,
): readonly SearchField[] {
  return searchType.fields.filter((field) => field.filterable === true);
}

/** Fields publicly selectable in `orderBy`, in declaration order. */
export function sortableFields(searchType: SearchType): readonly SearchField[] {
  return searchType.fields.filter((field) => field.sortable === true);
}

/** Fields that appear in the API output type, in declaration order. */
export function outputFields(searchType: SearchType): readonly SearchField[] {
  return searchType.fields.filter((field) => field.output === true);
}

/**
 * Whether a field declares **no** role – none of `output`, `searchable`,
 * `filterable`, `facetable`, `sortable`, `joinable`. Such a field is an
 * **internal field**: the projection populates it (so a later
 * {@link SearchFieldBase.derive} can read it), then prunes it before the
 * document reaches a writer, and the engine collection definition omits it
 * entirely – not stored, not indexed, no RAM. Absence of a role declares that
 * intent; there is no separate marker flag.
 *
 * {@link ReferenceField.joinable} counts as a role for exactly the reason the
 * others do: it is a promise about what the *engine* can do with the field, and
 * an engine can only join through a value it actually stores. Leaving it out
 * would let a joinable-but-otherwise-role-less reference declare an edge the
 * schema resolves, the query validates and the compiler emits – against a
 * collection that never stored the column, so every such query fails at the
 * engine.
 *
 * The single predicate the projection and the collection definition share, so
 * they cannot disagree on what is internal. See the Search context’s load-bearing
 * line: *a field without a Role is an Internal Field.*
 */
export function isInternalField(field: SearchField): boolean {
  return (
    field.output !== true &&
    field.searchable === undefined &&
    field.filterable !== true &&
    field.facetable !== true &&
    field.sortable !== true &&
    (field.kind !== 'reference' || field.joinable !== true)
  );
}

/** Fields of kind `reference` (IRI-valued, label-resolved), in declaration order. */
export function referenceFields(
  searchType: SearchType,
): readonly ReferenceField[] {
  return searchType.fields.filter((field) => field.kind === 'reference');
}

/**
 * The field a type declares over the dataset being indexed
 * ({@link ProjectionValue `from: 'dataset'`}), if it declares one.
 * {@link validateSearchType} rejects a second field over the same projection
 * value, so for any type that reached a {@link SearchSchema} this is the only
 * such field rather than the first of several.
 *
 * The single lookup every consumer of the declaration shares – the projection
 * that populates it, and the engine writer that keeps its provenance
 * bookkeeping on it rather than on a private field of its own.
 */
export function datasetField(
  searchType: SearchType,
): (KeywordField | ReferenceField) | undefined {
  return searchType.fields.find(
    (field): field is KeywordField | ReferenceField =>
      (field.kind === 'keyword' || field.kind === 'reference') &&
      field.from === 'dataset',
  );
}

/** Look up a field by its logical name. */
export function fieldNamed(
  searchType: SearchType,
  name: string,
): SearchField | undefined {
  return searchType.fields.find((field) => field.name === name);
}

/**
 * The **document key** of one node of `searchType`: what the projection writes
 * as the document’s `id`, and what a reference into this type stores.
 *
 * The whole rule, in one place, so the projection and any transform that needs
 * to know a node’s key read the same answer:
 *
 * 1. a type declaring no {@link RootType.key} keys on `nodeIri` – the node’s own
 *    IRI, as every type does today;
 * 2. otherwise the key field’s `rawValues` become **candidates**: its
 *    {@link ReferenceField.transform} (where IRI normalisation lives, so two
 *    spellings of one IRI become one candidate), then the
 *    {@link isAbsoluteIri} filter, then dedupe and sort – so the default is
 *    deterministic whatever order the CONSTRUCT returned them in;
 * 3. no candidate keys on `nodeIri`, without consulting {@link KeyField.pick};
 * 4. otherwise {@link KeyField.pick} chooses (defaulting to the first
 *    candidate), and `undefined` keeps `nodeIri`.
 *
 * So a key is always either the node’s own IRI or an IRI the graph offered for
 * that node – never one invented in between. A `pick` returning anything else
 * throws, naming the node and the candidates: it is a bug in a pure function
 * that keys both the document and every reference to it, and letting it through
 * would key those two differently.
 *
 * @param nodeIri the node’s own IRI – the key it falls back to
 * @param rawValues the key field’s values **as a reference field reads them** –
 *   a node’s `@id` or a bare-string value, before the field’s `transform`. A
 *   caller that reads them itself (a transform working on quads) must apply the
 *   same rule and skip a literal-valued object, or it will compute a key for a
 *   value the projection never saw and key the two differently.
 */
export function documentKeyOf(
  searchType: RootType,
  nodeIri: string,
  rawValues: readonly string[],
): string {
  const key = searchType.key;
  if (key === undefined) {
    return nodeIri;
  }
  // Guaranteed a declared reference field by `searchSchema`, which is what
  // validates a `key` at all.
  const { transform } = fieldNamed(searchType, key.field) as ReferenceField;
  const candidates = [
    ...new Set(
      (transform === undefined ? rawValues : rawValues.map(transform)).filter(
        isAbsoluteIri,
      ),
    ),
  ].sort();
  if (candidates.length === 0) {
    return nodeIri;
  }
  const picked = (key.pick ?? firstCandidate)(candidates);
  if (picked === undefined) {
    return nodeIri;
  }
  if (!candidates.includes(picked)) {
    throw new Error(
      `The “pick” of “${searchType.name}.key” returned “${picked}” for <${nodeIri}>, which is not among its candidates (${candidates
        .map((candidate) => `<${candidate}>`)
        .join(
          ', ',
        )}); a key must be one of them, or “undefined” to keep the node’s own IRI.`,
    );
  }
  return picked;
}

/** The {@link KeyField.pick} a type that declares none falls back to. */
function firstCandidate(candidates: readonly string[]): string {
  return candidates[0];
}

/**
 * The **IR Alias** predicate for a field: `urn:lde:‹SearchType.name›/‹field.name›`.
 * The extraction CONSTRUCT emits a field’s value under this minted predicate, and
 * the {@link projectDocument projection} reads it back under the same key – the
 * two sides agree by calling this one function rather than by a hand-written
 * convention that can drift (exactly the argument {@link physicalFields}’ JSDoc
 * makes for the physical fanout).
 *
 * A property path cannot be a CONSTRUCT template verb, so flattening a multi-hop
 * value onto its subject must mint a predicate for it; that predicate is a
 * mechanical function of the field name, never authored by hand and never a
 * public vocabulary. Field names are unique per type and restricted to
 * `[A-Za-z_][A-Za-z0-9_]*` ({@link validateSearchType}), so the alias needs no
 * escaping; it is qualified by the **type** name because one subject can be a
 * root of two types (`frame-by-type`), which must not collide on a shared field
 * name.
 */
export function irAlias(searchType: SearchType, field: SearchField): string {
  return `urn:lde:${searchType.name}/${field.name}`;
}

/**
 * Whether a facet on this field is a **range facet**: the field is numeric
 * (`integer`/`number`/`date`), so its facet reports the extent of its values
 * besides its buckets. One predicate for the surface’s facet type and the
 * facet reconstruction, so they cannot disagree.
 */
export function isRangeFacet(field: SearchField): field is NumericField {
  return (
    field.kind === 'integer' || field.kind === 'number' || field.kind === 'date'
  );
}

/**
 * Whether a facet on this field is a **binned range facet**: it buckets into
 * the fixed bins it declares as non-empty {@link RangeFacetable.facetRanges}
 * rather than one bucket per distinct value. One predicate for the surface’s
 * facet type, the adapter’s facet clause and the bucket reconstruction, so
 * they cannot disagree.
 */
export function isBinnedRangeFacet(
  field: SearchField,
): field is
  | (NumberField & { readonly facetRanges: readonly FacetRange[] })
  | (DateField & { readonly facetRanges: readonly DateFacetRange[] }) {
  return field.facetRanges !== undefined && field.facetRanges.length > 0;
}

/**
 * A binned field’s bins in stored terms, for an adapter to compile and echo:
 * half-open `[min, max)` Unix seconds. A number’s pass as declared. A date’s
 * `min` is its period’s first second and its `max` the first second after its
 * period ({@link lastSecondOf}), since a date bin includes the whole period its
 * `max` names. The one place a date bin is parsed, so the facet clause and the
 * bounds a bucket echoes cannot disagree. Empty for a field that declares no
 * bins; a bound the codec cannot read is left open, which
 * {@link validateSearchType} rules out before a query is ever compiled.
 */
export function storedFacetRanges(field: SearchField): readonly FacetRange[] {
  if (!isBinnedRangeFacet(field)) {
    return [];
  }
  if (field.kind !== 'date') {
    return field.facetRanges;
  }
  return field.facetRanges.map(({ key, min, max }) => ({
    key,
    ...storedBound('min', min),
    ...storedBound('max', max),
  }));
}

function storedBound(
  name: 'min' | 'max',
  bound: string | undefined,
): Partial<Record<'min' | 'max', number>> {
  const stored = bound === undefined ? undefined : isoToUnixSeconds(bound);
  if (stored === undefined) {
    return {};
  }
  return { [name]: name === 'min' ? stored.seconds : lastSecondOf(stored) + 1 };
}

/**
 * The property IRI a field’s values are statements of: its declared
 * {@link SearchFieldBase.iri}, else the one property its `path` names. A field
 * populated outside the projection, declaring neither, has none.
 */
export function propertyIriOf(field: SearchField): string | undefined {
  return (
    field.iri ??
    (field.path === undefined ? undefined : singlePropertyOf(field.path))
  );
}

/** The IRI a `path` consists of, when it is one property – `<iri>`, or the
 *  bare IRI – rather than a property path (`<a>/<b>`, `^<a>`, `<a>|<b>`). */
function singlePropertyOf(path: string): string | undefined {
  const trimmed = path.trim();
  const bracketed = /^<([^<>\s]*)>$/.exec(trimmed);
  const iri = bracketed === null ? trimmed : bracketed[1];
  return isAbsoluteIri(iri) && !/[<>|^\s]/.test(iri) ? iri : undefined;
}

/**
 * Whether a value is an **absolute IRI**: a scheme, then anything with no
 * whitespace. The single definition the projection (which
 * drops a reference value failing it) and an API surface (which types such a
 * value as an IRI, and rejects one that is not) both read, so the two cannot
 * disagree about what a reference holds – the argument {@link physicalFields}
 * makes for the physical fanout.
 *
 * Deliberately a **scheme check, not an `http(s)` one**. `urn:`, `doi:`, `ark:`,
 * `tag:`, `mailto:` and a deployment’s own minted scheme (`urn:lde:…`) are
 * ordinary Linked Data, and rejecting them would make this package refuse
 * conformant data. What the check does exclude is what a reference must never
 * hold: a blank node label (`_:b0` – a scheme must start with a letter), a bare
 * token (`boerenbont`), and a relative reference. Full RFC 3987 parsing would
 * buy nothing over that while starting to reject real data with a character
 * someone forgot to percent-encode.
 */
export function isAbsoluteIri(value: string): boolean {
  return ABSOLUTE_IRI.test(value);
}

/** Scheme (RFC 3986 `ALPHA *( ALPHA / DIGIT / "+" / "-" / "." )`), then any
 *  run of non-whitespace. Non-ASCII is deliberately allowed: an IRI is not
 *  restricted to ASCII. */
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:\S*$/;

/**
 * How finely a `date` value’s source stated it: a year (`xsd:gYear`), a month
 * (`xsd:gYearMonth`), a day (`xsd:date`) or a point in time (`xsd:dateTime`).
 * Stored beside the Unix seconds ({@link PhysicalFields.precision}), because
 * the seconds alone cannot tell a year from the first second of it.
 */
export type DatePrecision = 'year' | 'month' | 'day' | 'dateTime';

/** A `date` value as it is stored: Unix seconds, and the precision its source
 *  gave ({@link isoToUnixSeconds}). */
export interface StoredDate {
  readonly seconds: number;
  readonly precision: DatePrecision;
}

/** Whether a stored value is a {@link DatePrecision} – what an adapter checks
 *  before trusting the precision companion it reads back. */
export function isDatePrecision(value: unknown): value is DatePrecision {
  return (
    value === 'year' ||
    value === 'month' ||
    value === 'day' ||
    value === 'dateTime'
  );
}

/**
 * The engine storage codec for `date` fields: stored as Unix seconds (a
 * sortable, range-filterable int64) plus the precision the source gave, ISO
 * 8601 at the API edges. One pair for the projection (writes), the query
 * compiler and `validateQuery` (filter bounds) and the surface (output), so
 * they cannot disagree. Returns `undefined` for an unparseable value.
 *
 * - A **year, month or day** names a calendar period, so its timezone is
 *   ignored and it is stored at that period’s first second in UTC.
 * - A **date-time** is normalised to UTC; one without a timezone is read as
 *   UTC, so what the index holds never depends on the host that built it.
 *   Fractional seconds are truncated.
 * - A year beyond what `Date` can represent (±271,821 years around 1970) is
 *   **deep time**, and deep time has no months or days: there the value is
 *   read as an `xsd:gYear` – a bare year, such as a Carboniferous fossil’s
 *   `-318000000` – and stored as that many average Gregorian years from 1970.
 *   Anything finer at that depth is unparseable.
 *
 * A year may carry a sign and any number of digits, so the expanded form
 * `Date` itself emits (`+025000`, `-001100`) reads the same as `25000` and
 * `-1100`.
 */
export function isoToUnixSeconds(iso: string): StoredDate | undefined {
  // Trim first: XSD collapses whitespace around a date literal before parsing,
  // so a padded lexical form is legal and reaches here verbatim.
  const trimmed = iso.trim();
  const calendar = CALENDAR_DATE.exec(trimmed);
  if (calendar !== null) {
    const [, year, month, day] = calendar;
    const precision =
      day !== undefined ? 'day' : month !== undefined ? 'month' : 'year';
    const millis = utcMillis(
      Number(year),
      Number(month ?? 1),
      Number(day ?? 1),
    );
    if (millis === 'invalid') {
      return undefined;
    }
    if (millis === 'out of range') {
      // Only a year takes the deep-time route: deep time has no months or days.
      return precision === 'year' ? deepTimeDate(Number(year)) : undefined;
    }
    return { seconds: millis / 1000, precision };
  }
  const dateTime = DATE_TIME.exec(trimmed);
  if (dateTime === null) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second, offset] = dateTime;
  const millis = utcMillis(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    Number(second ?? 0),
  );
  if (typeof millis !== 'number') {
    return undefined;
  }
  const seconds = millis / 1000 - offsetSeconds(offset);
  // The offset can carry a date-time at `Date`’s edge out of its range, where
  // the surface could no longer give it back as one.
  return Number.isNaN(new Date(seconds * 1000).getTime())
    ? undefined
    : { seconds, precision: 'dateTime' };
}

/**
 * The inverse of {@link isoToUnixSeconds}: stored Unix seconds → the canonical
 * ISO 8601 form of `precision`, so a client parses one shape per precision
 * whatever lexical variant the source used:
 *
 * | Precision  | Canonical form                         |
 * | ---------- | -------------------------------------- |
 * | `year`     | `1999`, `-0044`, `-250000`             |
 * | `month`    | `1999-05`                              |
 * | `day`      | `1999-05-03`                           |
 * | `dateTime` | `1999-05-03T12:30:00Z` (always UTC)    |
 *
 * A year has at least four digits and no `+`. Seconds beyond what `Date` can
 * represent are deep time, served as an `xsd:gYear` whatever `precision` says.
 */
export function unixSecondsToIso(
  seconds: number,
  precision: DatePrecision,
): string {
  if (!Number.isFinite(seconds)) {
    throw new RangeError(`Not a number of Unix seconds: ${seconds}`);
  }
  const date = new Date(Math.trunc(seconds) * 1000);
  if (Number.isNaN(date.getTime())) {
    return String(Math.round(seconds / GREGORIAN_YEAR_SECONDS) + 1970);
  }
  const year = formatYear(date.getUTCFullYear());
  const month = twoDigits(date.getUTCMonth() + 1);
  const day = twoDigits(date.getUTCDate());
  switch (precision) {
    case 'year':
      return year;
    case 'month':
      return `${year}-${month}`;
    case 'day':
      return `${year}-${month}-${day}`;
    case 'dateTime':
      return `${year}-${month}-${day}T${twoDigits(
        date.getUTCHours(),
      )}:${twoDigits(date.getUTCMinutes())}:${twoDigits(
        date.getUTCSeconds(),
      )}Z`;
  }
}

/**
 * The last stored second of the period a date names: the end of its year,
 * month or day, or the date-time itself. What an upper bound reaches up to and
 * including, so `max: '1999'` means through 1999, as a person reading it would
 * say – where the period’s first second would admit every record dated just
 * `2000` to a range that stops at `2000`, since those are stored there too.
 */
export function lastSecondOf(stored: StoredDate): number {
  const { seconds, precision } = stored;
  if (precision === 'dateTime') {
    return seconds;
  }
  if (precision === 'day') {
    return seconds + 86_400 - 1;
  }
  const next = new Date(seconds * 1000);
  if (precision === 'year') {
    next.setUTCFullYear(next.getUTCFullYear() + 1);
  } else {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  // Past `Date`’s range (a deep-time year, or the last month or year it holds)
  // a period spans the average Gregorian year deep time is stored in, or a
  // twelfth of it.
  const span =
    precision === 'year' ? GREGORIAN_YEAR_SECONDS : GREGORIAN_YEAR_SECONDS / 12;
  return Number.isNaN(next.getTime())
    ? seconds + span - 1
    : next.getTime() / 1000 - 1;
}

/** A range bound as stored: a `date` or `period` bound (a lookup’s too, where
 *  it reads its literals as periods), ISO 8601 at the edge,
 *  becomes Unix seconds ({@link isoToUnixSeconds}) – a `min` the first second
 *  of what it names, a `max` the last ({@link lastSecondOf}), so the range
 *  takes in the whole of each. Any other bound is stored as given; one the
 *  codec cannot read is `undefined`. */
export function storedRangeBound(
  field: SearchField,
  bound: number | string | undefined,
  side: 'min' | 'max',
): number | string | undefined {
  if (
    (field.kind !== 'date' && !storesPeriods(field)) ||
    typeof bound !== 'string'
  ) {
    return bound;
  }
  const stored = isoToUnixSeconds(bound);
  if (stored === undefined) {
    return undefined;
  }
  return side === 'min' ? stored.seconds : lastSecondOf(stored);
}

/** `seconds` if a `date` field can store it – the int64 the engine keeps
 *  Unix seconds in – or `undefined`, the same answer {@link isoToUnixSeconds}
 *  gives a string it cannot parse. */
export function storableUnixSeconds(seconds: number): number | undefined {
  return Math.abs(seconds) < 2 ** 63 ? seconds : undefined;
}

/** A timezone: `Z` or a `±hh:mm` offset no further from UTC than XSD allows
 *  (±14:00), so an impossible one such as `+99:99` leaves the value
 *  unparseable rather than shifting it by days. */
const TIMEZONE = '(Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))?';

/** A year, month or day (`xsd:gYear`, `xsd:gYearMonth`, `xsd:date`), with an
 *  optional timezone the codec ignores. The year is signed and of any length,
 *  so deep time and the expanded `±YYYYYY` form `Date` emits both read as the
 *  year they spell. Deep time is real data, not a corner case: SCHEMA-AP-NDE
 *  blesses years beyond four digits for `schema:dateCreated`. */
const CALENDAR_DATE = new RegExp(
  `^([+-]?\\d+)(?:-(\\d{2})(?:-(\\d{2}))?)?${TIMEZONE}$`,
);

/** An `xsd:dateTime`, its seconds optional and fraction ignored. */
const DATE_TIME = new RegExp(
  `^([+-]?\\d+)-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.\\d+)?)?${TIMEZONE}$`,
);

/**
 * Milliseconds since the epoch of a UTC calendar moment, read without `Date`’s
 * string parser – which reads an untimezoned date-time in the host’s local
 * time and a short or long year as something else entirely. `'invalid'` for a
 * moment the calendar does not have (month 13, 30 February, 25:00), and
 * `'out of range'` for a valid one beyond what `Date` can represent.
 * `24:00:00` is the end of the day, which XSD allows: the next day’s midnight.
 */
function utcMillis(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number | 'invalid' | 'out of range' {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 24 ||
    minute > 59 ||
    second > 59 ||
    (hour === 24 && (minute !== 0 || second !== 0))
  ) {
    return 'invalid';
  }
  const date = new Date(0);
  // `setUTCFullYear` rather than `Date.UTC`, which maps years 0–99 to 1900–1999.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  const millis = date.getTime();
  return Number.isNaN(millis) ? 'out of range' : millis;
}

/** Days in a month of the proleptic Gregorian calendar, for any year. */
function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Seconds east of UTC a timezone states; `0` for `Z` or none, which is what
 *  makes an untimezoned date-time read as UTC. */
function offsetSeconds(timezone: string | undefined): number {
  if (timezone === undefined || timezone === 'Z') {
    return 0;
  }
  const sign = timezone.startsWith('-') ? -1 : 1;
  const [hours, minutes] = timezone.slice(1).split(':').map(Number);
  return sign * (hours * 3600 + minutes * 60);
}

/** A year in its canonical form: at least four digits, signed only when
 *  negative (`1999`, `0800`, `-0044`, `-250000`). */
function formatYear(year: number): string {
  const digits = String(Math.abs(year)).padStart(4, '0');
  return year < 0 ? `-${digits}` : digits;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** The average Gregorian year: 146 097 days per 400 years. */
const GREGORIAN_YEAR_SECONDS = (146_097 * 86_400) / 400;

/** The stored form of a deep-time `xsd:gYear` – a year `Date` could not hold –
 *  or `undefined` beyond the int64 of seconds. An average year is at most two
 *  days off the calendar’s 1 January, far less than the year between
 *  neighbours, so deep time still sorts before (or after) the dates `Date`
 *  holds; and it lands beyond `Date`’s range, so {@link unixSecondsToIso}
 *  gives the year back. */
function deepTimeDate(year: number): StoredDate | undefined {
  const seconds = storableUnixSeconds((year - 1970) * GREGORIAN_YEAR_SECONDS);
  return seconds === undefined ? undefined : { seconds, precision: 'year' };
}

/**
 * Derive the **indexed** physical engine field names a declaration produces:
 * the per-locale `search`/`sort` fanout, and the field a `facet` reads. A
 * localized `text` field’s display fields are pattern-based and not enumerated
 * here – see {@link displayFieldName} and its siblings.
 *
 * The filter and facet are the members that depend on more than the
 * declaration. A field storing a nested object filters and facets an id leaf
 * rather than itself – a local lookup its `${name}_id` companion, an inline
 * reference its identity’s leaf inside each entry – and a facetable reference
 * whose target declares a {@link FacetKeys facet policy} facets a top-level
 * `_facet` companion instead: `${name}_facet`, or `${name}_id_facet` for a
 * local lookup. Only the `schema` can resolve any of these
 * ({@link inheritedFacetPolicies}). Without one the field filters and facets
 * its own name – the same reading the projection makes without a schema,
 * where it cannot re-key a reference either.
 */
export function physicalFields(
  field: SearchField,
  schema?: SearchSchema,
): PhysicalFields {
  if (field.kind === 'text') {
    const locales = field.locales;
    return {
      search: field.searchable
        ? locales.map((locale) => `${field.name}_search_${locale}`)
        : [],
      sort: field.sortable
        ? locales.map((locale) => `${field.name}_sort_${locale}`)
        : [],
      // Text is never facetable (`validateSearchType`).
      facet: undefined,
      filter: field.name,
      identity: undefined,
      precision: undefined,
      period: undefined,
      // Nor does it declare presence (`searchSchema`).
      exists: undefined,
      leafExists: [],
      match: undefined,
    };
  }
  // A field storing a nested OBJECT cannot be filtered or faceted as itself, so
  // what an engine filters and facets for it is an id leaf. A `local` lookup’s
  // own id is a level further in than a condition on one entry reaches, so it
  // gets a companion leaf beside the endpoints; an inline reference naming an
  // `identity` reads that identity’s leaf inside each entry, which Typesense
  // flattens into one list per document – the count a facet wants.
  const identity =
    localLookupTargetsOf(field, schema).length > 0 &&
    (field.filterable === true || field.facetable === true)
      ? identityFieldName(field.name)
      : undefined;
  const identityField = identityFieldOf(field, schema);
  const filter =
    identityField === undefined
      ? (identity ?? field.name)
      : nestedFieldName(
          field.name,
          physicalFields(identityField, schema).filter,
        );
  return {
    search: field.searchable !== undefined ? [`${field.name}_search`] : [],
    sort: [],
    // The narrowed companion is a top-level field even where the filter reads
    // a nested leaf: it holds the admitted ids of the whole document.
    facet:
      field.facetable !== true
        ? undefined
        : inheritedFacetPolicies(field, schema).size === 0
          ? filter
          : `${identity ?? field.name}_facet`,
    filter,
    identity,
    precision: field.kind === 'date' ? `${field.name}_precision` : undefined,
    period: storesPeriods(field)
      ? {
          values:
            field.kind === 'period' ? field.name : `${field.name}_literal`,
          start: `${field.name}_start`,
          end: `${field.name}_end`,
        }
      : undefined,
    exists: field.presence === true ? `${field.name}_exists` : undefined,
    leafExists: (field.kind === 'reference'
      ? (field.ref?.presenceLeaves ?? [])
      : []
    ).map((leaf) => ({ leaf, exists: `${field.name}_${leaf}_exists` })),
    match: facetMatchesLabels(field, schema)
      ? `${identity ?? field.name}_match`
      : undefined,
  };
}

/** The value companions a field stores beside its own name: a `date`’s
 *  precision, a `period`’s two bounds, and the periods a lookup reads its
 *  literals as. Not the presence companion, which outlives the value: an
 *  internal field’s value and these are pruned, its presence is not. */
export function companionNames(field: SearchField): string[] {
  // Text stores none, and a declaration without `locales` – which validation
  // reports – has no per-locale fanout to compute.
  if (field.kind === 'text') {
    return [];
  }
  const { precision, period } = physicalFields(field);
  return [
    precision,
    period?.values === field.name ? undefined : period?.values,
    period?.start,
    period?.end,
  ].filter((name): name is string => name !== undefined);
}

/**
 * The {@link FacetKeys facet policies} a field inherits, keyed by the `name` of
 * the Root Type declaring each: the `facetKeys` of every type the field names
 * ({@link labelSourceNamesOf}) that declares one, when the field is a facetable
 * reference and the schema resolves those types. Empty where nothing is
 * inherited. With several targets, an id is admitted to a bucket by the policy
 * of the target it belongs to, and unconditionally where that target declares
 * none. The boundary is *naming the
 * target* – the same line along which a reference is re-keyed and a join is
 * drawn – so a reference that names no type inherits nothing, whatever type
 * its values happen to point at; and a `derive`d reference, which produces its
 * own values rather than reading a referent, is re-keyed by nothing and so
 * narrowed by nothing either. The one reading the projection (which writes the
 * companion) and {@link physicalFields} (which names it) share.
 *
 * An **inline** reference names its target one level in, through the nested
 * reference its {@link ReferenceStrategy.identity identity} names
 * ({@link identityFieldOf}). The boundary is the same one: the facet counts
 * that field’s ids, so the policy that narrows a facet over those ids is the
 * policy of the type that field names. Reading it through the nested field
 * rather than declaring it twice is what keeps *which of a type’s ids deserve
 * a bucket* a fact about the type.
 */
export function inheritedFacetPolicies(
  field: SearchField,
  schema: SearchSchema | undefined,
): ReadonlyMap<string, FacetKeys> {
  const policies = new Map<string, FacetKeys>();
  if (
    schema === undefined ||
    field.kind !== 'reference' ||
    field.facetable !== true ||
    field.derive !== undefined
  ) {
    return policies;
  }
  const identity = identityFieldOf(field, schema);
  for (const target of referencedTargetsOf(identity ?? field, schema)) {
    if (target.facetKeys !== undefined) {
      policies.set(target.name, target.facetKeys);
    }
  }
  return policies;
}
