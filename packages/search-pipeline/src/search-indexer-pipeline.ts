import { createHash } from 'node:crypto';
import type { Dataset } from '@lde/dataset';
import {
  ManualDatasetSelection,
  Pipeline,
  type DatasetSelector,
  type DistributionResolver,
  type ItemSelector,
  type Reporter,
  type ProvenanceStore,
  type QuadTransform,
  type ReaderContext,
  type Writer,
} from '@lde/pipeline';
import type {
  RootType,
  SearchDocument,
  SearchSchema,
  StoredFilter,
} from '@lde/search';
import { searchIndexWriter } from './search-index-writer.js';
import {
  defaultBatchSize,
  registrySource,
  searchStages,
  selectByClass,
  type SearchStageType,
} from './search-stages.js';
import type { TypedSearchDocument } from './typed-search-document.js';

/**
 * How a root type’s stage reads: how many roots each Extraction CONSTRUCT
 * binds and how many queries run at once. Unset fields keep the
 * {@link SearchStageType} defaults.
 */
export interface ExtractionTuning {
  /**
   * Roots per Extraction CONSTRUCT from a dump the pipeline imported
   * ({@link SearchStageType.batchSize}). @default 100
   *
   * A live endpoint always takes 10 roots per CONSTRUCT, whatever this says:
   * other users share it, and it may fail on larger queries. A dump imported
   * for this run alone is where a larger batch pays off.
   */
  readonly batchSize?: number;
  /** Maximum concurrent SPARQL queries for the stage
   *  ({@link SearchStageType.maxConcurrency}). @default 10 */
  readonly maxConcurrency?: number;
}

/** Options for {@link searchIndexerPipeline}. */
export interface SearchIndexerPipelineOptions {
  /**
   * The declarative schema driving the indexer: one stage and one engine
   * collection per {@link RootType} in it. Reference Types are absent from
   * `schema.values()`, so none ever earns a stage or a collection.
   */
  schema: SearchSchema;
  /**
   * Which datasets to index – the deployment’s domain fact. Pass the
   * {@link Dataset}s directly, or a {@link DatasetSelector} (e.g. a
   * `RegistrySelector`) when selection is dynamic.
   */
  datasets: Dataset[] | DatasetSelector;
  /**
   * How each dataset’s data becomes queryable – the deployment’s engine
   * choice. Typically an `ImportResolver` wrapping a
   * `SparqlDistributionResolver` with a `@lde/sparql-qlever` `createQlever`
   * import path, so data-dump distributions are imported into a local
   * endpoint. Defaults to the {@link Pipeline} default (a bare
   * `SparqlDistributionResolver`), which serves only datasets that publish a
   * live SPARQL endpoint.
   */
  distributionResolver?: DistributionResolver;
  /**
   * The engine writer that owns a given root type’s collection – e.g. a
   * `@lde/search-typesense` `InPlaceRebuild` or `BlueGreenRebuild` bound to
   * that type. Called once per {@link RootType} in the schema, with the schema
   * itself: an engine that stores a surfaced inline reference as a nested
   * document needs it to declare the nesting, and it is the pipeline that holds
   * it.
   */
  writerFor: (
    searchType: RootType,
    schema: SearchSchema,
  ) => Writer<SearchDocument>;
  /**
   * Root types whose triples come from the **dataset registry** rather than
   * from each dataset’s own distribution – typically the dataset description
   * itself and what hangs off it, which live in the register because
   * registering a dataset is submitting a description
   * ({@link registrySource}).
   *
   * Routing is deployment topology, so it is configured here and not declared
   * on the {@link SearchType}: a type is defined by its `class`, not by where
   * its triples come from. Name the types by their `name`; an unknown name
   * throws here, at wiring time, rather than yielding an empty collection at
   * run time.
   */
  registryTypes?: {
    /** The registry’s SPARQL endpoint – where these types read. */
    endpoint: URL;
    /** {@link SearchType.name}s of the root types to source from it. */
    names: readonly string[];
  };
  /**
   * {@link QuadTransform}(s) attached to a root type’s reader, keyed by
   * {@link SearchType.name} – the extension point a deployment reaches for
   * when the data needs correcting, enriching or pruning before projection.
   *
   * This is what keeps a deployment with one bespoke transform on this
   * convenience instead of hand-composing a {@link Pipeline}: composing by hand
   * to reach the reader means restating dataset selection, registry sourcing,
   * provenance and reporting, and silently losing whichever is forgotten.
   *
   * Named by `name` rather than by class IRI, like {@link registryTypes}; a
   * name the schema does not declare throws at wiring time rather than
   * attaching nothing and shipping an unenriched collection.
   *
   * A type’s transforms also run on its referents in the stages of the types
   * searching it by its labels ({@link SearchStageType.transform}).
   */
  transforms?: Readonly<
    Record<
      string,
      QuadTransform<ReaderContext> | QuadTransform<ReaderContext>[]
    >
  >;
  /**
   * A SPARQL graph pattern over `?root` per root type, keyed by
   * {@link SearchType.name}, that restricts which of the type’s instances are
   * indexed, in every dataset ({@link selectByClass}). A root left out is never
   * extracted, so the collection and its facet counts hold only the roots that
   * match. Types without an entry are indexed whole.
   *
   * References from a kept document to a left-out root stay as they are.
   * A name the schema does not declare, a registry-sourced type (it describes
   * the dataset, not its records), a pattern that does not mention `?root` or
   * one that does not parse throws at wiring time. Write IRIs in full: the
   * query declares no prefixes. The restrictions are part
   * of the version a {@link provenanceStore} keys its skips by, so changing one
   * re-indexes every dataset.
   */
  restrictRoots?: Readonly<Record<string, string>>;
  /**
   * {@link StoredFilter}s that mark the documents they match
   * ({@link SearchStagesOptions.storedFilters}). A filter the schema cannot
   * serve throws at wiring time. The filters are part of the version a
   * {@link provenanceStore} keys its skips by, so changing one re-indexes every
   * dataset.
   */
  storedFilters?: readonly StoredFilter[];
  /**
   * {@link ExtractionTuning} for every root type’s stage, such as a larger
   * batch for a deployment that only reads imported dumps.
   */
  tuning?: ExtractionTuning;
  /**
   * {@link ExtractionTuning} per root type, keyed by {@link SearchType.name};
   * a field set here wins over {@link tuning}. A name the schema does not
   * declare throws at wiring time.
   */
  tuningByType?: Readonly<Record<string, ExtractionTuning>>;
  /**
   * Optional per-dataset processing memory: skip a dataset whose source
   * fingerprint and {@link pipelineVersion} both match the stored record.
   * Requires {@link pipelineVersion}.
   */
  provenanceStore?: ProvenanceStore;
  /**
   * Opaque, consumer-declared version of the indexer’s output-affecting logic
   * (schema, projection). Required when {@link provenanceStore} is set – a
   * skip-enabled pipeline with no version would silently freeze.
   */
  pipelineVersion?: string;
  /**
   * Reporter(s) handed every pipeline event, e.g. a
   * `@lde/pipeline-console-reporter` `ConsoleReporter`.
   */
  reporter?: Reporter | readonly Reporter[];
}

/**
 * Wire the common **object-grain** search indexer and return the ready-to-run
 * {@link Pipeline}: one projecting stage per {@link RootType} in the schema,
 * each selecting the type’s roots by its source class with blank-node subjects
 * excluded ({@link selectByClass} – a blank node has no stable document key),
 * extracting with the schema-generated CONSTRUCT, and projecting inside the
 * batch; plus the single {@link searchIndexWriter} terminal routing each
 * document to the engine writer for its type’s collection.
 *
 * The consumer supplies only the domain and the deployment shell: the schema,
 * which datasets, the engine writer per type, and (optionally) the
 * SPARQL/import adapter, provenance and reporting.
 *
 * ```ts
 * const pipeline = searchIndexerPipeline({
 *   schema,
 *   datasets,
 *   distributionResolver: new ImportResolver(new SparqlDistributionResolver(), {
 *     ...createQlever({
 *       mode: 'docker',
 *       image: 'adfreiburg/qlever:latest',
 *       dataDir: './data',
 *     }),
 *     sources: ['imported'],
 *   }),
 *   writerFor: (searchType, schema) =>
 *     new InPlaceRebuild(typesenseClient, searchType, { schema }),
 * });
 * await pipeline.run();
 * ```
 *
 * Domain behaviour on top of the standard wiring is {@link transforms}, so
 * adding it costs the behaviour rather than this whole composition.
 *
 * A deployment that needs more – a bespoke root selector (the entry point is a
 * domain fact, not a class), non-SPARQL readers, or quad-level plugins –
 * composes {@link searchStages},
 * {@link searchIndexWriter} and {@link Pipeline} directly, restating the
 * registry sourcing, provenance and reporting this function wires; beyond
 * those, this convenience owns no capability of its own.
 */
export function searchIndexerPipeline(
  options: SearchIndexerPipelineOptions,
): Pipeline<TypedSearchDocument> {
  const {
    schema,
    datasets,
    registryTypes,
    transforms,
    restrictRoots = {},
    tuning = {},
    tuningByType = {},
  } = options;
  const fromRegistry = registryTypeNames(schema, registryTypes?.names);
  assertDeclaredTypeNames(schema, Object.keys(transforms ?? {}), 'transform');
  assertDeclaredTypeNames(schema, Object.keys(tuningByType), 'tuned');
  assertRestrictable(schema, restrictRoots, fromRegistry);
  const sourceFor =
    registryTypes === undefined
      ? undefined
      : registrySource(registryTypes.endpoint);
  return new Pipeline<TypedSearchDocument>({
    datasetSelector: Array.isArray(datasets)
      ? new ManualDatasetSelection(datasets)
      : datasets,
    distributionResolver: options.distributionResolver,
    stages: searchStages({
      schema,
      types: [...schema.values()].map((searchType) => ({
        searchType,
        rootVariable: 'root',
        itemSelector: rootSelector(searchType, restrictRoots),
        sourceFor: fromRegistry.has(searchType.name) ? sourceFor : undefined,
        transform: transforms?.[searchType.name],
        ...tuningFor(searchType, tuning, tuningByType),
      })),
      storedFilters: options.storedFilters,
    }),
    writers: searchIndexWriter({ schema, writerFor: options.writerFor }),
    provenanceStore: options.provenanceStore,
    pipelineVersion: versionWithStoredFilters(
      versionWithRestrictions(options.pipelineVersion, restrictRoots),
      options.storedFilters,
    ),
    reporter: options.reporter,
  });
}

/**
 * The declared registry-sourced type names, validated against the schema. An
 * unrecognised name is a configuration mistake that would otherwise be silent –
 * the type would read the dataset’s distribution, find no dataset description
 * there, and ship an empty collection – so it throws at wiring time.
 */
function registryTypeNames(
  schema: SearchSchema,
  declaredNames: readonly string[] | undefined,
): ReadonlySet<string> {
  const names = new Set(declaredNames ?? []);
  assertDeclaredTypeNames(schema, [...names], 'registry root');
  return names;
}

/**
 * Every name must be one the schema declares. Shared by the options that key
 * behaviour by {@link SearchType.name}: naming a type the schema does not have
 * is a configuration mistake whose only other symptom is an option that
 * silently does nothing.
 */
function assertDeclaredTypeNames(
  schema: SearchSchema,
  names: readonly string[],
  label: string,
): void {
  const declared = new Set(
    [...schema.values()].map((searchType) => searchType.name),
  );
  const unknown = names.filter((name) => !declared.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown ${label} type(s) ${unknown
        .map((name) => `“${name}”`)
        .join(', ')}; the schema declares ${[...declared]
        .map((name) => `“${name}”`)
        .join(', ')}.`,
    );
  }
}

/**
 * Validate {@link SearchIndexerPipelineOptions.restrictRoots} at wiring time: a
 * misspelt name would otherwise restrict nothing and index every root, and a
 * registry-sourced type would apply a pattern meant for the records to the
 * dataset’s description.
 */
function assertRestrictable(
  schema: SearchSchema,
  restrictRoots: Readonly<Record<string, string>>,
  fromRegistry: ReadonlySet<string>,
): void {
  const names = Object.keys(restrictRoots);
  assertDeclaredTypeNames(schema, names, 'restricted root');
  const fromRegistryNames = names.filter((name) => fromRegistry.has(name));
  if (fromRegistryNames.length > 0) {
    throw new Error(
      `restrictRoots cannot restrict ${fromRegistryNames
        .map((name) => `“${name}”`)
        .join(
          ', ',
        )}: registry-sourced types describe the dataset, not its records.`,
    );
  }
}

/**
 * The pipeline version a provenance skip is keyed by: the consumer’s, extended
 * with the restrictions, so changing one re-indexes every dataset instead of
 * skipping it with its old selection.
 */
function versionWithRestrictions(
  pipelineVersion: string | undefined,
  restrictRoots: Readonly<Record<string, string>>,
): string | undefined {
  return pipelineVersion === undefined ||
    Object.keys(restrictRoots).length === 0
    ? pipelineVersion
    : `${pipelineVersion}+restrictRoots=${JSON.stringify(restrictRoots)}`;
}

/**
 * The pipeline version extended with the stored filters, for the same reason
 * as {@link versionWithRestrictions}: a dataset skipped after a filter changed
 * would keep the values of the old one. As a hash: the version is kept in
 * every dataset’s provenance record, and the filters may be many. Only what
 * decides a document’s values is hashed, so editing a filter’s `metadata`
 * re-indexes nothing.
 */
function versionWithStoredFilters(
  pipelineVersion: string | undefined,
  storedFilters: readonly StoredFilter[] | undefined,
): string | undefined {
  return pipelineVersion === undefined ||
    storedFilters === undefined ||
    storedFilters.length === 0
    ? pipelineVersion
    : `${pipelineVersion}+storedFilters=${createHash('sha256')
        .update(
          JSON.stringify(
            storedFilters.map(({ type, value, filter }) => ({
              type,
              value,
              filter,
            })),
          ),
        )
        .digest('hex')}`;
}

/** The type’s stage tuning: each {@link ExtractionTuning} field from
 *  {@link SearchIndexerPipelineOptions.tuningByType} when set there, else from
 *  {@link SearchIndexerPipelineOptions.tuning}, with the batch size applied to
 *  imported dumps only. */
function tuningFor(
  searchType: RootType,
  tuning: ExtractionTuning,
  tuningByType: Readonly<Record<string, ExtractionTuning>>,
): Pick<SearchStageType, 'batchSize' | 'maxConcurrency'> {
  // Own keys only, as in rootSelector.
  const own = Object.hasOwn(tuningByType, searchType.name)
    ? tuningByType[searchType.name]
    : {};
  const imported = own?.batchSize ?? tuning.batchSize;
  return {
    batchSize:
      imported === undefined ? undefined : { ...defaultBatchSize, imported },
    maxConcurrency: own?.maxConcurrency ?? tuning.maxConcurrency,
  };
}

/** The type’s {@link selectByClass} selector, restricted by its
 *  {@link SearchIndexerPipelineOptions.restrictRoots} pattern if it has one. */
function rootSelector(
  searchType: RootType,
  restrictRoots: Readonly<Record<string, string>>,
): ItemSelector {
  // Own keys only: a type named after an `Object.prototype` member must not
  // pick up the inherited function as its pattern.
  if (!Object.hasOwn(restrictRoots, searchType.name)) {
    return selectByClass(searchType);
  }
  try {
    return selectByClass(searchType, 'root', restrictRoots[searchType.name]);
  } catch (cause) {
    // selectByClass and the SPARQL parser throw an Error saying what is wrong.
    throw new Error(
      `restrictRoots for “${searchType.name}” is not a usable SPARQL graph pattern: ${(cause as Error).message}`,
      { cause },
    );
  }
}
