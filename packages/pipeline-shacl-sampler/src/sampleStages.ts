import {
  aliasVariants,
  Stage,
  SparqlConstructReader,
  SparqlItemSelector,
  type ItemSelector,
  type NamespaceAlias,
  type StageOptions,
  type ValidationReport,
  type ValidationResult,
  type Validator,
  type VariableBindings,
} from '@lde/pipeline';
import { assertSafeIri, type Dataset } from '@lde/dataset';
import type { NamedNode, Quad } from '@rdfjs/types';
import { DataFactory } from 'n3';
import { extractTargetShapes, type TargetShape } from './pathExtractor.js';

const { namedNode, quad } = DataFactory;

type OnInvalid = NonNullable<StageOptions['validation']>['onInvalid'];

export type { NamespaceAlias } from '@lde/pipeline';

/** Options for {@link shaclSampleStages}. */
export interface ShaclSampleStagesOptions {
  /** URL or local path to the SHACL shapes file. */
  shapesFile: string;
  /**
   * Number of top-level resources to sample per `sh:targetClass`.
   * @default 50
   */
  samplesPerClass?: number;
  /**
   * Maximum number of sampled subjects per reader call. Defaults to
   * {@link samplesPerClass} so the whole sample fits in one CONSTRUCT
   * round-trip; lower to spread work across multiple parallel queries.
   */
  batchSize?: number;
  /**
   * Maximum concurrent in-flight reader batches per stage. @default 10
   */
  maxConcurrency?: number;
  /**
   * Validator attached to every generated stage. Typically a
   * {@link https://www.npmjs.com/package/@lde/pipeline-shacl-validator ShaclValidator}
   * configured with the same {@link shapesFile}.
   */
  validator?: Validator;
  /**
   * Behaviour when a sampled batch fails validation. Only used when
   * {@link validator} is set.
   * @default 'write'
   */
  onInvalid?: OnInvalid;
  /**
   * Namespace pairs to treat as equivalent when matching `sh:targetClass`
   * and when handing quads to the validator. For each pair, the sampler
   * broadens its subject-selection SELECT so resources typed under either
   * namespace are picked up, and wraps the configured {@link validator}
   * so alias-namespace IRIs in the sampled quads are rewritten to the
   * canonical form before SHACL evaluates them.
   *
   * Defaults to no aliases. To cover schema.org datasets that publish
   * under both `http://schema.org/` and `https://schema.org/`, pass
   * `[{ canonical: 'https://schema.org/', alias: 'http://schema.org/' }]`.
   */
  namespaceAliases?: NamespaceAlias[];
  /**
   * Optional hook returning a SPARQL graph-pattern fragment that subtracts
   * resources from the per-target-class sample. Called once per
   * `sh:targetClass`; the returned fragment is inlined verbatim into the
   * subject-selector `WHERE` clause after the type pattern (so it can
   * reference the bound `?s`), alongside the per-distribution
   * {@link SubjectSelectorQueryOptions.subjectFilter}. Return `''` (the
   * default behaviour when the option is omitted) to sample that class
   * unchanged.
   *
   * Typical use: a caller that knows some resources are administrative
   * metadata rather than collection content (e.g. a dataset’s own publisher)
   * returns a `MINUS { … }` fragment to keep them out of validation.
   */
  excludeResources?: (targetClass: NamedNode) => string;
}

/**
 * Build one sampling {@link Stage} per `sh:targetClass` declared in the SHACL
 * shapes file. Each stage pairs a SELECT-based {@link ItemSelector} that picks
 * N instances of its target class with a CONSTRUCT reader that, for every
 * path chain the SHACL declares (recursively, stopping at leaf constraints
 * or cycles), pulls in the triples reachable along that chain’s terminal
 * node. The reader walks the chains of every target shape, not only those of
 * its own class: a sampled instance of one class can also be an instance of
 * another, and the validator checks it against that class’s shape too.
 *
 * Pass a {@link Validator} to attach it to every generated stage:
 *
 * ```ts
 * const validator = new ShaclValidator({ shapesFile, reportWriters: [...] });
 * const stages = await shaclSampleStages({ shapesFile, validator });
 * ```
 */
export async function shaclSampleStages(
  options: ShaclSampleStagesOptions,
): Promise<Stage[]> {
  const samplesPerClass = options.samplesPerClass ?? 50;
  const batchSize = options.batchSize ?? samplesPerClass;
  const maxConcurrency = options.maxConcurrency;
  const namespaceAliases = options.namespaceAliases ?? [];
  const validation = options.validator
    ? {
        validator: wrapValidatorWithAliasNormalization(
          options.validator,
          namespaceAliases,
        ),
        onInvalid: options.onInvalid ?? 'write',
      }
    : undefined;
  const shapes = await extractTargetShapes(options.shapesFile);
  const pathChains = allPathChains(shapes);

  return shapes.map((shape) => {
    const excludeFilter = options.excludeResources?.(shape.targetClass);
    const query = buildSampleQuery({ ...shape, pathChains });
    return new Stage({
      name: `shacl-sample-${localName(shape.targetClass.value)}`,
      itemSelector: subjectSelector(
        shape,
        samplesPerClass,
        namespaceAliases,
        excludeFilter,
      ),
      readers: new SparqlConstructReader({ query }),
      batchSize,
      maxConcurrency,
      validation,
      // What decides which resources are sampled and which of their triples
      // are read, so a change to the shapes’ paths or to the options
      // reprocesses the datasets. The distribution’s own filters vary per
      // dataset and are left out.
      fingerprint: JSON.stringify({
        samplesPerClass,
        namespaceAliases,
        onInvalid: validation?.onInvalid,
        targetClass: shape.targetClass.value,
        // An empty filter and none send the same query.
        excludeFilter: excludeFilter || undefined,
        query,
      }),
    });
  });
}

/**
 * Select up to `limit` instances of the shape’s target class, taking first
 * the instances that use a path the shape checks in depth, one query per path,
 * and filling up with the first instances by IRI. A class of fewer than
 * `limit` instances is sampled whole, in one request. See “Which instances are
 * sampled” in the package docs.
 */
function subjectSelector(
  shape: TargetShape,
  limit: number,
  namespaceAliases: NamespaceAlias[],
  excludeFilter?: string,
): ItemSelector {
  const { targetClass } = shape;
  assertSafeIri(targetClass.value);
  const firstPaths = shape.pathChains.flatMap((chain) =>
    chain.slice(0, 1).map((path) => path.value),
  );
  const preferredPaths = [...new Set(firstPaths)].map((path) =>
    aliasVariants(path, namespaceAliases),
  );
  return {
    // Forward `options` so the Pipeline’s per-dataset TimeoutPolicy
    // reaches the inner SparqlItemSelector – without this the adaptive
    // budget is silently bypassed for subject selection.
    async *select(distribution, batchSize, options) {
      const instances = (usingPath?: string[]) =>
        new SparqlItemSelector({
          query: buildSubjectSelectorQuery({
            targetClass,
            subjectFilter: distribution.subjectFilter,
            namedGraph: distribution.namedGraph,
            namespaceAliases,
            excludeFilter,
            usingPath,
          }),
          maxResults: limit,
          pageSize: limit,
        }).select(distribution, batchSize, options);

      const firstByIri: VariableBindings[] = [];
      for await (const row of instances()) firstByIri.push(row);
      if (firstByIri.length < limit) {
        yield* firstByIri;
        return;
      }

      async function* candidates(): AsyncGenerator<VariableBindings> {
        try {
          // A path query may repeat instances already selected, but no more
          // than there are, so `limit` rows always leave enough new ones.
          for (const usingPath of preferredPaths) yield* instances(usingPath);
        } catch {
          // The paths only order the sample: when a path query fails, say on
          // a timeout, fill up with the instances the first query returned.
        }
        yield* firstByIri;
      }

      const selected = new Set<string | undefined>();
      for await (const row of candidates()) {
        const subject = row['s']?.value;
        if (selected.has(subject)) continue;
        selected.add(subject);
        yield row;
        if (selected.size >= limit) return;
      }
    },
  };
}

/** Options for {@link buildSubjectSelectorQuery}. */
export interface SubjectSelectorQueryOptions {
  /** SHACL `sh:targetClass` to match. */
  targetClass: NamedNode;
  /** Optional extra triple pattern restricting subjects (interpolated verbatim). */
  subjectFilter?: string;
  /** Restrict to a single named graph via `FROM <…>`. */
  namedGraph?: string;
  /** Equivalent namespaces to broaden the type match across. @default [] */
  namespaceAliases?: NamespaceAlias[];
  /**
   * Optional fragment subtracting resources from the sample, inlined verbatim
   * after the type pattern so it can reference the bound `?s` (e.g. a
   * `MINUS { … }` clause). @default ''
   */
  excludeFilter?: string;
  /**
   * Restrict to subjects that use this path: the predicate IRI and its alias
   * variants, of which a subject must use at least one, matched verbatim.
   * @default [] (no restriction)
   */
  usingPath?: string[];
}

export function buildSubjectSelectorQuery({
  targetClass,
  subjectFilter,
  namedGraph,
  namespaceAliases = [],
  excludeFilter,
  usingPath = [],
}: SubjectSelectorQueryOptions): string {
  let fromClause = '';
  if (namedGraph) {
    assertSafeIri(namedGraph);
    fromClause = `FROM <${namedGraph}>`;
  }
  const typePattern = buildTypePattern(targetClass, namespaceAliases);
  for (const variant of usingPath) assertSafeIri(variant);
  // A blank node, not a variable, so the pattern cannot join with a caller’s
  // subjectFilter or excludeFilter.
  const pathPattern = usingPath
    .map((variant) => `{ ?s <${variant}> [] }`)
    .join(' UNION ');
  // Exclude blank-node subjects at the endpoint: the selector would drop them
  // client-side anyway (no stable identity), but only after fetching them –
  // and a class instantiated by many blank nodes would then be walked to the
  // end through pages that yield nothing. Order the subjects: the selector
  // pages with LIMIT/OFFSET, which skips or repeats rows without a total order.
  return [
    'SELECT DISTINCT ?s',
    fromClause,
    `WHERE { ${subjectFilter ?? ''} ${typePattern} FILTER(!isBlank(?s)) ${pathPattern} ${excludeFilter ?? ''} }`,
    'ORDER BY ?s',
  ].join('\n');
}

function buildTypePattern(
  targetClass: NamedNode,
  namespaceAliases: NamespaceAlias[],
): string {
  const equivalents = expandTargetClass(targetClass, namespaceAliases);
  for (const iri of equivalents) assertSafeIri(iri);
  if (equivalents.length === 1) {
    return `?s a <${equivalents[0]}> .`;
  }
  const iriList = equivalents.map((iri) => `<${iri}>`).join(', ');
  return `?s a ?type . FILTER(?type IN (${iriList}))`;
}

function expandTargetClass(
  targetClass: NamedNode,
  namespaceAliases: NamespaceAlias[],
): string[] {
  return aliasVariants(targetClass.value, namespaceAliases);
}

export function buildSampleQuery(shape: TargetShape): string {
  for (const chain of shape.pathChains) {
    for (const path of chain) assertSafeIri(path.value);
  }

  const chainBranches = shape.pathChains
    .map(
      (chain) => ` UNION {
    ?s ${chain.map((p) => `<${p.value}>`).join('/')} ?neighbour .
    ?neighbour ?np ?nv .
  }`,
    )
    .join('');

  return `CONSTRUCT {
  ?s ?p ?o .
  ?neighbour ?np ?nv .
}
WHERE {
  {
    ?s ?p ?o .
  }${chainBranches}
}`;
}

/**
 * Decorate a {@link Validator} so every quad it receives has any IRI in an
 * alias namespace rewritten to the corresponding canonical namespace.
 * Without this, SHACL shapes declared under the canonical namespace would
 * silently skip resources whose types and predicates use the alias form,
 * producing vacuously-conformant reports.
 */
export function wrapValidatorWithAliasNormalization(
  inner: Validator,
  namespaceAliases: NamespaceAlias[],
): Validator {
  if (namespaceAliases.length === 0) {
    return inner;
  }
  return {
    validate(quads: Quad[], dataset: Dataset): Promise<ValidationResult> {
      return inner.validate(
        quads.map((q) => normalizeQuad(q, namespaceAliases)),
        dataset,
      );
    },
    report(dataset: Dataset): Promise<ValidationReport> {
      return inner.report(dataset);
    },
    async fingerprint(): Promise<string> {
      return JSON.stringify({
        validator: await inner.fingerprint(),
        namespaceAliases,
      });
    },
  };
}

function normalizeQuad(q: Quad, namespaceAliases: NamespaceAlias[]): Quad {
  const subject = rewriteIfAlias(q.subject, namespaceAliases) ?? q.subject;
  const predicate =
    rewriteIfAlias(q.predicate, namespaceAliases) ?? q.predicate;
  const object = rewriteIfAlias(q.object, namespaceAliases) ?? q.object;
  const graph = rewriteIfAlias(q.graph, namespaceAliases) ?? q.graph;
  if (
    subject === q.subject &&
    predicate === q.predicate &&
    object === q.object &&
    graph === q.graph
  ) {
    return q;
  }
  return quad(subject, predicate, object, graph);
}

function rewriteIfAlias(
  term: Quad['subject' | 'predicate' | 'object' | 'graph'],
  namespaceAliases: NamespaceAlias[],
): NamedNode | undefined {
  if (term.termType !== 'NamedNode') return undefined;
  for (const { canonical, alias } of namespaceAliases) {
    if (term.value.startsWith(alias)) {
      return namedNode(canonical + term.value.slice(alias.length));
    }
  }
  return undefined;
}

function localName(iri: string): string {
  const match = /[#/]([^#/]+)$/.exec(iri);
  return (match?.[1] ?? iri).replace(/[^A-Za-z0-9_-]/g, '_');
}

/** Every target shape’s path chains, each chain once. */
function allPathChains(shapes: TargetShape[]): NamedNode[][] {
  const chainsByKey = new Map<string, NamedNode[]>();
  for (const shape of shapes) {
    for (const chain of shape.pathChains) {
      chainsByKey.set(chain.map((path) => path.value).join(' '), chain);
    }
  }
  return [...chainsByKey.values()];
}
