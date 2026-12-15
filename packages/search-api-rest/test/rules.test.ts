// One test per MUST of the specification’s General rules that applies to the
// endpoints in scope: https://docs.nde.nl/integration-layer-api/rest/rules
import { describe, expect, it, vi } from 'vitest';
import { searchSchema } from '@lde/search';
import { createSearchRestHandler } from '../src/index.js';
import {
  api,
  BASE,
  fakeEngine,
  stubEngine,
  type TestResponse,
} from './fixtures.js';

const ENTITY = `/v1/entities/${encodeURIComponent('https://id.example.org/works/1')}`;

describe('versioning', () => {
  it('serves the major version as the path prefix', async () => {
    const { get } = api();
    expect((await get('/v1/collections')).status).toBe(200);
    expect((await get('/v2/collections')).status).toBe(404);
  });

  it('sends the full version in API-Version, on errors too', async () => {
    const { get } = api();
    expect((await get('/v1')).headers.get('api-version')).toBe('1.2.3');
    expect((await get('/v1/nothing')).headers.get('api-version')).toBe('1.2.3');
  });

  it('serves under the path of its base URL', async () => {
    const { engine } = fakeEngine();
    const handler = createSearchRestHandler({
      engine,
      apiVersion: '1.0.0',
      baseUrl: 'https://example.org/search/',
    });
    const response: TestResponse = await handler(
      new Request('http://internal:4000/search/v1/collections'),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).id).toBe(
      'https://example.org/search/v1/collections',
    );
  });

  it('refuses an apiVersion that is not a full version', () => {
    const { engine } = fakeEngine();
    expect(() =>
      createSearchRestHandler({ engine, apiVersion: '1', baseUrl: BASE }),
    ).toThrow(/MAJOR.MINOR.PATCH/);
  });
});

describe('media types', () => {
  it.each([
    [undefined, 'application/ld+json'],
    ['*/*', 'application/ld+json'],
    ['application/*', 'application/ld+json'],
    ['application/ld+json', 'application/ld+json'],
    ['application/json', 'application/json'],
    ['application/json, application/problem+json', 'application/json'],
    ['application/ld+json;q=0.5, application/json', 'application/json'],
    // JSON only when it alone is asked for: a wildcard accepts the default.
    ['application/json, */*', 'application/ld+json'],
    ['application/json, application/*;q=0.1', 'application/ld+json'],
  ])('answers Accept %s with %s', async (accept, contentType) => {
    const { get } = api();
    const response = await get(ENTITY, accept === undefined ? {} : { accept });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(contentType);
  });

  it('serves JSON and JSON-LD with the same body', async () => {
    const { get } = api();
    const jsonLd = await (await get(ENTITY)).text();
    const json = await (
      await get(ENTITY, { accept: 'application/json' })
    ).text();
    expect(json).toBe(jsonLd);
  });

  it('answers 406 when no offered media type is acceptable', async () => {
    const { get } = api();
    const response = await get(ENTITY, { accept: 'text/html' });
    expect(response.status).toBe(406);
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    );
  });

  it('sends Vary: Accept and Accept-Language', async () => {
    const { get } = api();
    for (const response of [await get(ENTITY), await get('/v1/nothing')]) {
      expect(response.headers.get('vary')).toBe('Accept, Accept-Language');
    }
  });
});

describe('languages', () => {
  it.each([
    [undefined, 'nl'],
    ['nl', 'nl'],
    ['en', 'en'],
    ['nl-NL, en;q=0.8', 'nl'],
    ['de, nl', 'nl'],
    ['en-GB', 'en'],
    ['nl;q=0, en', 'en'],
    ['*', 'nl'],
  ])(
    'answers Accept-Language %s in %s, one tag',
    async (acceptLanguage, language) => {
      const { get } = api();
      const response = await get(
        ENTITY,
        acceptLanguage === undefined
          ? {}
          : { 'accept-language': acceptLanguage },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-language')).toBe(language);
    },
  );

  it('answers 406 for an unsupported language, in its own language', async () => {
    const { get } = api();
    const response = await get(ENTITY, { 'accept-language': 'de' });
    expect(response.status).toBe(406);
    expect(response.headers.get('content-language')).toBe('en');
    expect((await response.json()).detail).toBe(
      'This resource is available in nl, en.',
    );
  });

  it('serves untagged text whatever the request prefers', async () => {
    const untagged = searchSchema({
      name: 'Note',
      class: 'https://example.org/Note',
      fields: [
        {
          name: 'text',
          kind: 'text',
          path: 'https://example.org/text',
          locales: ['und'],
          output: true,
        },
      ],
    });
    const handler = createSearchRestHandler({
      engine: stubEngine(untagged),
      apiVersion: '1.0.0',
      baseUrl: BASE,
    });
    const response: TestResponse = await handler(
      new Request(`${BASE}/v1`, { headers: { 'accept-language': 'de' } }),
    );
    expect(response.headers.get('content-language')).toBe('und');
    expect((await response.json()).availableLanguages).toEqual(['und']);
  });
});

describe('CORS', () => {
  it('allows any origin, on errors too, and exposes the language', async () => {
    const { get } = api();
    for (const response of [await get(ENTITY), await get('/v1/nothing')]) {
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-expose-headers')).toContain(
        'Content-Language',
      );
    }
  });

  it('answers a preflight request', async () => {
    const { get } = api();
    const response = await get(
      ENTITY,
      {
        origin: 'https://example.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'Accept-Language, If-None-Match',
      },
      'OPTIONS',
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toBe(
      'GET, HEAD, OPTIONS',
    );
    expect(response.headers.get('access-control-allow-headers')).toContain(
      'Accept-Language',
    );
  });
});

describe('errors', () => {
  it('answers Problem Details with status, title and detail', async () => {
    const { get } = api();
    const response = await get('/v1/collections/none');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    );
    expect(response.headers.get('content-language')).toBe('en');
    expect(await response.json()).toEqual({
      type: `${BASE}/v1/problems/resource-not-found`,
      status: 404,
      title: 'Resource not found',
      detail: 'No collection found with path identifier “none”.',
    });
  });

  it('refuses a method other than GET, HEAD and OPTIONS', async () => {
    const { get } = api();
    const response = await get('/v1/collections', {}, 'POST');
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('answers a failing engine with 500, without its message', async () => {
    const logged = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { engine } = fakeEngine();
    const handler = createSearchRestHandler({
      engine: {
        ...engine,
        search: async () => {
          throw new Error('connection refused');
        },
      },
      apiVersion: '1.0.0',
      baseUrl: BASE,
    });
    const response: TestResponse = await handler(
      new Request(`${BASE}${ENTITY}`),
    );
    expect(response.status).toBe(500);
    expect((await response.json()).detail).not.toContain('refused');
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it('answers HEAD without a body', async () => {
    const { get } = api();
    const response = await get('/v1/collections', {}, 'HEAD');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });
});
