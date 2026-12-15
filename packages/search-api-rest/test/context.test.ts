// The JSON-LD context generated from the schema, and the round trip it makes
// possible: expanding a response gives back the properties the schema
// projects from, with language-tagged literals.
import { describe, expect, it } from 'vitest';
import jsonld from 'jsonld';
import type { RemoteDocument } from 'jsonld/jsonld-spec.js';
import { searchSchema, type SearchType } from '@lde/search';
import { createSearchRestHandler } from '../src/index.js';
import {
  api,
  BASE,
  stubEngine,
  NIGHT_WATCH,
  REMBRANDT,
  SCHEMA,
  VOCAB,
} from './fixtures.js';

const CONTEXT = `${BASE}/v1/context.json`;
const SPEC = 'https://ldelements.org/reference/search-api-rest#';

async function context(): Promise<RemoteDocument['document']> {
  const { get } = api();
  const response = await get('/v1/context.json');
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/ld+json');
  return response.json();
}

/** A response as N-Quads, its context loaded from the API itself. */
async function quadsOf(path: string, language = 'nl'): Promise<string[]> {
  const { get } = api();
  const document = await (
    await get(path, { 'accept-language': language })
  ).json();
  const loaded = await context();
  const documentLoader = async (url: string): Promise<RemoteDocument> => {
    expect(url).toBe(CONTEXT);
    return { contextUrl: undefined, document: loaded, documentUrl: url };
  };
  const nquads = (await jsonld.toRDF(document, {
    format: 'application/n-quads',
    documentLoader,
  })) as unknown as string;
  return nquads.trim().split('\n');
}

const entity = (iri: string) =>
  `<${BASE}/v1/entities/${encodeURIComponent(iri)}>`;

describe('the context', () => {
  it('is generated from the schema', async () => {
    expect(await context()).toMatchSnapshot();
  });

  it('round-trips an entity to the properties the schema projects from', async () => {
    const quads = await quadsOf(
      `/v1/entities/${encodeURIComponent(NIGHT_WATCH)}`,
      'en',
    );
    const work = entity(NIGHT_WATCH);
    expect(quads).toEqual(
      expect.arrayContaining([
        `${work} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <${SCHEMA}CreativeWork> .`,
        // The label field named `name` is the plain-string name.
        `${work} <${SCHEMA}name> "The Night Watch" .`,
        `${work} <${SCHEMA}description> "Schutterij"@nl .`,
        `${work} <${SCHEMA}keywords> "schutterij" .`,
        `${work} <${SCHEMA}dateCreated> "1642" .`,
        `${work} <${VOCAB}hasImage> "true"^^<http://www.w3.org/2001/XMLSchema#boolean> .`,
        `${work} <${SCHEMA}sameAs> <http://www.wikidata.org/entity/Q219831> .`,
        `${work} <http://www.w3.org/2002/07/owl#sameAs> <${NIGHT_WATCH}> .`,
        `${work} <${SCHEMA}creator> ${entity(REMBRANDT)} .`,
        `${entity(REMBRANDT)} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <${SCHEMA}Person> .`,
        `${entity(REMBRANDT)} <${SCHEMA}name> "Rembrandt"@en .`,
        `${entity(REMBRANDT)} <https://www.w3.org/ns/activitystreams#name> "Rembrandt" .`,
      ]),
    );
    const media = quads.find((quad) =>
      quad.startsWith(`${work} <${SCHEMA}associatedMedia> `),
    );
    const node = media!.split(' ')[2];
    expect(quads).toEqual(
      expect.arrayContaining([
        `${node} <${SCHEMA}contentUrl> "https://images.example.org/1.jpg" .`,
        `${node} <${SCHEMA}caption> "Overview" .`,
      ]),
    );
  });

  it('round-trips a facet collection, booleans and ranges included', async () => {
    const booleans = await quadsOf(
      '/v1/collections/creative-works/facets/hasImage',
    );
    expect(booleans).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          new RegExp(
            `<${SPEC}value> "true"\\^\\^<http://www.w3.org/2001/XMLSchema#boolean> \\.$`,
          ),
        ),
        expect.stringMatching(new RegExp(`<${SPEC}value> _:b\\d+ \\.$`)),
      ]),
    );
    const ranges = await quadsOf(
      '/v1/collections/creative-works/facets/dateCreated',
    );
    expect(ranges).toEqual(
      expect.arrayContaining([
        expect.stringMatching(new RegExp(`<${SPEC}min> "1600-01-01" \\.$`)),
        expect.stringMatching(new RegExp(`<${SPEC}count> "41"`)),
      ]),
    );
  });

  it('round-trips a collection page’s items in order', async () => {
    const quads = await quadsOf('/v1/collections/creative-works');
    expect(quads).toEqual(
      expect.arrayContaining([
        `<${BASE}/v1/collections/creative-works> <https://www.w3.org/ns/activitystreams#totalItems> "1"^^<http://www.w3.org/2001/XMLSchema#integer> .`,
        expect.stringMatching(
          /<http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#first> <https:\/\/api\.example\.org\/v1\/entities\//,
        ),
      ]),
    );
  });
});

describe('the vocabulary namespace', () => {
  it('mints the specification’s terms in the namespace a deployment names', async () => {
    const { get } = api({ vocabulary: 'https://example.org/terms/' });
    const body = await (await get('/v1/context.json')).json();
    expect(body['@context'].FacetItem).toBe(
      'https://example.org/terms/FacetItem',
    );
  });

  it('refuses a namespace a term cannot be appended to', () => {
    expect(() => api({ vocabulary: 'https://example.org/terms' })).toThrow(
      'vocabulary must be an absolute IRI ending in # or /; got “https://example.org/terms”.',
    );
  });
});

describe('a schema that cannot be served as linked data', () => {
  const handlerFor =
    (...types: SearchType[]) =>
    () =>
      createSearchRestHandler({
        engine: stubEngine(searchSchema(...types)),
        apiVersion: '1.0.0',
        baseUrl: BASE,
      });
  const type = (fields: SearchType['fields'], extra = {}): SearchType => ({
    name: 'Thing',
    class: 'https://example.org/Thing',
    fields,
    ...extra,
  });

  it('is refused when a field takes a term every entity carries', () => {
    expect(
      handlerFor(
        type([
          {
            name: 'type',
            kind: 'keyword',
            output: true,
            path: 'https://example.org/type',
          },
        ]),
      ),
    ).toThrow(/“Thing\.type” takes a term every entity carries/);
  });

  it('is refused when a field takes the name of an entity labelled otherwise', () => {
    expect(
      handlerFor(
        type([
          {
            name: 'name',
            kind: 'keyword',
            output: true,
            path: 'https://example.org/name',
          },
        ]),
      ),
    ).toThrow(/the type’s label field is “label”/);
  });

  it('is refused when a Root Type takes the name of a resource type', () => {
    expect(handlerFor({ ...type([]), name: 'Page' })).toThrow(
      /Root Type “Page” takes the name of a term/,
    );
  });

  it('is refused when a collection path is reserved', () => {
    expect(handlerFor({ ...type([]), name: 'Facet' })).toThrow(
      /reserved path “facets”/,
    );
  });
});
