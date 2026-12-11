import type { FilterDescription } from './describe.js';
import type { Cql2Expression, QueryableLookup } from './filter.js';

/** A filter built from a description, or everything that kept it from being built. */
export type BuiltFilter =
  | { readonly ok: true; readonly filter: Cql2Expression }
  | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Build the CQL2 JSON filter a description says: the inverse of
 * {@link describeFilter}, for whatever lets a person edit a filter as
 * conditions and groups. The queryables decide the operator, as they do when a
 * filter is compiled: `a_contains` or `a_overlaps` for an array property, `=`
 * or `in` for a single-valued one.
 *
 * The choices in a description are checked, and the first mistake in each
 * condition is reported: a property the lookup does not know or refuses, a
 * condition without values or with a blank one, a single-valued property asked
 * to hold `all` of several values. A group without members is reported too. A
 * value given twice counts once. The description must match its type: its
 * shape is not checked at runtime. A group of one member is that member: CQL2 combines
 * two or more filters.
 */
export function buildFilter(
  description: FilterDescription,
  queryables: QueryableLookup,
): BuiltFilter {
  const problems: string[] = [];
  const filter = build(description, queryables, problems);
  return filter === undefined ? { ok: false, problems } : { ok: true, filter };
}

function build(
  description: FilterDescription,
  queryables: QueryableLookup,
  problems: string[],
): Cql2Expression | undefined {
  if (description.kind === 'group') {
    const members = description.members.map((member) =>
      build(member, queryables, problems),
    );
    if (members.length === 0) {
      problems.push('a group needs at least one filter.');
      return undefined;
    }
    if (members.some((member) => member === undefined)) {
      return undefined;
    }
    const built = members as Cql2Expression[];
    return built.length === 1
      ? built[0]
      : { op: description.match === 'all' ? 'and' : 'or', args: built };
  }

  const { property, match } = description;
  const values = [...new Set(description.values)];
  const queryable = queryables(property);
  if (queryable === undefined) {
    problems.push(`no property “${property}” can be filtered on.`);
    return undefined;
  }
  if ('reason' in queryable) {
    problems.push(queryable.reason);
    return undefined;
  }
  if (values.length === 0) {
    problems.push(`the condition on “${property}” needs at least one value.`);
    return undefined;
  }
  if (values.some((value) => value.trim() === '')) {
    problems.push(`the condition on “${property}” has a blank value.`);
    return undefined;
  }
  if (queryable.array === true) {
    return {
      op: match === 'all' ? 'a_contains' : 'a_overlaps',
      args: [{ property }, values],
    };
  }
  if (values.length === 1) {
    return { op: '=', args: [{ property }, values[0]] };
  }
  if (match === 'all') {
    problems.push(
      `“${property}” holds one value, so it cannot hold all of ${values.length} values.`,
    );
    return undefined;
  }
  return { op: 'in', args: [{ property }, values] };
}
