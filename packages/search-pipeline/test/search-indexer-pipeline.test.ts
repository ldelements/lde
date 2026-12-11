import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import nock from 'nock';
import { Dataset, Distribution } from '@lde/dataset';
import {
  ManualDatasetSelection,
  Pipeline,
  type ProvenanceStore,
  type Writer,
} from '@lde/pipeline';
import {
  searchSchema,
  type RootType,
  type SearchDocument,
  type StoredFilter,
} from '@lde/search';
import type { Quad } from '@rdfjs/types';
import { searchIndexerPipeline } from '../src/search-indexer-pipeline.js';

const DATASET = 'https://example.org/Dataset';
const ORGANIZATION = 'https://example.org/Organization';

const schema = searchSchema(
  {
    name: 'Dataset',
    class: DATASET,
    fields: [
      {
        name: 'title',
        kind: 'keyword',
        path: '<https://example.org/title>',
        output: true,
      },
    ],
  },
  {
    name: 'Organization',
    class: ORGANIZATION,
    fields: [
      {
        name: 'name',
        kind: 'keyword',
        path: '<https://example.org/name>',
        output: true,
      },
    ],
  },
);

const engineWriter: Writer<SearchDocument> = {
  openRun: async () => ({
    write: async () => undefined,
    commit: async () => undefined,
    abort: async () => undefined,
  }),
};

/** A stored version without the hash `Pipeline` appends, leaving what this
 *  package contributes. */
function withoutLogicHash(version: string): string {
  return version.replace(/\+logic=[0-9a-f]{64}$/, '');
}

describe('searchIndexerPipeline', () => {
  it('wires a Pipeline from a dataset list, one engine writer per root type', () => {
    const writerFor = vi.fn((_searchType: RootType) => engineWriter);
    const pipeline = searchIndexerPipeline({
      schema,
      datasets: [
        new Dataset({
          iri: new URL('http://example.org/dataset/1'),
          distributions: [],
        }),
      ],
      writerFor,
    });

    expect(pipeline).toBeInstanceOf(Pipeline);
    // One engine writer per root type in the schema, built eagerly.
    expect(writerFor).toHaveBeenCalledTimes(2);
    expect(writerFor.mock.calls.map(([type]) => type)).toEqual([
      schema.get(DATASET),
      schema.get(ORGANIZATION),
    ]);
  });

  it('accepts a DatasetSelector for dynamic selection', () => {
    const pipeline = searchIndexerPipeline({
      schema,
      datasets: new ManualDatasetSelection([]),
      writerFor: () => engineWriter,
    });
    expect(pipeline).toBeInstanceOf(Pipeline);
  });

  it('rejects a provenance store without a pipeline version', () => {
    const provenanceStore: ProvenanceStore = {
      get: async () => null,
      set: async () => undefined,
    };
    expect(() =>
      searchIndexerPipeline({
        schema,
        datasets: [],
        writerFor: () => engineWriter,
        provenanceStore,
      }),
    ).toThrow(/pipelineVersion is required/);
  });

  describe('registryTypes', () => {
    const registry = {
      endpoint: new URL('http://registry.example.org/sparql'),
      names: ['Dataset'],
    };

    it('routes only the named types to the registry endpoint', async () => {
      // Observable end to end: the routed type selects and extracts against the
      // registry, scoped to the dataset’s graph, while the unrouted one stays on
      // the dataset’s own distribution.
      const endpoints: string[] = [];
      const queries: string[] = [];
      for (const host of [
        'http://registry.example.org',
        'http://data.example.org',
      ]) {
        nock(host)
          .post('/sparql')
          .times(4)
          .reply(
            200,
            async (request: Request) => {
              const body = await request.text();
              endpoints.push(host);
              queries.push(decodeURIComponent(body.replace(/\+/g, ' ')));
              return { head: { vars: ['root'] }, results: { bindings: [] } };
            },
            { 'Content-Type': 'application/sparql-results+json' },
          );
      }

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset/1'),
        distributions: [
          Distribution.sparql(new URL('http://data.example.org/sparql')),
        ],
      });
      await searchIndexerPipeline({
        schema,
        datasets: [dataset],
        writerFor: () => engineWriter,
        registryTypes: registry,
      }).run();

      const registryQueries = queries.filter(
        (_query, index) => endpoints[index] === 'http://registry.example.org',
      );
      expect(registryQueries).toHaveLength(1);
      expect(registryQueries[0]).toContain(DATASET);
      // Scoped to the registration’s own graph, so a per-dataset pass never
      // walks the whole register.
      expect(registryQueries[0]).toContain(
        'FROM <http://example.org/dataset/1>',
      );

      const dataQueries = queries.filter(
        (_query, index) => endpoints[index] === 'http://data.example.org',
      );
      expect(dataQueries.some((query) => query.includes(ORGANIZATION))).toBe(
        true,
      );
      // The dataset’s own endpoint is never asked for the registry-sourced
      // type, and nothing sent there is graph-scoped.
      expect(dataQueries.some((query) => query.includes(DATASET))).toBe(false);
      expect(dataQueries.some((query) => query.includes('FROM'))).toBe(false);
    });

    it('leaves every type on the distribution when unset', () => {
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
        }),
      ).not.toThrow();
    });

    it('rejects a name the schema does not declare', () => {
      // Otherwise silent: the type would read the dataset’s distribution, find
      // no dataset description there and ship an empty collection.
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
          registryTypes: { ...registry, names: ['Datasets'] },
        }),
      ).toThrow(/Unknown registry root type\(s\) “Datasets”/);
    });
  });

  describe('transforms', () => {
    it('attaches a transform to the named type’s reader only', async () => {
      // End to end: the transform sees the type’s extracted quads, and the
      // other type’s stage runs untouched – so a deployment adds behaviour
      // without hand-composing a Pipeline and losing everything else this
      // convenience wires.
      const seen: { stage: string; subjects: string[] }[] = [];
      const transform = async function* (
        quads: AsyncIterable<Quad>,
        context: { stage: string },
      ) {
        const subjects: string[] = [];
        for await (const quad of quads) {
          subjects.push(quad.subject.value);
          yield quad;
        }
        seen.push({ stage: context.stage, subjects });
      };

      nock('http://data.example.org')
        .post('/sparql')
        .times(10)
        .reply(async (request: Request) => {
          const body = await request.text();
          const query = decodeURIComponent(body.replace(/\+/g, ' '));
          if (query.includes('CONSTRUCT')) {
            return [
              200,
              '<http://example.org/org/1> <https://example.org/name> "ACME" .\n',
              { 'Content-Type': 'application/n-triples' },
            ];
          }
          // One root per type, so each stage forms a batch and runs its reader.
          return [
            200,
            {
              head: { vars: ['root'] },
              results: {
                bindings: [
                  { root: { type: 'uri', value: 'http://example.org/org/1' } },
                ],
              },
            },
            { 'Content-Type': 'application/sparql-results+json' },
          ];
        });

      await searchIndexerPipeline({
        schema,
        datasets: [
          new Dataset({
            iri: new URL('http://example.org/dataset/1'),
            distributions: [
              Distribution.sparql(new URL('http://data.example.org/sparql')),
            ],
          }),
        ],
        writerFor: () => engineWriter,
        transforms: { Organization: transform },
      }).run();

      expect(seen.map((each) => each.stage)).toEqual(['Organization']);
      expect(seen[0]?.subjects).toContain('http://example.org/org/1');
    });

    it('rejects a name the schema does not declare', () => {
      // Otherwise silent: the transform would attach to nothing and the
      // collection would ship unenriched.
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
          transforms: {
            Organisation: async function* (quads) {
              yield* quads;
            },
          },
        }),
      ).toThrow(/Unknown transform type\(s\) “Organisation”/);
    });
  });

  describe('tuning', () => {
    /** Each stage’s batch size and concurrency, by stage name. Both are fixed
     *  when the stage is built, so reading them is enough to see the wiring. */
    function tuningOf(
      pipeline: ReturnType<typeof searchIndexerPipeline>,
    ): Record<string, { batchSize: unknown; maxConcurrency: number }> {
      const stages = (
        pipeline as unknown as {
          stages: {
            name: string;
            batchSize: unknown;
            maxConcurrency: number;
          }[];
        }
      ).stages;
      return Object.fromEntries(
        stages.map((stage) => [
          stage.name,
          { batchSize: stage.batchSize, maxConcurrency: stage.maxConcurrency },
        ]),
      );
    }

    const build = (
      options: Partial<Parameters<typeof searchIndexerPipeline>[0]>,
    ) =>
      searchIndexerPipeline({
        schema,
        datasets: [],
        writerFor: () => engineWriter,
        ...options,
      });

    it('batches 100 roots from an imported dump and 10 from an endpoint by default', () => {
      expect(tuningOf(build({}))).toEqual({
        Dataset: {
          batchSize: { endpoint: 10, dump: 100 },
          maxConcurrency: 10,
        },
        Organization: {
          batchSize: { endpoint: 10, dump: 100 },
          maxConcurrency: 10,
        },
      });
    });

    it('applies tuning to every type, its batch size to imported dumps only', () => {
      // A live endpoint is shared, so a batch size raised for imports must not
      // reach it.
      expect(
        tuningOf(build({ tuning: { batchSize: 50, maxConcurrency: 4 } })),
      ).toEqual({
        Dataset: {
          batchSize: { endpoint: 10, dump: 50 },
          maxConcurrency: 4,
        },
        Organization: {
          batchSize: { endpoint: 10, dump: 50 },
          maxConcurrency: 4,
        },
      });
    });

    it('lets a type override a field and keep the other', () => {
      expect(
        tuningOf(
          build({
            tuning: { batchSize: 50, maxConcurrency: 4 },
            tuningByType: { Organization: { batchSize: 200 } },
          }),
        ),
      ).toEqual({
        Dataset: {
          batchSize: { endpoint: 10, dump: 50 },
          maxConcurrency: 4,
        },
        Organization: {
          batchSize: { endpoint: 10, dump: 200 },
          maxConcurrency: 4,
        },
      });
    });

    it('rejects a name the schema does not declare', () => {
      expect(() =>
        build({ tuningByType: { Organisation: { batchSize: 200 } } }),
      ).toThrow(/Unknown tuned type\(s\) “Organisation”/);
    });
  });

  describe('restrictRoots', () => {
    const PATTERN = '?root <https://example.org/about> <https://example.org/t>';

    it('restricts the named type’s root selection only', async () => {
      const selections: string[] = [];
      nock('http://restricted.example.org')
        .post('/sparql')
        .times(4)
        .reply(
          200,
          async (request: Request) => {
            const body = await request.text();
            selections.push(decodeURIComponent(body.replace(/\+/g, ' ')));
            return { head: { vars: ['root'] }, results: { bindings: [] } };
          },
          { 'Content-Type': 'application/sparql-results+json' },
        );

      await searchIndexerPipeline({
        schema,
        datasets: [
          new Dataset({
            iri: new URL('http://example.org/dataset/1'),
            distributions: [
              Distribution.sparql(
                new URL('http://restricted.example.org/sparql'),
              ),
            ],
          }),
        ],
        writerFor: () => engineWriter,
        restrictRoots: { Organization: PATTERN },
      }).run();

      const organization = selections.find((query) =>
        query.includes(ORGANIZATION),
      );
      const dataset = selections.find((query) => query.includes(DATASET));
      expect(organization).toContain('<https://example.org/about>');
      expect(dataset).not.toContain('<https://example.org/about>');
    });

    it('rejects a name the schema does not declare', () => {
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
          restrictRoots: { Organisation: PATTERN },
        }),
      ).toThrow(/Unknown restricted root type\(s\) “Organisation”/);
    });

    it('rejects a registry-sourced type', () => {
      // A registry type reads the dataset’s description, not its records, so a
      // restriction meant for the records would empty it.
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
          registryTypes: {
            endpoint: new URL('http://registry.example.org/sparql'),
            names: ['Dataset'],
          },
          restrictRoots: { Dataset: PATTERN },
        }),
      ).toThrow(/cannot restrict “Dataset”: registry-sourced types/);
    });

    it('ignores inherited members as patterns', () => {
      // A type named after an Object.prototype member is unrestricted, not
      // handed the inherited function.
      const prototypeNamed = searchSchema({
        name: 'constructor',
        class: ORGANIZATION,
        fields: [
          {
            name: 'name',
            kind: 'keyword',
            path: '<https://example.org/name>',
            output: true,
          },
        ],
      });
      expect(() =>
        searchIndexerPipeline({
          schema: prototypeNamed,
          datasets: [],
          writerFor: () => engineWriter,
        }),
      ).not.toThrow();
    });

    it('rejects a pattern that does not constrain ?root', () => {
      // Over another variable it joins nothing to the root: every root passes.
      for (const pattern of ['?work <https://example.org/about> ?t', ' ']) {
        expect(() =>
          searchIndexerPipeline({
            schema,
            datasets: [],
            writerFor: () => engineWriter,
            restrictRoots: { Organization: pattern },
          }),
        ).toThrow(/restrictRoots for “Organization” .*must constrain \?root/);
      }
    });

    it('re-indexes every dataset when a restriction changes', async () => {
      // The restriction is part of the version provenance skips are keyed by,
      // so an unchanged dataset is not skipped with its old selection.
      const versions: string[] = [];
      const provenanceStore: ProvenanceStore = {
        get: async () => null,
        set: async (_dataset, record) => {
          versions.push(withoutLogicHash(record.pipelineVersion));
        },
      };
      nock('http://versioned.example.org')
        .post('/sparql')
        .times(4)
        .reply(
          200,
          { head: { vars: ['root'] }, results: { bindings: [] } },
          { 'Content-Type': 'application/sparql-results+json' },
        );

      await searchIndexerPipeline({
        schema,
        datasets: [
          new Dataset({
            iri: new URL('http://example.org/dataset/1'),
            distributions: [
              Distribution.sparql(
                new URL('http://versioned.example.org/sparql'),
              ),
            ],
          }),
        ],
        writerFor: () => engineWriter,
        provenanceStore,
        pipelineVersion: '1',
        restrictRoots: { Organization: PATTERN },
      }).run();

      expect(versions[0]).toMatch(/^1\+restrictRoots=/);
      expect(versions[0]).toContain('Organization');
    });

    it('rejects a pattern that does not parse, naming the type', () => {
      expect(() =>
        searchIndexerPipeline({
          schema,
          datasets: [],
          writerFor: () => engineWriter,
          restrictRoots: { Organization: '?root <unclosed' },
        }),
      ).toThrow(/restrictRoots for “Organization”/);
    });
  });

  describe('storedFilters', () => {
    const marked = searchSchema({
      name: 'Organization',
      class: ORGANIZATION,
      fields: [
        {
          name: 'name',
          kind: 'keyword',
          path: '<https://example.org/name>',
          output: true,
        },
        {
          name: 'selections',
          kind: 'keyword',
          array: true,
          from: 'matchedFilters',
          filterable: true,
        },
      ],
    });
    const named = (name: string): StoredFilter => ({
      type: 'Organization',
      value: `named-${name}`,
      filter: { op: '=', args: [{ property: 'name' }, name] },
    });

    it('rejects a filter the schema cannot serve, before any run', () => {
      expect(() =>
        searchIndexerPipeline({
          schema: marked,
          datasets: [],
          writerFor: () => engineWriter,
          storedFilters: [{ ...named('ACME'), type: 'Organisation' }],
        }),
      ).toThrow(
        /Stored filter 1 names type “Organisation”, which is not a root type/,
      );
    });

    it('reports an entry that is no filter at all, with a version set', () => {
      // The filters are checked before the version is derived from them.
      expect(() =>
        searchIndexerPipeline({
          schema: marked,
          datasets: [],
          writerFor: () => engineWriter,
          pipelineVersion: '1',
          storedFilters: [null as unknown as StoredFilter],
        }),
      ).toThrow(/Stored filter 1 must be an object/);
    });

    /** The version a run with these filters records for its dataset. */
    const versionWith = async (
      storedFilters: readonly StoredFilter[],
    ): Promise<string | undefined> => {
      const versions: string[] = [];
      const provenanceStore: ProvenanceStore = {
        get: async () => null,
        set: async (_dataset, record) => {
          versions.push(withoutLogicHash(record.pipelineVersion));
        },
      };
      nock('http://refiltered.example.org')
        .post('/sparql')
        .times(2)
        .reply(
          200,
          { head: { vars: ['root'] }, results: { bindings: [] } },
          { 'Content-Type': 'application/sparql-results+json' },
        );

      await searchIndexerPipeline({
        schema: marked,
        datasets: [
          new Dataset({
            iri: new URL('http://example.org/dataset/1'),
            distributions: [
              Distribution.sparql(
                new URL('http://refiltered.example.org/sparql'),
              ),
            ],
          }),
        ],
        writerFor: () => engineWriter,
        provenanceStore,
        pipelineVersion: '1',
        storedFilters,
      }).run();

      return versions[0];
    };

    it('re-indexes every dataset when a filter changes', async () => {
      // As for a restriction: a dataset skipped after a filter changed would
      // keep the values of the old one.
      const version = await versionWith([named('ACME')]);

      expect(version).toMatch(/^1\+storedFilters=[0-9a-f]{64}$/);
      expect(await versionWith([named('Globex')])).not.toBe(version);
    });

    it('re-indexes nothing when only a filter’s metadata changes', async () => {
      // The hash of the filters as they were written before metadata existed,
      // so an index built then is not rebuilt either.
      const withoutMetadata = `1+storedFilters=${createHash('sha256')
        .update(JSON.stringify([named('ACME')]))
        .digest('hex')}`;

      expect(await versionWith([named('ACME')])).toBe(withoutMetadata);
      expect(
        await versionWith([{ metadata: { name: 'ACME' }, ...named('ACME') }]),
      ).toBe(withoutMetadata);
    });

    it('leaves the version alone for an empty list', async () => {
      const versions: string[] = [];
      const provenanceStore: ProvenanceStore = {
        get: async () => null,
        set: async (_dataset, record) => {
          versions.push(withoutLogicHash(record.pipelineVersion));
        },
      };
      nock('http://unfiltered.example.org')
        .post('/sparql')
        .times(2)
        .reply(
          200,
          { head: { vars: ['root'] }, results: { bindings: [] } },
          { 'Content-Type': 'application/sparql-results+json' },
        );

      await searchIndexerPipeline({
        schema: marked,
        datasets: [
          new Dataset({
            iri: new URL('http://example.org/dataset/1'),
            distributions: [
              Distribution.sparql(
                new URL('http://unfiltered.example.org/sparql'),
              ),
            ],
          }),
        ],
        writerFor: () => engineWriter,
        provenanceStore,
        pipelineVersion: '1',
        storedFilters: [],
      }).run();

      expect(versions[0]).toBe('1');
    });
  });
});
