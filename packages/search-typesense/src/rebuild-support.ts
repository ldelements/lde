import { createHash } from 'node:crypto';
import type { Dataset } from '@lde/dataset';
import type { DatasetOutcome, RunContext, RunWriter } from '@lde/pipeline';
import type { SearchType } from '@lde/search';
import { joinGraph, referenceFields } from '@lde/search/adapter';
import {
  buildCollectionDefinition,
  type CollectionDefinitionOptions,
} from './collection-definition.js';
import { deriveCollectionName } from './collection-name.js';
import { withBookkeeping, type RunDocuments } from './documents.js';
import { DEFAULT_LOCK_TTL_MS } from './lock.js';

/** Documents imported per Typesense request unless a writer is told otherwise. */
const DEFAULT_BATCH_SIZE = 1000;

/** The share of a dataset’s documents a collection may reject before the
 *  dataset fails, unless a writer is told otherwise. */
const DEFAULT_MAX_REJECTED_SHARE = 0.5;

/**
 * The tuning knobs both rebuild writers share, on top of the collection-definition
 * options.
 */
export interface RebuildOptions extends CollectionDefinitionOptions {
  /** Documents imported per Typesense request (default 1000). */
  readonly batchSize?: number;
  /** A lock its holder has not refreshed for this long (ms) is reclaimed
   *  (default 10 minutes); positive and finite. An open run refreshes its
   *  lock every third of it. */
  readonly lockTtlMs?: number;
  /**
   * The largest share of a dataset’s documents, from 0 to 1, this collection
   * may leave out before the dataset fails (default 0.5). A document is left
   * out when Typesense refuses it or it lacks a required field, and reported
   * through {@link RunContext.itemsRejected} either way. A dataset whose every
   * document was left out always fails, so it cannot go live empty; `0` fails
   * a dataset on its first rejection.
   */
  readonly maxRejectedShare?: number;
  /**
   * Most distinct datasets the membership sweep may enumerate before it throws
   * rather than risk missing departed ones (default 10 000). The sweep needs
   * the complete set to spot which datasets left, so a truncated facet would
   * silently miss deletions. Raise it (up to the engine’s `max_facet_values`
   * limit) before an index approaches it, so the ceiling is a tunable guard
   * rather than a hard wall. An In-place rebuild sweeps on every commit, a
   * Blue/green one when it started from a copy of the live collection.
   */
  readonly maxSweepableSources?: number;
}

/** The shared options resolved to concrete values plus the residual
 *  collection-definition options a writer passes to {@link buildCollectionDefinition}. */
export interface ResolvedRebuildOptions {
  readonly batchSize: number;
  readonly lockTtlMs: number;
  readonly maxRejectedShare: number;
  readonly maxSweepableSources: number | undefined;
  /** The collection-definition options with `collectionNameFor` resolved to a
   *  total function – the one place the naming convention lives, so the
   *  collection a writer talks to, the definition it creates and the peer
   *  collections its references name cannot say different things. */
  readonly definitionOptions: CollectionDefinitionOptions & {
    readonly collectionNameFor: (searchType: SearchType) => string;
  };
}

/**
 * Apply the shared defaults, once, so neither writer restates them – including
 * the collection naming, derived from each type ({@link deriveCollectionName})
 * when the deployment supplies none.
 *
 * Writers resolve at construction rather than per run, so an underivable name
 * throws when the writer is built, not on the first rebuild. The collection
 * definition is built here and discarded for the same reason: every way a
 * declaration can fail to describe a collection – an unresolvable surfaced
 * inline reference, whose nesting needs the schema, or a joinable reference
 * whose target it resolves the same way – then fails at construction rather
 * than inside the first run, after a lock is held and a whole extraction has
 * been paid for.
 */
export function resolveRebuildOptions(
  searchType: SearchType,
  options: RebuildOptions,
): ResolvedRebuildOptions {
  const {
    batchSize = DEFAULT_BATCH_SIZE,
    lockTtlMs = DEFAULT_LOCK_TTL_MS,
    maxRejectedShare = DEFAULT_MAX_REJECTED_SHARE,
    maxSweepableSources,
    ...definitionOptions
  } = options;
  if (!(maxRejectedShare >= 0 && maxRejectedShare <= 1)) {
    throw new Error(
      `maxRejectedShare must be a share from 0 to 1, got ${maxRejectedShare}.`,
    );
  }
  if (!(Number.isFinite(lockTtlMs) && lockTtlMs > 0)) {
    throw new Error(
      `lockTtlMs must be a positive, finite number of milliseconds, got ${lockTtlMs}.`,
    );
  }
  const resolved = {
    batchSize,
    lockTtlMs,
    maxRejectedShare,
    maxSweepableSources,
    definitionOptions: {
      ...definitionOptions,
      collectionNameFor:
        definitionOptions.collectionNameFor ?? deriveCollectionName,
    },
  };
  assertDistinctJoinTargetNames(searchType, resolved.definitionOptions);
  buildCollectionDefinition(searchType, resolved.definitionOptions);
  return resolved;
}

/**
 * A hash of the collection a rebuild writer creates for the type: its
 * definition ({@link buildCollectionDefinition}) plus the writer’s bookkeeping
 * fields. Two collections with the same hash hold documents of the same shape,
 * so one can be filled from the other.
 *
 * A Blue/green rebuild stamps it on every collection it creates, and starts a
 * skip-unchanged run from a copy of the live collection only when the live
 * one carries the current hash. Make it part of the pipeline version such a
 * run keys its skips by, so a changed definition – which starts the run from
 * an empty collection – also reprocesses every dataset. `@lde/search-indexer`
 * does.
 *
 * Pass the options the writer is given.
 */
export function collectionDefinitionHash(
  searchType: SearchType,
  options: CollectionDefinitionOptions = {},
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        withBookkeeping(
          buildCollectionDefinition(searchType, options),
          searchType,
        ),
      ),
    )
    .digest('hex');
}

/**
 * The per-dataset half of a run on a collection that holds earlier runs’
 * documents – the live collection of an In-place rebuild, or the copy of it a
 * Blue/green rebuild starts a skip-unchanged run from:
 *
 * - a **successful dataset flush** drops what the dataset had and this run did
 *   not rewrite. A failed dataset is not swept – its output is incomplete, and
 *   sweeping against it would delete documents the run never got to rewrite –
 *   so its earlier documents stay for the next successful run to reconcile. A
 *   dataset that left too much out ({@link settleDataset}) fails here, unswept
 *   like any other failed dataset;
 * - **reset** (the pipeline’s dump-fallback discard) drops only *this run’s*
 *   writes for the dataset, so the dump re-run rebuilds it cleanly while the
 *   dataset’s earlier documents are left for the success sweep. What the
 *   attempt left out is no longer the dataset’s to answer for.
 *
 * @param awaitingSweep Pass a map to put the success sweep off: a dataset
 *   whose **last** flush succeeded is kept in it, by IRI, instead of being
 *   swept there and then, and a later failed flush or a reset takes it out
 *   again. The caller sweeps what is left ({@link RunDocuments.dropUnwritten})
 *   before it finishes the run. For a collection that is not live yet and
 *   goes live together with others: one of those can still fail a dataset
 *   this one has already flushed as successful.
 */
export function sweepingDatasetWriter<TDocument extends { id: string }>(
  documents: RunDocuments<TDocument>,
  context: RunContext,
  searchType: SearchType,
  maxRejectedShare: number,
  awaitingSweep?: Map<string, Dataset['iri']>,
): Required<Pick<RunWriter<TDocument>, 'write' | 'flush' | 'reset'>> {
  return {
    write: async (dataset: Dataset, items: AsyncIterable<TDocument>) =>
      documents.add(dataset, items),

    flush: async (dataset: Dataset, outcome: DatasetOutcome) => {
      awaitingSweep?.delete(dataset.iri.toString());
      await settleDataset(
        documents,
        dataset,
        outcome,
        context,
        searchType,
        maxRejectedShare,
      );
      if (outcome !== 'success') {
        return;
      }
      if (awaitingSweep === undefined) {
        await documents.dropUnwritten(dataset);
      } else {
        awaitingSweep.set(dataset.iri.toString(), dataset.iri);
      }
    },

    reset: async (dataset: Dataset) => {
      awaitingSweep?.delete(dataset.iri.toString());
      await documents.settle(dataset);
      await documents.dropWrittenThisRun(dataset);
    },
  };
}

/**
 * Finish a dataset’s writes to one collection: land them, report what was
 * left out ({@link RunContext.itemsRejected}), and fail an otherwise
 * successful dataset when more was left out than `maxRejectedShare` allows –
 * or all of it. A dataset that already failed is only reported: its output is
 * incomplete, so its share says nothing, and failing it twice would blame the
 * data for what a stage did.
 *
 * Both writers settle at the dataset’s flush rather than leave its last
 * partial batch for the next dataset’s writes to land, so a rejection is
 * always counted, reported and judged against the dataset it belongs to.
 */
export async function settleDataset(
  documents: RunDocuments<{ id: string }>,
  dataset: Dataset,
  outcome: DatasetOutcome,
  context: RunContext,
  searchType: SearchType,
  maxRejectedShare: number,
): Promise<void> {
  const writes = await documents.settle(dataset);
  if (writes.rejected === 0) {
    return;
  }
  context.itemsRejected?.(dataset, { target: searchType.name, ...writes });
  if (outcome !== 'success') {
    return;
  }
  const limit =
    writes.rejected === writes.written
      ? 'every one of them'
      : writes.rejected > writes.written * maxRejectedShare
        ? `more than the ${Math.round(maxRejectedShare * 1000) / 10}% maxRejectedShare allows`
        : undefined;
  if (limit !== undefined) {
    throw new Error(
      `“${searchType.name}” left out ${writes.rejected} of ${writes.written} documents of ${dataset.iri.toString()}, ${limit}: ${writes.reasons
        .map(({ reason, count }) => `${count} × ${reason}`)
        .join('; ')}`,
    );
  }
}

/**
 * Reject a `collectionNameFor` that gives a join target the same name as the
 * type doing the joining.
 *
 * The trap is the obvious migration from the `name` option this replaced:
 * `name: 'staging_works'` reads as `collectionNameFor: () => 'staging_works'`,
 * a constant function – which now also names every peer, so the emitted
 * reference points the collection at ITSELF. Nothing downstream complains:
 * Typesense accepts the self-reference and every join through it then answers
 * nothing.
 *
 * Only the (type, target) pairs this type actually joins to are checked, so a
 * deployment deliberately sharing one collection between unrelated types – the
 * several-label-sources-in-one-`labels` case – stays allowed.
 */
function assertDistinctJoinTargetNames(
  searchType: SearchType,
  options: CollectionDefinitionOptions & {
    readonly collectionNameFor: (searchType: SearchType) => string;
  },
): void {
  const { schema, collectionNameFor } = options;
  if (schema === undefined) {
    return;
  }
  const own = collectionNameFor(searchType);
  for (const field of referenceFields(searchType)) {
    const target = joinGraph(schema).resolve(searchType, [field.name]);
    if (target !== undefined && collectionNameFor(target) === own) {
      throw new Error(
        `The collection naming for “${searchType.name}” gives its join target “${target.name}” the same collection “${own}”, so the reference on “${field.name}” would point the collection at itself and every join through it would answer nothing. A constant “collectionNameFor” does this – derive the name from the type it is given (e.g. \`(type) => \`prefix_\${deriveCollectionName(type)}\`\`).`,
      );
    }
  }
}
