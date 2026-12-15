// The OpenAPI definition the specification requires:
// https://docs.nde.nl/integration-layer-api/rest/rules#documentation
import { describe, expect, it } from 'vitest';
import { Validator } from '@seriousme/openapi-schema-validator';
import { api, BASE } from './fixtures.js';

describe('the OpenAPI definition', () => {
  it('is a valid OpenAPI 3.1 document describing every endpoint', async () => {
    const { get } = api();
    const response = await get('/v1/openapi.json');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(
      'application/vnd.oai.openapi+json',
    );
    const document = await response.json();

    const result = await new Validator().validate(document);
    expect(result.errors).toBeUndefined();
    expect(result.valid).toBe(true);

    expect(document.info.version).toBe('1.2.3');
    expect(document.servers).toEqual([{ url: `${BASE}/v1` }]);
    expect(Object.keys(document.paths)).toEqual([
      '/',
      '/collections',
      '/entities/{entity}',
      '/context.json',
      '/openapi.json',
      '/collections/creative-works',
      '/collections/creative-works/facets',
      '/collections/creative-works/facets/{facet}',
      '/collections/people',
    ]);
    expect(
      document.paths['/collections/creative-works/facets/{facet}'].get
        .parameters[0].schema.enum,
    ).toEqual(['keyword', 'creator', 'dateCreated', 'width', 'hasImage']);
  });

  it('describes each type’s entities from its served fields', async () => {
    const { get } = api();
    const { components } = await (
      await get('/v1/openapi.json', { accept: 'application/json' })
    ).json();
    const work = components.schemas.CreativeWork;
    expect(work.properties.description).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/LanguageString' },
    });
    expect(work.properties.creator).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/Person' },
    });
    expect(work.properties.media.items.properties.contentUrl).toEqual({
      type: 'string',
    });
    expect(work.properties.hasImage).toEqual({ type: 'boolean' });
  });
});
