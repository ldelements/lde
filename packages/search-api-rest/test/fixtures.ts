import {
  defineSearchType,
  isoToUnixSeconds,
  searchSchema,
  type Facet,
  type RootType,
  type SearchEngine,
  type SearchHit,
  type SearchQuery,
  type SearchResult,
  type SearchSchema,
} from '@lde/search';
import {
  createSearchRestHandler,
  type SearchRestHandlerOptions,
} from '../src/index.js';

export const SCHEMA = 'https://schema.org/';
export const VOCAB = 'https://example.org/vocab#';

export const person = defineSearchType({
  name: 'Person',
  class: `${SCHEMA}Person`,
  label: { nl: 'Personen', en: 'Persons' },
  fields: [
    {
      name: 'label',
      kind: 'text',
      path: `<${SCHEMA}name>`,
      locales: ['nl', 'en'],
      output: true,
      searchable: { weight: 1 },
    },
  ],
});

export const mediaObject = defineSearchType({
  name: 'MediaObject',
  fields: [
    {
      name: 'contentUrl',
      kind: 'keyword',
      path: `${SCHEMA}contentUrl`,
      output: true,
    },
    {
      name: 'caption',
      kind: 'text',
      path: `${SCHEMA}caption`,
      locales: ['und'],
      output: true,
    },
  ],
});

export const creativeWork = defineSearchType({
  name: 'CreativeWork',
  class: `${SCHEMA}CreativeWork`,
  label: { nl: 'Werken', en: 'Works' },
  labelField: 'name',
  fields: [
    {
      name: 'name',
      kind: 'text',
      path: `${SCHEMA}name`,
      locales: ['nl', 'en'],
      output: true,
      searchable: { weight: 5 },
      sortable: true,
    },
    {
      name: 'description',
      kind: 'text',
      path: `${SCHEMA}description`,
      locales: ['nl', 'en'],
      array: true,
      output: true,
    },
    {
      name: 'keyword',
      kind: 'keyword',
      path: `${SCHEMA}keywords`,
      array: true,
      output: true,
      filterable: true,
      facetable: true,
    },
    {
      name: 'creator',
      kind: 'reference',
      path: `${SCHEMA}creator`,
      array: true,
      output: true,
      filterable: true,
      facetable: true,
      ref: { strategy: 'lookup', target: 'Person' },
    },
    {
      name: 'dateCreated',
      kind: 'date',
      path: `${SCHEMA}dateCreated`,
      output: true,
      facetable: true,
      facetRanges: [
        { key: '1600s', min: '1600', max: '1699' },
        { key: '1700s', min: '1700', max: '1799' },
      ],
    },
    {
      name: 'width',
      kind: 'number',
      path: `${SCHEMA}width`,
      output: true,
      facetable: true,
      facetRanges: [
        { key: 'small', max: 10 },
        { key: 'large', min: 10 },
      ],
    },
    {
      name: 'hasImage',
      kind: 'boolean',
      iri: `${VOCAB}hasImage`,
      output: true,
      facetable: true,
      derive: (document) => document.media !== undefined,
    },
    {
      name: 'sameAs',
      kind: 'reference',
      path: `${SCHEMA}sameAs`,
      array: true,
      output: true,
      ref: { strategy: 'idOnly' },
    },
    {
      name: 'media',
      kind: 'reference',
      path: `${SCHEMA}associatedMedia`,
      array: true,
      output: true,
      ref: { strategy: 'inline', typeName: 'MediaObject' },
    },
  ],
});

export const schema = searchSchema(creativeWork, person, mediaObject);

export const NIGHT_WATCH = 'https://id.example.org/works/1';
export const REMBRANDT = 'https://id.example.org/people/rembrandt';

export const nightWatch: SearchHit = {
  id: NIGHT_WATCH,
  document: {
    name: { nl: ['De Nachtwacht'], en: ['The Night Watch'] },
    // Only in Dutch: an English response falls back to it, tagged as such.
    description: { nl: ['Schutterij', 'Doek'] },
    keyword: ['schutterij'],
    creator: [
      {
        id: REMBRANDT,
        label: { nl: ['Rembrandt van Rijn'], en: ['Rembrandt'] },
      },
    ],
    dateCreated: isoToUnixSeconds('1642')!,
    width: 4.37,
    hasImage: true,
    sameAs: [{ id: 'http://www.wikidata.org/entity/Q219831' }],
    media: [
      {
        contentUrl: 'https://images.example.org/1.jpg',
        caption: { und: ['Overview'] },
      },
    ],
  },
};

export const rembrandt: SearchHit = {
  id: REMBRANDT,
  document: { label: { nl: ['Rembrandt van Rijn'], en: ['Rembrandt'] } },
};

/** Facets the fake engine answers with, by facet name. */
export const facets: Readonly<Record<string, Facet>> = {
  keyword: {
    buckets: [
      { value: 'schutterij', count: 12 },
      { value: 'portret', count: 3 },
    ],
    totalValues: 40,
  },
  creator: {
    buckets: [
      {
        value: REMBRANDT,
        count: 8,
        label: { nl: ['Rembrandt van Rijn'], en: ['Rembrandt'] },
      },
      { value: 'https://id.example.org/people/unknown', count: 1 },
    ],
  },
  hasImage: {
    buckets: [
      { value: 'true', count: 120, is: true },
      { value: 'false', count: 75, is: false },
    ],
  },
  width: {
    buckets: [
      { value: 'small', count: 5, max: 10 },
      { value: 'large', count: 2, min: 10 },
    ],
  },
  dateCreated: {
    buckets: [
      {
        value: '1600s',
        count: 41,
        min: isoToUnixSeconds('1600')!.seconds,
        max: isoToUnixSeconds('1700')!.seconds,
      },
    ],
  },
};

/** An engine answering from canned hits, recording every query it gets. */
export function fakeEngine(
  hits: Readonly<Record<string, readonly SearchHit[]>> = {
    CreativeWork: [nightWatch],
    Person: [rembrandt],
  },
): { engine: SearchEngine; queries: { type: string; query: SearchQuery }[] } {
  const queries: { type: string; query: SearchQuery }[] = [];
  const engine: SearchEngine = {
    schema,
    async search(searchType, query): Promise<SearchResult> {
      const type = (searchType as RootType).name;
      queries.push({ type, query });
      const all = hits[type] ?? [];
      const ids = query.where
        .flatMap((filter) => filter.or)
        .flatMap((criterion) =>
          'in' in criterion && criterion.field === 'id' ? criterion.in : [],
        );
      const matching =
        ids.length > 0 ? all.filter((hit) => ids.includes(hit.id)) : all;
      return {
        total: matching.length,
        hits: matching.slice(query.offset, query.offset + query.limit),
        facets: Object.fromEntries(
          query.facets.map((name) => [name, facets[name] ?? { buckets: [] }]),
        ),
      };
    },
    searchFacets: async () => [],
  };
  return { engine, queries };
}

/** An engine over the given schema that finds nothing. */
export function stubEngine(stubbedSchema: SearchSchema): SearchEngine {
  return {
    schema: stubbedSchema,
    search: async () => ({ hits: [], total: 0, facets: {} }) as SearchResult,
    searchFacets: async () => [],
  };
}

export const BASE = 'https://api.example.org';

/** A response whose JSON body a test reads freely, property by property. */
export type TestResponse = Omit<Response, 'json'> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json(): Promise<any>;
};

/** A handler over the fake engine, and a GET helper against it. */
export function api(
  options: Partial<SearchRestHandlerOptions> = {},
  hits?: Parameters<typeof fakeEngine>[0],
) {
  const { engine, queries } = fakeEngine(hits);
  const handler = createSearchRestHandler({
    engine,
    apiVersion: '1.2.3',
    baseUrl: BASE,
    ...options,
  });
  const get = (
    path: string,
    headers: Record<string, string> = {},
    method = 'GET',
  ): Promise<TestResponse> =>
    handler(new Request(`${BASE}${path}`, { method, headers }));
  return { handler, get, queries };
}
