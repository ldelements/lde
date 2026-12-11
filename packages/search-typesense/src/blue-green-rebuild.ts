import type { Client } from 'typesense';
import type { SearchType } from '@lde/search';
import type {
  DatasetOutcome,
  RunContext,
  RunWriter,
  Writer,
} from '@lde/pipeline';
import type { Dataset } from '@lde/dataset';
import { buildCollectionDefinition } from './collection-definition.js';
import { httpStatus, openLockedRun } from './lock.js';
import {
  assertWritableType,
  copyDocuments,
  openDocuments,
  withBookkeeping,
} from './documents.js';
import {
  collectionDefinitionHash,
  resolveRebuildOptions,
  settleDataset,
  sweepingDatasetWriter,
  type RebuildOptions,
  type ResolvedRebuildOptions,
} from './rebuild-support.js';

/** {@link BlueGreenRebuild} options: the collection-definition options (`name` is
 *  the logical index name the alias is kept on – omit it to derive one from the
 *  {@link SearchType}) plus the rebuild tuning knobs. */
export type BlueGreenRebuildOptions = RebuildOptions;

/**
 * Blue/green Rebuild (build a fresh index alongside the live one, then swap to
 * it atomically) as a transactional `Writer`: each run builds the search
 * index `options.name` from zero in a fresh versioned collection and goes
 * live atomically on commit. Deletion is implicit – whatever the run does not
 * write does not exist in the new collection. The name is the NDE Stack’s
 * pattern ({@link https://docs.nde.nl/stack/patterns | Stack patterns}).
 *
 * - `openRun` takes the single-flight cross-pod lock ({@link openLockedRun},
 *   throwing `RebuildAlreadyRunning` when another rebuild holds it) and
 *   creates the versioned collection (`${name}_<timestamp>`) with the schema
 *   derived from the {@link SearchType}.
 * - `write` streams documents into the fresh collection, batched across write
 *   calls, each recording the dataset it came from ({@link openDocuments}).
 * - `write` leaves out a document Typesense refuses or that lacks a required
 *   field; `flush` reports those through {@link RunContext.itemsRejected} and
 *   fails the dataset when they exceed `maxRejectedShare`.
 * - `flush` on a **failed** dataset, and `reset` (the pipeline’s dump-fallback
 *   discard), roll that dataset back out of the not-yet-live collection, so a
 *   swap never ships a half-processed dataset; a successful flush leaves the
 *   streamed documents in place. On a canonically keyed collection the
 *   rollback drops the failed dataset’s *membership*, so a document another
 *   dataset also contributed stays – with a reference from that dataset that
 *   still resolves.
 * - `commit` imports the remainder, atomically repoints the `name` alias to
 *   the new collection, drops the collection it superseded, and releases the
 *   lock. Until commit, the live alias never points at a partial build.
 * - `abort` drops the half-built collection and releases the lock; the live
 *   index is untouched.
 *
 * A run that skips unchanged datasets ({@link RunContext.provenance} is set)
 * cannot start from zero: a skipped dataset would be missing after the swap.
 * It starts from a **copy of the live collection** instead, and treats the
 * copy as an In-place rebuild treats its collection
 * ({@link sweepingDatasetWriter}): a skipped dataset keeps its documents, a
 * successful dataset is swept of what the run did not rewrite, a failed one
 * keeps its earlier documents, and `commit` drops the datasets that left the
 * selection before it swaps. Unlike In-place, the successful datasets are
 * swept at `commit` too, not at their flush: a dataset can still fail in a
 * collection this one joins to, and is then flushed here again as failed.
 * `abort` drops the copy like any fresh collection.
 *
 * The copy is only taken when the live collection has the definition this run
 * would create ({@link collectionDefinitionHash}, kept in the collection’s
 * metadata). Otherwise – a changed schema, or no live collection yet – the run
 * builds from zero as above and says so ({@link RunWriter.startsEmpty}), which
 * has the pipeline reprocess every dataset.
 *
 * The caller passes at most the logical index `name` – omitted, it is derived
 * from the {@link SearchType} ({@link deriveCollectionName}), the same
 * convention the engine reads by; the versioned collection name and the alias
 * are managed here.
 */
export class BlueGreenRebuild<
  TDocument extends { id: string },
> implements Writer<TDocument> {
  /**
   * The live Typesense alias this writer keeps pointed at its newest build:
   * the explicit `options.name`, or the name derived from the
   * {@link SearchType}. Read-only and for observability (logging, health
   * checks) – never an input, and the same name
   * {@link createTypesenseSearchEngine} reads the type from. The versioned
   * collections behind it (`${collectionName}_<timestamp>`) stay internal.
   */
  public readonly collectionName: string;
  private readonly resolved: ResolvedRebuildOptions;
  private readonly definitionHash: string;

  constructor(
    private readonly client: Client,
    private readonly searchType: SearchType,
    options: BlueGreenRebuildOptions = {},
  ) {
    // Rollback drops a known dataset rather than enumerating the indexed ones,
    // so a declared dataset field need not be facetable here.
    assertWritableType(searchType, { requireFacetable: false });
    this.resolved = resolveRebuildOptions(searchType, options);
    this.collectionName =
      this.resolved.definitionOptions.collectionNameFor(searchType);
    this.definitionHash = collectionDefinitionHash(
      searchType,
      this.resolved.definitionOptions,
    );
  }

  async openRun(context: RunContext): Promise<RunWriter<TDocument>> {
    const {
      batchSize,
      lockTtlMs,
      maxRejectedShare,
      maxSweepableSources,
      definitionOptions,
    } = this.resolved;
    const name = this.collectionName;
    const skipsUnchanged = context.provenance !== undefined;
    if (skipsUnchanged) {
      // A copy of the live collection is swept by membership at commit, which
      // enumerates the indexed datasets by faceting the column they are
      // recorded in – so a declared one has to be facetable, as In-place asks.
      assertWritableType(this.searchType, {
        requireFacetable: true,
        schema: definitionOptions.schema,
      });
    }

    return openLockedRun(this.client, name, lockTtlMs, async (lock) => {
      // Create the fresh (blue) collection up front, so a failure surfaces
      // before any dataset is processed. startedAt orders the versioned names;
      // concurrent same-name runs are excluded by the lock.
      //
      // The SAME versioning applies to every peer this type joins to, so an
      // emitted reference field names the peer’s FRESH collection rather than
      // its live one – Typesense resolves an alias to a concrete collection at
      // create time and keeps the concrete name, so referencing the alias would
      // pin the new build to the collection the peer is about to supersede. No
      // coordinator is needed: every writer in the run gets the same
      // `RunContext`, so `startedAt` – and therefore every derived name – is
      // identical across them.
      const version = Date.parse(context.startedAt);
      const versioned = (searchType: SearchType) =>
        `${definitionOptions.collectionNameFor(searchType)}_${version}`;
      const collection = versioned(this.searchType);
      const previous = await this.aliasTarget(name);
      // A run that skips unchanged datasets starts from what the live
      // collection holds, when that has the shape this run creates. Asked
      // before anything is created, so a failed read leaves nothing behind.
      const copied =
        skipsUnchanged &&
        previous !== undefined &&
        (await this.definitionHashOf(previous)) === this.definitionHash;
      const definition = buildCollectionDefinition(this.searchType, {
        ...definitionOptions,
        collectionNameFor: versioned,
      });
      await this.client.collections().create({
        ...withBookkeeping(definition, this.searchType),
        metadata: { [DEFINITION_HASH]: this.definitionHash },
      });

      if (copied) {
        try {
          await copyDocuments(this.client, previous, collection, batchSize);
        } catch (error) {
          // The failed copy is what the caller must see, not a failed drop.
          await Promise.allSettled([
            this.client.collections(collection).delete(),
          ]);
          throw error;
        }
      }

      const documents = openDocuments<TDocument>(this.client, collection, {
        searchType: this.searchType,
        runId: context.runId,
        startedAt: context.startedAt,
        batchSize,
        schema: definitionOptions.schema,
        maxSweepableSources,
      });

      // Roll a dataset back out of the not-yet-live collection (a failed
      // dataset, or a reset before the dump re-run). On a keyed collection
      // that drops its membership rather than the documents themselves, so a
      // dataset that succeeded keeps the ones it also contributed.
      const rollback = async (dataset: Dataset): Promise<void> =>
        documents.dropAll(dataset);

      // On a copy, the datasets to sweep of what this run did not rewrite.
      // Swept at commit rather than at their flush: a collection this one
      // goes live with can still fail a dataset flushed here as successful,
      // and its earlier documents have to be there to keep by then.
      const awaitingSweep = new Map<string, Dataset['iri']>();

      return {
        // Whatever this run wrote is dropped when it aborts, so a dataset’s
        // processing record must not outlive an aborted run.
        discardsOnAbort: true,
        // Without a copy the collection is built from zero, and a skipped
        // dataset would be missing from it after the swap.
        startsEmpty: !copied,

        write: async (dataset: Dataset, items: AsyncIterable<TDocument>) =>
          documents.add(dataset, items),

        flush: async (dataset: Dataset, outcome: DatasetOutcome) => {
          // A successful dataset keeps its streamed documents (they go live at
          // the swap); a failed one – or one that left too much out – is
          // rolled back so the swap never ships it.
          try {
            await settleDataset(
              documents,
              dataset,
              outcome,
              context,
              this.searchType,
              maxRejectedShare,
            );
          } catch (error) {
            await rollback(dataset);
            throw error;
          }
          if (outcome !== 'success') {
            await rollback(dataset);
          }
        },

        reset: async (dataset: Dataset) => {
          // The re-run writes the dataset afresh, so what this attempt left
          // out is no longer the dataset’s to answer for.
          await documents.settle(dataset);
          await rollback(dataset);
        },

        // On a copy of the live collection a dataset is finalized as In-place
        // finalizes it, in place of the rollbacks above.
        ...(copied
          ? sweepingDatasetWriter(
              documents,
              context,
              this.searchType,
              maxRejectedShare,
              awaitingSweep,
            )
          : {}),

        commit: async () => {
          await documents.flush();
          if (copied) {
            // The copy is not live, so sweeping it needs no lock.
            for (const iri of awaitingSweep.values()) {
              await documents.dropUnwritten({ iri });
            }
            // The copy still holds the datasets that left the selection.
            await documents.dropUnselected(context.selectedSources());
          }
          // A run that lost its lock must not swap the alias back to older
          // data than the run that took the lock over.
          await lock.assertHeld();
          // The alias swap is the commit point: once it lands the new
          // collection is live. Everything after it is best-effort cleanup that
          // must NOT fail the commit – a post-swap rejection would otherwise
          // reject `commit`, and a caller that aborts on that (the pipeline
          // does) would drop the collection the alias now points at. So both
          // the superseded-collection delete and the lock release swallow
          // their errors; a lock left held is reclaimed on its TTL.
          await this.client
            .aliases()
            .upsert(name, { collection_name: collection });
          if (previous !== undefined && previous !== collection) {
            await this.client
              .collections(previous)
              .delete()
              .catch(() => undefined);
          }
          await lock.release().catch(() => undefined);
        },

        abort: async () => {
          // The live alias is untouched; just drop the orphaned half-built
          // collection rather than let it accumulate.
          await this.client
            .collections(collection)
            .delete()
            .catch(() => undefined);
          // The caller is aborting over an error of its own, which a failed
          // release must not replace; the lock goes stale on its TTL instead.
          await lock.release().catch(() => undefined);
        },

        abandon: async () => {
          // Everything `abort` does EXCEPT the drop. Asked for when a peer
          // whose documents reference this collection by concrete name has
          // already gone live: dropping it would break that live collection’s
          // joins, so the collection is kept for a later run to supersede.
          // Releasing the lock is the whole point – without it the index stays
          // locked for its full TTL and the next run cannot rebuild it.
          await lock.release();
        },
      };
    });
  }

  /** The definition hash a collection was created with, or `undefined` for
   *  one that carries none. */
  private async definitionHashOf(
    collection: string,
  ): Promise<string | undefined> {
    const { metadata } = (await this.client
      .collections(collection)
      .retrieve()) as { metadata?: Record<string, unknown> };
    const hash = metadata?.[DEFINITION_HASH];
    return typeof hash === 'string' ? hash : undefined;
  }

  /** The collection an alias currently points at, or `undefined` if unset. */
  private async aliasTarget(alias: string): Promise<string | undefined> {
    try {
      const { collection_name } = await this.client.aliases(alias).retrieve();
      return collection_name;
    } catch (error) {
      if (httpStatus(error) === 404) {
        return undefined;
      }
      throw error;
    }
  }
}

/** The collection metadata key a rebuild keeps its
 *  {@link collectionDefinitionHash} under. */
const DEFINITION_HASH = 'definitionHash';
