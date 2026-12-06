import { describe, expect, it } from 'vitest';
import { describeFilter, type Cql2Expression } from '../src/index.js';

describe('describeFilter', () => {
  it('describes a_contains as a condition on all of the values', () => {
    expect(
      describeFilter({
        op: 'a_contains',
        args: [{ property: 'about' }, ['pottery', 'plates']],
      }),
    ).toEqual({
      kind: 'condition',
      property: 'about',
      match: 'all',
      values: ['pottery', 'plates'],
    });
  });

  it('describes a_overlaps, in and = alike, as any of the values', () => {
    const anyOf = (property: string, values: string[]) => ({
      kind: 'condition',
      property,
      match: 'any',
      values,
    });

    expect(
      describeFilter({
        op: 'a_overlaps',
        args: [{ property: 'about' }, ['pottery', 'glass']],
      }),
    ).toEqual(anyOf('about', ['pottery', 'glass']));
    expect(
      describeFilter({
        op: 'in',
        args: [{ property: 'genre' }, ['plate', 'bowl']],
      }),
    ).toEqual(anyOf('genre', ['plate', 'bowl']));
    expect(
      describeFilter({ op: '=', args: [{ property: 'genre' }, 'plate'] }),
    ).toEqual(anyOf('genre', ['plate']));
  });

  it('describes and and or as groups, however deep', () => {
    const plate: Cql2Expression = {
      op: '=',
      args: [{ property: 'genre' }, 'plate'],
    };
    const pottery: Cql2Expression = {
      op: 'a_contains',
      args: [{ property: 'about' }, ['pottery']],
    };
    const glass: Cql2Expression = {
      op: 'a_contains',
      args: [{ property: 'about' }, ['glass']],
    };

    expect(
      describeFilter({
        op: 'and',
        args: [plate, { op: 'or', args: [pottery, glass] }],
      }),
    ).toEqual({
      kind: 'group',
      match: 'all',
      members: [
        describeFilter(plate),
        {
          kind: 'group',
          match: 'any',
          members: [describeFilter(pottery), describeFilter(glass)],
        },
      ],
    });
  });

  it('throws on an operator it does not read, naming it', () => {
    const unchecked = { op: 'not', args: [] } as unknown as Cql2Expression;

    expect(() => describeFilter(unchecked)).toThrow(
      'operator "not" is not supported; check the filter with compileFilter first.',
    );
  });
});
