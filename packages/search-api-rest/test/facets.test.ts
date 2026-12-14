// Facets: https://docs.nde.nl/integration-layer-api/rest/facets
import { describe, expect, it } from 'vitest';
import { api, BASE, REMBRANDT } from './fixtures.js';

const WORKS = `${BASE}/v1/collections/creative-works`;
const FACETS = `${WORKS}/facets`;

const facet = async (name: string, query = '', language = 'en') => {
  const { get } = api();
  const response = await get(
    `/v1/collections/creative-works/facets/${name}${query}`,
    { 'accept-language': language },
  );
  expect(response.status).toBe(200);
  return response.json();
};

describe('the facet collections of a collection', () => {
  it('lists every facet and belongs to its collection', async () => {
    const { get } = api();
    const body = await (
      await get('/v1/collections/creative-works/facets', {
        'accept-language': 'en',
      })
    ).json();
    expect(body).toMatchObject({
      id: FACETS,
      type: 'Collection',
      name: 'Facets',
      totalItems: 5,
      belongsTo: { id: WORKS, type: 'CuratedCollection', name: 'Works' },
    });
    expect(body.items[0]).toEqual({
      id: `${FACETS}/keyword`,
      type: 'FacetCollection',
      name: 'keyword',
    });
    expect(body.first).toBeUndefined();
  });

  it('answers 404 for a collection without facets', async () => {
    const { get } = api();
    expect((await get('/v1/collections/people/facets')).status).toBe(404);
  });
});

describe('a facet collection', () => {
  it('serves literal values as Facet Values, with the dimension it groups by', async () => {
    expect(await facet('keyword')).toEqual({
      '@context': `${BASE}/v1/context.json`,
      id: `${FACETS}/keyword`,
      type: 'FacetCollection',
      name: 'keyword',
      dimension: 'keyword',
      totalItems: 40,
      items: [
        {
          type: 'FacetItem',
          count: 12,
          value: { type: 'FacetValue', name: 'schutterij' },
        },
        {
          type: 'FacetItem',
          count: 3,
          value: { type: 'FacetValue', name: 'portret' },
        },
      ],
      partOf: { id: FACETS, type: 'Collection', name: 'Facets' },
      capabilities: [
        'https://docs.nde.nl/integration-layer-api/rest/v1/simple-search',
      ],
    });
  });

  it('serves a reference’s values as entities, named in the response language', async () => {
    const body = await facet('creator', '', 'nl');
    expect(body.items).toEqual([
      {
        type: 'FacetItem',
        count: 8,
        value: {
          id: `${BASE}/v1/entities/${encodeURIComponent(REMBRANDT)}`,
          type: 'Person',
          name: 'Rembrandt van Rijn',
          sourceId: REMBRANDT,
        },
      },
    ]);
    // Fewer values than the cap: that is all of them.
    expect(body.totalItems).toBe(1);
  });

  it('serves a boolean as Facet Boolean Values', async () => {
    expect((await facet('hasImage')).items).toEqual([
      {
        type: 'FacetItem',
        count: 120,
        value: { type: 'FacetBooleanValue', name: 'true', value: true },
      },
      {
        type: 'FacetItem',
        count: 75,
        value: { type: 'FacetBooleanValue', name: 'false', value: false },
      },
    ]);
  });

  it('serves bins as half-open number and date ranges', async () => {
    expect((await facet('width')).items).toEqual([
      {
        type: 'FacetItem',
        count: 5,
        value: { type: 'FacetNumberRangeValue', name: 'small', max: 10 },
      },
      {
        type: 'FacetItem',
        count: 2,
        value: { type: 'FacetNumberRangeValue', name: 'large', min: 10 },
      },
    ]);
    expect((await facet('dateCreated')).items).toEqual([
      {
        type: 'FacetItem',
        count: 41,
        value: {
          type: 'FacetDateRangeValue',
          name: '1600s',
          min: '1600-01-01',
          max: '1700-01-01',
        },
      },
    ]);
  });

  it('searches its values with q and caps them with size', async () => {
    const { get, queries } = api();
    const body = await (
      await get('/v1/collections/creative-works/facets/keyword?q=schut&size=5')
    ).json();
    expect(body.id).toBe(`${FACETS}/keyword?q=schut&size=5`);
    expect(queries[0]!.query).toMatchObject({
      facets: ['keyword'],
      facetLimits: { keyword: 5 },
      facetQueries: { keyword: 'schut' },
      limit: 0,
      where: [],
    });
  });

  it('caps at ten values by default', async () => {
    const { get, queries } = api();
    await get('/v1/collections/creative-works/facets/keyword');
    expect(queries[0]!.query.facetLimits).toEqual({ keyword: 10 });
    expect(queries[0]!.query.facetQueries).toBeUndefined();
  });

  it.each([
    [
      'hasImage',
      '?q=yes',
      'The values of facet “hasImage” cannot be searched with q.',
    ],
    [
      'keyword',
      '?orderBy=value',
      'orderBy must be count:desc, the order facet values are counted in; got “value”.',
    ],
    [
      'keyword',
      '?size=101',
      'size must be a whole number between 1 and 100; got “101”.',
    ],
    [
      'keyword',
      '?page=2',
      'A facet collection is not divided into pages; ask for more values with size.',
    ],
    [
      'keyword',
      '?context=abc',
      'This API offers no advanced search, so it takes no context parameter.',
    ],
  ])('refuses %s%s with 400', async (name, query, detail) => {
    const { get } = api();
    const response = await get(
      `/v1/collections/creative-works/facets/${name}${query}`,
    );
    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(detail);
  });

  it('answers 404 for an unknown facet', async () => {
    const { get } = api();
    expect(
      (await get('/v1/collections/creative-works/facets/unknown')).status,
    ).toBe(404);
  });
});
