import type { Cql2Expression } from './filter.js';

/**
 * What a filter says, apart from how CQL2 spells it: conditions on a property,
 * and groups that combine them.
 */
export type FilterDescription = FilterCondition | FilterGroup;

/**
 * One comparison: the property holds every one of the values, or at least one
 * of them. With a single value the two say the same.
 */
export interface FilterCondition {
  readonly kind: 'condition';
  /** The property’s name, as the filter writes it. */
  readonly property: string;
  /** Whether the property must hold `all` of the values, or `any` of them. */
  readonly match: 'all' | 'any';
  /** The values compared to, one or more. */
  readonly values: readonly string[];
}

/** Two or more descriptions, of which `all` must hold, or `any`. */
export interface FilterGroup {
  readonly kind: 'group';
  readonly match: 'all' | 'any';
  readonly members: readonly FilterDescription[];
}

/**
 * Describe a filter by its meaning, for whatever shows it to a person: a form,
 * a sentence, a list of rules. The four comparison operators come down to one
 * condition with `all` or `any`, so a reader need not know that CQL2 writes
 * “any of” as `in` for a single-valued property and as `a_overlaps` for an
 * array.
 *
 * Takes a filter that was checked. One read from outside the program goes
 * through {@link compileFilter} first: an operator this package does not read
 * throws here.
 */
export function describeFilter(filter: Cql2Expression): FilterDescription {
  switch (filter.op) {
    case 'and':
    case 'or':
      return {
        kind: 'group',
        match: filter.op === 'and' ? 'all' : 'any',
        members: filter.args.map(describeFilter),
      };
    case '=':
      return condition(filter.args[0].property, 'any', [filter.args[1]]);
    case 'in':
    case 'a_overlaps':
      return condition(filter.args[0].property, 'any', filter.args[1]);
    case 'a_contains':
      return condition(filter.args[0].property, 'all', filter.args[1]);
    default:
      return unsupported(filter);
  }
}

function condition(
  property: string,
  match: FilterCondition['match'],
  values: readonly string[],
): FilterCondition {
  return { kind: 'condition', property, match, values };
}

/**
 * Fails the build when {@link Cql2Expression} gains an operator that
 * {@link describeFilter} does not describe.
 */
function unsupported(filter: never): never {
  throw new Error(
    `operator ${JSON.stringify((filter as { op?: unknown }).op)} is not supported; check the filter with compileFilter first.`,
  );
}
