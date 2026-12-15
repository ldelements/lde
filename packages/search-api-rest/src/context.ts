import type {
  RootType,
  SearchField,
  SearchSchema,
  SearchType,
} from '@lde/search';
import {
  labelFieldNameOf,
  nestedReferenceType,
  outputFields,
  propertyIriOf,
} from '@lde/search/adapter';

/** The namespace of the specification’s own terms, the one its capability
 *  URIs already live in. */
export const SPECIFICATION =
  'https://docs.nde.nl/integration-layer-api/rest/v1/';

/**
 * The namespace the specification’s own terms are minted in by default, apart
 * from its capability URIs: the specification publishes no vocabulary yet, so
 * LDE mints them in its own namespace rather than in one it doesn’t control.
 */
export const DEFAULT_VOCABULARY =
  'https://ldelements.org/reference/search-api-rest#';

const ACTIVITY_STREAMS = 'https://www.w3.org/ns/activitystreams#';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';

/** The term an entity carries the data provider’s IRI of the entity under. */
export const SOURCE_TERM = 'sourceId';

/** The terms every entity carries beside its fields, which no field may take. */
const ENTITY_TERMS = ['id', 'type', SOURCE_TERM] as const;

/**
 * The resource types of the specification, by the term a response names
 * them with. A Root Type may not take one of these names: its documents would
 * read as one of them.
 */
function resourceTypes(terms: string): Readonly<Record<string, string>> {
  return {
    Api: `${terms}Api`,
    Collection: `${ACTIVITY_STREAMS}Collection`,
    Page: `${ACTIVITY_STREAMS}CollectionPage`,
    CuratedCollection: `${terms}CuratedCollection`,
    FacetCollection: `${terms}FacetCollection`,
    FacetItem: `${terms}FacetItem`,
    FacetValue: `${terms}FacetValue`,
    FacetBooleanValue: `${terms}FacetBooleanValue`,
    FacetDateRangeValue: `${terms}FacetDateRangeValue`,
    FacetNumberRangeValue: `${terms}FacetNumberRangeValue`,
  };
}

/** The properties of the specification’s resources: Activity Streams where it
 *  has the term, the vocabulary namespace otherwise. */
function resourceProperties(terms: string): Readonly<Record<string, unknown>> {
  return {
    name: `${ACTIVITY_STREAMS}name`,
    totalItems: `${ACTIVITY_STREAMS}totalItems`,
    estimatedTotalItems: `${terms}estimatedTotalItems`,
    items: { '@id': `${ACTIVITY_STREAMS}items`, '@container': '@list' },
    first: `${ACTIVITY_STREAMS}first`,
    last: `${ACTIVITY_STREAMS}last`,
    next: `${ACTIVITY_STREAMS}next`,
    prev: `${ACTIVITY_STREAMS}prev`,
    partOf: `${ACTIVITY_STREAMS}partOf`,
    belongsTo: `${terms}belongsTo`,
    facets: `${terms}facets`,
    collections: `${terms}collections`,
    capabilities: { '@id': `${terms}capabilities`, '@type': '@id' },
    pageUriTemplate: `${terms}pageUriTemplate`,
    dimension: `${terms}dimension`,
    count: `${terms}count`,
    value: `${terms}value`,
    min: `${terms}min`,
    max: `${terms}max`,
    availableLanguages: { '@id': `${terms}availableLanguages` },
    [SOURCE_TERM]: { '@id': OWL_SAME_AS, '@type': '@id' },
  };
}

/**
 * Within a localized field, `value` and `language` are the keywords of a
 * language-tagged literal: `{ "value": "faience", "language": "en" }` reads
 * as `"faience"@en`. Scoped to such fields, because elsewhere `value` is a
 * facet item’s value.
 */
const LANGUAGE_STRING_CONTEXT = { value: '@value', language: '@language' };

/** The JSON-LD context document every response names in `@context`. */
export type JsonLdContext = { readonly '@context': Record<string, unknown> };

/**
 * The JSON-LD context of a schema. Each Root Type’s name maps to its `class`,
 * with a type-scoped context mapping each of its served fields to the property
 * the field reads ({@link propertyIriOf}); an inline reference carries the
 * terms of its Reference Type in a property-scoped context. Scoping is what
 * lets two types serve one field name from different properties, and a field
 * shadow a term of the specification inside an entity only.
 *
 * Throws on a schema that cannot be served as linked data: a served field
 * that names no property, a field taking a term every entity carries, or a
 * Root Type named like one of the specification’s resource types.
 */
export function buildContext(
  schema: SearchSchema,
  vocabulary: string,
): JsonLdContext {
  const context: Record<string, unknown> = {
    '@version': 1.1,
    id: '@id',
    type: '@type',
    ...resourceProperties(vocabulary),
    ...resourceTypes(vocabulary),
  };
  for (const searchType of schema.values()) {
    if (Object.hasOwn(context, searchType.name)) {
      throw new Error(
        `Root Type “${searchType.name}” takes the name of a term of the REST API; rename it.`,
      );
    }
    context[searchType.name] = {
      '@id': searchType.class,
      '@context': typeContext(searchType, schema),
    };
  }
  return { '@context': context };
}

/** The terms of one Root Type’s documents. */
function typeContext(
  searchType: RootType,
  schema: SearchSchema,
): Record<string, unknown> {
  const terms = fieldTerms(searchType, schema, [searchType.name]);
  const labelField = labelFieldNameOf(searchType);
  if (Object.hasOwn(terms, 'name') && labelField !== 'name') {
    throw new Error(
      `Field “${searchType.name}.name” takes the term that carries an entity’s name, but the type’s label field is “${labelField}”; rename the field or make it the label field.`,
    );
  }
  // The label field named `name` IS the entity’s name, served as the plain
  // string the specification asks for, so its term keeps the property only.
  if (labelField === 'name' && Object.hasOwn(terms, 'name')) {
    terms.name = { '@id': (terms.name as { '@id': string })['@id'] };
  }
  return terms;
}

/** One term per served field of a type, at `path` (for error messages). */
function fieldTerms(
  searchType: SearchType,
  schema: SearchSchema,
  path: readonly string[],
): Record<string, unknown> {
  const terms: Record<string, unknown> = {};
  for (const field of outputFields(searchType)) {
    if ((ENTITY_TERMS as readonly string[]).includes(field.name)) {
      throw new Error(
        `Field “${[...path, field.name].join('.')}” takes a term every entity carries; rename it.`,
      );
    }
    const iri = propertyIriOf(field);
    if (iri === undefined) {
      throw new Error(
        `Field “${[...path, field.name].join('.')}” names no property: its path is not one property IRI, so declare the property it serves as \`iri\`.`,
      );
    }
    terms[field.name] = fieldTerm(field, iri, schema, [...path, field.name]);
  }
  return terms;
}

function fieldTerm(
  field: SearchField,
  iri: string,
  schema: SearchSchema,
  path: readonly string[],
): Record<string, unknown> {
  if (field.kind === 'text') {
    return { '@id': iri, '@context': LANGUAGE_STRING_CONTEXT };
  }
  const nested = nestedReferenceType(schema, field);
  if (nested !== undefined) {
    return { '@id': iri, '@context': fieldTerms(nested, schema, path) };
  }
  // A lookup referent is served as a node, or as its bare IRI where it
  // resolves to no type: either way a link, never a string.
  if (field.kind === 'reference') {
    return { '@id': iri, '@type': '@id' };
  }
  return { '@id': iri };
}
