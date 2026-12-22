import { type Dataset, Distribution } from '@lde/dataset';
import type { Importer } from '@lde/sparql-importer';
import type { SparqlServer } from '@lde/sparql-server';
import {
  type DistributionResolver,
  type ProbedSource,
  type ResolveCallbacks,
  NoDistributionAvailable,
  ProbedDistributions,
  ResolvedDistribution,
} from './resolver.js';
import {
  NetworkError,
  SparqlProbeResult,
  type ProbeResultType,
} from '@lde/distribution-probe';
import type { SourceKind } from '../stage.js';

/**
 * Every valid {@link ImportResolverOptions.sources}: each {@link SourceKind}
 * at most once, in order of preference. For parsing a configured value.
 */
export const distributionSourceOrders = [
  ['endpoint', 'dump'],
  ['dump', 'endpoint'],
  ['dump'],
  ['endpoint'],
] as const satisfies readonly (readonly SourceKind[])[];

/** The sources an {@link ImportResolver} may process a dataset from, in order. */
export type DistributionSources = (typeof distributionSourceOrders)[number];

export interface ImportResolverOptions {
  importer: Importer;
  server: SparqlServer;
  /**
   * The sources to process a dataset from, in order of preference: the
   * dataset’s own SPARQL `endpoint`, or a data `dump` imported into
   * {@link server}. A kind left out is never used.
   *
   * The first listed source that passes probing is used. When it fails, the
   * next listed source takes over (see {@link ImportResolver.resolveFallback}):
   * a dump that fails to import gives way to an endpoint listed after it, and
   * an endpoint that fails a stage gives way to a dump listed after it,
   * against which the pipeline re-runs all stages.
   *
   * - `['endpoint', 'dump']` (default) – query the endpoint, importing the
   *   dump when there is no endpoint or it cannot serve the stages.
   * - `['dump', 'endpoint']` – import the dump, querying the endpoint when
   *   there is no dump or it cannot be imported. Pays off when an unchanged
   *   dump lets the pipeline skip the dataset, or when endpoints are slow.
   * - `['dump']` – only ever import a dump.
   * - `['endpoint']` – never import a dump, as if not wrapped at all.
   *
   * Whatever the order, every distribution is probed, so probe results are
   * still collected for reporting.
   *
   * @default ['endpoint', 'dump']
   */
  sources?: DistributionSources;
  /**
   * Profiles the data must conform to, such as an application profile. Only
   * the distributions {@link Dataset.distributionsConformingTo} returns for
   * them are used, as endpoint or as dump, and as fallback: those that declare
   * one of these profiles, if any does. A dataset whose dump declares the
   * profile is therefore never read from a dump of another data model when
   * that dump fails.
   *
   * Pass the same profiles to the inner {@link SparqlDistributionResolver};
   * an endpoint it chose outside them is replaced by the first eligible
   * endpoint that passed probing.
   *
   * @default [] – every distribution
   */
  profiles?: readonly URL[];
}

/**
 * A {@link DistributionResolver} decorator that adds data-dump import logic.
 *
 * Wraps an inner resolver (typically {@link SparqlDistributionResolver}) and
 * adds the ability to import a data dump into a local SPARQL server. The
 * {@link ImportResolverOptions.sources | sources} option orders the inner
 * resolver's SPARQL endpoint and an importable data dump.
 *
 * The split is preserved across both phases: {@link probe} chooses the
 * {@link ProbedSource} (the inner SPARQL endpoint, or the preferred importable
 * data dump) without importing; {@link resolve} performs the import only when
 * that source is a data dump.
 */
export class ImportResolver implements DistributionResolver {
  private readonly sources: readonly SourceKind[];
  private readonly profiles: readonly URL[];

  constructor(
    private readonly inner: DistributionResolver,
    private readonly options: ImportResolverOptions,
  ) {
    this.sources = options.sources ?? ['endpoint', 'dump'];
    this.profiles = options.profiles ?? [];
  }

  async probe(
    dataset: Dataset,
    callbacks?: ResolveCallbacks,
  ): Promise<ProbedDistributions> {
    const probed = await this.inner.probe(dataset, callbacks);

    // Choosing the dump here (not in resolve) keeps the import cost out of the
    // probe phase while still letting the pipeline fingerprint the dump it
    // would import.
    const available: Record<SourceKind, ProbedSource | null> = {
      endpoint: this.selectEndpoint(dataset, probed),
      dump: this.selectImportCandidate(dataset, probed.probeResults),
    };
    const [source = null, fallback = null] = this.sources
      .map((kind) => available[kind])
      .filter((candidate) => candidate !== null);

    return new ProbedDistributions(
      dataset,
      probed.probeResults,
      source,
      fallback,
    );
  }

  async resolve(
    probed: ProbedDistributions,
    callbacks?: ResolveCallbacks,
  ): Promise<ResolvedDistribution | NoDistributionAvailable> {
    if (!probed.source) {
      return new NoDistributionAvailable(
        probed.dataset,
        'No importable distributions passed probing',
        probed.probeResults,
      );
    }

    // A SPARQL endpoint source needs no import.
    if (probed.source.distribution.isSparql()) {
      return new ResolvedDistribution(
        probed.source.distribution,
        probed.probeResults,
      );
    }

    return this.importDataset(probed.dataset, probed.probeResults, callbacks);
  }

  async resolveFallback(
    probed: ProbedDistributions,
    callbacks?: ResolveCallbacks,
  ): Promise<ResolvedDistribution | NoDistributionAvailable> {
    if (!probed.fallback) {
      return new NoDistributionAvailable(
        probed.dataset,
        'No source is listed after the one that failed',
        probed.probeResults,
      );
    }

    if (probed.fallback.distribution.isSparql()) {
      return new ResolvedDistribution(
        probed.fallback.distribution,
        probed.probeResults,
      );
    }
    return this.importDataset(probed.dataset, probed.probeResults, callbacks);
  }

  /**
   * The inner resolver’s SPARQL endpoint if it is eligible for
   * {@link ImportResolverOptions.profiles}, otherwise the first eligible SPARQL
   * distribution that passed probing, or `null`.
   */
  private selectEndpoint(
    dataset: Dataset,
    probed: ProbedDistributions,
  ): ProbedSource | null {
    if (this.profiles.length === 0) return probed.source;

    const eligible = dataset
      .distributionsConformingTo(this.profiles)
      .filter((distribution) => distribution.isSparql());
    if (
      probed.source !== null &&
      eligible.includes(probed.source.distribution)
    ) {
      return probed.source;
    }

    for (const distribution of eligible) {
      const probeResult = probed.probeResults.find(
        (result) => result.url === distribution.accessUrl.toString(),
      );
      if (probeResult instanceof SparqlProbeResult && probeResult.isSuccess()) {
        return { distribution, probeResult };
      }
    }
    return null;
  }

  /**
   * The data dump the importer would try first and its probe result, or `null`
   * if none passed probing. Asking the importer ({@link Importer.candidates})
   * keeps the fingerprint on the dump that is actually imported; for an
   * importer that cannot tell, this is the first downloadable distribution.
   */
  private selectImportCandidate(
    dataset: Dataset,
    probeResults: ProbeResultType[],
  ): ProbedSource | null {
    const candidates = this.importCandidates(dataset, probeResults);
    const [candidate] =
      this.options.importer.candidates?.(candidates) ?? candidates;
    if (!candidate) return null;
    const probeResult = probeResults.find(
      (result) => result.url === candidate.accessUrl.toString(),
    );
    return probeResult ? { distribution: candidate, probeResult } : null;
  }

  /**
   * Downloadable distributions whose access URL passed probing, compressed
   * first (see {@link Dataset.getDownloadDistributions}). The importer orders
   * them by its own preference; this order is what it is given.
   */
  private importCandidates(
    dataset: Dataset,
    probeResults: ProbeResultType[],
  ): Distribution[] {
    const successfulUrls = new Set(
      probeResults
        .filter((r) => !(r instanceof NetworkError) && r.isSuccess())
        .map((r) => r.url),
    );

    return dataset
      .getDownloadDistributions(this.profiles)
      .filter((d) => d.accessUrl && successfulUrls.has(d.accessUrl.toString()));
  }

  private async importDataset(
    dataset: Dataset,
    probeResults: ProbeResultType[],
    callbacks?: ResolveCallbacks,
  ): Promise<ResolvedDistribution | NoDistributionAvailable> {
    const candidates = this.importCandidates(dataset, probeResults);

    // Establish a trustworthy change signal for the downloader so it can skip
    // redundant downloads (and preserve the QLever index cache). For a data
    // dump the authoritative date is the most recent of the register’s declared
    // `dct:modified` and the artifact’s real HTTP `Last-Modified`: a stale
    // register date must never mask a newer upload (openarchieven publishes
    // dumps with a months-old `dct:modified`, see #436). Taking the maximum errs
    // toward reprocessing rather than serving stale output.
    for (const candidate of candidates) {
      const probeResult = probeResults.find(
        (r) => r.url === candidate.accessUrl.toString(),
      );
      if (
        probeResult &&
        !(probeResult instanceof NetworkError) &&
        probeResult.lastModified &&
        (candidate.lastModified === undefined ||
          probeResult.lastModified > candidate.lastModified)
      ) {
        candidate.lastModified = probeResult.lastModified;
      }
    }

    if (candidates.length === 0) {
      return new NoDistributionAvailable(
        dataset,
        'No importable distributions passed probing',
        probeResults,
      );
    }

    const importStart = Date.now();
    callbacks?.onImportStart?.();
    const importResult = await this.options.importer.import(candidates);

    if (importResult.type === 'successful') {
      try {
        await this.options.server.start();
      } catch (error) {
        callbacks?.onImportFailed?.(
          importResult.distribution,
          error instanceof Error ? error : new Error(String(error)),
        );
        return new NoDistributionAvailable(
          dataset,
          'SPARQL server failed to start after import',
          probeResults,
        );
      }

      const distribution = Distribution.sparql(
        this.options.server.queryEndpoint,
        importResult.identifier,
      );
      distribution.subjectFilter = importResult.distribution.subjectFilter;

      return new ResolvedDistribution(distribution, probeResults, {
        from: importResult.distribution,
        durationMs: Date.now() - importStart,
        tripleCount: importResult.tripleCount,
        engine: importResult.engine,
      });
    }

    if (importResult.type === 'failed') {
      callbacks?.onImportFailed?.(
        importResult.distribution,
        new Error(importResult.error),
      );
      return new NoDistributionAvailable(
        dataset,
        'No SPARQL endpoint or importable data dump available',
        probeResults,
        importResult,
      );
    }

    if (importResult.type === 'not-supported') {
      const failedDistribution = importResult.distribution ?? candidates[0];
      callbacks?.onImportFailed?.(
        failedDistribution,
        new Error('No supported import format'),
      );
      return new NoDistributionAvailable(
        dataset,
        'No supported import format available',
        probeResults,
      );
    }

    // Unreachable by type, but not at runtime: an importer built against an
    // incompatible @lde/sparql-importer returns results without a known `type`.
    // Skipping the dataset here would hide that an import may have succeeded.
    const unexpected: never = importResult;
    throw new Error(
      `The importer returned a result of unknown type ${JSON.stringify((unexpected as { type?: unknown }).type)}. ` +
        'Check that the importer and @lde/pipeline depend on compatible versions of @lde/sparql-importer (`npm ls @lde/sparql-importer`).',
    );
  }

  async cleanup(): Promise<void> {
    await this.options.server.stop();
  }
}
