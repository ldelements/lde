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
    expect(await facet('keyword', '?size=2')).toEqual({
      '@context': `${BASE}/v1/context.json`,
      id: `${FACETS}/keyword?size=2`,
      type: 'FacetCollection',
      name: 'keyword',
      dimension: 'keyword',
      // As many values as asked for: more may exist, as the engine estimates.
      estimatedTotalItems: 40,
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
    expect(body.items.slice(0, 1)).toEqual([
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
    expect(body.totalItems).toBe(2);
  });

  it('serves a boolean as Facet Boolean Values', async () => {
    expect((await facet('hasImage')).items).toEqual([
      {
        type: 'FacetItem',
        count: 120,
        value: { type: 'FacetBooleanValue', name: 'Yes', value: true },
      },
      {
        type: 'FacetItem',
        count: 75,
        value: { type: 'FacetBooleanValue', name: 'No', value: false },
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

  it('counts every value exactly when fewer than size come back', async () => {
    const body = await facet('keyword');
    expect(body.totalItems).toBe(2);
    expect(body.estimatedTotalItems).toBeUndefined();
  });

  it('names boolean values in the response language, as the deployment labels them', async () => {
    const dutch = await facet('hasImage', '', 'nl');
    expect(
      dutch.items.map((item: { value: { name: string } }) => item.value.name),
    ).toEqual(['Ja', 'Nee']);
    const { get } = api({
      booleanLabels: { en: { true: 'With image', false: 'Without image' } },
    });
    const labelled = await (
      await get('/v1/collections/creative-works/facets/hasImage', {
        'accept-language': 'en',
      })
    ).json();
    expect(labelled.items[0].value.name).toBe('With image');
    const unlabelled = await (
      await get('/v1/collections/creative-works/facets/hasImage', {
        'accept-language': 'nl',
      })
    ).json();
    expect(unlabelled.items[0].value).toMatchObject({
      name: 'true',
      value: true,
    });
  });

  it('advertises simple search only where q can search the values', async () => {
    expect((await facet('keyword')).capabilities).toEqual([
      'https://docs.nde.nl/integration-layer-api/rest/v1/simple-search',
    ]);
    expect((await facet('hasImage')).capabilities).toBeUndefined();
  });

  it('lists bins low to high, and orders a closed facet as asked', async () => {
    const names = (body: { items: { value: { name: string } }[] }) =>
      body.items.map((item) => item.value.name);
    expect(names(await facet('width'))).toEqual(['small', 'large']);
    expect(names(await facet('width', '?orderBy=value:desc'))).toEqual([
      'large',
      'small',
    ]);
    expect(names(await facet('width', '?orderBy=count:asc'))).toEqual([
      'large',
      'small',
    ]);
    expect(names(await facet('hasImage', '?orderBy=value'))).toEqual([
      'No',
      'Yes',
    ]);
  });

  it('fetches a closed facet whole, then orders and cuts it to size', async () => {
    const { get, queries } = api();
    const body = await (
      await get(
        '/v1/collections/creative-works/facets/hasImage?size=1&orderBy=value',
      )
    ).json();
    expect(queries[0]!.query.facetLimits).toEqual({ hasImage: 100 });
    expect(body.items).toHaveLength(1);
    expect(body.items[0].value.value).toBe(false);
    expect(body.totalItems).toBe(2);
    expect(body.estimatedTotalItems).toBeUndefined();
  });

  it('estimates the count of a closed facet with more values than it fetches', async () => {
    const { get, queries } = api({ maxFacetLimit: 2 });
    const body = await (
      await get('/v1/collections/creative-works/facets/hasImage')
    ).json();
    expect(queries[0]!.query.facetLimits).toEqual({ hasImage: 2 });
    expect(body.totalItems).toBeUndefined();
  });

  it('links a referent to its entity only where the entity is served', async () => {
    const [found, unknown] = (await facet('creator')).items;
    expect(found.value.id).toBeDefined();
    // In no collection, so no entity URI that would 404.
    expect(unknown.value).toEqual({
      type: 'Person',
      name: 'https://id.example.org/people/unknown',
      sourceId: 'https://id.example.org/people/unknown',
    });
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
      'orderBy must be count:desc, the order an engine caps facet values in; got “value”.',
    ],
    [
      'width',
      '?orderBy=name',
      'orderBy takes count or value, each [:asc|:desc]; got “name”.',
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
