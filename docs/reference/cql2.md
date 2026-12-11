# @lde/cql2

Reads a subset of [CQL2 JSON](https://docs.ogc.org/is/21-065r2/21-065r2.html),
the OGC filter language: checks a filter against the properties it may name,
tests records against it, and describes a filter as conditions and groups and
builds it back from them.

```ts
import { compileFilter } from '@lde/cql2';

const compiled = compileFilter(
  { op: 'a_contains', args: [{ property: 'about' }, ['pottery']] },
  (property) => (property === 'about' ? { array: true } : undefined),
);

if (compiled.ok) {
  compiled.matches({ about: ['pottery', 'glass'] }); // true
} else {
  console.error(compiled.problems);
}
```

## Installation

```sh
npm install @lde/cql2
```

## What it reads

The package covers the part of CQL2 that
[stored filters](./search.md#stored-filters) need, and refuses the rest when a
filter is compiled. It does not parse CQL2 text, and it compares strings only.

| Operator     | Property      | Matches when the property        |
| ------------ | ------------- | -------------------------------- |
| `=`          | single-valued | equals the value                 |
| `in`         | single-valued | equals one of the values         |
| `a_contains` | array         | holds every one of the values    |
| `a_overlaps` | array         | holds at least one of the values |
| `and`, `or`  | –             | combine two or more of the above |

The property comes first, then the value or values:

```json
{
  "op": "and",
  "args": [
    {
      "op": "a_overlaps",
      "args": [{ "property": "about" }, ["pottery", "glass"]]
    },
    { "op": "=", "args": [{ "property": "genre" }, "plate"] }
  ]
}
```

A property without a value matches nothing. `not` is refused for that reason:
what it means for a record that lacks the value has to be the same here as in
any engine that runs the same filter as a query.

## Queryables

A filter names properties, and the caller says which exist. The second
argument of `compileFilter` is a lookup from a property name to one of:

- a **queryable**, `{ array?, read? }`: the filter may use the property.
  `array` says whether it holds a list, which decides the operators it takes.
  `read` returns its value or values from a record, for a record that does not
  simply hold strings under the property’s name;
- `{ reason }`: the property exists, but a filter may not read it. The reason
  is reported as written;
- `undefined`: no such property.

```ts
compileFilter(filter, (property) => {
  if (property === 'maker') {
    return {
      array: true,
      read: (record) =>
        (record.maker as { id: string }[] | undefined)?.map(({ id }) => id),
    };
  }
  if (property === 'internalNote') {
    return { reason: 'property “internalNote” is not for filters.' };
  }
  return undefined;
});
```

## Problems

A filter is data from outside the program, so `compileFilter` assumes nothing
about it and does not throw. It returns `{ ok: true, matches }`, or
`{ ok: false, problems }` with every mistake it found: a value that is not a
CQL2 JSON object, an unsupported operator, arguments of the wrong shape, a
blank value, an unknown or refused property, and an operator that does not fit the property.

## Describing a filter

To show a filter to a person – as a form, a sentence or a list of rules –
`describeFilter` returns what it says, apart from how CQL2 spells it:

```ts
import { describeFilter } from '@lde/cql2';

describeFilter({
  op: 'and',
  args: [
    { op: 'a_overlaps', args: [{ property: 'about' }, ['pottery', 'glass']] },
    { op: '=', args: [{ property: 'genre' }, 'plate'] },
  ],
});
```

```json
{
  "kind": "group",
  "match": "all",
  "members": [
    {
      "kind": "condition",
      "property": "about",
      "match": "any",
      "values": ["pottery", "glass"]
    },
    {
      "kind": "condition",
      "property": "genre",
      "match": "any",
      "values": ["plate"]
    }
  ]
}
```

A description is a **condition** or a **group**:

| Filter                  | Description                             |
| ----------------------- | --------------------------------------- |
| `a_contains`            | condition, `match: 'all'`               |
| `a_overlaps`, `in`, `=` | condition, `match: 'any'`               |
| `and`                   | group, `match: 'all'`, with its members |
| `or`                    | group, `match: 'any'`, with its members |

`=` gives a condition with one value, for which `all` and `any` say the same.
Groups nest as deep as the filter does.

`describeFilter` takes a filter that was checked. Pass one read from outside
the program through `compileFilter` first; an operator the package does not
read throws.

## Building a filter

`buildFilter` goes the other way: it turns a description back into CQL2 JSON,
for whatever lets a person edit a filter as conditions and groups. It takes the
same queryables as `compileFilter`, because whether a property holds a list
decides the operator:

```ts
import { buildFilter } from '@lde/cql2';

const built = buildFilter(
  {
    kind: 'condition',
    property: 'about',
    match: 'all',
    values: ['pottery', 'plates'],
  },
  (property) => (property === 'about' ? { array: true } : undefined),
);

if (built.ok) {
  built.filter; // { op: 'a_contains', args: [{ property: 'about' }, ['pottery', 'plates']] }
} else {
  console.error(built.problems);
}
```

| Description               | Array property | Single-valued property              |
| ------------------------- | -------------- | ----------------------------------- |
| condition, `match: 'all'` | `a_contains`   | `=`, with one value only            |
| condition, `match: 'any'` | `a_overlaps`   | `=` for one value, `in` for several |
| group, `match: 'all'`     | `and`          | `and`                               |
| group, `match: 'any'`     | `or`           | `or`                                |

A group of one member is built as that member, since CQL2 combines two or more
filters. `buildFilter` returns `{ ok: true, filter }`, or `{ ok: false, problems }`
with the first mistake in each condition – an unknown or refused property, a
condition without values or with a blank one, a single-valued property asked to
hold all of several values – and every group without members. A value given
twice counts once. The description must match its TypeScript type: unlike a
filter, its shape is not checked at runtime.

Built from the description of a checked filter, `buildFilter` gives that filter
back, except that a value given twice comes back once, and an `in` with one
value comes back as `=`, which says the same.
