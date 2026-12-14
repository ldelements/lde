import {
  GraphQLBoolean,
  GraphQLEnumType,
  GraphQLError,
  GraphQLFloat,
  GraphQLInputObjectType,
  GraphQLInt,
  GraphQLInterfaceType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  printSchema,
  responsePathAsArray,
  type GraphQLEnumValueConfigMap,
  type GraphQLFieldConfig,
  type GraphQLArgumentConfig,
  type GraphQLFieldExtensions,
  type GraphQLInputFieldConfig,
  type GraphQLInputType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
} from 'graphql';
import {
  NESTED_DOCUMENT_TYPE,
  facetQueryText,
  type Criterion,
  type FacetBucket,
  type Filter,
  type LocalizedValue,
  type NestedDocument,
  type RootType,
  type SearchEngine,
  type ReferenceField,
  type ReferenceType,
  type NumericField,
  type SearchField,
  type SearchQuery,
  type SearchSchema,
  type SearchType,
} from '@lde/search';
import {
  AND_KEY,
  assertValidQuery,
  facetsOf,
  filterableFields,
  fieldNamed,
  labelSourceNamesOf,
  facetMatchField,
  labelTargetNamesOf,
  literalKindOf,
  localLookupTargetsOf,
  referenceFields,
  filterOn,
  filterOperatorFor,
  ID_FIELD,
  isAbsoluteIri,
  OR_KEY,
  isQueryableFacet,
  isRangeFacet,
  isBinnedRangeFacet,
  isoToUnixSeconds,
  joinGraph,
  nestedReferenceType,
  outputFields,
  pageForOffset,
  isInlineReference,
  physicalFields,
  referencedTargetsOf,
  sortableFields,
  unixSecondsToIso,
  type FacetDeclaration,
  type JoinGraph,
  type StoredDate,
} from '@lde/search/adapter';
import {
  defaultLanguageOrder,
  toLanguageStrings,
  type LanguageOrder,
  type LanguageString,
} from './language.js';
import {
  createFacetLoader,
  type FacetLoader,
  type FacetScope,
} from './facet-batch.js';
import { projectionFor } from './projection.js';
import {
  costExtensions,
  facetQueryCostExtensions,
  operationCost,
} from './query-cost.js';

/** Populated per request by the transport; no framework type appears here. */
export interface SearchContext {
  /** The deployment’s engine, bound to the whole {@link SearchSchema} at
   *  construction; the resolvers pass each root field’s search type per call
   *  and the engine routes it to its collection. */
  readonly engine: SearchEngine;
  /** Parsed, ordered `Accept-Language`; drives locale selection and output order. */
  readonly acceptLanguage: readonly string[];
  /**
   * Collects the displayed (`[0]`) language of every tagged `LanguageString`
   * list the response serves, keyed by the list’s response path (e.g.
   * `datasets.items.0.title`), so the transport can report them in
   * `Content-Language` – leaving out a list that GraphQL nulled after it
   * resolved, when a sibling field failed. Optional – omit when the transport
   * doesn’t report served languages.
   */
  readonly servedLanguages?: Map<string, string>;
  /**
   * Called once per affected facet field when its computation fails – for a
   * failed facet query only that query's fields, for a failed batch dispatch
   * every selected field. The affected facets degrade to empty: no buckets,
   * and a `null` extent (a supplementary facet must not fail the whole query); supply this to log
   * the cause. Optional – omit to swallow silently.
   */
  readonly onFacetError?: (field: string, error: unknown) => void;
}

/** Per-root-type fine-tuning. The type’s name comes from the {@link SearchType}
 *  itself (`name`); options exist only for what has a sensible default. */
export interface SearchTypeOptions {
  /** Root query field; defaults to the lowercased plural of the type’s `name`
   *  (e.g. `Dataset` → `datasets`). */
  readonly queryField?: string;
  /** Consumer policy applied to every query of this type (default status, sort,
   *  tie-breaks). */
  readonly queryDefaults?: (
    query: SearchQuery,
    context: SearchContext,
  ) => SearchQuery;
}

export interface BuildGraphQLSchemaOptions {
  /** Optional fine-tuning per root type, keyed by the {@link SearchType}
   *  `name` (the logical API name, e.g. `Dataset`) – the key a consumer knows
   *  the type by. A type without an entry gets the defaults. */
  readonly types?: Readonly<Record<string, SearchTypeOptions>>;
  /** Output-language ordering; defaults to Accept-Language-first, `und` last. */
  readonly languageOrder?: LanguageOrder;
  /** Upper bound for the `perPage` argument (default 100). A request outside
   *  `1 ≤ perPage ≤ maxPerPage` or with `page < 1` is rejected with a clear
   *  error instead of reaching the engine. */
  readonly maxPerPage?: number;
  /** Upper bound for a value facet’s `limit` argument (default 100). A
   *  request outside `1 ≤ limit ≤ maxFacetLimit` is rejected with a clear
   *  error instead of reaching the engine. A facet without `limit` gets the
   *  engine’s own bucket cap, which this does not bound. */
  readonly maxFacetLimit?: number;
}

type Source = Record<string, unknown>;

/** What a value facet’s field takes ({@link valueArgumentsFor}). */
interface ValueFacetArguments {
  readonly limit?: number | null;
  readonly query?: string | null;
}

const nonNullListOf = (type: GraphQLOutputType): GraphQLOutputType =>
  new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(type)));

const scalarOutput = (
  scalar: GraphQLOutputType,
  field: SearchField,
): GraphQLOutputType =>
  field.required === true ? new GraphQLNonNull(scalar) : scalar;

/**
 * The IRI scalar: an absolute IRI, serialized as a string.
 *
 * Its job is to make a filter’s **element type** tell a consumer what the filter
 * keys on, so “which of this type’s fields accept an IRI” is answerable by
 * introspection instead of by a hardcoded, per-deployment list of predicates
 * that drifts whenever a field is added. Wire-compatible with `String` – but
 * deliberately NOT the same type, since the whole point is that the two are
 * distinguishable. Consequence for consumers: a variable must be declared
 * `[IRI!]`, not `[String!]`, because GraphQL checks variable usage nominally.
 *
 * **It validates in both directions.** Rejecting a bare token on the way in is
 * what turns `where: { material: { in: ["boerenbont"] } }` from a silent empty
 * result into an error saying why – the same job `argsToQuery` already does for
 * an out-of-range `perPage`. Outbound matters for the same reason: a type
 * enforced in one direction only is not one a consumer can rely on, and the
 * coarse discovery strategy reads `IRI` as the promise that a value is a
 * selection key.
 *
 * **Where a bad value is dropped rather than raised.** Raising is right where
 * the value IS the document’s identity (`id`, a reference’s `id`): such a
 * document cannot be selected, so serving it would hand back something
 * unusable. It is wrong for a facet bucket – `value: IRI!` sits inside a chain
 * of non-nulls up to the root field, so raising there nulls the WHOLE response
 * and discards `items`, which is precisely what facet-batch.ts’s degradation
 * contract forbids a supplementary sidebar count from doing. The facet
 * resolvers therefore filter unselectable buckets out instead.
 *
 * What counts as an IRI is {@link isAbsoluteIri} – shared with the projection,
 * which applies it on every route a reference value can take (graph path,
 * `derive`, `from`, `transform`), so the surface cannot promise something the
 * index contradicts and the outbound error is reachable only from an index
 * written before that rule existed.
 */
const iriScalar = new GraphQLScalarType<string, string>({
  name: 'IRI',
  description:
    'An absolute IRI (RFC 3987), serialized as a string. Any scheme – `https:`, `urn:`, `doi:`, `ark:` – not only HTTP. A field or filter typed `IRI` keys on identity, never on a literal.',
  specifiedByURL: 'https://www.rfc-editor.org/rfc/rfc3987',
  serialize: (value: unknown) =>
    assertIriOut(
      (GraphQLString.serialize as (value: unknown) => string)(value),
    ),
  parseValue: (value: unknown) => assertIri(GraphQLString.parseValue(value)),
  parseLiteral: (node, variables) =>
    assertIri(GraphQLString.parseLiteral(node, variables)),
});

/**
 * The date scalar: an ISO 8601 date at the precision its source gave,
 * serialized as a string – `1999`, `1999-05`, `1999-05-03`,
 * `1999-05-03T12:30:00Z`, or a bare year in deep time (`-318000000`).
 *
 * Not `String`, so the schema itself warns a client that a value may be one no
 * JS `Date` (or Temporal) can hold: both stop at ±271,821 years around 1970,
 * and `new Date('-318000000')` is `Invalid Date`. Deliberately not named
 * `Date` or `DateTime`, since a client mapping those to a `Date` would get that
 * failure back. ISO 8601 leaves expanded years and reduced precision to an
 * agreement between the parties; the URL it is specified by states ours.
 *
 * Inbound, a value the storage codec ({@link isoToUnixSeconds}) cannot read is
 * rejected at coercion, as {@link iriScalar} rejects a bare token: a bound with
 * nothing to compare against is the caller’s to fix. Outbound it passes the
 * codec’s canonical form through unchanged.
 */
const dateScalar = new GraphQLScalarType<string, string>({
  name: 'ISO8601Date',
  description:
    'An ISO 8601 date at the precision its source gave (`1999`, `1999-05`, `1999-05-03` or `1999-05-03T12:30:00Z`, always UTC), serialized as a string. A year has at least four digits and may have more, so a value may lie beyond what a JavaScript `Date` can hold.',
  specifiedByURL: 'https://ldelements.org/reference/search-api-graphql#dates',
  serialize: (value: unknown) =>
    (GraphQLString.serialize as (value: unknown) => string)(value),
  parseValue: (value: unknown) => assertDate(GraphQLString.parseValue(value)),
  parseLiteral: (node, variables) =>
    assertDate(GraphQLString.parseLiteral(node, variables)),
});

/**
 * The period scalar: a `period` field’s value as its source stated it, an
 * EDTF date or interval (`1935/1955`, `1620~`, `162X`, `1440/..`) or a plain
 * ISO 8601 date, which EDTF Level 0 already is. Output only – a period is
 * filtered with an {@link dateScalar} range – so it is passed through as
 * stored, and declares no input parsing of its own.
 *
 * Not `String`, so a client knows to read the value as EDTF rather than show
 * it raw; not normalised, because a qualifier such as `~` (“circa”) is part of
 * what the source knows, and only the client knows how its reader says it.
 */
const edtfScalar = new GraphQLScalarType<string, string>({
  name: 'EDTF',
  description:
    'A date or period as its source stated it, in the Extended Date/Time Format (EDTF): `1935`, `1935/1955`, `1620~` (circa), `1620?` (uncertain), `162X` (the 1620s), `1440/..` (open-ended). Serialized as a string, unchanged. Filter on it with an `ISO8601Date` range, which matches every period that overlaps it.',
  specifiedByURL: 'https://www.loc.gov/standards/datetime/',
  serialize: (value: unknown) =>
    (GraphQLString.serialize as (value: unknown) => string)(value),
});

function assertDate(value: string): string {
  if (isoToUnixSeconds(value) === undefined) {
    throw userError(
      `ISO8601Date cannot represent “${value}”: write a year (“1999”), a month (“1999-05”), a day (“1999-05-03”) or a date-time (“1999-05-03T12:30:00Z”).`,
    );
  }
  return value;
}

function assertIri(value: string): string {
  if (!isAbsoluteIri(value)) {
    throw userError(
      `IRI cannot represent “${value}”: an IRI needs a scheme (for example “https:”, “urn:” or “doi:”) and no whitespace. A value like this is usually a label or a token, which selects nothing on a field that keys on identity.`,
    );
  }
  return value;
}

/** Outbound the fault is the index, not the caller, so the message points at
 *  the fix rather than at the query – and it carries no `BAD_USER_INPUT`,
 *  since there is nothing the query could have done differently. */
function assertIriOut(value: string): string {
  if (!isAbsoluteIri(value)) {
    throw new GraphQLError(
      `IRI cannot serialize “${value}”: the index holds a value that is not an absolute IRI on a field that keys on identity. The projection drops such values at the source, so this document predates that rule – reindex it.`,
    );
  }
  return value;
}

/**
 * An error the CALLER can fix, marked as such: a `GraphQLError` carrying
 * `extensions.code = 'BAD_USER_INPUT'`.
 *
 * Both halves matter, and both are about the consumer rather than about us. A
 * plain `Error` thrown from a resolver is a server fault as far as the
 * transport is concerned, so graphql-yoga masks it to `“Unexpected error.”`;
 * the message then survives only in the API container’s log, where a
 * presentation-layer developer building against a hosted endpoint cannot read
 * it. Throwing a `GraphQLError` keeps the sentence that says what was wrong.
 * The `code` says whose fault it is, so a client can distinguish “fix your
 * query” from “retry later” without matching on prose – the convention every
 * major GraphQL server shares. `“Unexpected error.”` is left for what the name
 * says: faults we did not anticipate.
 */
function userError(message: string): GraphQLError {
  return new GraphQLError(message, {
    extensions: { code: 'BAD_USER_INPUT' },
  });
}

/** SCREAMING_SNAKE_CASE for an enum value name, e.g. `datePosted` → `DATE_POSTED`. */
function screamingSnake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/**
 * Construct an executable GraphQL schema from the whole {@link SearchSchema} at
 * runtime – no codegen, no SDL artifact. One root query field per
 * {@link SearchType} (e.g. `datasets`, `people`), each searchable in its own
 * way through its own output/`where`/`orderBy`/facet types, while the shared
 * types (`LanguageString`, buckets, filter inputs, reference types) are created
 * once. One generic resolver per root field maps the arguments to a
 * {@link SearchQuery}, calls `context.engine`, and maps the result back; the
 * field model only parameterises data.
 */
export function buildGraphQLSchema(
  schema: SearchSchema,
  options: BuildGraphQLSchemaOptions = {},
): GraphQLSchema {
  const languageOrder = options.languageOrder ?? defaultLanguageOrder;
  const serveLanguageStrings = (
    value: LocalizedValue,
    context: SearchContext,
    info: GraphQLResolveInfo,
  ): LanguageString[] => {
    const languageStrings = toLanguageStrings(
      value,
      context.acceptLanguage,
      languageOrder,
    );
    // Only `[0]` is displayed, so only its language is served.
    const displayedLanguage = languageStrings[0]?.language;
    if (displayedLanguage) {
      context.servedLanguages?.set(
        responsePathAsArray(info.path).join('.'),
        displayedLanguage,
      );
    }
    return languageStrings;
  };
  const maxPerPage = options.maxPerPage ?? 100;
  const maxFacetLimit = options.maxFacetLimit ?? 100;
  if (!Number.isInteger(maxFacetLimit) || maxFacetLimit < 1) {
    throw new Error(
      `maxFacetLimit must be a positive integer; got ${maxFacetLimit}.`,
    );
  }
  const rootTypesByName = new Map(
    [...schema.values()].map((searchType) => [searchType.name, searchType]),
  );
  const rootTypeNames = new Set(rootTypesByName.keys());
  for (const name of Object.keys(options.types ?? {})) {
    if (!rootTypeNames.has(name)) {
      throw new Error(
        `Options given for type “${name}”, which is not in the search schema.`,
      );
    }
  }

  const languageString = new GraphQLObjectType({
    name: 'LanguageString',
    fields: {
      language: { type: GraphQLString },
      value: { type: new GraphQLNonNull(GraphQLString) },
    },
  });
  // A value facet bucket: a selection key, its count, and (for reference facets)
  // the engine-resolved data label; null for token/free-string facets whose
  // display the consumer owns. Only the key’s type varies between the two – a
  // facet keys on whatever its field keys on – so both are built from here and
  // cannot drift apart.
  const valueBucketFields = (
    keyType: GraphQLScalarType,
  ): Record<string, GraphQLFieldConfig<Source, SearchContext>> => ({
    value: { type: new GraphQLNonNull(keyType) },
    count: { type: new GraphQLNonNull(GraphQLInt) },
    label: {
      type: new GraphQLList(new GraphQLNonNull(languageString)),
      resolve: (
        bucket: Source,
        _args: unknown,
        context: SearchContext,
        info: GraphQLResolveInfo,
      ) => {
        const label = bucket.label as LocalizedValue | undefined;
        return label ? serveLanguageStrings(label, context, info) : null;
      },
    },
  });
  const valueBucket = new GraphQLObjectType({
    name: 'ValueBucket',
    fields: valueBucketFields(GraphQLString),
  });
  // A reference facet’s bucket, whose `value` is an `IRI` because the field it
  // buckets keys on identity. This is what makes the round trip typed end to
  // end: the bucket a consumer selects feeds straight into the ‹Target›Filter
  // that selects it, with no `String`-to-`IRI` boundary in between – the
  // contract BooleanBucket already keeps for `is`.
  const iriBucket = new GraphQLObjectType({
    name: 'IRIBucket',
    fields: valueBucketFields(iriScalar),
  });
  // An unbinned date range-facet bucket, whose `value` is an `ISO8601Date` so
  // it feeds straight into the DateRange filter that selects it. No label – a
  // date has no data label to resolve.
  const dateBucket = new GraphQLObjectType({
    name: 'DateBucket',
    fields: {
      value: { type: new GraphQLNonNull(dateScalar) },
      count: { type: new GraphQLNonNull(GraphQLInt) },
    },
  });
  // A boolean-facet bucket: the value as a real boolean, so the bucket a client
  // selects round-trips straight into the `is` filter that selects it. No label
  // – a boolean has no data label to resolve, and the sensible rendering (“with
  // an image” / “without one”) is knowable only by the consumer.
  const booleanBucket = new GraphQLObjectType({
    name: 'BooleanBucket',
    fields: {
      value: {
        type: new GraphQLNonNull(GraphQLBoolean),
        resolve: (bucket: Source) => bucket.is,
      },
      count: { type: new GraphQLNonNull(GraphQLInt) },
    },
  });
  // A value facet: its buckets, and how many distinct values there are in all,
  // so a client can show “10 of 195” and knows whether asking for a larger
  // `limit` would bring more.
  const facetTypeOf = (name: string, bucket: GraphQLObjectType) =>
    new GraphQLObjectType({
      name,
      fields: {
        buckets: {
          type: nonNullListOf(bucket),
          description:
            'The values with the highest counts, at most `limit` of them, plus any value the query selects.',
        },
        totalValues: {
          type: GraphQLInt,
          description:
            'How many distinct values the facet holds over the matching documents, however many buckets are returned. May be an estimate on large result sets; null when the engine does not report it.',
        },
      },
    });
  const valueFacet = facetTypeOf('ValueFacet', valueBucket);
  const iriFacet = facetTypeOf('IRIFacet', iriBucket);
  // The keys share one engine round-trip, but each is its own facet
  // calculation in it.
  const facetCost = costExtensions(operationCost);
  const limitArgument: GraphQLArgumentConfig = {
    type: GraphQLInt,
    description: `At most this many buckets, between 1 and ${maxFacetLimit}: the values with the highest counts. A larger limit returns a superset of a smaller one; there is no next page. Omit it for the deployment’s default.`,
  };
  // Per range kind: the prefix of its facet type names, its extent and its
  // bin type. Both carry their bounds in the type the field’s `range` filter
  // takes (IntRange, FloatRange, DateRange).
  //
  // The extent’s bounds feed straight back into the filter that selects them,
  // as a slider’s. A date is stored as Unix seconds and served as an ISO 8601
  // date-time (an `xsd:gYear` in deep time): a facet spans documents whose
  // dates may each have a different precision, so it states none of its own,
  // and a client draws the slider at whatever grain it chooses.
  //
  // A bin carries its bounds (null on an open end) and the count of documents
  // in it. An integer or number bin is half-open `[min, max)` while the
  // inclusive range filter is not, so sending such a bin back as the filter
  // also matches values equal to its `max`. A date bin is inclusive like the filter, and
  // its bounds are served as the ISO 8601 it was declared in.
  const rangeKinds = {
    integer: {
      prefix: 'Int',
      extent: extentType('IntExtent', GraphQLInt),
      bucket: rangeBucketType('IntRangeBucket', GraphQLInt),
    },
    number: {
      prefix: 'Float',
      extent: extentType('FloatExtent', GraphQLFloat),
      bucket: rangeBucketType('FloatRangeBucket', GraphQLFloat),
    },
    date: {
      prefix: 'Date',
      extent: extentType('DateExtent', dateScalar, servedDateTime),
      bucket: rangeBucketType('DateRangeBucket', dateScalar),
    },
  };
  // A range facet: the extent over the whole collection and over the
  // documents the other filters leave, plus the buckets over the latter – one
  // per distinct value, or, for a field declaring bins, one per bin. One type
  // per kind and binning, built on first use so the SDL carries only the ones
  // a schema facets.
  const rangeFacetTypes = new Map<string, GraphQLObjectType>();
  function rangeFacetTypeFor(field: NumericField): GraphQLObjectType {
    const binned = isBinnedRangeFacet(field);
    const { prefix, extent, bucket: binBucket } = rangeKinds[field.kind];
    const name = `${prefix}${binned ? 'Binned' : ''}RangeFacet`;
    const existing = rangeFacetTypes.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const load = (source: Source, scope: FacetScope) =>
      (source.load as (scope: FacetScope) => ReturnType<FacetLoader>)(scope);
    const type = new GraphQLObjectType({
      name,
      fields: {
        all: {
          type: extent,
          // The whole collection is a facet query of its own, next to the
          // `matching` one the facet key already pays for.
          extensions: costExtensions(operationCost),
          description:
            'The lowest and highest value in the whole collection, ignoring every filter and the text of the query; null when no document holds one.',
          resolve: async (source: Source) =>
            (await load(source, 'all')).extent ?? null,
        },
        matching: {
          type: extent,
          description:
            'The lowest and highest value among the documents every other filter leaves – the field’s own range filter is not applied, so a selection can always be widened again; null when none holds one.',
          resolve: async (source: Source) =>
            (await load(source, 'matching')).extent ?? null,
        },
        buckets: {
          type: nonNullListOf(
            binned
              ? binBucket
              : field.kind === 'date'
                ? dateBucket
                : valueBucket,
          ),
          description: binned
            ? 'The declared bins over the same documents as “matching”.'
            : 'One bucket per distinct value over the same documents as “matching”.',
          resolve: async (source: Source) => {
            const { buckets } = await load(source, 'matching');
            if (field.kind !== 'date') {
              return buckets;
            }
            if (isBinnedRangeFacet(field)) {
              // A bin’s bounds are served as declared, in canonical form, by
              // the key the bucket echoes – not from the stored seconds, which
              // would turn `1900` into a date-time.
              const bins = new Map(
                field.facetRanges.map((range) => [range.key, range]),
              );
              return buckets.map((bucket) => {
                const bin = bins.get(bucket.value);
                return {
                  count: bucket.count,
                  min: canonicalDate(bin?.min),
                  max: canonicalDate(bin?.max),
                };
              });
            }
            // A date’s distinct value is stored as Unix seconds and served as
            // an ISO 8601 date-time (an `xsd:gYear` in deep time), like its
            // extent: a bucket spans every precision that stored its second.
            return buckets.map((bucket) => ({
              ...bucket,
              value: servedDateTime(Number(bucket.value)),
            }));
          },
        },
      },
    });
    rangeFacetTypes.set(name, type);
    return type;
  }
  // The pagination actually applied (after queryDefaults), shared across every
  // ‹Type›SearchResult so one client pager fragment serves all root types.
  const paginationType = new GraphQLObjectType({
    name: 'Pagination',
    fields: {
      total: { type: new GraphQLNonNull(GraphQLInt) },
      page: { type: new GraphQLNonNull(GraphQLInt) },
      perPage: { type: new GraphQLNonNull(GraphQLInt) },
    },
  });
  const sortDirection = new GraphQLEnumType({
    name: 'SortDirection',
    values: { ASC: { value: 'asc' }, DESC: { value: 'desc' } },
  });
  // Membership filters, split by what the field keys on. A `keyword` field
  // holds literals (an accession number, an ISO 8601 string, a token); a
  // `reference` holds identity. One shared `StringFilter` said neither, which
  // left `where: { material: { in: ["boerenbont"] } }` valid, silent and empty.
  const keywordFilter = new GraphQLInputObjectType({
    name: 'KeywordFilter',
    description: 'Matches a field holding literal values.',
    fields: {
      in: { type: new GraphQLList(new GraphQLNonNull(GraphQLString)) },
    },
  });
  // The fallback for a reference whose referent is nameable as no type: a
  // canonical vocabulary URI, a licence, a content URL. Its `in` element type is
  // what the COARSE discovery strategy matches on – select every criterion field
  // whose filter takes IRIs, and you have the complete reference-field set with
  // no origin collection at all.
  const iriFilter = new GraphQLInputObjectType({
    name: 'IRIFilter',
    description:
      'Matches a field holding IRIs that belong to no collection this API serves.',
    fields: { in: { type: new GraphQLList(new GraphQLNonNull(iriScalar)) } },
  });
  // The `exists` arm a field declaring presence takes: whether the document
  // holds a value, whatever the field’s kind.
  const existsKey: GraphQLInputFieldConfig = {
    type: GraphQLBoolean,
    description:
      'true matches a document that holds a value for this field, false one that holds none.',
  };
  const existsFilter = new GraphQLInputObjectType({
    name: 'ExistsFilter',
    description: 'Matches a field on whether the document holds a value.',
    fields: { exists: existsKey },
  });
  /**
   * The filter input for IRIs of one named target, `‹TypeName›Filter` – created
   * once per target and shared by every field pointing at it, INCLUDING the
   * target’s own `id`. That sharing is the whole mechanism: a consumer resolves
   * the collection it is browsing to its filter type through `‹Type›Where.id`,
   * then selects the criterion fields of every other type whose filter is that
   * same type. The name is COMPARED, never parsed – a generic consumer needs no
   * more knowledge of `TermFilter` than it already needs of `terms`.
   */
  const targetFilters = new Map<string, GraphQLInputObjectType>();
  /** The joined names of several targets a filter was created for – the
   *  same name for a declared type is a collision, not a share. */
  const polymorphicFilterNames = new Set<string>();
  function targetFilter(
    typeName: string,
    targets: readonly string[] = [typeName],
  ): GraphQLInputObjectType {
    const polymorphic = targets.length > 1;
    const existing = targetFilters.get(typeName);
    if (
      existing !== undefined &&
      polymorphicFilterNames.has(typeName) !== polymorphic
    ) {
      throw new Error(
        `Type “${typeName}” is also the joined name of a lookup’s targets, so both would be filtered through “${existing.name}”; rename one.`,
      );
    }
    if (existing !== undefined) {
      return existing;
    }
    if (polymorphic) {
      polymorphicFilterNames.add(typeName);
    }
    const name = `${typeName}Filter`;
    // graphql-js would reject the duplicate too, but only once the whole schema
    // is assembled and without saying which declaration caused it. Checked
    // against every name already claimed – the built-in filters, the `IRI`
    // scalar, and every root/reference type – since a declaration is free to
    // name a type `TermFilter` beside a root type `Term`.
    if (
      name === keywordFilter.name ||
      name === iriFilter.name ||
      name === existsFilter.name ||
      name === iriScalar.name ||
      takenTypeNames.has(name)
    ) {
      throw new Error(
        `Type “${typeName}” would be filtered through “${name}”, which is already the name of another type; rename one of them.`,
      );
    }
    takenTypeNames.add(name);
    const filter = new GraphQLInputObjectType({
      name,
      description: `Matches a field holding IRIs of ${disjunction(targets)}.`,
      fields: { in: { type: new GraphQLList(new GraphQLNonNull(iriScalar)) } },
    });
    targetFilters.set(typeName, filter);
    return filter;
  }
  const intRange = rangeInput('IntRange', GraphQLInt);
  const floatRange = rangeInput('FloatRange', GraphQLFloat);
  const dateRange = rangeInput('DateRange', dateScalar);
  const existsVariants = new Map<string, GraphQLInputObjectType>();
  /**
   * The filter a field declaring presence takes: `ExistsFilter` when it is
   * not `filterable`, and otherwise its own filter with an `exists` arm beside
   * the others, `‹Filter›OrExists` (`DateRangeOrExists`) – one variant per
   * filter, shared like the filter itself. `exists` asks a question of its
   * own, so setting it together with another key is refused when the query
   * is compiled ({@link keyEntriesOf}).
   *
   * The variant is a type of its own, so a reference declaring presence no
   * longer takes the `‹Target›Filter` its target’s `id` takes, and is found
   * by the coarse discovery strategy only.
   */
  function presenceFilterFor(
    field: SearchField,
    owner: SearchType,
  ): GraphQLInputObjectType {
    if (field.filterable !== true) {
      return existsFilter;
    }
    // Never a bare `Boolean`: `searchSchema` refuses presence on a boolean.
    const base = whereFieldType(field, owner) as GraphQLInputObjectType;
    const existing = existsVariants.get(base.name);
    if (existing !== undefined) {
      return existing;
    }
    const name = `${base.name}OrExists`;
    // Checked like a target filter’s name, for the same reason: a declaration
    // may name a type `DateRangeOrExists`, and graphql-js would only say so
    // once the whole schema is assembled.
    if (takenTypeNames.has(name)) {
      throw new Error(
        `Filter “${base.name}” would take “exists” through “${name}”, which is already the name of another type; rename that type.`,
      );
    }
    takenTypeNames.add(name);
    const created = new GraphQLInputObjectType({
      name,
      description: `${base.description ?? `Matches like ${base.name}.`} Or, through “exists”, whether the document holds a value at all.`,
      isOneOf: base.isOneOf,
      fields: () => ({
        ...Object.fromEntries(
          Object.values(base.getFields()).map((baseField) => [
            baseField.name,
            { type: baseField.type, description: baseField.description },
          ]),
        ),
        exists: existsKey,
      }),
    });
    existsVariants.set(base.name, created);
    return created;
  }

  const labelList = (
    resolveLabel: (source: Source) => LocalizedValue | undefined,
  ) => ({
    type: nonNullListOf(languageString),
    resolve: (
      source: Source,
      _args: unknown,
      context: SearchContext,
      info: GraphQLResolveInfo,
    ) => {
      const value = resolveLabel(source);
      return value ? serveLanguageStrings(value, context, info) : [];
    },
  });

  // Duplicate root type names cannot occur: SearchSchema is branded, so
  // searchSchema() – which rejects duplicates – is the only constructor.

  // One reference type per referenced shape, shared across every root type and
  // reused by every field (Person and CreativeWork both referencing Agent yield
  // one Agent type). A reference may name a root type – the `labelOnly` way to
  // carry an id plus a label resolved from that root’s collection (`creator` →
  // `Person`) – but GraphQL type names must be unique, so such a reference is
  // served under `‹Name›Reference` instead. An `inline` reference can never
  // collide: searchSchema resolves its typeName to a declared Reference Type
  // and rejects duplicate names schema-wide.
  const referenceTypes = new Map<string, GraphQLObjectType>();
  /**
   * The interface a lookup naming several targets is served as, by the
   * targets’ joined name – a namespace of its own, apart from the object
   * types above, so an inline Reference Type that happens to be named
   * `PersonOrOrganization` can never be mistaken for it. Beside each, the
   * targets behind it.
   */
  const interfaceTypes = new Map<string, GraphQLInterfaceType>();
  /** Each `‹Target›OrPeriod` entry type, by the target’s name
   *  ({@link referentOrPeriodType}). */
  const referentOrPeriodTypes = new Map<string, GraphQLObjectType>();
  const interfaceMembers = new Map<string, readonly string[]>();
  /** Each interface’s implementation for a referent no collection holds. */
  const unresolvedTypes: GraphQLObjectType[] = [];
  /**
   * The lookup targets whose emitted type must carry a NULLABLE `id`: those
   * some field reaches through a {@link ReferenceStrategy.local local} lookup,
   * which stores what a document says about an endpoint whether or not the
   * endpoint is identified.
   *
   * Computed over the whole schema before any type is registered, because one
   * emitted type is SHARED by every field pointing at its target. Decided per
   * field instead, the answer would depend on which field happened to register
   * first: a plain `publisher` lookup registering before a `local` creator
   * would make `id` non-null and then fail the response for every unidentified
   * creator – exactly the endpoint `local` exists to serve.
   *
   * Nullability is therefore a property of the type, and takes the weakest
   * guarantee any of its users can keep.
   */
  const nullableIdTargets = new Set<string>();
  {
    const walked = new Set<string>();
    const collect = (searchType: SearchType): void => {
      if (walked.has(searchType.name)) {
        return;
      }
      walked.add(searchType.name);
      for (const field of referenceFields(searchType)) {
        if (field.ref?.strategy === 'lookup' && field.ref.local === true) {
          for (const target of labelSourceNamesOf(field)) {
            nullableIdTargets.add(target);
          }
        }
        const referenceType = nestedReferenceType(schema, field);
        for (const nested of referenceType === undefined
          ? localLookupTargetsOf(field, schema)
          : [referenceType]) {
          collect(nested);
        }
      }
    };
    for (const rootType of schema.values()) {
      collect(rootType);
    }
  }
  // Seeded with the shared types every schema carries, not just the root type
  // names: a declaration is free to name a type `IRI` or `ValueBucket`, and
  // without this it would pass both collision checks and fail at
  // `new GraphQLSchema` with graphql-js’s “Schema must contain uniquely named
  // types” – naming neither the declaration nor the field, which is the opaque
  // failure these checks exist to replace.
  const takenTypeNames = new Set([
    ...rootTypeNames,
    iriScalar.name,
    dateScalar.name,
    edtfScalar.name,
    keywordFilter.name,
    iriFilter.name,
    languageString.name,
    valueBucket.name,
    iriBucket.name,
    ...Object.values(rangeKinds).map(({ bucket }) => bucket.name),
    dateBucket.name,
    booleanBucket.name,
    valueFacet.name,
    iriFacet.name,
    paginationType.name,
    sortDirection.name,
    intRange.name,
    floatRange.name,
    dateRange.name,
  ]);
  /**
   * Claim a generated type name, throwing a clear error when a declaration
   * already took it – graphql-js would reject the duplicate too, but only once
   * the whole schema is assembled and without saying what caused it. `what`
   * says what the name is for.
   */
  function claimTypeName(name: string, what: string): string {
    if (takenTypeNames.has(name)) {
      throw new Error(
        `“${name}”, the type name of ${what}, is already the name of another type; rename that type.`,
      );
    }
    takenTypeNames.add(name);
    return name;
  }

  // The declared joins, and the input types they make shareable. Each map is
  // keyed by the SearchType `name`, so a type reached as a join target and the
  // same type queried in its own right meet exactly one `‹Name›Where`.
  const joins = joinGraph(schema);
  const whereInputs = new Map<string, GraphQLInputObjectType>();
  const nestedFilters = new Map<string, GraphQLInputObjectType>();
  const leafFilters = new Map<string, GraphQLInputObjectType>();
  const leafCountingReferences = new Map<
    SearchType,
    ReadonlySet<SearchField>
  >();

  /** The references of a Root Type counting leaves of their referents –
   *  faceted or presence leaves – computed once per type. None for a
   *  Reference Type. */
  function leafCountingReferencesOf(
    owner: SearchType,
  ): ReadonlySet<SearchField> {
    const existing = leafCountingReferences.get(owner);
    if (existing !== undefined) {
      return existing;
    }
    const counting = new Set(
      owner.class === undefined
        ? []
        : facetsOf(owner, schema).flatMap((facet) =>
            facet.reference === undefined ? [] : [facet.reference],
          ),
    );
    leafCountingReferences.set(owner, counting);
    return counting;
  }
  const referenceFilters = new Map<string, GraphQLInputObjectType>();

  /** The name a reference’s emitted type is keyed under: a `lookup`’s target
   *  – or its targets joined with `Or` where it names several, the one name
   *  its interface and its filter share – an `inline`’s reference type, an
   *  `idOnly`’s declared name (which names a filter’s target, never an object
   *  type – an `idOnly` surfaces as its bare IRI). */
  function referencedTypeName(field: ReferenceField): string | undefined {
    const ref = field.ref;
    if (ref === undefined) {
      return undefined;
    }
    return ref.strategy === 'lookup'
      ? polymorphicName(labelSourceNamesOf(field))
      : ref.typeName;
  }

  /** The one name several targets share: `PersonOrOrganization`. Derived, in
   *  declaration order, so two fields naming the same targets meet one type –
   *  exactly as two lookups on one target share `‹Target›Reference`. */
  function polymorphicName(targets: readonly string[]): string {
    return targets.join('Or');
  }

  /**
   * Register the GraphQL type one reference field is served as, once per
   * referenced shape. A **surfaced inline** reference is served as the nested
   * object its Reference Type declares – its own `output` fields, configured by
   * exactly the same per-kind rules a root type’s fields are – so the response
   * shape matches the data’s shape. It offers no `id`: a referent needs no
   * identity, so the projection stores none, and its `output` fields are all a
   * client can select. Every other reference stays the id-plus-label pair its
   * strategy carries.
   */
  function registerReferenceType(field: SearchField, owner: SearchType): void {
    if (
      field.kind !== 'reference' ||
      field.ref === undefined ||
      // An `idOnly` reference carries the IRI and nothing else, so it surfaces
      // as the IRI itself rather than as an object – there is no type to
      // register, and no name needed to register one under.
      field.ref.strategy === 'idOnly' ||
      referencedTypeName(field) === undefined
    ) {
      return;
    }
    // A lookup naming several targets is served as an INTERFACE over the
    // targets’ own reference types, each registered as it would be for a
    // lookup naming it alone – so a consumer selecting only what every target
    // carries (`id`, the label) needs no fragment, and `__typename` says
    // which target a referent came from.
    const targets = labelSourceNamesOf(field);
    if (field.ref.strategy === 'lookup' && targets.length > 1) {
      for (const target of targets) {
        registerObjectType(target, field, owner);
      }
      registerInterfaceType(targets, field, owner);
      return;
    }
    // Guaranteed by the guard above: idOnly is out, and the other two strategies
    // each name their referent.
    registerObjectType(referencedTypeName(field) as string, field, owner);
  }

  /**
   * The interface a lookup naming several targets is served as: named for the
   * targets (`PersonOrOrganizationReference`), carrying what every one of them
   * carries – `id`, and every `output` field they all declare alike – and
   * resolved per referent to the target whose collection answered for it,
   * which the port marks on each nested document.
   *
   * A referent the port could not type – an IRI no collection holds, or one
   * whose fetch failed – resolves to a third implementation,
   * `PersonOrOrganizationUnresolvedReference`, which carries its `id` and
   * nothing else, rather than to a target it may not be. Every shared field
   * is therefore nullable on the interface: an implementation may promise
   * more than its interface, never less, and this one promises only `id`.
   */
  function registerInterfaceType(
    targets: readonly string[],
    field: SearchField,
    owner: SearchType,
  ): void {
    const typeName = polymorphicName(targets);
    if (interfaceTypes.has(typeName)) {
      return;
    }
    const graphQLName = `${typeName}Reference`;
    const unresolvedName = `${typeName}UnresolvedReference`;
    // The joined name is derived, so a declared type may spell the same
    // thing – `PersonOrOrganization` as a Reference Type – and its filter
    // would then share a name with this interface’s. Refused, naming both.
    if (
      takenTypeNames.has(graphQLName) ||
      takenTypeNames.has(unresolvedName) ||
      takenTypeNames.has(typeName)
    ) {
      throw new Error(
        `Reference type “${typeName}” (field “${field.name}” of “${owner.name}”) would be served as “${graphQLName}”, which collides with another type name; rename one.`,
      );
    }
    takenTypeNames.add(graphQLName);
    takenTypeNames.add(unresolvedName);
    // Reserve the joined name too, so a Reference Type spelling it that
    // registers LATER is refused with the same message.
    takenTypeNames.add(typeName);
    const members = targets.map(
      (target) => rootTypesByName.get(target) as RootType,
    );
    const nullableId = members.some((member) =>
      nullableIdTargets.has(member.name),
    );
    interfaceMembers.set(typeName, targets);
    // One field set for the interface and its unresolved implementation:
    // what every referent carries, which is all an untyped one can offer.
    const sharedFields = (): Record<
      string,
      GraphQLFieldConfig<Source, SearchContext>
    > => ({
      id: {
        type: nullableId ? iriScalar : new GraphQLNonNull(iriScalar),
      },
      ...Object.fromEntries(
        outputFields(members[0])
          .map((declared) => sharedField(declared, members))
          .filter((shared): shared is SearchField => shared !== undefined)
          .map((shared) => [shared.name, outputFieldConfig(shared)]),
      ),
    });
    const interfaceType = new GraphQLInterfaceType({
      name: graphQLName,
      description: `A reference whose target is ${disjunction(targets)}; select \`__typename\` to tell which, and the fields of one through an inline fragment on its type.`,
      resolveType: (source: Source) => {
        const resolved = (source as NestedDocument)[NESTED_DOCUMENT_TYPE];
        // A document the port did not type is one no collection answered
        // for: claiming any target for it could be false, so it is served as
        // what it is.
        return typeof resolved === 'string' && targets.includes(resolved)
          ? `${resolved}Reference`
          : unresolvedName;
      },
      fields: sharedFields,
    });
    interfaceTypes.set(typeName, interfaceType);
    unresolvedTypes.push(
      new GraphQLObjectType({
        name: unresolvedName,
        description: `A reference whose target is ${disjunction(targets)}, but that no collection this API serves holds – a dangling IRI, or one whose lookup failed – so only its \`id\` is known.`,
        interfaces: [interfaceType],
        fields: sharedFields,
      }),
    );
  }

  /**
   * A field every member declares alike – same kind, same arity – made
   * nullable, since an unresolved referent carries none of it. `undefined`
   * where the members do not all carry it: the interface promises only what
   * holds of every referent.
   */
  function sharedField(
    declared: SearchField,
    members: readonly RootType[],
  ): SearchField | undefined {
    const counterparts = members.map((member) =>
      fieldNamed(member, declared.name),
    );
    if (
      counterparts.some(
        (counterpart) =>
          counterpart === undefined ||
          counterpart.output !== true ||
          counterpart.kind !== declared.kind ||
          (counterpart.array === true) !== (declared.array === true),
      )
    ) {
      return undefined;
    }
    // A shared reference field is served as one emitted type on every
    // member: `searchSchema` holds the targets to the same strategy and the
    // same referent for a name they share, so nothing is checked here.
    // Deprecated on the interface only where every member deprecates it: a
    // consumer selecting it on the interface is still served by the rest.
    return {
      ...declared,
      required: false,
      deprecated: counterparts.every(
        (counterpart) => counterpart?.deprecated !== undefined,
      )
        ? declared.deprecated
        : undefined,
    } as SearchField;
  }

  /** Register the object type one referenced shape is served as, under
   *  `typeName`: a lookup’s target root type, or an inline reference’s
   *  Reference Type. */
  function registerObjectType(
    typeName: string,
    field: ReferenceField,
    owner: SearchType,
  ): void {
    if (referenceTypes.has(typeName)) {
      // Fields sharing a referent share one emitted type, and cannot disagree
      // about its FIELDS: a lookup's come from the target that names the type,
      // an inline reference's from the Reference Type that does. They can
      // disagree about `id` nullability, which is why that is settled over the
      // whole schema up front ({@link nullableIdTargets}) rather than read off
      // whichever field registers the type first.
      return;
    }
    const graphQLName = rootTypeNames.has(typeName)
      ? `${typeName}Reference`
      : typeName;
    if (takenTypeNames.has(graphQLName)) {
      throw new Error(
        `Reference type “${typeName}” (field “${field.name}” of “${owner.name}”) would be served as “${graphQLName}”, which collides with another type name; rename one.`,
      );
    }
    takenTypeNames.add(graphQLName);
    // What the emitted type carries, by one rule read off two declarations: a
    // surfaced inline reference nests its declared Reference Type, a lookup
    // carries its target root type's own output fields. Always resolvable –
    // searchSchema rejects a lookup whose target it cannot find, and an inline
    // reference that resolves to no Reference Type.
    const nested = (
      field.ref?.strategy === 'lookup'
        ? rootTypesByName.get(typeName)
        : nestedReferenceType(schema, field)
    ) as SearchType;
    // Every interface this type will implement: one per lookup naming this
    // target among several. Resolved lazily, so registration order between
    // the interface and its members does not matter.
    const implemented = (): GraphQLInterfaceType[] =>
      [...interfaceMembers]
        .filter(([, members]) => members.includes(typeName))
        .map(([key]) => interfaceTypes.get(key) as GraphQLInterfaceType);
    // An inline entry carries no `id`, so its output fields are all a client
    // can select; GraphQL refuses an object type with none.
    if (nested.class === undefined && outputFields(nested).length === 0) {
      throw new Error(
        `Inline reference “${owner.name}.${field.name}” is \`output\`, but its reference type “${typeName}” declares no \`output\` field, so the API has nothing to serve for an entry; mark a field of “${typeName}” \`output\`, or drop \`output\` from the reference.`,
      );
    }
    referenceTypes.set(
      typeName,
      new GraphQLObjectType({
        name: graphQLName,
        interfaces: implemented,
        // A thunk, so a Reference Type nesting another one resolves whatever
        // the registration order is (the graph is acyclic by searchSchema).
        fields: (): Record<
          string,
          GraphQLFieldConfig<Source, SearchContext>
        > => ({
          // A lookup resolves a document by IRI, so its `id` is always there.
          // An inline referent has none: an entry of a Reference Type is read,
          // not addressed, so the projection carries no `id` past its own
          // derives, and a field that is never filled is not offered.
          //
          // A `local` lookup is the exception among lookups, for a related
          // reason: it stores what the referring document says about the
          // endpoint whether or not the endpoint is identified, so an entry
          // may legitimately arrive without one. Declared non-null, every such
          // entry would fail the response instead of serving what it has.
          ...(nested.class === undefined
            ? {}
            : {
                id: {
                  type: nullableIdTargets.has(typeName)
                    ? iriScalar
                    : new GraphQLNonNull(iriScalar),
                },
              }),
          ...Object.fromEntries(
            outputFields(nested).map((nestedField) => [
              nestedField.name,
              // `required` is relaxed for the same reason `id` is above: a
              // `local` lookup carries what a document SAYS about an endpoint,
              // and a document that named one inline states no more than it
              // states. A field the target promises is non-null on the
              // target's own document, not on a referrer's account of it, so
              // holding this one to it fails the whole response for exactly
              // the endpoint `local` exists to serve.
              outputFieldConfig(
                nullableIdTargets.has(typeName)
                  ? ({ ...nestedField, required: false } as SearchField)
                  : nestedField,
              ),
            ]),
          ),
        }),
      }),
    );
    // A nested reference type’s own surfaced references are types too; register
    // them now, so every type exists before the thunks above are called.
    for (const nestedField of outputFields(nested)) {
      registerReferenceType(nestedField, nested);
    }
  }

  for (const searchType of schema.values()) {
    for (const field of outputFields(searchType)) {
      registerReferenceType(field, searchType);
    }
  }

  /** A field's config, plus the declared {@link SearchFieldBase.description}
   *  and {@link SearchFieldBase.deprecated} wherever the field surfaces – so
   *  what is written on the declaration reaches the playground, introspection
   *  and an editor alike. */
  function outputFieldConfig(
    field: SearchField,
  ): GraphQLFieldConfig<Source, SearchContext> {
    return {
      ...outputFieldType(field),
      description: field.description,
      deprecationReason: field.deprecated,
    };
  }

  /**
   * The entry type of a lookup reading its literals as periods
   * (`literal: 'period'`): `‹Target›OrPeriod`, holding either the period its
   * source stated or the referent. Named for the target and shared, as
   * `‹Target›Reference` is, by every such field that names it.
   */
  function referentOrPeriodType(
    typeName: string,
    referenceType: GraphQLOutputType,
    field: SearchField,
  ): GraphQLObjectType {
    const existing = referentOrPeriodTypes.get(typeName);
    if (existing !== undefined) {
      return existing;
    }
    const graphQLName = `${typeName}OrPeriod`;
    if (takenTypeNames.has(graphQLName)) {
      throw new Error(
        `Field “${field.name}” reads its literals as periods, so it would be served as “${graphQLName}”, which collides with another type name; rename one.`,
      );
    }
    takenTypeNames.add(graphQLName);
    const isPeriod = (entry: unknown): entry is string =>
      typeof entry === 'string';
    const created = new GraphQLObjectType<unknown, SearchContext>({
      name: graphQLName,
      description: `A period, as its source stated it, or a reference to ${typeName}: exactly one of the two is set.`,
      fields: {
        value: {
          type: edtfScalar,
          description:
            'The period, where the source stated one as a value; null for a reference.',
          resolve: (entry) => (isPeriod(entry) ? entry : null),
        },
        reference: {
          type: referenceType,
          description: `The ${typeName} referenced, where the source named one; null for a period.`,
          resolve: (entry) => (isPeriod(entry) ? null : entry),
        },
      },
    });
    referentOrPeriodTypes.set(typeName, created);
    return created;
  }

  function outputFieldType(
    field: SearchField,
  ): GraphQLFieldConfig<Source, SearchContext> {
    switch (field.kind) {
      case 'text':
        return labelList(
          (source) => source[field.name] as LocalizedValue | undefined,
        );
      case 'keyword':
        return field.array === true
          ? {
              type: nonNullListOf(GraphQLString),
              resolve: (s) => s[field.name] ?? [],
            }
          : { type: scalarOutput(GraphQLString, field) };
      case 'reference': {
        // `idOnly`: the IRI itself, not an object wrapping it – so a field whose
        // referent this deployment does not describe (a vocabulary URI, a
        // licence, a content URL) reads as the flat list of IRIs it is, while
        // still declaring what it holds.
        //
        // The IR still carries a `Reference` here, as it does for every
        // non-inline reference (see `SearchValue`): the strategy is a statement
        // about the SURFACE, not about the port, so the flattening belongs on
        // this side rather than in each adapter’s result reconstruction. A
        // referent carrying no IRI drops out instead of nulling the field.
        if (field.ref?.strategy === 'idOnly') {
          const iriOf = (value: unknown): string | undefined =>
            (value as { readonly id?: string } | null | undefined)?.id;
          return field.array === true
            ? {
                type: nonNullListOf(iriScalar),
                resolve: (source) =>
                  ((source[field.name] as readonly unknown[] | undefined) ?? [])
                    .map(iriOf)
                    .filter((iri): iri is string => iri !== undefined),
              }
            : {
                type: scalarOutput(iriScalar, field),
                resolve: (source) => iriOf(source[field.name]) ?? null,
              };
        }
        const typeName = referencedTypeName(field) ?? '';
        const isLookup = field.ref?.strategy === 'lookup';
        // A lookup naming several targets is served as their interface.
        const referenceType = (
          isLookup && labelSourceNamesOf(field).length > 1
            ? interfaceTypes.get(typeName)
            : referenceTypes.get(typeName)
        )!;
        // A lookup fetches from each target’s collection per page of hits; an
        // inline reference is carried by the hit itself.
        const extensions = isLookup
          ? costExtensions(operationCost * labelSourceNamesOf(field).length)
          : undefined;
        // A lookup reading its literals as periods holds both forms, so each
        // entry is wrapped in a type that says which.
        const entryType =
          literalKindOf(field) === 'period'
            ? referentOrPeriodType(typeName, referenceType, field)
            : referenceType;
        return field.array === true
          ? {
              type: nonNullListOf(entryType),
              resolve: (s) => s[field.name] ?? [],
              extensions,
            }
          : {
              type:
                field.required === true
                  ? new GraphQLNonNull(entryType)
                  : entryType,
              extensions,
            };
      }
      case 'integer':
        return { type: scalarOutput(GraphQLInt, field) };
      case 'number':
        return { type: scalarOutput(GraphQLFloat, field) };
      case 'date':
        // Stored as Unix seconds (int64) and the precision its source gave; the
        // surface serves the canonical ISO 8601 form of that precision (ADR 4),
        // or an `xsd:gYear` in deep time.
        return {
          type: scalarOutput(dateScalar, field),
          resolve: (source) => {
            const value = source[field.name] as StoredDate | null | undefined;
            return value === undefined || value === null
              ? null
              : unixSecondsToIso(value.seconds, value.precision);
          },
        };
      case 'period':
        // Served as stated: the bounds a filter and a sort read stay in the
        // engine.
        return field.array === true
          ? {
              type: nonNullListOf(edtfScalar),
              resolve: (s) => s[field.name] ?? [],
            }
          : { type: scalarOutput(edtfScalar, field) };
      case 'boolean':
        return {
          type: new GraphQLNonNull(GraphQLBoolean),
          resolve: (source) => source[field.name] === true,
        };
    }
  }

  function whereFieldType(
    field: SearchField,
    owner: SearchType,
    joined = false,
  ): GraphQLInputType {
    // A reference counting leaves of its referents takes a filter of its own,
    // whose `where` names exactly the keys a condition on it can take.
    if (leafCountingReferencesOf(owner).has(field)) {
      return leafFilterFor(field, owner as RootType, joined);
    }
    // An inline reference is filterable in two ways at once, exactly as a
    // joinable one is: by the ids its entries hold (its identity),
    // and by a condition on an entry. Same input shape, because it is the same
    // question one hop out – only what the hop costs differs.
    const nested = nestedReferenceType(schema, field);
    if (nested !== undefined) {
      return nestedFilterFor(nested, field);
    }
    // A joinable reference is filterable in two ways at once – by the ids it
    // holds, and by a condition on the referent – so it earns a richer input
    // than the plain membership every other reference gets. Making the
    // difference visible in the schema is the point: a consumer sees which
    // references can be filtered through, instead of discovering it from a
    // runtime error.
    const target = joins.resolve(owner, [field.name]);
    return target !== undefined
      ? referenceFilterFor(target)
      : plainWhereFieldType(field);
  }

  /**
   * The filter input of a reference counting leaves of its referents –
   * faceted or presence leaves – `‹Type›‹Field›Filter`: `@oneOf` over its `in`
   * (the ids it holds, for a lookup or an inline reference naming an
   * identity) and a `where` of its own, `‹Type›‹Field›Where`. For an inline
   * reference that `where` names the entries’ filterable leaves, as the
   * shared `‹Edge›Where` does; for both kinds it names each presence leaf,
   * taking `exists` – `ExistsFilter`, or `‹Filter›OrExists` for an inline
   * entry’s filterable leaf. A lookup’s `where` holds its presence leaves
   * alone, each recorded on the root document, so its keys combine with AND
   * like any sibling keys rather than holding of one referent.
   *
   * Through a join no presence companion is read yet, so a reference with
   * presence leaves takes `‹Type›‹Field›JoinedFilter` there, without `exists`
   * – or, for a lookup, which then has nothing left to name, its plain
   * filter.
   */
  function leafFilterFor(
    field: SearchField,
    owner: RootType,
    joined: boolean,
  ): GraphQLInputType {
    const nested = nestedReferenceType(schema, field);
    const presenceLeaves = joined ? [] : presenceLeavesOf(field);
    if (nested === undefined && presenceLeaves.length === 0) {
      return plainWhereFieldType(field);
    }
    const base = `${owner.name}${capitalized(field.name)}`;
    const variant =
      joined && presenceLeavesOf(field).length > 0 ? `${base}Joined` : base;
    const existing = leafFilters.get(variant);
    if (existing !== undefined) {
      return existing;
    }
    const at = `“${owner.name}.${field.name}”`;
    const where = new GraphQLInputObjectType({
      name: claimTypeName(`${variant}Where`, `the condition on ${at}`),
      description:
        nested === undefined
          ? 'Whether any referent holds a value for a leaf. Sibling keys are combined with AND.'
          : 'Sibling keys are combined with AND, and all of them must hold of the SAME entry.',
      fields: () => {
        // A lookup names one target, which declares every leaf.
        const target = referencedTargetsOf(field, schema)[0];
        return nested === undefined
          ? Object.fromEntries(
              presenceLeaves.map((leaf) => {
                const declared = fieldNamed(target, leaf);
                return [
                  leaf,
                  {
                    type: existsFilter,
                    description: declared?.description,
                    deprecationReason: declared?.deprecated,
                  },
                ];
              }),
            )
          : Object.fromEntries(
              whereFieldsOf(nested, presenceLeaves).map((leaf) => [
                leaf.name,
                {
                  type: presenceLeaves.includes(leaf.name)
                    ? presenceFilterFor(leaf, nested)
                    : whereFieldType(leaf, nested),
                  description: leaf.description,
                  deprecationReason: leaf.deprecated,
                },
              ]),
            );
      },
    });
    const ids =
      nested === undefined || labelTargetNamesOf(field, schema).length > 0;
    const created = new GraphQLInputObjectType({
      name: claimTypeName(`${variant}Filter`, `the filter on ${at}`),
      description: ids
        ? `A condition on ${at}: the ids it holds, or a condition on its referents.`
        : `A condition on one ${at} entry.`,
      isOneOf: true,
      fields: () => ({
        ...(ids && {
          in: { type: new GraphQLList(new GraphQLNonNull(iriScalar)) },
        }),
        where: { type: where },
      }),
    });
    leafFilters.set(variant, created);
    return created;
  }

  /**
   * The filter input an inline reference takes: the ids its entries hold, or a
   * condition on one entry. `@oneOf`, so a criterion stays an atom.
   *
   * The `in` arm is typed by the target the reference’s
   * {@link ReferenceStrategy.identity identity} names, so a bucket a
   * consumer clicks feeds straight back in – the same round trip an ordinary
   * facetable reference already guarantees. A reference declaring no identity
   * has no ids to filter, so it offers the `where` arm alone. Shared by every
   * reference nesting the type that counts no leaf of it
   * ({@link leafFilterFor}).
   */
  function nestedFilterFor(
    referenceType: ReferenceType,
    field: SearchField,
  ): GraphQLInputObjectType {
    const existing = nestedFilters.get(referenceType.name);
    if (existing !== undefined) {
      return existing;
    }
    const identityTargets = labelTargetNamesOf(field, schema);
    const nestedWhere = nestedWhereInputFor(referenceType);
    const created = new GraphQLInputObjectType({
      name: `${referenceType.name}Filter`,
      description:
        identityTargets.length > 0
          ? `A condition on ${referenceType.name}: the ids its entries reference, or a condition on one entry.`
          : `A condition on one ${referenceType.name} entry.`,
      isOneOf: true,
      fields: () => ({
        ...(identityTargets.length > 0 && {
          in: { type: new GraphQLList(new GraphQLNonNull(iriScalar)) },
        }),
        where: { type: nestedWhere },
      }),
    });
    nestedFilters.set(referenceType.name, created);
    return created;
  }

  /**
   * The `where` input of a Reference Type – its filterable fields and nothing
   * else. Deliberately without the `id` key every Root Type's `where` carries:
   * an entry is read, not addressed, so it has no document key to filter on
   * ({@link validateQuery} refuses one).
   */
  function nestedWhereInputFor(
    referenceType: ReferenceType,
  ): GraphQLInputObjectType {
    // Memoized by its only caller, which is memoized itself – so this is built
    // once per Reference Type however many fields nest it.
    return new GraphQLInputObjectType({
      name: `${referenceType.name}Where`,
      description:
        'Sibling keys are combined with AND, and all of them must hold of the SAME entry.',
      fields: () =>
        Object.fromEntries(
          filterableFields(referenceType).map((nestedField) => [
            nestedField.name,
            {
              type: whereFieldType(nestedField, referenceType),
              description: nestedField.description,
              deprecationReason: nestedField.deprecated,
            },
          ]),
        ),
    });
  }

  /** The filter input one field accepts, fixed by what the field keys on: a
   *  `reference` keys on identity (its target’s filter, or `IRIFilter` when it
   *  names no target), a `keyword` on literals. */
  function plainWhereFieldType(field: SearchField): GraphQLInputType {
    switch (filterOperatorFor(field)) {
      case 'in': {
        if (field.kind !== 'reference') {
          return keywordFilter;
        }
        // A lookup keys on its `target`, an idOnly/inline on its `typeName`:
        // one reading, so a filter is typed by whatever names the referent. A
        // lookup naming several targets keys on all of them, so its filter
        // is named for the set (`PersonOrOrganizationFilter`): truthful, and
        // still an `IRI` list, so coarse discovery finds it – refined
        // discovery, which resolves through one target’s own `id`, does not.
        const target = referencedTypeName(field);
        return target === undefined
          ? iriFilter
          : targetFilter(
              target,
              field.ref?.strategy === 'lookup'
                ? labelSourceNamesOf(field)
                : undefined,
            );
      }
      case 'range':
        return field.kind === 'integer'
          ? intRange
          : field.kind === 'number'
            ? floatRange
            : dateRange;
      default:
        return GraphQLBoolean;
    }
  }

  /**
   * The filter input a joinable reference to `target` takes, created once per
   * target type and shared by EVERY field pointing at it – `publisher` and
   * `creator` both resolving to `Organization` take the same
   * `OrganizationReferenceFilter`, because what it can express is a property of
   * the referenced type, not of the referring field.
   *
   * `@oneOf`, so a criterion stays an atom: filter by the ids the field holds,
   * **or** by a condition on the referent, never both in one term.
   */
  function referenceFilterFor(target: RootType): GraphQLInputObjectType {
    const existing = referenceFilters.get(target.name);
    if (existing !== undefined) {
      return existing;
    }
    const created = new GraphQLInputObjectType({
      name: `${target.name}ReferenceFilter`,
      description: `A condition on a joinable reference to ${target.name}: the ids it holds, or a condition on the referenced ${target.name} itself.`,
      isOneOf: true,
      // A thunk: the target’s own `where` may point back through further
      // joinable references (the join graph is acyclic, so this terminates).
      fields: () => ({
        // `IRI`, exactly as `‹Target›Filter` types it: this arm asks the same
        // question that filter asks – which of the target’s ids the field
        // holds – so it must accept the same variable a consumer declares
        // `[IRI!]` for. Typing it `String` here would make the join arm the
        // one place identity is not `IRI`-keyed.
        in: { type: new GraphQLList(new GraphQLNonNull(iriScalar)) },
        where: { type: whereInputFor(target, true) },
      }),
    });
    referenceFilters.set(target.name, created);
    return created;
  }

  /**
   * One key per filterable field (plus the undeclared `id`), each typed by its
   * OWN kind – so the operator a key accepts is fixed by the field it names,
   * and a range on a keyword field cannot be written at all. This is the
   * single vocabulary every level of `where` is built from: the same keys
   * appear on the clause and on a criterion, so a field is never named a
   * second way.
   *
   * `joined` leaves presence out: no join reads a presence companion yet
   * (`joined-presence`), so a `where` reached through a join offers no
   * `exists`, and a field declaring presence alone no key at all.
   */
  function fieldKeys(
    searchType: RootType,
    joined: boolean,
  ): Record<string, GraphQLInputFieldConfig> {
    const fields: Record<string, GraphQLInputFieldConfig> = {
      // Typed self-referentially – `TermWhere.id: TermFilter` – so a consumer
      // can resolve “the collection I am browsing” to “the filter type that
      // accepts its IRIs”, which is what makes the refined discovery strategy
      // work without hardcoding a single domain name.
      [ID_FIELD]: { type: targetFilter(searchType.name) },
    };
    for (const field of whereFieldsOf(searchType)) {
      if (joined && field.filterable !== true) {
        continue;
      }
      fields[field.name] = {
        type:
          field.presence === true && !joined
            ? presenceFilterFor(field, searchType)
            : whereFieldType(field, searchType, joined),
        description: field.description,
        deprecationReason: field.deprecated,
      };
    }
    return fields;
  }

  /**
   * The `where` input of one root type, created once and shared: it is both the
   * argument of that type’s own query field and – through a
   * {@link referenceFilterFor} – the shape a *joined* condition on it takes
   * from another type. One input either way, so the vocabulary a consumer
   * learns for `datasets(where: …)` is the same one they write inside
   * `creativeWorks(where: { dataset: { where: … } })`.
   *
   * The one exception is presence, which no join reads yet: a type declaring
   * it – on a field or on an inline reference’s leaves – is reached through a
   * join by `‹Type›JoinedWhere`, the same input without `exists`
   * ({@link fieldKeys}). A type declaring none shares one input.
   */
  function whereInputFor(
    searchType: RootType,
    joined = false,
  ): GraphQLInputObjectType {
    if (
      joined &&
      !searchType.fields.some(
        (field) =>
          field.presence === true || presenceLeavesOf(field).length > 0,
      )
    ) {
      return whereInputFor(searchType);
    }
    const prefix = joined ? `${searchType.name}Joined` : searchType.name;
    const key = joined ? `joined:${searchType.name}` : searchType.name;
    const existing = whereInputs.get(key);
    if (existing !== undefined) {
      return existing;
    }
    // A criterion is an ATOM: exactly one field, enforced by `@oneOf`. That is
    // what keeps `where` a flat conjunction of disjunctions – a criterion that
    // could carry two keys would be a conjunction nested inside an `or`, and
    // skip-own-filter (ADR 5) has no answer for a clause buried inside another.
    // Created here rather than on its own, because it exists for exactly one
    // `where` and shares its memoization.
    const criterionInput = new GraphQLInputObjectType({
      name: `${prefix}Criterion`,
      description:
        'A condition on exactly one field. Used inside `or`, where the criteria are alternatives.',
      isOneOf: true,
      fields: () => fieldKeys(searchType, joined),
    });
    const orKey: GraphQLInputFieldConfig = {
      type: new GraphQLList(new GraphQLNonNull(criterionInput)),
      description:
        'A disjunction: a document matches when ANY of these criteria holds. Combined with the sibling keys by AND, so it widens across fields without widening the query as a whole.',
    };
    // `and` carries further `Where`s rather than a separate clause type. Safe to
    // be recursive: a conjunction inside a conjunction FLATTENS, and the one
    // shape that would not – an `and` inside an `or` – is unreachable, because
    // `or` holds only `@oneOf` criteria. So `where` stays a flat conjunction of
    // disjunctions at any nesting depth, and a reader meets one input type
    // instead of two near-identical ones.
    const created: GraphQLInputObjectType = new GraphQLInputObjectType({
      name: `${prefix}Where`,
      description:
        'Sibling keys are combined with AND. Use `or` for a disjunction, and `and` when a query needs more than one of them.',
      fields: () => ({
        ...fieldKeys(searchType, joined),
        [OR_KEY]: orKey,
        [AND_KEY]: {
          type: new GraphQLList(new GraphQLNonNull(created)),
          description:
            'Further groups of conditions, all of which apply. The way to carry a second `or` disjunction alongside the first.',
        },
      }),
    });
    whereInputs.set(key, created);
    return created;
  }

  /** The root query field for one {@link RootType}, with its derived types. */
  function rootField(
    searchType: RootType,
    typeOptions: SearchTypeOptions | undefined,
  ): GraphQLFieldConfig<Source, SearchContext> {
    const typeName = searchType.name;

    const outputType = new GraphQLObjectType({
      name: typeName,
      description: typeDescription(searchType),
      fields: () => {
        const fields: Record<
          string,
          GraphQLFieldConfig<Source, SearchContext>
        > = {
          id: { type: new GraphQLNonNull(iriScalar) },
        };
        for (const field of outputFields(searchType)) {
          fields[field.name] = outputFieldConfig(field);
        }
        return fields;
      },
    });

    // Every type is filterable on `id`, so the input always has at least one
    // field and always exists – no type is unaddressable by IRI, whatever it
    // declares. It may already have been created as a joined type’s filter
    // shape; `whereInputFor` hands back the same instance either way.
    const whereInput = whereInputFor(searchType);

    const sortValues: GraphQLEnumValueConfigMap = {
      RELEVANCE: { value: 'relevance' },
    };
    for (const field of sortableFields(searchType)) {
      sortValues[screamingSnake(field.name)] = {
        value: field.name,
        deprecationReason: field.deprecated,
      };
    }
    const sortField = new GraphQLEnumType({
      name: `${typeName}SortField`,
      values: sortValues,
    });
    const orderByInput = new GraphQLInputObjectType({
      name: `${typeName}OrderBy`,
      fields: {
        field: { type: new GraphQLNonNull(sortField) },
        direction: {
          type: new GraphQLNonNull(sortDirection),
          defaultValue: 'desc',
        },
      },
    });

    // Keyed facets object: one field per facetable field, typed by its kind
    // (numeric fields → a ‹Kind›RangeFacet, or ‹Kind›BinnedRangeFacet with
    // bins; boolean fields → [BooleanBucket!], reference fields →
    // IRIFacet, else ValueFacet). Only the selected
    // fields are resolved (GraphQL prunes the rest), so the selection IS the
    // request; the batching into one engine dispatch lives in facet-batch.ts,
    // and skip-own-filter in the engine.
    // Like `where`, omitted entirely for a type with no facetable fields (a
    // GraphQL object type must have at least one field).
    const facets = facetsOf(searchType, schema);
    const facetsType =
      facets.length === 0 ? undefined : facetsTypeFor(typeName, facets);

    const resultType = new GraphQLObjectType({
      name: `${typeName}SearchResult`,
      fields: {
        items: { type: nonNullListOf(outputType) },
        pagination: { type: new GraphQLNonNull(paginationType) },
        // Resolved lazily, per selected key (skip-own-filter); the result object
        // (which carries the per-request facet loader) is the facets source.
        ...(facetsType && {
          facets: {
            type: new GraphQLNonNull(facetsType),
            resolve: (source: Source) => source,
          },
        }),
      },
    });

    return {
      type: new GraphQLNonNull(resultType),
      // One search; the lookups and facets selected below add their own.
      extensions: costExtensions(operationCost),
      args: {
        query: {
          type: GraphQLString,
          description: 'Free-text query. Omit it to browse by filter alone.',
        },
        where: {
          type: whereInput,
          description: 'Conditions every result must satisfy.',
        },
        orderBy: {
          type: orderByInput,
          description:
            'Sort order. Defaults to relevance for a free-text query.',
        },
        page: {
          type: GraphQLInt,
          defaultValue: 1,
          // The bound in the SDL, so the playground’s own documentation
          // answers “how large may a page be?” before a request has to fail
          // to say it.
          description: '1-based page number; at least 1.',
        },
        perPage: {
          type: GraphQLInt,
          defaultValue: 20,
          description: `Results per page, between 0 and ${maxPerPage}. Use 0 for a facet-only query: no results are fetched, and the facet counts still come back.`,
        },
      },
      resolve: async (_source, args, context: SearchContext, info) => {
        const built = argsToQuery(
          args as QueryArgs,
          context,
          searchType,
          maxPerPage,
          joins,
          schema,
        );
        // What the client selected decides what each lookup fetches, so the
        // engine carries the referent fields this query asked for and no more.
        const resolve = projectionFor(info, searchType, schema);
        const withDefaults = (query: SearchQuery) =>
          typeOptions?.queryDefaults
            ? typeOptions.queryDefaults(query, context)
            : query;
        const finalQuery = withDefaults(built);
        // What a range facet’s `all` extent is computed over: no filter and no
        // text of the caller’s, but the deployment’s policy still applied, so
        // the bounds never reach documents no query can return.
        const unfilteredQuery = (locale: string) =>
          withDefaults({
            where: [],
            orderBy: [],
            limit: 0,
            offset: 0,
            facets: [],
            locale,
          });
        // Items + total only; facets are resolved lazily per selected key.
        const result = await context.engine.search(searchType, {
          ...finalQuery,
          // A `queryDefaults` policy may add its own projection; the selection
          // set is what the caller actually asked for, so it wins.
          resolve: resolve ?? finalQuery.resolve,
          facets: [],
        });
        return {
          items: result.hits.map((hit) => ({ id: hit.id, ...hit.document })),
          pagination: {
            total: result.total,
            page: pageForOffset(finalQuery.offset, finalQuery.limit),
            perPage: finalQuery.limit,
          },
          // Carried for the facet field resolvers (see facet-batch.ts).
          loadFacet: createFacetLoader(
            context.engine,
            searchType,
            finalQuery,
            unfilteredQuery(built.locale),
            context.onFacetError,
          ),
        };
      },
    };
  }

  /**
   * The keyed facets object for one type (only called with ≥ 1 facet): one
   * key per field anything is counted on. A field counting only its own values
   * keeps its plain facet type (`IRIFacet`, `ValueFacet`, a range facet, a
   * boolean bucket list). A field counting more – whether it holds a value,
   * or a leaf of its referents – gets one object of its own,
   * `‹Type›‹Field›Facet`, holding everything counted on it
   * ({@link fieldFacetFor}).
   */
  function facetsTypeFor(
    typeName: string,
    facets: readonly FacetDeclaration[],
  ): GraphQLObjectType {
    const groups = new Map<string, FacetGroup>();
    for (const facet of facets) {
      const owner = facet.reference ?? facet.field;
      const name = owner.name;
      const group: FacetGroup = groups.get(name) ?? {
        owner,
        leaves: new Map(),
      };
      groups.set(name, group);
      if (facet.reference !== undefined) {
        const leaf = group.leaves.get(facet.field.name) ?? {};
        group.leaves.set(facet.field.name, leaf);
        if (facet.presence === true) {
          leaf.presence = facet;
        } else {
          leaf.values = facet;
        }
      } else if (facet.presence === true) {
        group.presence = facet;
      } else {
        group.values = facet;
      }
    }
    return new GraphQLObjectType({
      name: `${typeName}Facets`,
      fields: () =>
        Object.fromEntries(
          [...groups].map(([name, group]) => [
            name,
            {
              ...(group.presence === undefined && group.leaves.size === 0
                ? valueFacetFieldFor(group.values as FacetDeclaration)
                : fieldFacetFor(`${typeName}${capitalized(name)}`, group)),
              deprecationReason: group.owner.deprecated,
            },
          ]),
        ),
    });
  }

  /**
   * The facet object of a field counting more than its own values, typed
   * `‹Base›Facet` (`WorkContentLocationFacet`, `WorkDateCreatedFacet`): its
   * own values in `buckets` and `totalValues` – or, for a numeric field, its
   * range facet’s `all`, `matching` and `buckets` – capped by the field’s
   * `limit`; `exists` for its presence; and one key per leaf of its
   * referents, which is a plain facet type again for a leaf counting only its
   * values, and `‹Base›‹Leaf›Facet` for one whose presence is counted.
   */
  function fieldFacetFor(
    baseName: string,
    group: FacetGroup,
  ): GraphQLFieldConfig<Source, SearchContext> {
    const values = group.values;
    const range = values !== undefined && isRangeFacet(values.field);
    const limited = values !== undefined && !range;
    const fields: Record<
      string,
      GraphQLFieldConfig<Source, SearchContext>
    > = {};
    if (values !== undefined && range) {
      assertIntBinBounds(values.name, values.field as NumericField);
      // Each part is charged as the facet key it stands in for is – `all`
      // already is, a facet query of its own.
      const rangeFields = rangeFacetTypeFor(
        values.field as NumericField,
      ).toConfig().fields;
      for (const [name, rangeField] of Object.entries(rangeFields)) {
        fields[name] = {
          ...rangeField,
          extensions: { ...facetCost, ...rangeField.extensions },
        };
      }
    } else if (values !== undefined) {
      Object.assign(fields, valueFieldsFor(values));
    }
    if (group.presence !== undefined) {
      fields.exists = existsFieldFor(group.presence);
    }
    for (const [leafName, leaf] of group.leaves) {
      // Every leaf entry holds at least one of the two.
      const owner = (leaf.values ?? leaf.presence)?.field as SearchField;
      fields[leafName] = {
        ...(leaf.presence === undefined
          ? valueFacetFieldFor(leaf.values as FacetDeclaration)
          : fieldFacetFor(`${baseName}${capitalized(leafName)}`, {
              owner,
              values: leaf.values,
              presence: leaf.presence,
              leaves: new Map(),
            })),
        deprecationReason: owner.deprecated,
      };
    }
    const name = `${baseName}Facet`;
    return {
      type: new GraphQLNonNull(
        new GraphQLObjectType({
          name: claimTypeName(name, `the facet object of “${baseName}”`),
          fields,
        }),
      ),
      ...(limited && {
        args: valueArgumentsFor(values as FacetDeclaration),
        // Its `buckets` and `totalValues` are charged below; a query adds
        // its own requests.
        extensions: queryCostFor(values as FacetDeclaration, 0),
      }),
      // Resolved synchronously, so what its keys load lands in the same batch
      // as the sibling facets. A range facet’s keys read `load`.
      resolve: (source: Source, args: ValueFacetArguments) => ({
        loadFacet: source.loadFacet,
        limit: limited ? checkedLimit(args.limit) : undefined,
        query: limited ? facetQueryText(args.query ?? undefined) : undefined,
        ...(range && {
          load: (scope: FacetScope) =>
            (source.loadFacet as FacetLoader)(
              (values as FacetDeclaration).name,
              scope,
            ),
        }),
      }),
    };
  }

  /** A field counting only its own values, typed by its kind, as the facets
   *  object has always served it. */
  function valueFacetFieldFor(
    facet: FacetDeclaration,
  ): GraphQLFieldConfig<Source, SearchContext> {
    const { name, field } = facet;
    // The batching into one engine dispatch and the degrade-to-empty error
    // handling live in the loader (facet-batch.ts).
    if (isRangeFacet(field)) {
      assertIntBinBounds(name, field);
      return {
        type: new GraphQLNonNull(rangeFacetTypeFor(field)),
        extensions: facetCost,
        // Resolved synchronously, so the scopes its fields load land in the
        // same batch as the sibling facets.
        resolve: (source: Source) => ({
          load: (scope: FacetScope) =>
            (source.loadFacet as FacetLoader)(name, scope),
        }),
      };
    }
    if (field.kind === 'boolean') {
      // Two values at most: nothing to cap and nothing to total.
      return {
        type: nonNullListOf(booleanBucket),
        extensions: facetCost,
        resolve: async (source: Source) =>
          (await (source.loadFacet as FacetLoader)(name, 'matching')).buckets,
      };
    }
    return {
      type: new GraphQLNonNull(
        field.kind === 'reference' ? iriFacet : valueFacet,
      ),
      extensions: queryCostFor(facet, 1),
      args: valueArgumentsFor(facet),
      resolve: (source: Source, args: ValueFacetArguments) =>
        valueFacetOf(
          source,
          facet,
          checkedLimit(args.limit),
          facetQueryText(args.query ?? undefined),
        ),
    };
  }

  /** A value facet’s arguments: `limit`, and `query` on a facet whose values
   *  are text someone can type – a literal one, or a reference whose values
   *  have labels ({@link isQueryableFacet}). */
  function valueArgumentsFor(
    facet: FacetDeclaration,
  ): Record<string, GraphQLArgumentConfig> {
    return {
      limit: limitArgument,
      ...(isQueryableFacet(facet, schema) && {
        query: {
          type: GraphQLString,
          description:
            facet.field.kind !== 'reference'
              ? 'Only the values matching this text, counted as without it and capped at `limit`. A selected value that does not match is left out. Text without a letter or digit is no query.'
              : facetMatchField(facet, schema) === undefined
                ? 'Only the values whose referent matches this text – by its label, alternate names or whatever else a search of its type matches – counted as without it and capped at `limit`. A selected value that does not match is left out. Text without a letter or digit is no query.'
                : 'Only the values whose referent matches this text – by the label each document states for it – counted as without it and capped at `limit`. A selected value that does not match is left out. Text without a letter or digit is no query.',
        },
      }),
    };
  }

  /** What a value facet costs on top of `own`: under a query on a reference
   *  facet, one more per search that finds its candidates – one of the
   *  documents’ stored labels, or one per target type where they store none –
   *  covering the request that counts them too. */
  function queryCostFor(
    facet: FacetDeclaration,
    own: number,
  ): GraphQLFieldExtensions<unknown, unknown> {
    if (facet.field.kind !== 'reference' || !isQueryableFacet(facet, schema)) {
      return costExtensions(own * operationCost);
    }
    return facetQueryCostExtensions(
      own,
      facetMatchField(facet, schema) === undefined
        ? labelTargetNamesOf(facet.field, schema).length
        : 1,
    );
  }

  /**
   * A value facet’s `buckets` and `totalValues`, read through the loader.
   * `IRI`-keyed buckets for a reference, literal keys otherwise: the reference
   * test {@link whereFieldType} applies, so a bucket and the filter it feeds
   * cannot disagree about what the field keys on.
   */
  async function valueFacetOf(
    source: Source,
    facet: FacetDeclaration,
    limit: number | undefined,
    query: string | undefined,
  ): Promise<{ buckets: readonly FacetBucket[]; totalValues: number | null }> {
    const { buckets, totalValues } = await (source.loadFacet as FacetLoader)(
      facet.name,
      'matching',
      limit,
      query,
    );
    return {
      // A bucket keyed on something that is not an IRI is not a selection key
      // – it cannot be sent back as the filter that selects it – so it is
      // dropped rather than served under `IRI`. Dropping, not throwing:
      // `value: IRI!` sits inside a chain of non-nulls up to the root field,
      // so a raising coercion here would null the WHOLE response and take
      // `items` with it, which is exactly what facet-batch.ts’s degradation
      // contract forbids a supplementary sidebar count from doing.
      buckets:
        facet.field.kind === 'reference'
          ? buckets.filter(
              (bucket) =>
                typeof bucket.value === 'string' && isAbsoluteIri(bucket.value),
            )
          : buckets,
      totalValues: totalValues ?? null,
    };
  }

  /** `buckets` and `totalValues` of a field’s own values, inside its facet
   *  object, capped by the `limit` the field took ({@link fieldFacetFor}). */
  function valueFieldsFor(
    facet: FacetDeclaration,
  ): Record<string, GraphQLFieldConfig<Source, SearchContext>> {
    const shape = (
      facet.field.kind === 'reference' ? iriFacet : valueFacet
    ).toConfig().fields;
    const read = (source: Source) =>
      valueFacetOf(
        source,
        facet,
        source.limit as number | undefined,
        source.query as string | undefined,
      );
    return {
      buckets: {
        ...shape.buckets,
        extensions: facetCost,
        resolve: async (source: Source) => (await read(source)).buckets,
      },
      totalValues: {
        ...shape.totalValues,
        extensions: facetCost,
        resolve: async (source: Source) => (await read(source)).totalValues,
      },
    };
  }

  /** `exists`: the documents that hold a value – for a leaf, with a referent
   *  that holds one – and the documents that hold none. */
  function existsFieldFor(
    facet: FacetDeclaration,
  ): GraphQLFieldConfig<Source, SearchContext> {
    return {
      type: nonNullListOf(booleanBucket),
      extensions: facetCost,
      description:
        facet.reference === undefined
          ? `Documents that hold a value for “${facet.field.name}”, and documents that hold none.`
          : `Documents with a referent that holds a value for “${facet.field.name}”, and documents with none.`,
      resolve: async (source: Source) =>
        (await (source.loadFacet as FacetLoader)(facet.name, 'matching'))
          .buckets,
    };
  }

  /** A value facet’s `limit` argument, between 1 and `maxFacetLimit`. */
  function checkedLimit(limit: number | null | undefined): number | undefined {
    const checked = limit ?? undefined;
    if (checked !== undefined && (checked < 1 || checked > maxFacetLimit)) {
      throw userError(
        `limit must be between 1 and ${maxFacetLimit}; got ${checked}.`,
      );
    }
    return checked;
  }

  const queryFields: Record<
    string,
    GraphQLFieldConfig<Source, SearchContext>
  > = {};
  for (const searchType of schema.values()) {
    const typeOptions = options.types?.[searchType.name];
    const typeName = searchType.name;
    const queryField =
      typeOptions?.queryField ??
      `${typeName.charAt(0).toLowerCase()}${typeName.slice(1)}s`;
    if (queryField in queryFields) {
      throw new Error(
        `Duplicate root query field “${queryField}”; set queryField to disambiguate.`,
      );
    }
    queryFields[queryField] = rootField(searchType, typeOptions);
  }

  return new GraphQLSchema({
    query: new GraphQLObjectType({ name: 'Query', fields: queryFields }),
    // An interface's implementations are reachable only through it, so they
    // are listed explicitly; every other reference type is reachable already
    // and listing it twice is harmless.
    types: [
      ...referenceTypes.values(),
      ...interfaceTypes.values(),
      ...unresolvedTypes,
    ],
  });
}

/**
 * The SDL of the built schema. Not a shipped artifact – a consumer uses it for an
 * optional CI snapshot test over its own schema, catching accidental breaking
 * changes to its frozen contract (including a `buildGraphQLSchema` change in a
 * future version of this library silently altering it).
 */
export function printGraphQLSchema(
  schema: SearchSchema,
  options: BuildGraphQLSchemaOptions = {},
): string {
  return printSchema(buildGraphQLSchema(schema, options));
}

interface QueryArgs {
  readonly query?: string;
  readonly where?: Record<string, unknown>;
  readonly orderBy?: { field: string; direction: 'asc' | 'desc' };
  readonly page?: number;
  readonly perPage?: number;
}

/** Pure args → {@link SearchQuery} mapping. Rejects out-of-bounds paging
 *  (`page < 1`, `perPage` outside `1..maxPerPage`) with a clear error – a
 *  negative offset or an unbounded page size must not reach the engine. */
function argsToQuery(
  args: QueryArgs,
  context: SearchContext,
  searchType: RootType,
  maxPerPage: number,
  joins: JoinGraph,
  schema: SearchSchema,
): SearchQuery {
  const perPage = args.perPage ?? 20;
  const page = args.page ?? 1;
  if (page < 1) {
    throw userError(`page must be at least 1; got ${page}.`);
  }
  // perPage: 0 is a legitimate facet-only query (no hits, page pins to 1).
  if (perPage < 0 || perPage > maxPerPage) {
    throw userError(
      `perPage must be between 0 and ${maxPerPage}; got ${perPage}.`,
    );
  }
  const query: SearchQuery = {
    text: args.query,
    where: whereToFilters(args.where, searchType, joins, schema),
    orderBy: args.orderBy
      ? [{ field: args.orderBy.field, direction: args.orderBy.direction }]
      : [],
    limit: perPage,
    offset: (page - 1) * perPage,
    // Facets are requested per-key by the facets resolver, not via an arg.
    facets: [],
    locale: context.acceptLanguage[0] ?? 'und',
  };
  // The port refuses what no GraphQL type rules out, such as a range that ends
  // before it starts. Its error would be masked as internal, so the caller’s
  // query is validated here and the port’s reason handed back as theirs.
  try {
    assertValidQuery(query, searchType, schema, joins);
  } catch (error) {
    throw userError((error as Error).message);
  }
  return query;
}

/**
 * Compile one `Where` input into the flat conjunction of disjunctions the IR
 * holds, at `on` hops out from the searched type (`[]` at the top level).
 *
 * A **joined** key carrying `where` recurses with the path extended by that
 * key, and its clauses join this list – exactly how `and` already flattens. The
 * result is still flat: the nesting lives in each criterion’s `on` path, never
 * in the clause structure, so skip-own-filter (ADR 5) still scans one level.
 */
function whereToFilters(
  where: Record<string, unknown> | undefined,
  searchType: SearchType,
  joins: JoinGraph,
  schema: SearchSchema,
  on: readonly string[] = [],
): Filter[] {
  // `== null` deliberately: an explicit `where: null` is as absent as an omitted
  // one, and reading keys off it would throw.
  if (where == null) {
    return [];
  }
  const filters: Filter[] = [];
  // Sibling field keys AND, so each becomes a one-criterion filter of its own,
  // while `or` becomes a SINGLE filter carrying every alternative. That is the
  // whole AND/OR mapping: which bucket a criterion lands in, never a combinator
  // inferred from how deeply it is nested.
  for (const entry of keyEntriesOf(where, searchType, joins, schema)) {
    // A lookup’s presence leaves are recorded on this document, so each key
    // of its `where` is a criterion of its own, ANDed like sibling keys.
    if ('leafPresence' in entry) {
      filters.push(
        ...entry.leafPresence.map((criterion) =>
          filterOn(withPath(criterion, on)),
        ),
      );
      continue;
    }
    if ('nested' in entry) {
      // A NESTING hop welds: every condition inside one edge's `where` must
      // hold of the SAME entry, which is the whole point of indexing an edge.
      // Written as separate criteria they would be satisfiable by different
      // entries – the parallel-array answer, silently wider than what was
      // asked. A JOIN hop keeps recursing: those conditions are about another
      // document, where there is nothing to weld them to.
      if (entry.target.class === undefined) {
        const welded = weldedCriterionOf(entry, joins, schema, on);
        if (welded !== undefined) {
          filters.push(filterOn(welded));
        }
        continue;
      }
      filters.push(
        ...whereToFilters(entry.nested, entry.target, joins, schema, [
          ...on,
          entry.name,
        ]),
      );
      continue;
    }
    filters.push(filterOn(withPath(entry.criterion, on)));
  }
  const alternatives = (
    (where[OR_KEY] as readonly Record<string, unknown>[] | null) ?? []
  ).flatMap((criterion) =>
    criteriaOf(criterion, searchType, joins, schema, on),
  );
  if (alternatives.length > 0) {
    filters.push({ or: alternatives });
  }
  // `and` carries further groups, each contributing its own filters – which is
  // how a query states a second `or` alongside the first. Recursing keeps the
  // result flat: nested conjunctions collapse into this one list, and an `and`
  // can never sit inside an `or` (which holds only criteria).
  for (const nested of (where[AND_KEY] as
    readonly Record<string, unknown>[] | null) ?? []) {
    filters.push(...whereToFilters(nested, searchType, joins, schema, on));
  }
  return filters;
}

/**
 * The one criterion an edge's `where` compiles to: its conditions welded to a
 * single entry.
 *
 * Every key of that `where` becomes a condition. It carries no `or`/`and` of
 * its own – `‹Edge›Where` declares neither, so the surface rejects them before
 * a resolver runs: a disjunction inside a weld is not a weld, and the flat IR
 * has nowhere to put one. `undefined` when the `where` states nothing, which
 * constrains nothing and so contributes no clause.
 *
 * `exists` on a presence leaf is the root document’s, not one entry’s, so it
 * is welded to nothing else: beside another key it is refused, naming the
 * rewrite into two conditions.
 */
function weldedCriterionOf(
  entry: {
    readonly name: string;
    readonly nested: Record<string, unknown>;
    readonly target: SearchType;
    readonly presenceLeaves: readonly string[];
  },
  joins: JoinGraph,
  schema: SearchSchema,
  on: readonly string[],
): Criterion | undefined {
  // Every entry here is a plain criterion, and can only be: a hop needs either
  // a joinable reference (`joins.resolve` answers nothing from a Reference
  // Type) or a filterable inline one (refused inside a Reference Type, with or
  // without an `identity`). So there is nothing to skip.
  const conditions = keyEntriesOf(
    entry.nested,
    entry.target,
    joins,
    schema,
    entry.presenceLeaves,
  ).map((nested) => (nested as { readonly criterion: Criterion }).criterion);
  const presence = conditions.find((condition) => 'exists' in condition);
  if (presence !== undefined && conditions.length > 1) {
    const other = conditions.find((condition) => condition !== presence)
      ?.field as string;
    throw userError(
      `“${entry.name}” welds “exists” on “${presence.field}” to “${other}” on one entry, but whether any entry holds a value for “${presence.field}” is recorded per document, not per entry. Write each as its own condition – and: [{ ${entry.name}: { where: { ${presence.field}: { exists: ${String((presence as { exists: boolean }).exists)} } } } }, { ${entry.name}: { where: { ${other}: … } } }].`,
    );
  }
  return conditions.length === 0
    ? undefined
    : withPath({ field: entry.name, entry: conditions }, on);
}

/** A criterion with its join path attached, or unchanged at the top level –
 *  so an ordinary query’s IR is byte-for-byte what it was. */
function withPath(criterion: Criterion, on: readonly string[]): Criterion {
  return on.length === 0 ? criterion : { ...criterion, on };
}

/**
 * The criteria a keyed object carries, in declaration order, `on` hops out. A
 * `Criterion` is `@oneOf`, so it yields exactly one; a `Where` yields one per
 * field key it sets.
 *
 * A joined key carrying `where` is compiled through {@link whereToFilters} and
 * must come back as exactly ONE one-criterion clause. Anything else – two field
 * keys, an `or`, an `and` – is a conjunction, and a conjunction cannot sit
 * inside the `or` this feeds (ADR 18’s flat IR has nowhere to put it), so it is
 * rejected with the rewrite that expresses it instead.
 */
function criteriaOf(
  keyed: Record<string, unknown>,
  searchType: SearchType,
  joins: JoinGraph,
  schema: SearchSchema,
  on: readonly string[] = [],
): Criterion[] {
  const criteria: Criterion[] = [];
  for (const entry of keyEntriesOf(keyed, searchType, joins, schema)) {
    if ('criterion' in entry) {
      criteria.push(withPath(entry.criterion, on));
      continue;
    }
    // A lookup’s `where` ANDs its keys, so in an `or` alternative it must set
    // exactly one, as a joined condition must.
    if ('leafPresence' in entry) {
      const [only, ...more] = entry.leafPresence;
      if (only === undefined) {
        throw userError(
          `The condition on “${entry.name}” states no criterion, so it constrains nothing – and an “or” alternative that constrains nothing would make the whole disjunction match everything. Give it a condition, or leave the alternative out.`,
        );
      }
      if (more.length > 0) {
        throw userError(
          `The condition on “${entry.name}” states more than one criterion, so it is a conjunction – which cannot sit inside an “or”. Write one “or” alternative per criterion, or move the conjunction into “and”.`,
        );
      }
      criteria.push(withPath(only, on));
      continue;
    }
    // A NESTING hop welds, in an `or` alternative exactly as anywhere else –
    // and it is the one place a weld belongs most naturally, since a welded
    // criterion IS an atom. Compiled as separate joined criteria it would be
    // rejected below as “a conjunction inside an or”, which is precisely the
    // thing welding avoids.
    if (entry.target.class === undefined) {
      const welded = weldedCriterionOf(entry, joins, schema, on);
      if (welded !== undefined) {
        criteria.push(welded);
      }
      continue;
    }
    const path = [...on, entry.name];
    const nested = whereToFilters(
      entry.nested,
      entry.target,
      joins,
      schema,
      path,
    );
    const [only] = nested;
    // An `or` alternative must be exactly one criterion. Empty and
    // more-than-one are opposite mistakes, so they are named separately rather
    // than sharing a message that fits only one of them.
    if (only === undefined) {
      throw new Error(
        `The joined condition on “${entry.name}” states no criterion, so it constrains nothing – and an “or” alternative that constrains nothing would make the whole disjunction match everything. Give it a condition, or leave the alternative out.`,
      );
    }
    if (nested.length !== 1 || only.or.length !== 1) {
      throw new Error(
        `The joined condition on “${entry.name}” states more than one criterion, so it is a conjunction – which cannot sit inside an “or”. Write one “or” alternative per criterion, or move the conjunction into “and”.`,
      );
    }
    criteria.push(only.or[0]);
  }
  return criteria;
}

/** One key of a `Where`/`Criterion` input, compiled: a leaf criterion, a
 *  lookup’s presence-leaf criteria, or a joined or nested `where` to recurse
 *  into. */
type KeyEntry =
  | { readonly criterion: Criterion }
  | {
      readonly name: string;
      // One criterion per presence leaf the lookup’s `where` sets, each on
      // the root document’s companion.
      readonly leafPresence: readonly Criterion[];
    }
  | {
      readonly name: string;
      readonly nested: Record<string, unknown>;
      // A Root Type for a JOIN hop, a Reference Type for a NESTING hop. Both
      // extend the `on` path the same way; only the compiler tells them apart.
      readonly target: SearchType;
      // The presence leaves of a NESTING hop’s reference, whose keys in the
      // entry’s `where` take `exists`; none for a join.
      readonly presenceLeaves: readonly string[];
    };

/**
 * The field keys a keyed input sets, in declaration order. `id` is read first:
 * no type declares it, so the field loop never sees it.
 *
 * A joinable reference takes a `‹Target›ReferenceFilter` rather than a plain
 * `StringFilter`, and its two `@oneOf` arms mean different things: `in` filters
 * by the ids the field itself holds – no join, the same membership every other
 * reference gets – while `where` states a condition on the referent and yields
 * a nested entry the caller walks into.
 */
function keyEntriesOf(
  keyed: Record<string, unknown>,
  searchType: SearchType,
  joins: JoinGraph,
  schema: SearchSchema,
  presenceLeaves: readonly string[] = [],
): KeyEntry[] {
  const entries: KeyEntry[] = [];
  const id = keyed[ID_FIELD] as { in?: string[] } | undefined | null;
  if (id !== undefined && id !== null) {
    entries.push({ criterion: { field: ID_FIELD, in: id.in ?? [] } });
  }
  for (const field of whereFieldsOf(searchType, presenceLeaves)) {
    const value = keyed[field.name];
    if (value === undefined || value === null) {
      continue;
    }
    if (field.presence === true || presenceLeaves.includes(field.name)) {
      const presence = presenceCriterionOf(field.name, value);
      if (presence !== undefined) {
        entries.push({ criterion: presence });
        continue;
      }
      if (field.filterable !== true) {
        continue;
      }
    }
    const nested = (value as { where?: Record<string, unknown> | null }).where;
    // A lookup’s `where` names its presence leaves, each a plain criterion on
    // the root document’s companion – no entry, and no join.
    if (
      !isInlineReference(field) &&
      presenceLeavesOf(field).length > 0 &&
      nested !== undefined &&
      nested !== null
    ) {
      entries.push({
        name: field.name,
        leafPresence: presenceLeavesOf(field).flatMap((leaf): Criterion[] => {
          const exists = (nested[leaf] as { exists?: boolean | null } | null)
            ?.exists;
          return exists === undefined || exists === null
            ? []
            : [{ field: field.name, leaf, exists }];
        }),
      });
      continue;
    }
    // Both hop kinds take the same `@oneOf` input – `in` (the ids this field
    // holds) or `where` (a condition one hop out) – so both are read here, and
    // only what they resolve to differs: another collection, or this
    // document's own entries.
    const target =
      nestedReferenceType(schema, field) ??
      joins.resolve(searchType, [field.name]);
    if (target !== undefined && nested !== undefined && nested !== null) {
      entries.push({
        name: field.name,
        nested,
        target,
        presenceLeaves: presenceLeavesOf(field),
      });
      continue;
    }
    switch (filterOperatorFor(field)) {
      case 'in':
        entries.push({
          criterion: {
            field: field.name,
            in: (value as { in?: string[] }).in ?? [],
          },
        });
        break;
      case 'range': {
        const range = value as { min?: number | string; max?: number | string };
        entries.push({
          criterion: {
            field: field.name,
            range: { min: range.min, max: range.max },
          },
        });
        break;
      }
      default:
        entries.push({
          criterion: { field: field.name, is: value as boolean },
        });
    }
  }
  return entries;
}

/** The fields a `where` input carries a key for, in declaration order: the
 *  `filterable` ones, and those declaring presence – or, for a reference
 *  type’s `where`, named among the presence leaves of the references nesting
 *  it – which take `exists` whether or not they are filterable. */
function whereFieldsOf(
  searchType: SearchType,
  presenceLeaves: readonly string[] = [],
): readonly SearchField[] {
  return searchType.fields.filter(
    (field) =>
      field.filterable === true ||
      field.presence === true ||
      presenceLeaves.includes(field.name),
  );
}

/**
 * The `exists` criterion one key of a presence field sets, or `undefined`
 * when it sets no `exists` – `null` reads as unset, like every other key. An
 * `exists` beside another key of the same input is refused: the criterion is
 * an atom, and the two ask different questions, so the caller says which by
 * writing each as its own condition.
 */
function presenceCriterionOf(
  name: string,
  value: unknown,
): Criterion | undefined {
  const { exists, ...others } = value as Record<string, unknown>;
  if (exists === undefined || exists === null) {
    return undefined;
  }
  const also = Object.keys(others).filter(
    (key) => others[key] !== undefined && others[key] !== null,
  );
  if (also.length > 0) {
    throw userError(
      `“${name}” sets “exists” together with ${also
        .map((key) => `“${key}”`)
        .join(
          ' and ',
        )}, which ask different questions of one field. Write each as its own condition – and: [{ ${name}: { exists: ${String(exists)} } }, { ${name}: { ${also[0]}: … } }] – or drop “exists”: any other condition already matches only documents that hold a value.`,
    );
  }
  return { field: name, exists: exists as boolean };
}

/** A facet’s stored date served as a date-time, the one precision a value
 *  spanning many documents can always be read at. */
function servedDateTime(seconds: number): string {
  return unixSecondsToIso(seconds, 'dateTime');
}

/** A declared date in the canonical form of its own precision (`+001900` is
 *  served `1900`); undefined for an open bound. */
function canonicalDate(declared: string | undefined): string | undefined {
  const stored =
    declared === undefined ? undefined : isoToUnixSeconds(declared);
  return stored === undefined
    ? undefined
    : unixSecondsToIso(stored.seconds, stored.precision);
}

/** The scalar a range kind’s bounds are served and filtered in. */
type RangeBound =
  typeof GraphQLInt | typeof GraphQLFloat | typeof GraphQLString;

function extentType(
  name: string,
  bound: RangeBound,
  serve: (stored: number) => number | string = (stored) => stored,
): GraphQLObjectType {
  const field = (key: 'min' | 'max') => ({
    type: new GraphQLNonNull(bound),
    resolve: (extent: Source) => serve(extent[key] as number),
  });
  return new GraphQLObjectType({
    name,
    fields: { min: field('min'), max: field('max') },
  });
}

/** Rejects an integer bin bound GraphQL’s 32-bit `Int` cannot serve, which
 *  would otherwise error the whole facet at query time. The `IntRange` filter
 *  takes `Int` too, so no filter could select such a bin anyway. */
function assertIntBinBounds(facet: string, field: NumericField): void {
  if (field.kind !== 'integer' || !isBinnedRangeFacet(field)) {
    return;
  }
  for (const range of field.facetRanges) {
    for (const bound of [range.min, range.max]) {
      if (
        bound !== undefined &&
        !(Number.isInteger(bound) && bound >= INT_MIN && bound <= INT_MAX)
      ) {
        throw new Error(
          `Facet “${facet}” has bin “${range.key}” with bound ${bound}, which GraphQL’s Int cannot hold: an integer bin’s bounds must be whole numbers in the signed 32-bit range. Fix the bound or declare the field as number.`,
        );
      }
    }
  }
}

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

function rangeBucketType(name: string, bound: RangeBound): GraphQLObjectType {
  return new GraphQLObjectType({
    name,
    fields: {
      min: { type: bound },
      max: { type: bound },
      count: { type: new GraphQLNonNull(GraphQLInt) },
    },
  });
}

function rangeInput(name: string, bound: RangeBound): GraphQLInputObjectType {
  return new GraphQLInputObjectType({
    name,
    fields: { min: { type: bound }, max: { type: bound } },
  });
}

/** The presence leaves a reference declares, inline or `lookup`, read off
 *  the physical companions that record them – none for any other field. */
function presenceLeavesOf(field: SearchField): readonly string[] {
  return physicalFields(field).leafExists.map(({ leaf }) => leaf);
}

/** What one field of a root type counts, gathered for its facet object: its
 *  own values, its presence, and – per leaf of its referents – the leaf’s
 *  values and presence. */
interface FacetGroup {
  /** The declared field the group’s key is named after. */
  readonly owner: SearchField;
  values?: FacetDeclaration;
  presence?: FacetDeclaration;
  readonly leaves: Map<
    string,
    { values?: FacetDeclaration; presence?: FacetDeclaration }
  >;
}

/** A name with its first letter upper-cased, as it is spelled inside a type
 *  name: `associatedMedia` → `AssociatedMedia`. */
function capitalized(name: string): string {
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** Type names as prose, with no article to get wrong: `Person`,
 *  `Person or Organization`, `Person, Organization or Group`. */
function disjunction(names: readonly string[]): string {
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
    : names.join('');
}

/**
 * A Root Type’s description: its {@link SearchType.label}, which says what a
 * reader calls its documents. GraphQL descriptions take one string, so a label
 * in several languages names each: `en: Concepts; nl: Begrippen`.
 */
function typeDescription(searchType: RootType): string | undefined {
  const entries = Object.entries(searchType.label ?? {});
  if (entries.length <= 1) {
    return entries[0]?.[1];
  }
  return entries.map(([language, label]) => `${language}: ${label}`).join('; ');
}
