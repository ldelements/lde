// Entities and their representation:
// https://docs.nde.nl/integration-layer-api/rest/entities and the Resource and
// Languages rules of https://docs.nde.nl/integration-layer-api/rest/resources
import { describe, expect, it } from 'vitest';
import { searchSchema, type SearchType } from '@lde/search';
import { createSearchRestHandler } from '../src/index.js';
import {
  api,
  BASE,
  NIGHT_WATCH,
  REMBRANDT,
  schema,
  stubEngine,
} from './fixtures.js';

const V1 = `${BASE}/v1`;
const entityUri = (iri: string) => `${V1}/entities/${encodeURIComponent(iri)}`;
const NIGHT_WATCH_PATH = `/v1/entities/${encodeURIComponent(NIGHT_WATCH)}`;

describe('an entity', () => {
  it('is served at its encoded IRI, with every served field', async () => {
    const { get } = api();
    const response = await get(NIGHT_WATCH_PATH, { 'accept-language': 'en' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      '@context': `${V1}/context.json`,
      id: entityUri(NIGHT_WATCH),
      type: 'CreativeWork',
      name: 'The Night Watch',
      // Not in English: the Dutch values are served, tagged as Dutch.
      description: [
        { value: 'Schutterij', language: 'nl' },
        { value: 'Doek', language: 'nl' },
      ],
      keyword: ['schutterij'],
      creator: [
        {
          id: entityUri(REMBRANDT),
          type: 'Person',
          name: 'Rembrandt',
          label: { value: 'Rembrandt', language: 'en' },
          sourceId: REMBRANDT,
        },
      ],
      dateCreated: '1642',
      width: 4.37,
      hasImage: true,
      sameAs: ['http://www.wikidata.org/entity/Q219831'],
      // Untagged text carries no language.
      media: [
        {
          contentUrl: 'https://images.example.org/1.jpg',
          caption: { value: 'Overview' },
        },
      ],
      sourceId: NIGHT_WATCH,
    });
  });

  it('serves one language per response', async () => {
    const { get } = api();
    const body = await (
      await get(NIGHT_WATCH_PATH, { 'accept-language': 'nl' })
    ).json();
    expect(body.name).toBe('De Nachtwacht');
    expect(body.creator[0].label).toEqual({
      value: 'Rembrandt van Rijn',
      language: 'nl',
    });
  });

  it('is found in whichever collection holds it', async () => {
    const { get, queries } = api();
    const body = await (
      await get(`/v1/entities/${encodeURIComponent(REMBRANDT)}`)
    ).json();
    expect(body).toMatchObject({
      id: entityUri(REMBRANDT),
      type: 'Person',
      name: 'Rembrandt van Rijn',
      label: { value: 'Rembrandt van Rijn', language: 'nl' },
    });
    expect(queries.map(({ type, query }) => [type, query.where])).toEqual([
      ['CreativeWork', [{ or: [{ field: 'id', in: [REMBRANDT] }] }]],
      ['Person', [{ or: [{ field: 'id', in: [REMBRANDT] }] }]],
    ]);
  });

  it('serves false for a boolean the document does not hold', async () => {
    const { get } = api(
      {},
      {
        CreativeWork: [{ id: NIGHT_WATCH, document: { name: { nl: ['X'] } } }],
      },
    );
    const body = await (await get(NIGHT_WATCH_PATH)).json();
    expect(body.hasImage).toBe(false);
    expect(body.keyword).toBeUndefined();
  });

  it('serves a referent stored as a bare IRI as that IRI, and drops empty text', async () => {
    const { get } = api(
      {},
      {
        CreativeWork: [
          {
            id: NIGHT_WATCH,
            document: {
              name: { nl: ['X'] },
              description: { nl: [] },
              creator: ['https://id.example.org/people/unknown'],
            },
          },
        ],
      },
    );
    const body = await (await get(NIGHT_WATCH_PATH)).json();
    // The context types `creator` as @id, so this stays a link in RDF.
    expect(body.creator).toEqual(['https://id.example.org/people/unknown']);
    expect(body.description).toBeUndefined();
  });

  it('names an entity without a label by its IRI, and links only found referents', async () => {
    const { get } = api(
      {},
      {
        CreativeWork: [
          {
            id: NIGHT_WATCH,
            document: {
              creator: [
                { id: 'https://id.example.org/people/unknown' },
                // Named in the source without an IRI.
                { label: { nl: ['Anoniem'] } },
              ],
            },
          },
        ],
      },
    );
    const body = await (await get(NIGHT_WATCH_PATH)).json();
    expect(body.name).toBe(NIGHT_WATCH);
    expect(body.creator).toEqual([
      {
        type: 'Person',
        name: 'https://id.example.org/people/unknown',
        sourceId: 'https://id.example.org/people/unknown',
      },
      {
        type: 'Person',
        name: 'Anoniem',
        label: { value: 'Anoniem', language: 'nl' },
      },
    ]);
  });

  it('links a referent exactly when its entity is served, label or not', async () => {
    const UNLABELLED = 'https://id.example.org/people/unlabelled';
    const MISSING = 'https://id.example.org/people/missing';
    const { get, queries } = api(
      {},
      {
        CreativeWork: [
          {
            id: NIGHT_WATCH,
            document: {
              creator: [
                { id: UNLABELLED },
                // Labelled by the source, but in no collection.
                { id: MISSING, label: { nl: ['Vermist'] } },
              ],
            },
          },
        ],
        Person: [{ id: UNLABELLED, document: {} }],
      },
    );
    const body = await (await get(NIGHT_WATCH_PATH)).json();
    expect(body.creator[0].id).toBe(entityUri(UNLABELLED));
    expect(body.creator[1].id).toBeUndefined();
    expect(body.creator[1].sourceId).toBe(MISSING);
    // One search finds the entity per type, one confirms the links.
    expect(queries.filter(({ type }) => type === 'Person')).toHaveLength(2);
  });

  it('drops the id of a link it has no searches left to confirm', async () => {
    const UNLABELLED = 'https://id.example.org/people/unlabelled';
    const hits = {
      CreativeWork: [
        { id: NIGHT_WATCH, document: { creator: [{ id: UNLABELLED }] } },
      ],
      Person: [{ id: UNLABELLED, document: {} }],
    };
    const types = schema.size;
    // Every search goes to finding the entity, one per Root Type.
    const { get, queries } = api({ maxSearches: types }, hits);
    const body = await (await get(NIGHT_WATCH_PATH)).json();
    expect(body.creator[0].id).toBeUndefined();
    expect(body.creator[0].sourceId).toBe(UNLABELLED);
    expect(queries).toHaveLength(types);
  });

  it('allows at least one search per Root Type by default', () => {
    const many = Array.from({ length: 11 }, (_, index) => ({
      name: `Thing${index}`,
      class: `https://example.org/Thing${index}`,
      fields: [],
    }));
    expect(() =>
      createSearchRestHandler({
        engine: stubEngine(searchSchema(...many)),
        apiVersion: '1.0.0',
        baseUrl: BASE,
      }),
    ).not.toThrow();
  });

  it('needs at least one search per Root Type, to find an entity', () => {
    expect(() => api({ maxSearches: schema.size - 1 })).toThrow(
      `maxSearches must be an integer of at least ${schema.size}, the number of Root Types, which an entity lookup searches; got ${schema.size - 1}.`,
    );
  });

  it('refuses to serve a field that names no property', () => {
    const thing = {
      name: 'Thing',
      class: 'https://example.org/Thing',
      fields: [
        {
          name: 'label',
          kind: 'text',
          path: 'https://example.org/label',
          locales: ['en'],
          output: true,
          searchable: { weight: 1 },
        },
        // Populated outside the projection: no path, no iri.
        { name: 'note', kind: 'keyword', output: true },
      ],
    } satisfies SearchType;
    expect(() =>
      createSearchRestHandler({
        engine: stubEngine(searchSchema(thing)),
        apiVersion: '1.0.0',
        baseUrl: BASE,
      }),
    ).toThrow(
      'Field “Thing.note” names no property: its path is not one property IRI, so declare the property it serves as `iri`.',
    );
  });

  it('answers 404 for an IRI no collection holds', async () => {
    const { get } = api();
    const response = await get(
      `/v1/entities/${encodeURIComponent('https://id.example.org/none')}`,
    );
    expect(response.status).toBe(404);
    expect((await response.json()).detail).toBe(
      'No entity found with identifier “https://id.example.org/none”.',
    );
  });
});
