import { Dataset, Distribution } from '@lde/dataset';
import type { Engine, ImportFailed } from '@lde/sparql-importer';
import {
  probe,
  SparqlProbeResult,
  type ProbeResultType,
} from '@lde/distribution-probe';

export class ResolvedDistribution {
  constructor(
    readonly distribution: Distribution,
    readonly probeResults: ProbeResultType[],
    /** Set when {@link distribution} serves an imported data dump. */
    readonly imported?: ImportDetails,
  ) {}
}

/** How a data dump was imported into the store a dataset is read from. */
export interface ImportDetails {
  /** The data dump that was imported. */
  readonly from: Distribution;
  /** Milliseconds the import took. */
  readonly durationMs: number;
  /** Triples in the imported data, when the importer can tell. */
  readonly tripleCount?: number;
  /** The engine that built the imported data, when the importer can tell. */
  readonly engine?: Engine;
}

export class NoDistributionAvailable {
  constructor(
    readonly dataset: Dataset,
    readonly message: string,
    readonly probeResults: ProbeResultType[],
    readonly importFailed?: ImportFailed,
  ) {}
}

/**
 * The distribution a dataset will be processed from, paired with its probe
 * result. Drives the source-change fingerprint: a live SPARQL endpoint yields
 * `null` (always reprocess), a data dump yields its change fingerprint.
 */
export interface ProbedSource {
  distribution: Distribution;
  probeResult: ProbeResultType;
}

/**
 * The outcome of the probe phase: every distribution’s probe result, plus the
 * {@link ProbedSource} that will be used to process the dataset (or `null` if
 * none is available). Determined without importing, so the pipeline can decide
 * to skip a dataset before paying the import cost.
 */
export class ProbedDistributions {
  constructor(
    readonly dataset: Dataset,
    readonly probeResults: ProbeResultType[],
    readonly source: ProbedSource | null,
    /**
     * The source to take over when {@link source} fails, for
     * {@link DistributionResolver.resolveFallback}; `null` if there is none.
     */
    readonly fallback: ProbedSource | null = null,
    /**
     * The data dumps an import tries, in the order it tries them, until one
     * succeeds; empty for a resolver that never imports. When {@link source}
     * or {@link fallback} is a data dump, it is the first of these.
     */
    readonly dumps: readonly ProbedSource[] = [],
  ) {}
}

/** Callbacks fired during distribution probing and resolution. */
export interface ResolveCallbacks {
  /** Called each time a single distribution probe completes (probe phase). */
  onProbe?: (distribution: Distribution, result: ProbeResultType) => void;
  /** Called when a data-dump import begins (resolve phase). */
  onImportStart?: () => void;
  /** Called when importing a distribution fails (resolve phase). */
  onImportFailed?: (distribution: Distribution, error: Error) => void;
}

/**
 * Resolves a dataset to a usable distribution in two phases so the pipeline can
 * gate on a dataset’s source-change fingerprint before paying any import cost:
 *
 * 1. {@link probe} probes every distribution and selects the source-to-be,
 *    without importing.
 * 2. {@link resolve} turns that probed source into a usable SPARQL endpoint,
 *    importing a data dump only when the source is one.
 */
export interface DistributionResolver {
  probe(
    dataset: Dataset,
    callbacks?: ResolveCallbacks,
  ): Promise<ProbedDistributions>;
  resolve(
    probed: ProbedDistributions,
    callbacks?: ResolveCallbacks,
  ): Promise<ResolvedDistribution | NoDistributionAvailable>;
  /**
   * Resolve the {@link ProbedDistributions.fallback} source after the probed
   * source failed: a data dump that could not be imported, or a live SPARQL
   * endpoint that could not serve the analysis stages. Returns
   * {@link NoDistributionAvailable} when there is no fallback.
   *
   * Resolvers without a source to fall back to (e.g.
   * {@link SparqlDistributionResolver}) omit this method; the pipeline then
   * records the dataset as failed, or keeps the endpoint-sourced partial
   * results.
   */
  resolveFallback?(
    probed: ProbedDistributions,
    callbacks?: ResolveCallbacks,
  ): Promise<ResolvedDistribution | NoDistributionAvailable>;
  cleanup?(): Promise<void>;
}

export interface SparqlDistributionResolverOptions {
  timeout?: number;
  /**
   * Profiles the data must conform to, such as an application profile. Only
   * the distributions {@link Dataset.distributionsConformingTo} returns for
   * them are used: those that declare one of these profiles, if any does.
   *
   * @default [] – every distribution
   */
  profiles?: readonly URL[];
}

/**
 * Resolves a dataset to its own SPARQL endpoint by probing its distributions.
 *
 * {@link probe} returns the first valid SPARQL endpoint as the
 * {@link ProbedSource}; {@link resolve} returns it as a
 * {@link ResolvedDistribution}, or {@link NoDistributionAvailable} when none
 * responded. Never imports a data dump – wrap with {@link ImportResolver} for
 * that.
 *
 * Does not mutate `dataset.distributions`.
 */
export class SparqlDistributionResolver implements DistributionResolver {
  private readonly timeout: number;
  private readonly profiles: readonly URL[];

  constructor(options?: SparqlDistributionResolverOptions) {
    this.timeout = options?.timeout ?? 5000;
    this.profiles = options?.profiles ?? [];
  }

  async probe(
    dataset: Dataset,
    callbacks?: ResolveCallbacks,
  ): Promise<ProbedDistributions> {
    const results = await Promise.all(
      dataset.distributions.map(async (distribution) => {
        const result = await probe(distribution, { timeoutMs: this.timeout });
        callbacks?.onProbe?.(distribution, result);
        return result;
      }),
    );

    // Find the first valid SPARQL endpoint among the eligible distributions;
    // all are probed, so every probe result is still reported.
    const eligible = new Set(dataset.distributionsConformingTo(this.profiles));
    let source: ProbedSource | null = null;
    for (let i = 0; i < dataset.distributions.length; i++) {
      const distribution = dataset.distributions[i];
      const result = results[i];

      if (
        eligible.has(distribution) &&
        distribution.isSparql() &&
        result instanceof SparqlProbeResult &&
        result.isSuccess()
      ) {
        source = { distribution, probeResult: result };
        break;
      }
    }

    return new ProbedDistributions(dataset, results, source);
  }

  async resolve(
    probed: ProbedDistributions,
  ): Promise<ResolvedDistribution | NoDistributionAvailable> {
    if (probed.source && probed.source.distribution.isSparql()) {
      return new ResolvedDistribution(
        probed.source.distribution,
        probed.probeResults,
      );
    }

    return new NoDistributionAvailable(
      probed.dataset,
      'No SPARQL endpoint available',
      probed.probeResults,
    );
  }
}
