import type { SearchField, SearchSchema, SearchType } from '@lde/search';
import {
  facetsOf,
  labelSourceNamesOf,
  nestedReferenceType,
  outputFields,
} from '@lde/search/adapter';
import { SOURCE_TERM } from './context.js';
import {
  DEFAULT_FACET_SIZE,
  DEFAULT_PAGE_SIZE,
  type Api,
} from './resources.js';

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({
  $ref: `#/components/schemas/${name}`,
});

const problems = {
  '400': { $ref: '#/components/responses/Problem' },
  '404': { $ref: '#/components/responses/Problem' },
  '406': { $ref: '#/components/responses/Problem' },
  '500': { $ref: '#/components/responses/Problem' },
};

const resource = (schema: Schema) => ({
  description: 'The resource, as JSON-LD or as JSON: the same body.',
  headers: {
    'API-Version': { $ref: '#/components/headers/API-Version' },
    'Content-Language': { $ref: '#/components/headers/Content-Language' },
  },
  content: {
    'application/ld+json': { schema },
    'application/json': { schema },
  },
});

const parameter = (
  name: string,
  description: string,
  schema: Schema,
): Schema => ({ name, in: 'query', required: false, description, schema });

/**
 * The OpenAPI 3.1 description of the API a schema serves: one path per
 * collection and facet collection, each Root Type’s entity shape generated
 * from its served fields, and the shared resource shapes.
 */
export function buildOpenApi(
  api: Api,
  apiVersion: string,
  base: string,
): Schema {
  const paths: Record<string, Schema> = {
    '/': get('The API root', ref('Api')),
    '/collections': get(
      'The root curated collection: one collection per type',
      ref('CuratedCollection'),
    ),
    '/entities/{entity}': {
      get: {
        summary: 'An entity',
        parameters: [
          {
            name: 'entity',
            in: 'path',
            required: true,
            description:
              'The data provider’s IRI of the entity, percent-encoded.',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': resource({
            oneOf: [...api.collections.values()].map((type) => ref(type.name)),
          }),
          ...problems,
        },
      },
    },
    '/context.json': {
      get: {
        summary: 'The JSON-LD context every resource names',
        responses: {
          '200': {
            description: 'The JSON-LD context document.',
            content: {
              'application/ld+json': { schema: { type: 'object' } },
              'application/json': { schema: { type: 'object' } },
            },
          },
        },
      },
    },
    '/openapi.json': {
      get: {
        summary: 'This description',
        responses: {
          '200': {
            description: 'The OpenAPI document.',
            content: {
              'application/vnd.oai.openapi+json': {
                schema: { type: 'object' },
              },
              'application/json': { schema: { type: 'object' } },
            },
          },
        },
      },
    },
  };
  const schemas: Record<string, Schema> = { ...SHARED_SCHEMAS };
  for (const [path, searchType] of api.collections) {
    schemas[searchType.name] = entitySchema(searchType, api.schema);
    paths[`/collections/${path}`] = {
      get: {
        summary: `The ${searchType.name} collection, or one of its pages`,
        parameters: [
          parameter('q', 'A keyword query for filtering the items.', {
            type: 'string',
          }),
          parameter(
            'orderBy',
            'Comma-separated sort criteria: relevance[:desc], value[:asc|:desc].',
            { type: 'string' },
          ),
          parameter('size', 'The number of items per page.', {
            type: 'integer',
            minimum: 1,
            maximum: api.maxPageSize,
            default: Math.min(DEFAULT_PAGE_SIZE, api.maxPageSize),
          }),
          parameter('page', 'The page to retrieve, numbered from 1.', {
            type: 'integer',
            minimum: 1,
          }),
        ],
        responses: {
          '200': resource({
            oneOf: [ref('CuratedCollection'), ref('Page')],
          }),
          ...problems,
        },
      },
    };
    const facets = facetsOf(searchType, api.schema);
    if (facets.length === 0) {
      continue;
    }
    paths[`/collections/${path}/facets`] = get(
      `The facet collections of the ${searchType.name} collection`,
      ref('Collection'),
    );
    paths[`/collections/${path}/facets/{facet}`] = {
      get: {
        summary: `A facet collection of the ${searchType.name} collection`,
        parameters: [
          {
            name: 'facet',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: facets.map((facet) => facet.name) },
          },
          parameter('q', 'A keyword query for filtering the facet values.', {
            type: 'string',
          }),
          parameter('size', 'The most facet values to retrieve.', {
            type: 'integer',
            minimum: 1,
            maximum: api.maxFacetLimit,
            default: Math.min(DEFAULT_FACET_SIZE, api.maxFacetLimit),
          }),
          parameter(
            'orderBy',
            'The order of the facet values. A boolean, presence or binned facet takes count or value, each ascending or descending, and lists bins low to high by default; any other facet only count:desc, its default.',
            {
              type: 'string',
              enum: [
                'count',
                'count:asc',
                'count:desc',
                'value',
                'value:asc',
                'value:desc',
              ],
            },
          ),
        ],
        responses: { '200': resource(ref('FacetCollection')), ...problems },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Search API', version: apiVersion },
    servers: [{ url: base }],
    paths,
    components: {
      schemas,
      headers: {
        'API-Version': {
          description: 'The full version of the API.',
          schema: { type: 'string' },
        },
        'Content-Language': {
          description: 'The response language.',
          schema: { type: 'string' },
        },
      },
      responses: {
        Problem: {
          description: 'A problem, as Problem Details.',
          content: { 'application/problem+json': { schema: ref('Problem') } },
        },
      },
    },
  };
}

function get(summary: string, schema: Schema): Schema {
  return {
    get: { summary, responses: { '200': resource(schema), ...problems } },
  };
}

/** The shape of a Root Type’s entities. */
function entitySchema(searchType: SearchType, schema: SearchSchema): Schema {
  return {
    type: 'object',
    required: ['id', 'type'],
    properties: {
      id: { type: 'string', format: 'uri' },
      type: { const: searchType.name },
      name: { type: 'string' },
      [SOURCE_TERM]: {
        type: 'string',
        format: 'iri',
        description: 'The data provider’s IRI of the entity.',
      },
      ...fieldProperties(searchType, schema),
    },
  };
}

function fieldProperties(
  searchType: SearchType,
  schema: SearchSchema,
): Record<string, Schema> {
  return Object.fromEntries(
    outputFields(searchType).map((field) => [
      field.name,
      {
        ...(field.array === true
          ? { type: 'array', items: valueSchema(field, schema) }
          : valueSchema(field, schema)),
        ...(field.description !== undefined && {
          description: field.description,
        }),
        ...(field.deprecated !== undefined && { deprecated: true }),
      },
    ]),
  );
}

function valueSchema(field: SearchField, schema: SearchSchema): Schema {
  switch (field.kind) {
    case 'text':
      return ref('LanguageString');
    case 'keyword':
    case 'period':
      return { type: 'string' };
    case 'integer':
      return { type: 'integer' };
    case 'number':
      return { type: 'number' };
    case 'boolean':
      return { type: 'boolean' };
    case 'date':
      return { type: 'string', description: 'An ISO 8601 date or date-time.' };
    case 'reference': {
      if (field.ref?.strategy === 'idOnly') {
        return { type: 'string', format: 'iri' };
      }
      const nested = nestedReferenceType(schema, field);
      if (nested !== undefined) {
        return { type: 'object', properties: fieldProperties(nested, schema) };
      }
      const targets = labelSourceNamesOf(field).map((name) => ref(name));
      return targets.length === 1 ? targets[0]! : { oneOf: targets };
    }
  }
}

const reference = (type: string): Schema => ({
  type: 'object',
  required: ['id', 'type'],
  properties: {
    id: { type: 'string', format: 'uri' },
    type: { type: 'string', ...(type === '' ? {} : { const: type }) },
    name: { type: 'string' },
  },
});

/** The specification’s resource shapes, shared by every schema. */
const SHARED_SCHEMAS: Record<string, Schema> = {
  Problem: {
    type: 'object',
    required: ['type', 'status', 'title', 'detail'],
    properties: {
      status: { type: 'integer' },
      title: { type: 'string' },
      detail: { type: 'string' },
      type: { type: 'string', format: 'uri' },
    },
  },
  LanguageString: {
    type: 'object',
    required: ['value'],
    properties: {
      value: { type: 'string' },
      language: {
        type: 'string',
        description: 'The value’s language; absent for untagged text.',
      },
    },
  },
  Api: {
    type: 'object',
    required: ['id', 'type', 'availableLanguages'],
    properties: {
      '@context': { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uri' },
      type: { const: 'Api' },
      availableLanguages: { type: 'array', items: { type: 'string' } },
      collections: reference('CuratedCollection'),
    },
  },
  Collection: {
    type: 'object',
    required: ['id', 'type', 'name'],
    properties: {
      '@context': { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uri' },
      type: { type: 'string' },
      name: { type: 'string' },
      totalItems: { type: 'integer' },
      items: { type: 'array', items: reference('') },
      belongsTo: reference(''),
    },
  },
  CuratedCollection: {
    type: 'object',
    required: ['id', 'type', 'name'],
    properties: {
      '@context': { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uri' },
      type: { const: 'CuratedCollection' },
      name: { type: 'string' },
      totalItems: { type: 'integer' },
      items: { type: 'array', items: { type: 'object' } },
      pageUriTemplate: { type: 'string' },
      first: { type: 'object' },
      last: reference('Page'),
      partOf: reference('CuratedCollection'),
      capabilities: { type: 'array', items: { type: 'string', format: 'uri' } },
      facets: reference('Collection'),
    },
  },
  Page: {
    type: 'object',
    required: ['id', 'type', 'name', 'items'],
    properties: {
      '@context': { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uri' },
      type: { const: 'Page' },
      name: { type: 'string' },
      items: { type: 'array', items: { type: 'object' } },
      prev: reference('Page'),
      next: reference('Page'),
      partOf: { type: 'object' },
    },
  },
  FacetCollection: {
    type: 'object',
    required: ['id', 'type', 'name', 'dimension', 'items', 'partOf'],
    properties: {
      '@context': { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uri' },
      type: { const: 'FacetCollection' },
      name: { type: 'string' },
      dimension: { type: 'string' },
      totalItems: { type: 'integer' },
      estimatedTotalItems: { type: 'integer' },
      items: { type: 'array', items: ref('FacetItem') },
      partOf: reference('Collection'),
      capabilities: { type: 'array', items: { type: 'string', format: 'uri' } },
    },
  },
  FacetItem: {
    type: 'object',
    required: ['type', 'count', 'value'],
    properties: {
      type: { const: 'FacetItem' },
      count: { type: 'integer' },
      value: {
        type: 'object',
        required: ['type', 'name'],
        properties: {
          id: { type: 'string', format: 'uri' },
          type: { type: 'string' },
          name: { type: 'string' },
          value: { type: 'boolean' },
          min: { type: ['string', 'number'] },
          max: { type: ['string', 'number'] },
        },
      },
    },
  },
};
