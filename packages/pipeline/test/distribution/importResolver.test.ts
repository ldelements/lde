import {
  ImportResolver,
  ResolvedDistribution,
  NoDistributionAvailable,
  ProbedDistributions,
  DataDumpProbeResult,
  SparqlProbeResult,
  type DistributionResolver,
  type ProbeResultType,
  type ResolveCallbacks,
} from '../../src/distribution/index.js';
import { Dataset, Distribution } from '@lde/dataset';
import type { SparqlServer } from '@lde/sparql-server';
import { describe, it, expect, vi } from 'vitest';

const SPARQL_URL = 'http://example.org/sparql';

const dataDumpProbeResult = new DataDumpProbeResult(
  'http://example.org/data.nt',
  new Response('', {
    status: 200,
    headers: {
      'Content-Length': '1000',
      'Content-Type': 'application/n-triples',
    },
  }),
  0,
);

function sparqlProbeResult(): SparqlProbeResult {
  return new SparqlProbeResult(
    SPARQL_URL,
    new Response('{"results":{"bindings":[]}}', {
      status: 200,
      headers: { 'Content-Type': 'application/sparql-results+json' },
    }),
    0,
    'application/sparql-results+json',
  );
}

function makeDataset(): Dataset {
  return new Dataset({
    iri: new URL('http://example.org/dataset'),
    distributions: [
      new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      ),
    ],
  });
}

/** An inner resolver whose probe found a working SPARQL endpoint. */
function innerWithSparqlEndpoint(
  dataset: Dataset,
  sparqlDistribution: Distribution,
  probeResults: ProbeResultType[],
): DistributionResolver {
  return {
    probe: vi.fn().mockResolvedValue(
      new ProbedDistributions(dataset, probeResults, {
        distribution: sparqlDistribution,
        probeResult: probeResults[0],
      }),
    ),
    resolve: vi.fn(),
  };
}

/** An inner resolver whose probe found no SPARQL endpoint. */
function innerNoSparqlEndpoint(
  dataset: Dataset,
  probeResults: ProbeResultType[],
): DistributionResolver {
  return {
    probe: vi
      .fn()
      .mockResolvedValue(new ProbedDistributions(dataset, probeResults, null)),
    resolve: vi.fn(),
  };
}

function makeServer(): SparqlServer & {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
} {
  return {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    queryEndpoint: new URL('http://localhost:7001/sparql'),
  };
}

/** Run both phases, threading callbacks to each, as the pipeline does. */
async function resolve(
  resolver: ImportResolver,
  dataset: Dataset,
  callbacks?: ResolveCallbacks,
) {
  return resolver.resolve(await resolver.probe(dataset, callbacks), callbacks);
}

describe('ImportResolver', () => {
  it('returns the SPARQL endpoint without importing when one is found', async () => {
    const dataset = makeDataset();
    const distribution = Distribution.sparql(new URL(SPARQL_URL));
    const inner = innerWithSparqlEndpoint(dataset, distribution, [
      sparqlProbeResult(),
    ]);
    const mockImporter = { import: vi.fn() };

    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });
    const result = await resolve(resolver, dataset);

    expect(result).toBeInstanceOf(ResolvedDistribution);
    expect((result as ResolvedDistribution).distribution).toBe(distribution);
    expect(mockImporter.import).not.toHaveBeenCalled();
  });

  it('falls back to import when no SPARQL endpoint is found', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

    const mockImporter = {
      import: vi.fn().mockResolvedValue({
        type: 'successful',
        distribution: Distribution.sparql(
          new URL('http://localhost:7878/sparql'),
        ),
        identifier: 'test-graph',
        tripleCount: 42000,
        warnings: [],
        engine: { name: 'QLever', version: '9352d0' },
      }),
    };

    const server = makeServer();
    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server,
    });
    const result = await resolve(resolver, dataset);

    expect(result).toBeInstanceOf(ResolvedDistribution);
    expect(mockImporter.import).toHaveBeenCalledWith([
      dataset.distributions[0],
    ]);
    expect(server.start).toHaveBeenCalled();
    const resolved = result as ResolvedDistribution;
    expect(resolved.distribution.accessUrl.toString()).toBe(
      'http://localhost:7001/sparql',
    );
    expect(resolved.probeResults).toHaveLength(1);
    expect(resolved.probeResults[0]).toBeInstanceOf(DataDumpProbeResult);
    expect(resolved.imported?.tripleCount).toBe(42000);
    expect(resolved.imported?.engine).toEqual({
      name: 'QLever',
      version: '9352d0',
    });
  });

  it('sets imported on ResolvedDistribution when import succeeds', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

    const importedDistribution = Distribution.sparql(
      new URL('http://localhost:7878/sparql'),
    );
    const mockImporter = {
      import: vi.fn().mockResolvedValue({
        type: 'successful',
        distribution: importedDistribution,
        identifier: 'test-graph',
        warnings: [],
      }),
    };

    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });
    const result = await resolve(resolver, dataset);

    const resolved = result as ResolvedDistribution;
    expect(resolved.imported?.from).toBe(importedDistribution);
  });

  it('imported is undefined when a SPARQL endpoint is used directly', async () => {
    const dataset = makeDataset();
    const distribution = Distribution.sparql(new URL(SPARQL_URL));
    const inner = innerWithSparqlEndpoint(dataset, distribution, [
      sparqlProbeResult(),
    ]);
    const mockImporter = { import: vi.fn() };

    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });
    const result = await resolve(resolver, dataset);

    expect(result).toBeInstanceOf(ResolvedDistribution);
    expect((result as ResolvedDistribution).imported).toBeUndefined();
  });

  it('returns NoDistributionAvailable with importFailed when import fails', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

    const mockImporter = {
      import: vi.fn().mockResolvedValue({
        type: 'failed',
        distribution: new Distribution(
          new URL('http://example.org/data.nt'),
          'application/n-triples',
        ),
        error: 'Parse error',
      }),
    };

    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });
    const result = await resolve(resolver, dataset);

    expect(result).toBeInstanceOf(NoDistributionAvailable);
    const noDistribution = result as NoDistributionAvailable;
    expect(noDistribution.importFailed?.type).toBe('failed');
    expect(noDistribution.importFailed!.error).toBe('Parse error');
    expect(noDistribution.probeResults).toHaveLength(1);
  });

  it('returns NoDistributionAvailable when importer returns NotSupported', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

    const mockImporter = {
      import: vi.fn().mockResolvedValue({ type: 'not-supported' }),
    };

    const onImportFailed = vi.fn();
    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });
    const result = await resolve(resolver, dataset, { onImportFailed });

    expect(result).toBeInstanceOf(NoDistributionAvailable);
    const noDistribution = result as NoDistributionAvailable;
    expect(noDistribution.message).toBe('No supported import format available');
    expect(onImportFailed).toHaveBeenCalledWith(
      dataset.distributions[0],
      expect.objectContaining({ message: 'No supported import format' }),
    );
  });

  it('throws when the importer returns a result of unknown type', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

    // What an importer built against an incompatible @lde/sparql-importer
    // returns: a result without a known `type`.
    const mockImporter = {
      import: vi
        .fn()
        .mockResolvedValue({ distribution: dataset.distributions[0] }),
    };

    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server: makeServer(),
    });

    await expect(resolve(resolver, dataset)).rejects.toThrow(
      /unknown type undefined.*npm ls @lde\/sparql-importer/,
    );
  });

  it('returns NoDistributionAvailable when the server fails to start after import', async () => {
    const dataset = makeDataset();
    const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);
    const importedDistribution = dataset.distributions[0];

    const mockImporter = {
      import: vi.fn().mockResolvedValue({
        type: 'successful',
        distribution: importedDistribution,
        warnings: [],
      }),
    };
    const server = makeServer();
    const startError = new Error('Port in use');
    server.start.mockRejectedValue(startError);

    const onImportFailed = vi.fn();
    const resolver = new ImportResolver(inner, {
      importer: mockImporter,
      server,
    });
    const result = await resolve(resolver, dataset, { onImportFailed });

    expect(result).toBeInstanceOf(NoDistributionAvailable);
    expect((result as NoDistributionAvailable).message).toBe(
      'SPARQL server failed to start after import',
    );
    expect(onImportFailed).toHaveBeenCalledWith(
      importedDistribution,
      startError,
    );
  });

  describe('sources', () => {
    it('imports instead of using an available SPARQL endpoint when only imported is listed', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, distribution, [
        dataDumpProbeResult,
      ]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: Distribution.sparql(
            new URL('http://localhost:7878/sparql'),
          ),
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const server = makeServer();
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server,
        sources: ['imported'],
      });
      const result = await resolve(resolver, dataset);

      expect(inner.probe).toHaveBeenCalled();
      expect(mockImporter.import).toHaveBeenCalledWith([
        dataset.distributions[0],
      ]);
      expect(result).toBeInstanceOf(ResolvedDistribution);
      expect(server.start).toHaveBeenCalled();
      const res = result as ResolvedDistribution;
      expect(res.distribution.accessUrl.toString()).toBe(
        'http://localhost:7001/sparql',
      );
      expect(res.probeResults).toHaveLength(1);
    });

    it('returns NoDistributionAvailable with probe results from inner when import fails', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, distribution, [
        dataDumpProbeResult,
      ]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'failed',
          distribution: new Distribution(
            new URL('http://example.org/data.nt'),
            'application/n-triples',
          ),
          error: 'Parse error',
        }),
      };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
        sources: ['imported'],
      });
      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
      const noDistribution = result as NoDistributionAvailable;
      expect(noDistribution.probeResults).toHaveLength(1);
      expect(noDistribution.importFailed?.type).toBe('failed');
    });

    it('prefers the SPARQL endpoint by default', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, distribution, [
        sparqlProbeResult(),
      ]);
      const mockImporter = { import: vi.fn() };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
      });
      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(ResolvedDistribution);
      expect((result as ResolvedDistribution).distribution).toBe(distribution);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });

    it('chooses the dump over an available SPARQL endpoint when imported comes first', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        dataDumpProbeResult,
      ]);
      const resolver = new ImportResolver(inner, {
        importer: { import: vi.fn() },
        server: makeServer(),
        sources: ['imported', 'endpoint'],
      });

      const probed = await resolver.probe(dataset);

      expect(probed.source?.distribution).toBe(dataset.distributions[0]);
    });

    it('chooses the SPARQL endpoint when imported comes first but no dump passed probing', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        sparqlProbeResult(),
      ]);
      const mockImporter = { import: vi.fn() };
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
        sources: ['imported', 'endpoint'],
      });

      const result = await resolve(resolver, dataset);

      expect((result as ResolvedDistribution).distribution).toBe(endpoint);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });

    it('uses the SPARQL endpoint listed after a dump that fails to import', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        dataDumpProbeResult,
      ]);
      const failedImport = {
        type: 'failed',
        distribution: dataset.distributions[0],
        error: 'Parse error',
      };
      const server = makeServer();
      const resolver = new ImportResolver(inner, {
        importer: { import: vi.fn().mockResolvedValue(failedImport) },
        server,
        sources: ['imported', 'endpoint'],
      });

      const probed = await resolver.probe(dataset);
      const resolved = await resolver.resolve(probed);
      const fallback = await resolver.resolveFallback(probed);

      expect((resolved as NoDistributionAvailable).importFailed).toEqual(
        failedImport,
      );
      expect(fallback).toBeInstanceOf(ResolvedDistribution);
      expect((fallback as ResolvedDistribution).distribution).toBe(endpoint);
      expect((fallback as ResolvedDistribution).imported).toBeUndefined();
      expect(server.start).not.toHaveBeenCalled();
    });

    it('does not use a SPARQL endpoint that is not listed', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        sparqlProbeResult(),
      ]);
      const resolver = new ImportResolver(inner, {
        importer: { import: vi.fn() },
        server: makeServer(),
        sources: ['imported'],
      });

      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
    });

    it('does not import a dump when imported is not listed', async () => {
      const dataset = makeDataset();
      const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);
      const mockImporter = { import: vi.fn() };
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
        sources: ['endpoint'],
      });

      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });
  });

  describe('reactive dump fallback', () => {
    /** A probed dataset whose chosen source is a SPARQL endpoint, but which
     * also has an importable dump that passed probing. */
    function endpointWithDump(): {
      dataset: Dataset;
      inner: DistributionResolver;
    } {
      const sparqlDistribution = Distribution.sparql(new URL(SPARQL_URL));
      const downloadDistribution = new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      );
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [sparqlDistribution, downloadDistribution],
      });
      const inner = innerWithSparqlEndpoint(dataset, sparqlDistribution, [
        sparqlProbeResult(),
        dataDumpProbeResult,
      ]);
      return { dataset, inner };
    }

    function dummyInner(): DistributionResolver {
      return { probe: vi.fn(), resolve: vi.fn() };
    }

    it('imports the dump, ignoring the endpoint, when imported is listed after endpoint', async () => {
      const { dataset, inner } = endpointWithDump();
      const importedDistribution = Distribution.sparql(
        new URL('http://localhost:7878/sparql'),
      );
      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: importedDistribution,
          identifier: 'test-graph',
          tripleCount: 99,
          warnings: [],
        }),
      };
      const server = makeServer();
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server,
      });

      const result = await resolver.resolveFallback(
        await resolver.probe(dataset),
      );

      expect(mockImporter.import).toHaveBeenCalledWith([
        dataset.distributions[1],
      ]);
      expect(server.start).toHaveBeenCalled();
      expect(result).toBeInstanceOf(ResolvedDistribution);
      const resolved = result as ResolvedDistribution;
      expect(resolved.distribution.accessUrl.toString()).toBe(
        'http://localhost:7001/sparql',
      );
      expect(resolved.imported?.from).toBe(importedDistribution);
      expect(resolved.imported?.tripleCount).toBe(99);
    });

    it('returns NoDistributionAvailable without importing when imported is not listed', async () => {
      const { dataset, inner } = endpointWithDump();
      const mockImporter = { import: vi.fn() };
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
        sources: ['endpoint'],
      });

      const result = await resolver.resolveFallback(
        await resolver.probe(dataset),
      );

      expect(result).toBeInstanceOf(NoDistributionAvailable);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });

    it('does not import when the probed dump is not among the importable candidates', async () => {
      const dataset = makeDataset();
      const mockImporter = { import: vi.fn() };
      const resolver = new ImportResolver(dummyInner(), {
        importer: mockImporter,
        server: makeServer(),
      });
      // A source no successful probe backs, as a hand-built probe result can
      // name.
      const probed = new ProbedDistributions(dataset, [], {
        distribution: dataset.distributions[0],
        probeResult: dataDumpProbeResult,
      });

      const result = await resolver.resolve(probed);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });

    it('returns NoDistributionAvailable when no dump passed probing', async () => {
      const sparqlDistribution = Distribution.sparql(new URL(SPARQL_URL));
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [sparqlDistribution],
      });
      const sparqlProbe = sparqlProbeResult();
      const probed = new ProbedDistributions(dataset, [sparqlProbe], {
        distribution: sparqlDistribution,
        probeResult: sparqlProbe,
      });
      const mockImporter = { import: vi.fn() };
      const resolver = new ImportResolver(dummyInner(), {
        importer: mockImporter,
        server: makeServer(),
      });

      const result = await resolver.resolveFallback(probed);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });
  });

  describe('server integration', () => {
    it('starts server after import and uses its endpoint', async () => {
      const dataset = makeDataset();
      const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: Distribution.sparql(
            new URL('http://localhost:7878/sparql'),
          ),
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const server = makeServer();

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server,
      });
      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(ResolvedDistribution);
      expect(server.start).toHaveBeenCalled();
      const resolved = result as ResolvedDistribution;
      expect(resolved.distribution.accessUrl.toString()).toBe(
        'http://localhost:7001/sparql',
      );
    });

    it('does not start server when a SPARQL endpoint is used', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, distribution, [
        sparqlProbeResult(),
      ]);
      const mockImporter = { import: vi.fn() };
      const server = makeServer();

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server,
      });
      await resolve(resolver, dataset);

      expect(server.start).not.toHaveBeenCalled();
    });

    it('propagates Last-Modified from probe to candidate distribution', async () => {
      const dataset = makeDataset();
      const lastModified = new Date('2026-01-15T10:00:00Z');
      const probeResult = new DataDumpProbeResult(
        'http://example.org/data.nt',
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Content-Type': 'application/n-triples',
            'Last-Modified': lastModified.toUTCString(),
          },
        }),
        0,
      );
      const inner = innerNoSparqlEndpoint(dataset, [probeResult]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: Distribution.sparql(
            new URL('http://localhost:7878/sparql'),
          ),
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
      });
      await resolve(resolver, dataset);

      expect(dataset.distributions[0].lastModified).toEqual(lastModified);
      expect(mockImporter.import).toHaveBeenCalledWith([
        dataset.distributions[0],
      ]);
    });

    it('prefers a newer probe Last-Modified over a stale register date', async () => {
      const staleRegisterDate = new Date('2026-01-01T00:00:00Z');
      const realHttpLastModified = new Date('2026-02-15T10:00:00Z');
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [
          (() => {
            const distribution = new Distribution(
              new URL('http://example.org/data.nt'),
              'application/n-triples',
            );
            distribution.lastModified = staleRegisterDate;
            return distribution;
          })(),
        ],
      });
      const probeResult = new DataDumpProbeResult(
        'http://example.org/data.nt',
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Content-Type': 'application/n-triples',
            'Last-Modified': realHttpLastModified.toUTCString(),
          },
        }),
        0,
      );
      const inner = innerNoSparqlEndpoint(dataset, [probeResult]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: Distribution.sparql(
            new URL('http://localhost:7878/sparql'),
          ),
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
      });
      await resolve(resolver, dataset);

      expect(dataset.distributions[0].lastModified).toEqual(
        realHttpLastModified,
      );
    });

    it('keeps a newer register date over an older probe Last-Modified', async () => {
      const newerRegisterDate = new Date('2026-03-01T00:00:00Z');
      const olderHttpLastModified = new Date('2026-02-15T10:00:00Z');
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [
          (() => {
            const distribution = new Distribution(
              new URL('http://example.org/data.nt'),
              'application/n-triples',
            );
            distribution.lastModified = newerRegisterDate;
            return distribution;
          })(),
        ],
      });
      const probeResult = new DataDumpProbeResult(
        'http://example.org/data.nt',
        new Response('', {
          status: 200,
          headers: {
            'Content-Length': '1000',
            'Content-Type': 'application/n-triples',
            'Last-Modified': olderHttpLastModified.toUTCString(),
          },
        }),
        0,
      );
      const inner = innerNoSparqlEndpoint(dataset, [probeResult]);

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: Distribution.sparql(
            new URL('http://localhost:7878/sparql'),
          ),
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
      });
      await resolve(resolver, dataset);

      expect(dataset.distributions[0].lastModified).toEqual(newerRegisterDate);
    });

    it('preserves subjectFilter from imported distribution', async () => {
      const dataset = makeDataset();
      const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);

      const importedDistribution = new Distribution(
        new URL('http://example.org/data.nt'),
        'application/n-triples',
      );
      importedDistribution.subjectFilter = '?s a <http://example.org/Type> .';

      const mockImporter = {
        import: vi.fn().mockResolvedValue({
          type: 'successful',
          distribution: importedDistribution,
          identifier: 'test-graph',
          warnings: [],
        }),
      };

      const server = makeServer();
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server,
      });
      const result = await resolve(resolver, dataset);

      const resolved = result as ResolvedDistribution;
      expect(resolved.distribution.subjectFilter).toBe(
        '?s a <http://example.org/Type> .',
      );
    });

    it('cleanup stops server', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const server = makeServer();
      const resolver = new ImportResolver(
        innerWithSparqlEndpoint(dataset, distribution, [sparqlProbeResult()]),
        { importer: { import: vi.fn() }, server },
      );

      await resolver.cleanup();

      expect(server.stop).toHaveBeenCalled();
    });
  });
});
