import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSearchApiServer, type SearchApiServer } from '../src/server.js';
import type { ServerConfig } from '../src/config.js';

const config: ServerConfig = {
  schemaModulePath: fileURLToPath(
    new URL('./fixtures/search-schema.mjs', import.meta.url),
  ),
  port: 0,
  surfaces: ['graphql'],
  restApiVersion: '1.0.0',
  graphqlEndpoint: '/graphql',
  playground: true,
  // The engine is constructed but never searched in these tests, so the
  // Typesense connection points nowhere.
  typesense: { host: 'localhost', port: 1, protocol: 'http', apiKey: 'none' },
};

const PUBLIC_URL = 'https://search.example.org';
const withRest: Partial<ServerConfig> = {
  surfaces: ['graphql', 'rest'],
  publicUrl: PUBLIC_URL,
};

let server: SearchApiServer | undefined;
let baseUrl: string;

async function boot(overrides: Partial<ServerConfig> = {}): Promise<void> {
  server = await createSearchApiServer({ ...config, ...overrides });
  const port = await server.start();
  baseUrl = `http://localhost:${port}`;
}

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

describe('createSearchApiServer', () => {
  it('answers the liveness endpoint', async () => {
    await boot();
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('serves the SDL without a running introspection query', async () => {
    await boot();
    const response = await fetch(`${baseUrl}/graphql?sdl`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('datasets');
  });

  it('serves the self-contained playground on GET', async () => {
    await boot();
    const response = await fetch(`${baseUrl}/graphql`, {
      headers: { accept: 'text/html' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    // Consume the (large) page, releasing the connection before stop().
    expect(await response.text()).toContain('graphiql');
  });

  it('executes GraphQL over POST', async () => {
    await boot();
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __schema { queryType { name } } }' }),
    });
    expect(response.status).toBe(200);
    const { data, errors } = (await response.json()) as {
      data: { __schema: { queryType: { name: string } } };
      errors?: unknown;
    };
    expect(errors).toBeUndefined();
    expect(data.__schema.queryType.name).toBe('Query');
  });

  it('redirects the root to the endpoint', async () => {
    await boot();
    const response = await fetch(baseUrl, { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${baseUrl}/graphql`);
  });

  it('answers unknown paths with 404', async () => {
    await boot();
    const response = await fetch(`${baseUrl}/nope`);
    expect(response.status).toBe(404);
  });

  it('serves REST beside GraphQL, with ids under the public URL', async () => {
    await boot(withRest);
    const response = await fetch(`${baseUrl}/v1/collections`);
    expect(response.status).toBe(200);
    expect(response.headers.get('api-version')).toBe('1.0.0');
    expect(await response.json()).toMatchObject({
      id: `${PUBLIC_URL}/v1/collections`,
      items: [{ id: `${PUBLIC_URL}/v1/collections/datasets`, name: 'Dataset' }],
    });
  });

  it('refuses to serve REST without a public URL', async () => {
    await expect(
      createSearchApiServer({ ...config, surfaces: ['rest'] }),
    ).rejects.toThrow('PUBLIC_URL is required to serve the REST surface.');
  });

  it('applies the type’s queryDefaults to REST queries, in the response language', async () => {
    await boot(withRest);
    // The engine points nowhere, so the search itself fails after the policy ran.
    const logged = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const response = await fetch(`${baseUrl}/v1/collections/datasets`, {
      headers: { 'accept-language': 'en' },
    });
    expect(response.status).toBe(500);
    await response.body?.cancel();
    expect(
      (globalThis as { lastQueryDefaults?: unknown }).lastQueryDefaults,
    ).toEqual({ locale: 'en', acceptLanguage: ['en'] });
    logged.mockRestore();
  });

  it('keeps an encoded slash inside its path segment', async () => {
    await boot(withRest);
    const response = await fetch(
      `${baseUrl}/v1/collections/datasets/facets/a%2Fb`,
    );
    expect(response.status).toBe(404);
    expect((await response.json()).detail).toBe(
      'Collection “datasets” has no facet “a/b”.',
    );
  });

  it('serves GraphQL alone by default', async () => {
    await boot();
    expect((await fetch(`${baseUrl}/v1/collections`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/graphql?sdl`)).status).toBe(200);
  });

  it('serves REST under the public URL’s path', async () => {
    await boot({
      surfaces: ['rest'],
      publicUrl: 'https://example.org/search/',
    });
    const root = await fetch(baseUrl, { redirect: 'manual' });
    expect(root.headers.get('location')).toBe(`${baseUrl}/search/v1`);
    expect((await fetch(`${baseUrl}/search/v1`)).status).toBe(200);
  });

  it('serves REST alone, redirecting the root to it', async () => {
    await boot({ surfaces: ['rest'], publicUrl: PUBLIC_URL });
    expect((await fetch(`${baseUrl}/graphql?sdl`)).status).toBe(404);
    const root = await fetch(baseUrl, { redirect: 'manual' });
    expect(root.headers.get('location')).toBe(`${baseUrl}/v1`);
  });

  it('serves a custom endpoint path', async () => {
    await boot({ graphqlEndpoint: '/api/graphql' });
    const response = await fetch(`${baseUrl}/api/graphql?sdl`);
    expect(response.status).toBe(200);
  });
});
