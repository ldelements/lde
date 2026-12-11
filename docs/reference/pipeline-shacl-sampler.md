# @lde/pipeline-shacl-sampler

Per-class sampling stages for [`@lde/pipeline`](./pipeline),
derived from SHACL shapes.

Given a SHACL shapes file, this package builds one
[`Stage`](https://github.com/ldelements/lde/blob/main/packages/pipeline/src/stage.ts) per `sh:targetClass`. Each stage
pairs an [`ItemSelector`](https://github.com/ldelements/lde/blob/main/packages/pipeline/src/sparql/selector.ts) that picks
N instances of the target class from the distribution’s SPARQL endpoint
with a CONSTRUCT reader that, for every path chain the SHACL declares
(walked recursively through `sh:node`, `sh:class`,
`sh:qualifiedValueShape`, and `sh:or` branches, stopping at leaf
constraints or shape cycles), pulls in the triples reachable along that
chain’s terminal node. Every stage walks the chains of all target shapes,
not only those of its own class: a sampled instance of one class can be an
instance of another too, and the validator checks it against that class’s
shape as well. The resulting quads are a sample subgraph rich
enough for
[`@lde/pipeline-shacl-validator`](./pipeline-shacl-validator) to
validate without false-positive ‘missing nested node’ violations.

## Installation

```sh
npm install @lde/pipeline-shacl-sampler
```

## Usage

```typescript
import { Pipeline, FileWriter } from '@lde/pipeline';
import { shaclSampleStages } from '@lde/pipeline-shacl-sampler';
import { ShaclValidator } from '@lde/pipeline-shacl-validator';

const shapesFile =
  'https://raw.githubusercontent.com/netwerk-digitaal-erfgoed/schema-profile/main/shacl.ttl';
const validator = new ShaclValidator({
  shapesFile,
  reportWriters: [new FileWriter({ outputDir: './validation', format: 'turtle' })],
});

const stages = await shaclSampleStages({
  shapesFile,
  samplesPerClass: 50,
  validator,
});

await new Pipeline({ /* … */, stages }).run();
```

## Options

| Option             | Default           | Description                                                                                                                                                              |
| ------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shapesFile`       | –                 | URL or local path to the SHACL shapes file. Any format `rdf-dereference` accepts.                                                                                        |
| `samplesPerClass`  | `50`              | Number of top-level resources to sample per `sh:targetClass`.                                                                                                            |
| `batchSize`        | `samplesPerClass` | Maximum sampled subjects per reader call. Lower values spread work across multiple parallel queries.                                                                     |
| `maxConcurrency`   | `10`              | Maximum concurrent in-flight reader batches per stage.                                                                                                                   |
| `validator`        | –                 | Optional [`Validator`](https://github.com/ldelements/lde/blob/main/packages/pipeline/src/validator.ts) attached to every generated stage (typically a `ShaclValidator`). |
| `onInvalid`        | `'write'`         | Behaviour when a sampled batch fails validation: `'write'` \| `'skip'` \| `'halt'`. Only used when `validator` is set.                                                   |
| `namespaceAliases` | `[]`              | Namespaces to treat as equivalent when matching `sh:targetClass` and when handing quads to the validator. See [Namespace aliases](#namespace-aliases).                   |
| `excludeResources` | –                 | Hook returning a SPARQL fragment that subtracts resources from a target class’s sample. See [Excluding resources](#excluding-resources).                                 |

There is no per-stage timeout option: per-request timeouts are configured
at the `Pipeline` level via its
[timeout policies](./pipeline#timeout-policies).

## Generated stages

Each generated stage is named `shacl-sample-<localName>`, where
`<localName>` is the local name of the `sh:targetClass` IRI with any
character outside `A-Za-z0-9_-` replaced by `_` – e.g.
`shacl-sample-Dataset` for `dcat:Dataset`.

The stage’s subject selector honours the distribution’s `subjectFilter`
(inlined before the type pattern) and `namedGraph` (as a `FROM` clause),
and excludes blank-node subjects at the endpoint: the selector would drop
them client-side anyway (no stable identity), but only after fetching
them.

Each stage carries a `fingerprint` of the queries it sends and its options,
such as the number of samples. With a
[provenance store](../guide/skip-unchanged-datasets), a pipeline reprocesses
every dataset when that changes, so a shapes file whose paths changed
resamples datasets whose data did not change.
The wrapper that rewrites [namespace aliases](#namespace-aliases) adds the
aliases to the validator’s fingerprint.

## Which instances are sampled

A class can hold both described instances and bare ones. In a heritage
dataset, for example, people and materials may be published as
`schema:CreativeWork`s with only a name, next to the objects that carry
media, creators and materials. A sample of bare instances finds nothing to
check, so it conforms whatever the described ones get wrong.

The selector first asks for the first `samplesPerClass` instances in IRI
order. If the class has fewer instances than that, they are the sample,
and selection took one request.

For a larger class, the selector takes first the instances that use a path
the shape checks in depth: the first step of each of the shape’s path
chains, such as `schema:associatedMedia` or `schema:creator`. It asks for
the instances using each path in turn, in IRI order, and stops as soon as
it has `samplesPerClass`. If the paths run out first, or a path query
fails, it fills up with the first instances in IRI order. Each instance is
sampled once.

Querying one path at a time keeps selection cheap. Each query is a join on
the endpoint’s sorted index, and the first path usually fills the sample.
On QLever, for 12 million instances, a path query took 0.7 seconds against
0.6 for the plain one. A single `UNION` over twelve paths took 10 seconds,
because it has to deduplicate and sort every instance that uses any of
them.

The sample is not random. The paths are tried in a fixed order, so
instances using the paths tried first are the most likely to be checked.

## Other exports

Besides `shaclSampleStages`, the package exports its building blocks:

- `extractTargetShapes(shapesFile)` – load a SHACL shapes file and
  distill each `sh:targetClass` into a `TargetShape`: the target class
  plus the property-path chains the sampler walks. Multiple NodeShapes
  targeting the same class are merged into a single `TargetShape`, and
  chains are additive: a chain’s shorter prefixes are also present when
  they themselves terminate at a nested-shape property.
- `wrapValidatorWithAliasNormalization(validator, namespaceAliases)` –
  decorate any `Validator` so alias-namespace IRIs in incoming quads are
  rewritten to their canonical form before validation.
- `buildSubjectSelectorQuery(options)` and `buildSampleQuery(shape)` –
  the SPARQL query builders behind the generated stages.

## Namespace aliases

Some vocabularies publish the same terms under multiple namespaces – most
notably schema.org, which is reachable at both `http://schema.org/` and
`https://schema.org/`. SHACL shapes can only declare one of those as the
`sh:targetClass` namespace, so without help the sampler would silently
skip resources typed under the other form, and the validator would
report vacuously-conformant runs against datasets that mix the two.

`namespaceAliases` closes the gap. For every declared pair the sampler:

- broadens its subject-selection SELECT to `?s a ?type . FILTER(?type IN
(<canonical/X>, <alias/X>))`, so instances typed under either
  namespace are picked up;
- decorates the configured `validator` so any alias-namespace IRI in
  the sampled quads is rewritten to the canonical form before the SHACL
  engine sees it, allowing the canonical-namespace
  `sh:targetClass` / `sh:path` patterns to match.

Defaults to no aliases. To cover schema.org datasets that publish under
both HTTP and HTTPS:

```ts
const stages = await shaclSampleStages({
  shapesFile,
  validator,
  namespaceAliases: [
    { canonical: 'https://schema.org/', alias: 'http://schema.org/' },
  ],
});
```

## Excluding resources

A profile may target a class that also describes a dataset’s own
administrative metadata rather than its collection content. For example,
SCHEMA-AP-NDE targets `schema:Organization`, so a dump containing nothing
but a `schema:Dataset` and the publisher `Organization` that supports it
would get that publisher sampled, found trivially conformant (only `name`
is required), and reported as “tested and passed” – even though the
dataset holds no real content.

`excludeResources` lets the caller subtract such resources from a target
class’s sample **without weakening the SHACL shapes**. It is a hook called
once per `sh:targetClass`; the SPARQL fragment it returns is inlined
verbatim into the subject-selector `WHERE` clause **after** the type
pattern, so it can reference the bound `?s` (e.g. a `MINUS { … }` clause
that removes `?s` when it is the dataset’s publisher). Return `''` to
sample that class unchanged; omitting the option entirely leaves every
generated query byte-for-byte the same.

The fragment is interpolated verbatim and therefore caller-trusted – the
same trust model as a distribution’s `subjectFilter`.

```ts
const SCHEMA = 'https://schema.org/';
const stages = await shaclSampleStages({
  shapesFile,
  validator,
  excludeResources: (targetClass) =>
    targetClass.value === `${SCHEMA}Organization`
      ? `MINUS { ?selfDescription a <${SCHEMA}Dataset> ; <${SCHEMA}publisher> ?s . }`
      : '',
});
```

Don’t name that variable `?dataset`: the pipeline binds it to the dataset’s
registry IRI (see [dataset bindings](./pipeline#dataset-bindings)), so the
`MINUS` would only match a dump that describes itself under that same IRI.

Anchoring the exclusion to the dataset node (rather than to the predicate
alone) keeps genuine content resources in the sample: an `Organization`
reached as the `creator` of a `CreativeWork`, say, is never the dataset’s
publisher, so it is still sampled and validated.

## Limitations

- Only plain-IRI `sh:path` values are supported. Sequence, alternative
  and inverse paths throw at extraction time.
- `sh:targetClass` is the only target form recognised; `sh:targetNode`,
  `sh:targetSubjectsOf`, `sh:targetObjectsOf` and `sh:sparqlTarget` are
  not yet supported.

## Related work

### `extract-cbd-shape`

The TREEcg / W3C TREE-incubation
[`extract-cbd-shape`](https://github.com/TREEcg/extract-cbd-shape)
library implements a per-entity walk over an in-memory `RdfStore`,
falling back to an HTTP dereference of the focus node whenever a
required path is missing from the local store. It is the right tool
for streaming hypermedia consumers (e.g. LDES clients) that already
hold a current context and can fetch more of it over HTTP.

It is the wrong tool for this package’s setting. We assemble sample
subgraphs against a remote SPARQL endpoint with millions of triples;
the per-entity round-trip pattern would issue _N samples × M target
classes_ dereferences per dataset and assumes content-negotiable
entity IRIs that resolve to RDF – rarely true for the cultural
heritage datasets this package was built for.

### SHACL2SPARQL

The Corman, Reutter & Savković 2019
[translation](https://link.springer.com/chapter/10.1007/978-3-030-30796-7_27)
of SHACL constraints to SPARQL targets validation, not sample
subgraph extraction. No production JavaScript implementation exists.

### Why batch CONSTRUCT per `sh:targetClass`

For each top-level shape, this package emits one `Stage` whose
CONSTRUCT reader receives a batch of sampled subjects and walks
every path chain the SHACL declares server-side. A capable SPARQL
endpoint (e.g. QLever) evaluates the property-path UNIONs in a
single round-trip per batch, regardless of chain count. The
alternative – extracting per entity in the client – would multiply
round-trips by the sample size.
