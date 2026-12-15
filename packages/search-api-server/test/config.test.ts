import { describe, expect, it } from 'vitest';
import { configFromEnvironment } from '../src/config.js';

const minimal = {
  TYPESENSE_HOST: 'typesense.internal',
  TYPESENSE_API_KEY: 'search-only-key',
};

describe('configFromEnvironment', () => {
  it('applies defaults with only the required variables set', () => {
    const config = configFromEnvironment(minimal);
    expect(config).toEqual({
      schemaModulePath: '/config/search-schema.mjs',
      port: 4000,
      graphql: true,
      graphqlEndpoint: '/graphql',
      playground: true,
      maxDepth: undefined,
      maxCost: undefined,
      maxSearches: undefined,
      typesense: {
        host: 'typesense.internal',
        port: 8108,
        protocol: 'http',
        apiKey: 'search-only-key',
      },
    });
  });

  it('reads every override', () => {
    const config = configFromEnvironment({
      ...minimal,
      SCHEMA_MODULE: '/mnt/schema.mjs',
      PORT: '8080',
      SEARCH_API_SURFACES: 'REST',
      REST_API_VERSION: '2.1.0',
      REST_VOCABULARY: 'https://example.org/terms#',
      PUBLIC_URL: 'https://search.example.org',
      GRAPHQL_ENDPOINT: '/api/graphql',
      PLAYGROUND: 'false',
      MAX_DEPTH: '10',
      MAX_COST: '1000',
      MAX_SEARCHES: '20',
      TYPESENSE_PORT: '443',
      TYPESENSE_PROTOCOL: 'https',
    });
    expect(config).toEqual({
      schemaModulePath: '/mnt/schema.mjs',
      port: 8080,
      graphql: false,
      rest: {
        apiVersion: '2.1.0',
        publicUrl: 'https://search.example.org',
        vocabulary: 'https://example.org/terms#',
      },
      graphqlEndpoint: '/api/graphql',
      playground: false,
      maxDepth: 10,
      maxCost: 1000,
      maxSearches: 20,
      typesense: {
        host: 'typesense.internal',
        port: 443,
        protocol: 'https',
        apiKey: 'search-only-key',
      },
    });
  });

  it('reports all problems in one error', () => {
    let message = '';
    try {
      configFromEnvironment({
        PORT: 'eighty',
        TYPESENSE_PROTOCOL: 'ftp',
        SEARCH_API_SURFACES: 'graphql,soap',
        REST_API_VERSION: '1',
        PUBLIC_URL: 'search.example.org',
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('PORT must be a non-negative integer');
    expect(message).toContain('TYPESENSE_PROTOCOL must be “http” or “https”');
    expect(message).toContain('TYPESENSE_HOST is required');
    expect(message).toContain('TYPESENSE_API_KEY is required');
    expect(message).toContain(
      'SEARCH_API_SURFACES must list “graphql”, “rest” or both, got “soap”',
    );
    expect(message).toContain('REST_API_VERSION must be a full version');
    expect(message).toContain('PUBLIC_URL must be an absolute URL');
  });

  it('disables the playground case-insensitively', () => {
    expect(
      configFromEnvironment({ ...minimal, PLAYGROUND: 'FALSE' }).playground,
    ).toBe(false);
  });

  it('rejects a relative GraphQL endpoint', () => {
    expect(() =>
      configFromEnvironment({ ...minimal, GRAPHQL_ENDPOINT: 'graphql' }),
    ).toThrowError(/GRAPHQL_ENDPOINT must be an absolute path/);
  });

  it('requires a public URL to serve REST', () => {
    expect(() =>
      configFromEnvironment({
        ...minimal,
        SEARCH_API_SURFACES: 'graphql,rest',
      }),
    ).toThrowError(/PUBLIC_URL is required to serve the REST surface/);
  });

  it('refuses an empty surface list', () => {
    expect(() =>
      configFromEnvironment({ ...minimal, SEARCH_API_SURFACES: ' , ' }),
    ).toThrowError(/SEARCH_API_SURFACES must list at least one surface/);
  });

  it('treats an empty required variable as missing', () => {
    expect(() =>
      configFromEnvironment({ ...minimal, TYPESENSE_API_KEY: '' }),
    ).toThrowError(/TYPESENSE_API_KEY is required/);
  });
});
