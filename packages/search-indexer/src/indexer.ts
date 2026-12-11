import {
  FileProvenanceStore,
  type Pipeline,
  type QuadTransform,
  type ReaderContext,
} from '@lde/pipeline';
import { ConsoleReporter } from '@lde/pipeline-console-reporter';
import type { StoredFilter } from '@lde/search';
import { loadSchemaModule } from '@lde/search/module';
import {
  searchIndexerPipeline,
  type TypedSearchDocument,
} from '@lde/search-pipeline';
import type { QleverOptions } from '@lde/sparql-qlever';
import { readFile } from 'node:fs/promises';
import { Client } from 'typesense';
import {
  datasetSelectorFrom,
  distributionResolverFrom,
  pipelineVersionFrom,
  writerFactoryFrom,
} from './composition.js';
import type { IndexerConfig } from './config.js';

/** What a deployment adds to the standard indexer – the domain behaviour no
 *  configuration can express. */
export interface SearchIndexerExtensions {
  /**
   * {@link QuadTransform}(s) per root type, keyed by `SearchType.name`: correct
   * the data, mint a quad the source does not ship, drop one it should not.
   * Attached to the type’s reader, so a transform sees each root’s quads before
   * projection.
   *
   * This is the whole cost of adding behaviour – dataset selection, the QLever
   * import path, registry-sourced types, collection naming, provenance and
   * reporting stay wired. A name the schema does not declare throws at boot.
   *
   * A field a transform fills must still declare a `path`: projection skips a
   * field with neither a `path` nor a `derive`.
   */
  readonly transforms?: Readonly<
    Record<
      string,
      QuadTransform<ReaderContext> | QuadTransform<ReaderContext>[]
    >
  >;
  /**
   * Replace remote JSON-LD contexts when the QLever import path converts a
   * JSON-LD distribution. Called with the URL of each remote `@context`;
   * return the document to use instead (`{ '@context': { … } }`), or
   * `undefined` to fetch it as usual. Has no effect without a configured
   * QLever.
   */
  readonly replaceJsonLdContext?: QleverOptions['replaceJsonLdContext'];
}

/**
 * Compose the ready-to-run search indexer from an {@link IndexerConfig}: load
 * and validate the mounted schema module (the same file the served-API image
 * mounts), select datasets from the registry, bind the Typesense rebuild
 * writers, and wire the optional QLever import path and provenance store into
 * `searchIndexerPipeline`. Every misconfiguration – an invalid schema, an
 * underivable collection name, a transform naming an undeclared type, a stored
 * filter the schema cannot serve – throws here, at boot, never mid-run.
 *
 * `extensions` carries the domain behaviour a deployment adds on top
 * ({@link SearchIndexerExtensions}); everything else about a deployment is
 * configuration, so the bin and the Docker image need only the config.
 */
export async function createSearchIndexer(
  config: IndexerConfig,
  extensions: SearchIndexerExtensions = {},
): Promise<Pipeline<TypedSearchDocument>> {
  const { schema } = await loadSchemaModule(config.schemaModulePath);
  const storedFilters =
    config.storedFiltersPath === undefined
      ? undefined
      : await readStoredFilters(config.storedFiltersPath);
  const client = new Client({
    nodes: [
      {
        host: config.typesense.host,
        port: config.typesense.port,
        protocol: config.typesense.protocol,
      },
    ],
    apiKey: config.typesense.apiKey,
  });
  return searchIndexerPipeline({
    schema,
    datasets: datasetSelectorFrom(config),
    distributionResolver: distributionResolverFrom(
      config,
      extensions.replaceJsonLdContext,
    ),
    writerFor: writerFactoryFrom(client, config),
    registryTypes:
      config.registryEndpoint && config.registryRootTypes.length > 0
        ? {
            endpoint: config.registryEndpoint,
            names: config.registryRootTypes,
          }
        : undefined,
    provenanceStore: config.provenance
      ? new FileProvenanceStore({ path: config.provenance.path })
      : undefined,
    pipelineVersion: pipelineVersionFrom(config, schema),
    reporter: new ConsoleReporter(),
    transforms: extensions.transforms,
    restrictRoots: config.restrictRoots,
    storedFilters,
    tuning: config.extraction,
    tuningByType: config.extraction.byType,
  });
}

/**
 * The stored filters in the file at `path`. Only that it is a JSON list is
 * checked here; what the JSON says is checked against the schema when the pipeline
 * compiles it, so the cast promises nothing the compiler relies on.
 */
async function readStoredFilters(
  path: string,
): Promise<readonly StoredFilter[]> {
  let json: string;
  try {
    json = await readFile(path, 'utf8');
  } catch (cause) {
    throw new Error(
      `STORED_FILTERS_FILE “${path}” cannot be read: ${(cause as Error).message}`,
      { cause },
    );
  }
  let filters: unknown;
  try {
    filters = JSON.parse(json);
  } catch (cause) {
    throw new Error(
      `STORED_FILTERS_FILE “${path}” is not valid JSON: ${(cause as Error).message}`,
      { cause },
    );
  }
  if (!Array.isArray(filters)) {
    throw new Error(`STORED_FILTERS_FILE “${path}” must hold a JSON array.`);
  }
  return filters as readonly StoredFilter[];
}
