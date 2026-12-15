import type {
  RootType,
  SearchEngine,
  SearchQuery,
  SearchSchema,
} from '@lde/search';
import { physicalNameTokens } from '@lde/search/adapter';
import { buildContext } from './context.js';
import {
  negotiateLanguage,
  negotiateMediaType,
  supportedLanguages,
} from './negotiation.js';
import { buildOpenApi } from './openapi.js';
import {
  apiRoot,
  collection,
  confirmLinks,
  entityResource,
  facetCollection,
  facetCollections,
  Problem,
  rootCollection,
  type Api,
  type Scope,
} from './resources.js';

/**
 * A framework-agnostic request handler: anything that speaks Fetch
 * `Request`/`Response` mounts it – SvelteKit, Hono, Fastify through a bridge,
 * `node:http` through `@whatwg-node/server`.
 */
export type SearchRestHandler = (request: Request) => Promise<Response>;

/** Per-Root-Type fine-tuning, keyed by the type’s `name`. */
export interface SearchRestTypeOptions {
  /** The deployment’s policy for every query of this type – a default
   *  filter, tie-breaking sorts – applied before the query reaches the
   *  engine, as the GraphQL surface’s `queryDefaults` is. Paging stays the
   *  request’s. */
  readonly queryDefaults?: (query: SearchQuery) => SearchQuery;
}

export interface SearchRestHandlerOptions {
  /** The engine every request searches. Its schema is what the API serves. */
  readonly engine: SearchEngine;
  /**
   * The full version of the API this deployment serves, `MAJOR.MINOR.PATCH`,
   * sent in every response’s `API-Version` header. Its major version is the
   * path prefix: `2.1.0` serves `/v2`.
   */
  readonly apiVersion: string;
  /**
   * The absolute URL the API is reachable at, without the version prefix –
   * `https://api.example.org`, or `https://example.org/search` behind a proxy
   * that mounts it under a path. Every `id` is built from it, so resources
   * stay dereferenceable whatever host or path the request arrived on – never
   * built from the request’s `Host` header, which a client controls.
   */
  readonly baseUrl: string;
  /** The largest page a collection serves (`size`). @default 100 */
  readonly maxPageSize?: number;
  /** The most values a facet collection serves (`size`). @default 100 */
  readonly maxFacetLimit?: number;
  /**
   * The most engine searches one request may run: the resource’s own – one
   * per Root Type for an entity, whose IRI names no type – then those that
   * confirm the response’s links, in batches of 100 IRIs per linked type. A
   * link left unconfirmed when the searches run out loses its `id`. At least
   * the number of Root Types. @default 10, or the number of Root Types when
   * that is more
   */
  readonly maxSearches?: number;
  /**
   * The names of a boolean facet’s values, by language tag: `{ en: { true:
   * 'Yes', false: 'No' } }`. A response language without labels names them
   * `true` and `false`. @default English and Dutch: Yes/No, Ja/Nee
   */
  readonly booleanLabels?: Readonly<
    Record<string, { readonly true: string; readonly false: string }>
  >;
  /** Per-type options, keyed by the Root Type’s `name`. */
  readonly types?: Readonly<Record<string, SearchRestTypeOptions>>;
}

const DEFAULT_BOOLEAN_LABELS = {
  en: { true: 'Yes', false: 'No' },
  nl: { true: 'Ja', false: 'Nee' },
};

const JSON_LD = 'application/ld+json';
const JSON_TYPE = 'application/json';
const OPENAPI = 'application/vnd.oai.openapi+json';
const PROBLEM = 'application/problem+json';

/** The path identifiers the specification reserves for its own endpoints. */
const RESERVED_PATHS = [
  'collections',
  'facets',
  'queryables',
  'suggestions',
  'search',
];

/**
 * The search API as REST, following NDE’s Integration Layer API
 * specification: one curated collection per Root Type, searched with `q`,
 * ordered with `orderBy` and paged by number; the facet collections of each;
 * every indexed document as an entity at `/entities/{IRI}`; the JSON-LD
 * context generated from the schema at `/context.json`; and an OpenAPI
 * description at `/openapi.json`, all under `/v{major}`.
 *
 * Resources are JSON-LD by default and plain JSON on request – the same body.
 * Each response is in one language, negotiated from `Accept-Language` among
 * the languages the schema’s text fields declare. Errors are Problem Details.
 * Every response allows any origin (CORS).
 *
 * Throws when the schema cannot be served as linked data
 * ({@link buildContext}), or a type’s collection path clashes.
 */
export function createSearchRestHandler(
  options: SearchRestHandlerOptions,
): SearchRestHandler {
  const { engine } = options;
  const schema = engine.schema as SearchSchema;
  const prefix = restApiRoot(options);
  const base = `${new URL(options.baseUrl).origin}${prefix}`;

  const api: Api = {
    engine,
    schema,
    languages: supportedLanguages(schema),
    maxPageSize: positive('maxPageSize', options.maxPageSize ?? 100),
    maxFacetLimit: positive('maxFacetLimit', options.maxFacetLimit ?? 100),
    maxSearches: atLeast(
      'maxSearches',
      options.maxSearches ?? Math.max(10, schema.size),
      schema.size,
      'the number of Root Types, which an entity lookup searches',
    ),
    booleanLabels: options.booleanLabels ?? DEFAULT_BOOLEAN_LABELS,
    collections: collectionPaths(schema),
    queryDefaults: (searchType) =>
      options.types?.[searchType.name]?.queryDefaults ?? ((query) => query),
  };
  const context = JSON.stringify(buildContext(schema));
  let openApiDocument: string | undefined;
  const headers = (extra: Record<string, string> = {}) => ({
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'API-Version, Content-Language',
    'api-version': options.apiVersion,
    vary: 'Accept, Accept-Language',
    ...extra,
  });

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // Problem Details, typed by a URI under the API that names the kind of
    // problem: its title in kebab case, such as `/v1/problems/not-found`.
    const problem = (status: number, title: string, detail: string) =>
      new Response(
        JSON.stringify({
          type: `${base}/problems/${title.toLowerCase().replaceAll(' ', '-')}`,
          status,
          title,
          detail,
        }),
        {
          status,
          headers: headers({
            'content-type': PROBLEM,
            'content-language': 'en',
          }),
        },
      );
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: headers({
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers':
            'Accept, Accept-Language, Content-Type, If-None-Match, If-Modified-Since, Origin, User-Agent',
          'access-control-max-age': '7200',
        }),
      });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const response = problem(
        405,
        'Method not allowed',
        `${request.method} is not allowed; this API is read-only.`,
      );
      response.headers.set('allow', 'GET, HEAD, OPTIONS');
      return response;
    }
    const segments = routeOf(url.pathname, prefix);
    const route = segments && match(segments);
    if (route === undefined) {
      return problem(
        404,
        'Resource not found',
        `Nothing is served at ${url.pathname}.`,
      );
    }

    try {
      const mediaType = negotiateMediaType(
        request.headers.get('accept'),
        route.mediaTypes,
      );
      if (mediaType === undefined) {
        return problem(
          406,
          'Not acceptable',
          `This resource is served as ${route.mediaTypes.join(' or ')}.`,
        );
      }
      if ('body' in route) {
        return respond(request, route.body(), mediaType, headers());
      }
      const language = negotiateLanguage(
        request.headers.get('accept-language'),
        api.languages,
      );
      if (language === undefined) {
        return problem(
          406,
          'Not acceptable',
          `This resource is available in ${api.languages.join(', ')}.`,
        );
      }
      const scope: Scope = {
        base,
        schema,
        language,
        entityUri: (iri) => `${base}/entities/${encodeURIComponent(iri)}`,
        links: [],
        searches: { remaining: api.maxSearches },
      };
      const resource = await route.resource(scope, url.searchParams);
      await confirmLinks(api, scope);
      return respond(
        request,
        JSON.stringify(resource),
        mediaType,
        headers({ 'content-language': language }),
      );
    } catch (error) {
      if (error instanceof Problem) {
        return problem(error.status, error.title, error.message);
      }
      console.error(error);
      return problem(
        500,
        'Internal server error',
        'The search engine could not answer the request.',
      );
    }
  };

  /** The route the path segments after the version prefix name. */
  function match(segments: readonly string[]): Route | undefined {
    const resource = (
      build: (scope: Scope, parameters: URLSearchParams) => unknown,
    ): Route => ({ mediaTypes: [JSON_LD, JSON_TYPE], resource: build });
    const [first, second, third, fourth, ...rest] = segments;
    if (rest.length > 0) {
      return undefined;
    }
    if (first === undefined) {
      return resource((scope) => apiRoot(api, scope));
    }
    if (first === 'context.json' && second === undefined) {
      return { mediaTypes: [JSON_LD, JSON_TYPE], body: () => context };
    }
    if (first === 'openapi.json' && second === undefined) {
      return {
        mediaTypes: [OPENAPI, JSON_TYPE],
        body: () =>
          (openApiDocument ??= JSON.stringify(
            buildOpenApi(api, options.apiVersion, base),
          )),
      };
    }
    if (first === 'entities' && second !== undefined && third === undefined) {
      return resource((scope) => entityResource(api, scope, second));
    }
    if (first !== 'collections') {
      return undefined;
    }
    if (second === undefined) {
      return resource((scope) => rootCollection(api, scope));
    }
    if (third === undefined) {
      return resource((scope, parameters) =>
        collection(api, scope, second, parameters),
      );
    }
    if (third !== 'facets') {
      return undefined;
    }
    if (fourth === undefined) {
      return resource((scope) => facetCollections(api, scope, second));
    }
    return resource((scope, parameters) =>
      facetCollection(api, scope, second, fourth, parameters),
    );
  }
}

/**
 * The path the API root is served at: the path of `baseUrl`, then
 * `/v{major}` – `/v1`, or `/search/v1` for `https://example.org/search`.
 * Throws when `apiVersion` is not `MAJOR.MINOR.PATCH`.
 */
export function restApiRoot(
  options: Pick<SearchRestHandlerOptions, 'apiVersion' | 'baseUrl'>,
): string {
  const major = /^(\d+)\.\d+\.\d+/.exec(options.apiVersion)?.[1];
  if (major === undefined) {
    throw new Error(
      `apiVersion must be a full version, MAJOR.MINOR.PATCH; got “${options.apiVersion}”.`,
    );
  }
  const path = new URL(options.baseUrl).pathname;
  return `${path.replace(/\/+$/, '')}/v${major}`;
}

/** One endpoint: the media types it serves, and either a fixed body or a
 *  resource built per request. */
type Route = { readonly mediaTypes: readonly string[] } & (
  | { readonly body: () => string }
  | {
      readonly resource: (scope: Scope, parameters: URLSearchParams) => unknown;
    }
);

function respond(
  request: Request,
  body: string,
  mediaType: string,
  headers: Record<string, string>,
): Response {
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: { ...headers, 'content-type': mediaType },
  });
}

/**
 * The decoded path segments after the version prefix, or `undefined` for a
 * path outside it. Decoded one by one, so an encoded `/` in an entity’s IRI
 * stays inside its segment.
 */
function routeOf(pathname: string, prefix: string): string[] | undefined {
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
    return undefined;
  }
  const rest = pathname.slice(prefix.length).replace(/^\/|\/$/g, '');
  if (rest === '') {
    return [];
  }
  try {
    return rest.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined;
  }
}

/**
 * Each Root Type’s collection path identifier: its name in kebab case,
 * pluralized as an engine names its container (`CreativeWork` →
 * `creative-works`, `Person` → `people`). Throws on two types sharing one,
 * and on one the specification reserves.
 */
function collectionPaths(schema: SearchSchema): Map<string, RootType> {
  const paths = new Map<string, RootType>();
  for (const searchType of schema.values()) {
    const path = physicalNameTokens(searchType).join('-');
    if (RESERVED_PATHS.includes(path)) {
      throw new Error(
        `Root Type “${searchType.name}” would be served at the reserved path “${path}”; rename it.`,
      );
    }
    const clash = paths.get(path);
    if (clash !== undefined) {
      throw new Error(
        `Root Types “${clash.name}” and “${searchType.name}” would both be served at “${path}”; rename one.`,
      );
    }
    paths.set(path, searchType);
  }
  return paths;
}

function positive(name: string, value: number): number {
  return atLeast(name, value, 1);
}

function atLeast(
  name: string,
  value: number,
  minimum: number,
  reason?: string,
): number {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(
      `${name} must be an integer of at least ${minimum}${reason === undefined ? '' : `, ${reason}`}; got ${value}.`,
    );
  }
  return value;
}
