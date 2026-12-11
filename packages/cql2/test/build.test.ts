import { describe, expect, it } from 'vitest';
import {
  buildFilter,
  compileFilter,
  describeFilter,
  type Cql2Expression,
  type FilterDescription,
  type QueryableLookup,
} from '../src/index.js';

const queryables: QueryableLookup = (property) => {
  switch (property) {
    case 'about':
      return { array: true };
    case 'genre':
      return {};
    case 'internalNote':
      return { reason: 'property “internalNote” is not for filters.' };
    default:
      return undefined;
  }
};

function condition(
  property: string,
  match: 'all' | 'any',
  values: string[],
): FilterDescription {
  return { kind: 'condition', property, match, values };
}

describe('buildFilter', () => {
  it('builds a_contains and a_overlaps for an array property', () => {
    expect(
      buildFilter(condition('about', 'all', ['pottery', 'plates']), queryables),
    ).toEqual({
      ok: true,
      filter: {
        op: 'a_contains',
        args: [{ property: 'about' }, ['pottery', 'plates']],
      },
    });
    expect(
      buildFilter(condition('about', 'any', ['pottery', 'glass']), queryables),
    ).toEqual({
      ok: true,
      filter: {
        op: 'a_overlaps',
        args: [{ property: 'about' }, ['pottery', 'glass']],
      },
    });
  });

  it('builds = for one value and in for several of a single-valued property', () => {
    expect(
      buildFilter(condition('genre', 'all', ['plate']), queryables),
    ).toEqual({
      ok: true,
      filter: { op: '=', args: [{ property: 'genre' }, 'plate'] },
    });
    expect(
      buildFilter(condition('genre', 'any', ['plate', 'bowl']), queryables),
    ).toEqual({
      ok: true,
      filter: { op: 'in', args: [{ property: 'genre' }, ['plate', 'bowl']] },
    });
  });

  it('counts a value given twice once', () => {
    expect(
      buildFilter(condition('genre', 'all', ['plate', 'plate']), queryables),
    ).toEqual({
      ok: true,
      filter: { op: '=', args: [{ property: 'genre' }, 'plate'] },
    });
  });

  it('builds groups as and and or, however deep', () => {
    expect(
      buildFilter(
        {
          kind: 'group',
          match: 'all',
          members: [
            condition('genre', 'any', ['plate']),
            {
              kind: 'group',
              match: 'any',
              members: [
                condition('about', 'all', ['pottery']),
                condition('about', 'all', ['glass']),
              ],
            },
          ],
        },
        queryables,
      ),
    ).toEqual({
      ok: true,
      filter: {
        op: 'and',
        args: [
          { op: '=', args: [{ property: 'genre' }, 'plate'] },
          {
            op: 'or',
            args: [
              { op: 'a_contains', args: [{ property: 'about' }, ['pottery']] },
              { op: 'a_contains', args: [{ property: 'about' }, ['glass']] },
            ],
          },
        ],
      },
    });
  });

  it('builds a group of one member as that member', () => {
    expect(
      buildFilter(
        {
          kind: 'group',
          match: 'all',
          members: [condition('about', 'any', ['pottery'])],
        },
        queryables,
      ),
    ).toEqual({
      ok: true,
      filter: { op: 'a_overlaps', args: [{ property: 'about' }, ['pottery']] },
    });
  });

  it('builds back the filter a checked filter describes', () => {
    const filter: Cql2Expression = {
      op: 'or',
      args: [
        {
          op: 'and',
          args: [
            { op: 'a_contains', args: [{ property: 'about' }, ['pottery']] },
            { op: 'in', args: [{ property: 'genre' }, ['plate', 'bowl']] },
          ],
        },
        { op: 'a_overlaps', args: [{ property: 'about' }, ['glass', 'tin']] },
      ],
    };
    expect(compileFilter(filter, queryables).ok).toBe(true);

    expect(buildFilter(describeFilter(filter), queryables)).toEqual({
      ok: true,
      filter,
    });
  });

  it('builds filters that compile', () => {
    const built = buildFilter(
      {
        kind: 'group',
        match: 'any',
        members: [
          condition('about', 'all', ['pottery', 'glass']),
          condition('genre', 'any', ['plate']),
        ],
      },
      queryables,
    );

    expect(built.ok && compileFilter(built.filter, queryables).ok).toBe(true);
  });

  it('collects every problem instead of building', () => {
    expect(
      buildFilter(
        {
          kind: 'group',
          match: 'all',
          members: [
            condition('maker', 'any', ['potter']),
            condition('internalNote', 'any', ['draft']),
            condition('about', 'any', []),
            condition('genre', 'all', ['plate', 'bowl']),
            condition('genre', 'any', [' ']),
            { kind: 'group', match: 'any', members: [] },
          ],
        },
        queryables,
      ),
    ).toEqual({
      ok: false,
      problems: [
        'no property “maker” can be filtered on.',
        'property “internalNote” is not for filters.',
        'the condition on “about” needs at least one value.',
        '“genre” holds one value, so it cannot hold all of 2 values.',
        'the condition on “genre” has an empty value.',
        'a group needs at least one filter.',
      ],
    });
  });
});
