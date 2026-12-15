// Curated collections, pages and simple search:
// https://docs.nde.nl/integration-layer-api/rest/collections,
// https://docs.nde.nl/integration-layer-api/rest/simple-search and the
// Collection and Page rules of https://docs.nde.nl/integration-layer-api/rest/resources
import { describe, expect, it } from 'vitest';
import type { SearchHit } from '@lde/search';
import { api, BASE, nightWatch, type TestResponse } from './fixtures.js';

const V1 = `${BASE}/v1`;
const WORKS = `${V1}/collections/creative-works`;

/** Seven works, so a page size of 3 makes three pages. */
const works: SearchHit[] = Array.from({ length: 7 }, (_, index) => ({
  ...nightWatch,
  id: `https://id.example.org/works/${index + 1}`,
}));

const json = async (response: TestResponse) => {
  expect(response.status).toBe(200);
  return response.json();
};

describe('the API root', () => {
  it('publishes the available languages and the collection tree', async () => {
    const { get } = api();
    expect(await json(await get('/v1'))).toEqual({
      '@context': `${V1}/context.json`,
      id: V1,
      type: 'Api',
      availableLanguages: ['nl', 'en'],
      collections: {
        id: `${V1}/collections`,
        type: 'CuratedCollection',
        name: 'Collections',
      },
    });
  });
});

describe('the root collection', () => {
  it('holds one collection per Root Type, named in the response language', async () => {
    const { get } = api();
    const body = await json(
      await get('/v1/collections', { 'accept-language': 'en' }),
    );
    expect(body).toEqual({
      '@context': `${V1}/context.json`,
      id: `${V1}/collections`,
      type: 'CuratedCollection',
      name: 'Collections',
      totalItems: 2,
      items: [
        { id: WORKS, type: 'CuratedCollection', name: 'Works' },
        {
          id: `${V1}/collections/people`,
          type: 'CuratedCollection',
          name: 'Persons',
        },
      ],
    });
    expect(body.partOf).toBeUndefined();
  });
});

describe('a collection', () => {
  it('embeds its first page, links the next and the last, and points at its root', async () => {
    const { get } = api({}, { CreativeWork: works });
    const body = await json(await get('/v1/collections/creative-works?size=3'));
    expect(body).toMatchObject({
      id: `${WORKS}?size=3`,
      type: 'CuratedCollection',
      name: 'Werken',
      totalItems: 7,
      pageUriTemplate: `${WORKS}?size=3{&page}`,
      first: {
        id: `${WORKS}?size=3&page=1`,
        type: 'Page',
        name: 'Werken (1)',
        next: { id: `${WORKS}?size=3&page=2`, type: 'Page' },
      },
      last: { id: `${WORKS}?size=3&page=3`, type: 'Page' },
      partOf: {
        id: `${V1}/collections`,
        type: 'CuratedCollection',
        name: 'Collections',
      },
      capabilities: [
        'https://docs.nde.nl/integration-layer-api/rest/v1/simple-search',
        'https://docs.nde.nl/integration-layer-api/rest/v1/facets',
      ],
      facets: { id: `${WORKS}/facets`, type: 'Collection', name: 'Facets' },
    });
    expect(body.first.items).toHaveLength(3);
    expect(body.first.prev).toBeUndefined();
    expect(body.items).toBeUndefined();
  });

  it('leaves out last when the first page is the last, and links no next', async () => {
    const { get } = api();
    const body = await json(await get('/v1/collections/creative-works'));
    expect(body.pageUriTemplate).toBe(`${WORKS}{?page}`);
    expect(body.last).toBeUndefined();
    expect(body.first.next).toBeUndefined();
  });

  it('is not divided into pages when empty', async () => {
    const { get } = api({}, { CreativeWork: [] });
    const body = await json(await get('/v1/collections/creative-works'));
    expect(body.items).toEqual([]);
    expect(body.totalItems).toBe(0);
    expect(body.first).toBeUndefined();
    expect(body.pageUriTemplate).toBeUndefined();
  });

  it('serves page 1 of an empty collection, and no page after it', async () => {
    const { get } = api({}, { CreativeWork: [] });
    const body = await json(
      await get('/v1/collections/creative-works?q=none&page=1'),
    );
    expect(body).toMatchObject({
      type: 'Page',
      items: [],
      partOf: {
        totalItems: 0,
        first: { id: `${WORKS}?q=none&page=1`, type: 'Page' },
      },
    });
    expect(body.next).toBeUndefined();
    expect(body.partOf.last).toBeUndefined();
    expect(
      (await get('/v1/collections/creative-works?q=none&page=2')).status,
    ).toBe(404);
  });

  it('offers no facets for a type without facetable fields', async () => {
    const { get } = api();
    const body = await json(await get('/v1/collections/people'));
    expect(body.capabilities).toEqual([
      'https://docs.nde.nl/integration-layer-api/rest/v1/simple-search',
    ]);
    expect(body.facets).toBeUndefined();
  });

  it('carries every selecting parameter in its id and page template', async () => {
    const { get, queries } = api();
    const body = await json(
      await get(
        '/v1/collections/creative-works?q=nachtwacht&orderBy=relevance:desc,value:asc&size=5',
      ),
    );
    const selection =
      '?q=nachtwacht&orderBy=relevance%3Adesc%2Cvalue%3Aasc&size=5';
    expect(body.id).toBe(`${WORKS}${selection}`);
    expect(body.pageUriTemplate).toBe(`${WORKS}${selection}{&page}`);
    expect(body.first.id).toBe(`${WORKS}${selection}&page=1`);
    expect(queries[0]!.query).toMatchObject({
      text: 'nachtwacht',
      orderBy: [
        { field: 'relevance', direction: 'desc' },
        { field: 'name', direction: 'asc' },
      ],
      limit: 5,
      offset: 0,
      locale: 'nl',
    });
  });

  it('searches in the response language', async () => {
    const { get, queries } = api();
    await get('/v1/collections/creative-works?q=watch', {
      'accept-language': 'en',
    });
    expect(queries[0]!.query.locale).toBe('en');
  });

  it('applies the type’s query defaults, keeping the request’s paging', async () => {
    const { get, queries } = api(
      {
        types: {
          CreativeWork: {
            queryDefaults: (query) => ({
              ...query,
              where: [{ or: [{ field: 'keyword', in: ['public'] }] }],
              limit: 1000,
            }),
          },
        },
      },
      { CreativeWork: works },
    );
    await get('/v1/collections/creative-works?size=3&page=2');
    expect(queries[0]!.query).toMatchObject({
      where: [{ or: [{ field: 'keyword', in: ['public'] }] }],
      limit: 3,
      offset: 3,
    });
  });

  it.each([
    ['size=0', 'size must be a whole number between 1 and 100; got “0”.'],
    ['size=101', 'size must be a whole number between 1 and 100; got “101”.'],
    ['size=two', 'size must be a whole number between 1 and 100; got “two”.'],
    ['page=0', 'page must be a page number, 1 or more; got “0”.'],
    ['page=abc', 'page must be a page number, 1 or more; got “abc”.'],
    [
      'orderBy=relevance:asc',
      'orderBy takes relevance[:desc] and value[:asc|:desc], comma-separated; got “relevance:asc”.',
    ],
    [
      'orderBy=title',
      'orderBy takes relevance[:desc] and value[:asc|:desc], comma-separated; got “title”.',
    ],
    [
      'search=abc',
      'This API offers no advanced search, so it takes no search parameter.',
    ],
  ])('refuses %s with 400', async (query, detail) => {
    const { get } = api();
    const response = await get(`/v1/collections/creative-works?${query}`);
    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(detail);
  });

  it('refuses value ordering where the label field is not sortable', async () => {
    const { get } = api();
    const response = await get('/v1/collections/people?orderBy=value');
    expect(response.status).toBe(400);
  });

  it('answers 404 for an unknown collection', async () => {
    const { get } = api();
    expect((await get('/v1/collections/unknown')).status).toBe(404);
  });
});

describe('a page', () => {
  it('links its neighbours and describes the collection it is part of', async () => {
    const { get } = api({}, { CreativeWork: works });
    const body = await json(
      await get('/v1/collections/creative-works?size=3&page=2', {
        'accept-language': 'en',
      }),
    );
    expect(body).toMatchObject({
      '@context': `${V1}/context.json`,
      id: `${WORKS}?size=3&page=2`,
      type: 'Page',
      name: 'Works (2)',
      prev: { id: `${WORKS}?size=3&page=1`, type: 'Page' },
      next: { id: `${WORKS}?size=3&page=3`, type: 'Page' },
      partOf: {
        id: `${WORKS}?size=3`,
        type: 'CuratedCollection',
        name: 'Works',
        totalItems: 7,
        pageUriTemplate: `${WORKS}?size=3{&page}`,
        first: { id: `${WORKS}?size=3&page=1`, type: 'Page' },
        last: { id: `${WORKS}?size=3&page=3`, type: 'Page' },
      },
    });
    expect(
      body.items.map((item: { sourceId: string }) => item.sourceId),
    ).toEqual([
      'https://id.example.org/works/4',
      'https://id.example.org/works/5',
      'https://id.example.org/works/6',
    ]);
  });

  it('has no next on the last page', async () => {
    const { get } = api({}, { CreativeWork: works });
    const body = await json(
      await get('/v1/collections/creative-works?size=3&page=3'),
    );
    expect(body.next).toBeUndefined();
    expect(body.items).toHaveLength(1);
  });

  it('answers 404 for a page past the last', async () => {
    const { get } = api({}, { CreativeWork: works });
    const response = await get('/v1/collections/creative-works?size=3&page=4');
    expect(response.status).toBe(404);
    expect((await response.json()).detail).toBe(
      'Page 4 does not exist: the collection has 3 pages.',
    );
  });
});
