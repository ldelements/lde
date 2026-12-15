import {
  facetQueryText,
  filterOn,
  ID_FIELD,
  type FacetBucket,
  type RootType,
  type SearchEngine,
  type SearchQuery,
  type SearchSchema,
  type Sort,
} from '@lde/search';
import {
  facetsOf,
  isBinnedRangeFacet,
  isQueryableFacet,
  labelFieldNameOf,
  labelTargetNamesOf,
  rootTypeNamed,
  sortableFields,
  unixSecondsToIso,
  type FacetDeclaration,
} from '@lde/search/adapter';
import { SPECIFICATION } from './context.js';
import { servedLanguageOf } from './negotiation.js';
import {
  entity,
  linkedNode,
  nameOf,
  type Link,
  type Node,
  type Rendering,
} from './representation.js';

/** A request the API refuses, answered as Problem Details. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    detail: string,
  ) {
    super(detail);
  }
}

/** What every resource is built from: fixed when the handler is created. */
export interface Api {
  readonly engine: SearchEngine;
  readonly schema: SearchSchema;
  readonly languages: readonly string[];
  readonly maxPageSize: number;
  readonly maxFacetLimit: number;
  /** The most engine searches one request may run. */
  readonly maxSearches: number;
  /** Labels of a boolean facet’s values, by language. */
  readonly booleanLabels: Readonly<
    Record<string, { readonly true: string; readonly false: string }>
  >;
  /** Root Types by their collection’s path identifier. */
  readonly collections: ReadonlyMap<string, RootType>;
  /** Each type’s policy ({@link SearchRestTypeOptions.queryDefaults}). */
  readonly queryDefaults: (
    searchType: RootType,
  ) => (query: SearchQuery) => SearchQuery;
}

/** What one request’s resources are built for. */
export interface Scope extends Rendering {
  /** The versioned base URI every resource URI starts with, e.g.
   *  `https://example.org/v1`. */
  readonly base: string;
  /** The engine searches this request may still run, out of
   *  {@link Api.maxSearches}. */
  readonly searches: { remaining: number };
}

/** The page size of a collection that names none. */
export const DEFAULT_PAGE_SIZE = 20;
/** The number of values a facet collection that names none serves. */
export const DEFAULT_FACET_SIZE = 10;

const SIMPLE_SEARCH = `${SPECIFICATION}simple-search`;
const FACETS = `${SPECIFICATION}facets`;

/** Names the API gives its own collections. The specification fixes no
 *  vocabulary for them, so they stay the same in every response language. */
const ROOT_NAME = 'Collections';
const FACETS_NAME = 'Facets';

/** The API root: where the collection tree starts and which languages every
 *  resource is available in. */
export function apiRoot(api: Api, scope: Scope): Node {
  return {
    '@context': contextUri(scope),
    id: scope.base,
    type: 'Api',
    availableLanguages: api.languages,
    collections: rootReference(scope),
  };
}

/** The root curated collection: one collection per Root Type. */
export function rootCollection(api: Api, scope: Scope): Node {
  const items = [...api.collections].map(([path, searchType]) =>
    collectionReference(scope, path, searchType),
  );
  return {
    '@context': contextUri(scope),
    ...rootReference(scope),
    totalItems: items.length,
    items,
  };
}

/**
 * A Root Type’s curated collection, or one of its pages when `page` is given:
 * its documents, optionally searched with `q`, ordered with `orderBy` and
 * paged by `size`. Pages are numbered from 1.
 */
export async function collection(
  api: Api,
  scope: Scope,
  path: string,
  parameters: URLSearchParams,
): Promise<Node> {
  const searchType = collectionOf(api, path);
  refuseAdvancedSearch(parameters);
  const text = parameters.get('q')?.trim() || undefined;
  const size = sizeOf(parameters, DEFAULT_PAGE_SIZE, api.maxPageSize);
  const order = parameters.get('orderBy');
  const orderBy = order === null ? [] : sortOf(order, searchType);
  const pageParameter = parameters.get('page');
  const page = pageParameter === null ? 1 : pageNumberOf(pageParameter);

  const selection = new URLSearchParams();
  if (text !== undefined) selection.set('q', text);
  if (order !== null) selection.set('orderBy', order);
  if (parameters.has('size')) selection.set('size', String(size));
  const collectionId = withQuery(collectionUri(scope, path), selection);
  const pageUri = (number: number) =>
    withQuery(collectionUri(scope, path), withPage(selection, number));
  const pageUriTemplate = `${collectionId}${selection.size > 0 ? '{&page}' : '{?page}'}`;

  const offset = (page - 1) * size;
  const result = await search(api, scope, searchType, {
    text,
    where: [],
    orderBy,
    limit: size,
    offset,
    facets: [],
    locale: scope.language,
  });
  const lastPage = Math.ceil(result.total / size);
  // Page 1 always exists, if empty, so a client that always sends `page`
  // gets a Page for a search without matches rather than an error.
  if (pageParameter !== null && page > Math.max(lastPage, 1)) {
    throw new Problem(
      404,
      'Resource not found',
      `Page ${page} does not exist: the collection has ${lastPage} page${lastPage === 1 ? '' : 's'}.`,
    );
  }
  const name = collectionName(searchType, scope.language);
  const items = result.hits.map((hit) =>
    entity(hit.id, hit.document, searchType, scope),
  );
  const pageName = (number: number) => `${name} (${number})`;
  const pageReference = (number: number) => ({
    id: pageUri(number),
    type: 'Page',
  });
  const links = {
    ...(page > 1 && { prev: pageReference(page - 1) }),
    ...(page < lastPage && { next: pageReference(page + 1) }),
  };
  const last = lastPage > 1 ? { last: pageReference(lastPage) } : {};

  if (pageParameter !== null) {
    return {
      '@context': contextUri(scope),
      id: pageUri(page),
      type: 'Page',
      name: pageName(page),
      items,
      ...links,
      partOf: {
        id: collectionId,
        type: 'CuratedCollection',
        name,
        totalItems: result.total,
        pageUriTemplate,
        first: pageReference(1),
        ...last,
      },
    };
  }
  const hasFacets = facetsOf(searchType, api.schema).length > 0;
  return {
    '@context': contextUri(scope),
    id: collectionId,
    type: 'CuratedCollection',
    name,
    totalItems: result.total,
    ...(result.total === 0
      ? { items: [] }
      : {
          pageUriTemplate,
          first: { ...pageReference(1), name: pageName(1), items, ...links },
          ...last,
        }),
    partOf: rootReference(scope),
    capabilities: hasFacets ? [SIMPLE_SEARCH, FACETS] : [SIMPLE_SEARCH],
    ...(hasFacets && {
      facets: facetsReference(scope, path),
    }),
  };
}

/** The facet collections a Root Type’s collection offers. */
export function facetCollections(api: Api, scope: Scope, path: string): Node {
  const searchType = collectionOf(api, path);
  const facets = facetsOf(searchType, api.schema);
  if (facets.length === 0) {
    throw new Problem(
      404,
      'Resource not found',
      `Collection “${path}” offers no facets.`,
    );
  }
  return {
    '@context': contextUri(scope),
    ...facetsReference(scope, path),
    totalItems: facets.length,
    items: facets.map((facet) => ({
      id: facetUri(scope, path, facet.name),
      type: 'FacetCollection',
      name: facet.name,
    })),
    belongsTo: collectionReference(scope, path, searchType),
  };
}

/**
 * One facet collection over the whole of its context collection: the values
 * with the highest counts, at most `size` of them, as one page. A facet is a
 * cap rather than a list an engine can page through, so a larger `size`
 * brings more values; there is no next page. `q` searches the values, where
 * the facet’s values can be searched.
 */
export async function facetCollection(
  api: Api,
  scope: Scope,
  path: string,
  name: string,
  parameters: URLSearchParams,
): Promise<Node> {
  const searchType = collectionOf(api, path);
  const facet = facetsOf(searchType, api.schema).find(
    (declared) => declared.name === name,
  );
  if (facet === undefined) {
    throw new Problem(
      404,
      'Resource not found',
      `Collection “${path}” has no facet “${name}”.`,
    );
  }
  refuseAdvancedSearch(parameters);
  if (parameters.has('page')) {
    throw new Problem(
      400,
      'Invalid request',
      'A facet collection is not divided into pages; ask for more values with size.',
    );
  }
  const size = sizeOf(parameters, DEFAULT_FACET_SIZE, api.maxFacetLimit);
  const order = parameters.get('orderBy');
  const closed = isClosedFacet(facet);
  const ordering = facetOrderOf(
    order,
    closed,
    isBinnedRangeFacet(facet.field)
      ? { by: 'value', direction: 'asc' }
      : { by: 'count', direction: 'desc' },
  );
  if (ordering === undefined) {
    throw new Problem(
      400,
      'Invalid request',
      closed
        ? `orderBy takes count or value, each [:asc|:desc]; got “${order}”.`
        : `orderBy must be count:desc, the order an engine caps facet values in; got “${order}”.`,
    );
  }
  const queryable = isQueryableFacet(facet, api.schema);
  const text = facetQueryText(parameters.get('q') ?? undefined);
  if (text !== undefined && !queryable) {
    throw new Problem(
      400,
      'Invalid request',
      `The values of facet “${name}” cannot be searched with q.`,
    );
  }

  const facetQueries = text === undefined ? undefined : { [name]: text };
  // A closed facet is fetched whole, to be ordered and cut here; an open
  // one is capped by the engine, by count.
  const fetched = closed ? api.maxFacetLimit : size;
  const result = await search(api, scope, searchType, {
    where: [],
    orderBy: [],
    limit: 0,
    offset: 0,
    facets: [name],
    facetLimits: { [name]: fetched },
    ...(facetQueries && { facetQueries }),
    locale: scope.language,
  });
  const counted = result.facets[name];
  const all = counted?.buckets ?? [];
  const buckets = sortBuckets(all, ordering).slice(0, size);
  // Fewer values than fetched is all of them: an exact count. Past the cap –
  // an open facet’s, or a closed one with more bins than maxFacetLimit – only
  // the engine’s count is known, which the port allows to be an estimate.
  const total =
    all.length < fetched
      ? { totalItems: all.length }
      : counted?.totalValues !== undefined
        ? { estimatedTotalItems: counted.totalValues }
        : {};

  const selection = new URLSearchParams();
  if (text !== undefined) selection.set('q', text);
  if (parameters.has('size')) selection.set('size', String(size));
  if (order !== null) selection.set('orderBy', order);
  return {
    '@context': contextUri(scope),
    id: withQuery(facetUri(scope, path, name), selection),
    type: 'FacetCollection',
    name,
    dimension: name,
    ...total,
    items: buckets.map((bucket) => facetItem(bucket, facet, api, scope)),
    partOf: facetsReference(scope, path),
    ...(queryable && { capabilities: [SIMPLE_SEARCH] }),
  };
}

/**
 * The entity a document IRI identifies, from whichever Root Type’s collection
 * holds it – the first one declared, when several do.
 */
export async function entityResource(
  api: Api,
  scope: Scope,
  iri: string,
): Promise<Node> {
  const types = [...api.collections.values()];
  const results = await Promise.all(
    types.map((searchType) =>
      search(api, scope, searchType, {
        where: [filterOn({ field: ID_FIELD, in: [iri] })],
        orderBy: [],
        limit: 1,
        offset: 0,
        facets: [],
        locale: scope.language,
      }),
    ),
  );
  for (const [index, result] of results.entries()) {
    const hit = result.hits[0];
    if (hit !== undefined) {
      return {
        '@context': contextUri(scope),
        ...entity(hit.id, hit.document, types[index]!, scope),
      };
    }
  }
  throw new Problem(
    404,
    'Resource not found',
    `No entity found with identifier “${iri}”.`,
  );
}

/**
 * Drop the `id` of every link whose entity the API does not serve, so each
 * `id` a response holds dereferences. Asks each linked Root Type once, for
 * the IRIs of the response in batches, through the type’s policy – exactly
 * what the entity endpoint would answer. Stops asking when the request has
 * used up its searches ({@link Api.maxSearches}): a link it could not
 * confirm loses its `id` too.
 */
export async function confirmLinks(api: Api, scope: Scope): Promise<void> {
  const byType = new Map<RootType, Link[]>();
  for (const link of scope.links) {
    const typeLinks = byType.get(link.type);
    if (typeLinks === undefined) byType.set(link.type, [link]);
    else typeLinks.push(link);
  }
  await Promise.all(
    [...byType].map(async ([type, typeLinks]) => {
      const iris = [...new Set(typeLinks.map((link) => link.iri))];
      const found = new Set<string>();
      for (
        let start = 0;
        start < iris.length && scope.searches.remaining > 0;
        start += LINK_BATCH
      ) {
        const batch = iris.slice(start, start + LINK_BATCH);
        const result = await search(api, scope, type, {
          where: [filterOn({ field: ID_FIELD, in: batch })],
          orderBy: [],
          limit: batch.length,
          offset: 0,
          facets: [],
          locale: scope.language,
        });
        for (const hit of result.hits) found.add(hit.id);
      }
      for (const link of typeLinks) {
        if (!found.has(link.iri)) delete link.node.id;
      }
    }),
  );
}

/** The IRIs one link-confirming search asks for. */
const LINK_BATCH = 100;

/** The URI of the context document. */
function contextUri(scope: Scope): string {
  return `${scope.base}/context.json`;
}

/** A facet bucket as a facet item: its count, and its value as the kind of
 *  resource the facet’s field holds. */
function facetItem(
  bucket: FacetBucket,
  facet: FacetDeclaration,
  api: Api,
  scope: Scope,
): Node {
  return { type: 'FacetItem', count: bucket.count, value: facetValue() };

  function facetValue(): Node {
    const { field } = facet;
    if (facet.presence === true || field.kind === 'boolean') {
      const value = bucket.is ?? bucket.value === 'true';
      return {
        type: 'FacetBooleanValue',
        name: booleanName(api.booleanLabels, scope.language, value),
        value,
      };
    }
    if (isBinnedRangeFacet(field)) {
      const bound = (stored: number | undefined) =>
        stored === undefined || field.kind !== 'date'
          ? stored
          : servedDate(stored);
      return {
        type:
          field.kind === 'date'
            ? 'FacetDateRangeValue'
            : 'FacetNumberRangeValue',
        name: bucket.value,
        ...(bucket.min !== undefined && { min: bound(bucket.min) }),
        ...(bucket.max !== undefined && { max: bound(bucket.max) }),
      };
    }
    if (field.kind === 'date') {
      return { type: 'FacetValue', name: servedDate(Number(bucket.value)) };
    }
    const [target] = labelTargetNamesOf(field, api.schema);
    const targetType =
      target === undefined ? undefined : rootTypeNamed(api.schema, target);
    if (targetType !== undefined) {
      return linkedNode(
        bucket.value,
        {
          type: targetType.name,
          name: nameOf(bucket.label, scope.language) ?? bucket.value,
        },
        targetType,
        scope,
      );
    }
    return { type: 'FacetValue', name: bucket.value };
  }
}

/** A stored date as ISO 8601: a day where it falls on midnight, as a bin
 *  bound does, a date-time otherwise. */
function servedDate(seconds: number): string {
  return unixSecondsToIso(seconds, seconds % 86_400 === 0 ? 'day' : 'dateTime');
}

function collectionOf(api: Api, path: string): RootType {
  const searchType = api.collections.get(path);
  if (searchType === undefined) {
    throw new Problem(
      404,
      'Resource not found',
      `No collection found with path identifier “${path}”.`,
    );
  }
  return searchType;
}

/** A Root Type’s collection name in the response language: its label, else
 *  its name. */
function collectionName(searchType: RootType, language: string): string {
  const label = searchType.label ?? {};
  const served = servedLanguageOf(Object.keys(label), language);
  return (served === undefined ? undefined : label[served]) ?? searchType.name;
}

function refuseAdvancedSearch(parameters: URLSearchParams): void {
  for (const name of ['search', 'context']) {
    if (parameters.has(name)) {
      throw new Problem(
        400,
        'Invalid request',
        `This API offers no advanced search, so it takes no ${name} parameter.`,
      );
    }
  }
}

function sizeOf(
  parameters: URLSearchParams,
  fallback: number,
  maximum: number,
): number {
  const value = parameters.get('size');
  if (value === null) {
    return Math.min(fallback, maximum);
  }
  const size = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!(size >= 1 && size <= maximum)) {
    throw new Problem(
      400,
      'Invalid request',
      `size must be a whole number between 1 and ${maximum}; got “${value}”.`,
    );
  }
  return size;
}

function pageNumberOf(value: string): number {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Problem(
      400,
      'Invalid request',
      `page must be a page number, 1 or more; got “${value}”.`,
    );
  }
  return Number(value);
}

/**
 * The sorts `orderBy` names: `relevance` (descending, the only direction a
 * match has) and `value`, the type’s label field, where it is sortable.
 */
function sortOf(order: string, searchType: RootType): Sort[] {
  return order.split(',').map((criterion) => {
    const [property, direction = undefined, ...rest] = criterion
      .trim()
      .split(':');
    if (
      property === 'relevance' &&
      rest.length === 0 &&
      (direction === undefined || direction === 'desc')
    ) {
      return { field: 'relevance', direction: 'desc' };
    }
    if (
      property === 'value' &&
      rest.length === 0 &&
      (direction === undefined || direction === 'asc' || direction === 'desc')
    ) {
      const labelField = labelFieldNameOf(searchType);
      if (
        !sortableFields(searchType).some((field) => field.name === labelField)
      ) {
        throw new Problem(
          400,
          'Invalid request',
          'This collection cannot be ordered by value.',
        );
      }
      return { field: labelField, direction: direction ?? 'asc' };
    }
    throw new Problem(
      400,
      'Invalid request',
      `orderBy takes relevance[:desc] and value[:asc|:desc], comma-separated; got “${criterion}”.`,
    );
  });
}

function rootReference(scope: Scope): Node {
  return {
    id: `${scope.base}/collections`,
    type: 'CuratedCollection',
    name: ROOT_NAME,
  };
}

function collectionReference(
  scope: Scope,
  path: string,
  searchType: RootType,
): Node {
  return {
    id: collectionUri(scope, path),
    type: 'CuratedCollection',
    name: collectionName(searchType, scope.language),
  };
}

function facetsReference(scope: Scope, path: string): Node {
  return {
    id: `${collectionUri(scope, path)}/facets`,
    type: 'Collection',
    name: FACETS_NAME,
  };
}

function collectionUri(scope: Scope, path: string): string {
  return `${scope.base}/collections/${encodeURIComponent(path)}`;
}

function facetUri(scope: Scope, path: string, name: string): string {
  return `${collectionUri(scope, path)}/facets/${encodeURIComponent(name)}`;
}

function withPage(selection: URLSearchParams, page: number): URLSearchParams {
  const withNumber = new URLSearchParams(selection);
  withNumber.set('page', String(page));
  return withNumber;
}

function withQuery(uri: string, query: URLSearchParams): string {
  return query.size > 0 ? `${uri}?${query}` : uri;
}

/**
 * Run a query through the type’s policy, keeping what the request decides:
 * the page it asked for and the facets it counts. A policy may narrow and
 * order, never move the page a URI names.
 */
function search(
  api: Api,
  scope: Scope,
  searchType: RootType,
  query: SearchQuery,
) {
  if (scope.searches.remaining <= 0) {
    throw new Error(`The request ran out of its ${api.maxSearches} searches.`);
  }
  scope.searches.remaining--;
  const { limit, offset, facets, facetLimits, facetQueries } = query;
  return api.engine.search(searchType, {
    ...api.queryDefaults(searchType)(query),
    limit,
    offset,
    facets,
    ...(facetLimits && { facetLimits }),
    ...(facetQueries && { facetQueries }),
  });
}

/** How a facet collection’s values are ordered: by count or by value. */
interface FacetOrder {
  readonly by: 'count' | 'value';
  readonly direction: 'asc' | 'desc';
}

/**
 * Whether a facet’s values are a closed set the engine always returns whole –
 * a boolean, presence, or declared bins – so the API can order them itself.
 * An open facet is capped by count, and ordering the cap by value would serve
 * the most frequent values sorted, not the first values.
 */
function isClosedFacet(facet: FacetDeclaration): boolean {
  return (
    facet.presence === true ||
    facet.field.kind === 'boolean' ||
    isBinnedRangeFacet(facet.field)
  );
}

/**
 * The order `orderBy` names, `fallback` when it names none, or `undefined`
 * for one this facet cannot serve: a closed facet takes count or value either
 * way, an open one only count, descending.
 */
function facetOrderOf(
  order: string | null,
  closed: boolean,
  fallback: FacetOrder,
): FacetOrder | undefined {
  if (order === null) {
    return fallback;
  }
  const [by, direction, ...rest] = order.split(':');
  if (
    rest.length > 0 ||
    (by !== 'count' && by !== 'value') ||
    (direction !== undefined && direction !== 'asc' && direction !== 'desc')
  ) {
    return undefined;
  }
  const ordering: FacetOrder = {
    by,
    direction: direction ?? (by === 'count' ? 'desc' : 'asc'),
  };
  return closed || (ordering.by === 'count' && ordering.direction === 'desc')
    ? ordering
    : undefined;
}

/** A closed facet’s buckets in the requested order; an open facet’s come in
 *  the engine’s count order already. */
function sortBuckets(
  buckets: readonly FacetBucket[],
  ordering: FacetOrder,
): readonly FacetBucket[] {
  const sign = ordering.direction === 'asc' ? 1 : -1;
  const valueOf = (bucket: FacetBucket) =>
    ordering.by === 'count'
      ? bucket.count
      : bucket.is !== undefined
        ? Number(bucket.is)
        : (bucket.min ?? Number.NEGATIVE_INFINITY);
  return [...buckets].sort(
    (left, right) => sign * (valueOf(left) - valueOf(right)),
  );
}

/** A boolean facet value’s label in the response language: the deployment’s,
 *  by language or its primary subtag, else the boolean itself. */
function booleanName(
  labels: Api['booleanLabels'],
  language: string,
  value: boolean,
): string {
  const named = labels[language] ?? labels[language.split('-')[0]!];
  return named?.[String(value) as 'true' | 'false'] ?? String(value);
}
