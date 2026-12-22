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
import type { Importer } from '@lde/sparql-importer';
import type { SparqlServer } from '@lde/sparql-server';
import { describe, it, expect, vi } from 'vitest';

/** An importer’s candidates that accept every dump, in the given order. */
const everyDump = (distributions: Distribution[]) => distributions;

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
    const mockImporter = { candidates: everyDump, import: vi.fn() };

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
      candidates: everyDump,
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
      candidates: everyDump,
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
    const mockImporter = { candidates: everyDump, import: vi.fn() };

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
      candidates: everyDump,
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
      candidates: everyDump,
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
      candidates: everyDump,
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
      candidates: everyDump,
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
    it('imports instead of using an available SPARQL endpoint when only dump is listed', async () => {
      const dataset = makeDataset();
      const distribution = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, distribution, [
        dataDumpProbeResult,
      ]);

      const mockImporter = {
        candidates: everyDump,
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
        sources: ['dump'],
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
        candidates: everyDump,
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
        sources: ['dump'],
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
      const mockImporter = { candidates: everyDump, import: vi.fn() };

      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
      });
      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(ResolvedDistribution);
      expect((result as ResolvedDistribution).distribution).toBe(distribution);
      expect(mockImporter.import).not.toHaveBeenCalled();
    });

    it('chooses the dump over an available SPARQL endpoint when dump comes first', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        dataDumpProbeResult,
      ]);
      const resolver = new ImportResolver(inner, {
        importer: { candidates: everyDump, import: vi.fn() },
        server: makeServer(),
        sources: ['dump', 'endpoint'],
      });

      const probed = await resolver.probe(dataset);

      expect(probed.source?.distribution).toBe(dataset.distributions[0]);
    });

    it('chooses the SPARQL endpoint when dump comes first but no dump passed probing', async () => {
      const dataset = makeDataset();
      const endpoint = Distribution.sparql(new URL(SPARQL_URL));
      const inner = innerWithSparqlEndpoint(dataset, endpoint, [
        sparqlProbeResult(),
      ]);
      const mockImporter = { candidates: everyDump, import: vi.fn() };
      const resolver = new ImportResolver(inner, {
        importer: mockImporter,
        server: makeServer(),
        sources: ['dump', 'endpoint'],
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
        importer: {
          candidates: everyDump,
          import: vi.fn().mockResolvedValue(failedImport),
        },
        server,
        sources: ['dump', 'endpoint'],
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
        importer: { candidates: everyDump, import: vi.fn() },
        server: makeServer(),
        sources: ['dump'],
      });

      const result = await resolve(resolver, dataset);

      expect(result).toBeInstanceOf(NoDistributionAvailable);
    });

    it('does not import a dump when dump is not listed', async () => {
      const dataset = makeDataset();
      const inner = innerNoSparqlEndpoint(dataset, [dataDumpProbeResult]);
      const mockImporter = { candidates: everyDump, import: vi.fn() };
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

    it('imports the dump, ignoring the endpoint, when dump is listed after endpoint', async () => {
      const { dataset, inner } = endpointWithDump();
      const importedDistribution = Distribution.sparql(
        new URL('http://localhost:7878/sparql'),
      );
      const mockImporter = {
        candidates: everyDump,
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

    it('returns NoDistributionAvailable without importing when dump is not listed', async () => {
      const { dataset, inner } = endpointWithDump();
      const mockImporter = { candidates: everyDump, import: vi.fn() };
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
      const mockImporter = { candidates: everyDump, import: vi.fn() };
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
      const mockImporter = { candidates: everyDump, import: vi.fn() };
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
        candidates: everyDump,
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
      const mockImporter = { candidates: everyDump, import: vi.fn() };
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
        candidates: everyDump,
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
        candidates: everyDump,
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
        candidates: everyDump,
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
        candidates: everyDump,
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
        { importer: { candidates: everyDump, import: vi.fn() }, server },
      );

      await resolver.cleanup();

      expect(server.stop).toHaveBeenCalled();
    });
  });
});

describe('ImportResolver profiles', () => {
  const profile = new URL('https://example.org/profile/');
  const otherProfile = new URL('https://example.org/other-profile/');
  const sparqlProtocol = new URL('https://www.w3.org/TR/sparql11-protocol/');

  const dump = (name: string, conformsTo: URL[] = []) =>
    new Distribution(
      new URL(`http://example.org/${name}.nt`),
      'application/n-triples',
      conformsTo,
    );
  const graphEndpoint = (graph: string, conformsTo: URL[]) =>
    new Distribution(
      new URL(
        `${SPARQL_URL}?default-graph-uri=http://example.org/graph/${graph}`,
      ),
      undefined,
      [sparqlProtocol, ...conformsTo],
    );
  const dumpProbe = (distribution: Distribution) =>
    new DataDumpProbeResult(
      distribution.accessUrl.toString(),
      new Response('', {
        status: 200,
        headers: {
          'Content-Length': '1000',
          'Content-Type': 'application/n-triples',
        },
      }),
      0,
    );
  const endpointProbe = (distribution: Distribution) =>
    new SparqlProbeResult(
      distribution.accessUrl.toString(),
      new Response('{"results":{"bindings":[]}}', {
        status: 200,
        headers: { 'Content-Type': 'application/sparql-results+json' },
      }),
      0,
      'application/sparql-results+json',
    );
  const datasetOf = (...distributions: Distribution[]) =>
    new Dataset({ iri: new URL('http://example.org/dataset'), distributions });
  const inner = (
    dataset: Dataset,
    probeResults: ProbeResultType[],
    source: Distribution | null = null,
  ): DistributionResolver => ({
    probe: vi.fn().mockResolvedValue(
      new ProbedDistributions(
        dataset,
        probeResults,
        source === null
          ? null
          : {
              distribution: source,
              probeResult: probeResults.find(
                (result) => result.url === source.accessUrl.toString(),
              )!,
            },
      ),
    ),
    resolve: vi.fn(),
  });

  it('imports only the dumps that declare the profile', async () => {
    const declared = dump('declared', [profile]);
    const other = dump('other', [otherProfile]);
    const undeclared = dump('undeclared');
    const dataset = datasetOf(other, undeclared, declared);
    const importer = {
      candidates: everyDump,
      import: vi.fn().mockResolvedValue({ type: 'not-supported' }),
    };
    const resolver = new ImportResolver(
      inner(dataset, [
        dumpProbe(other),
        dumpProbe(undeclared),
        dumpProbe(declared),
      ]),
      {
        importer,
        server: makeServer(),
        sources: ['dump'],
        profiles: [profile],
      },
    );

    await resolve(resolver, dataset);

    expect(importer.import).toHaveBeenCalledWith([declared]);
  });

  it('does not fall back to another data model when the declared dump fails', async () => {
    const declared = dump('declared', [profile]);
    const other = dump('other', [otherProfile]);
    const otherEndpoint = graphEndpoint('other', [otherProfile]);
    const dataset = datasetOf(other, declared, otherEndpoint);
    const failedImport = {
      type: 'failed',
      distribution: declared,
      error: 'Parse error',
    };
    const importer = {
      candidates: everyDump,
      import: vi.fn().mockResolvedValue(failedImport),
    };
    const resolver = new ImportResolver(
      inner(
        dataset,
        [dumpProbe(other), dumpProbe(declared), endpointProbe(otherEndpoint)],
        otherEndpoint,
      ),
      {
        importer,
        server: makeServer(),
        sources: ['dump', 'endpoint'],
        profiles: [profile],
      },
    );

    const probed = await resolver.probe(dataset);
    const resolved = await resolver.resolve(probed);
    const fallback = await resolver.resolveFallback(probed);

    expect(importer.import).toHaveBeenCalledWith([declared]);
    expect(resolved).toBeInstanceOf(NoDistributionAvailable);
    expect(probed.fallback).toBeNull();
    expect(fallback).toBeInstanceOf(NoDistributionAvailable);
  });

  it('reads a declared named graph rather than an undeclared dump listed first', async () => {
    const undeclared = dump('undeclared');
    const declaredEndpoint = graphEndpoint('profile', [profile]);
    const otherEndpoint = graphEndpoint('other', [otherProfile]);
    const dataset = datasetOf(undeclared, otherEndpoint, declaredEndpoint);
    const importer = { candidates: everyDump, import: vi.fn() };
    const resolver = new ImportResolver(
      // The inner resolver, not given the profiles, chose the other graph.
      inner(
        dataset,
        [
          dumpProbe(undeclared),
          endpointProbe(otherEndpoint),
          endpointProbe(declaredEndpoint),
        ],
        otherEndpoint,
      ),
      {
        importer,
        server: makeServer(),
        sources: ['dump', 'endpoint'],
        profiles: [profile],
      },
    );

    const result = await resolve(resolver, dataset);

    expect((result as ResolvedDistribution).distribution).toBe(
      declaredEndpoint,
    );
    expect(declaredEndpoint.namedGraph).toBe(
      'http://example.org/graph/profile',
    );
    expect(importer.import).not.toHaveBeenCalled();
  });

  it('keeps the eligible endpoint the inner resolver chose', async () => {
    const first = graphEndpoint('first', [profile]);
    const second = graphEndpoint('second', [profile]);
    const dataset = datasetOf(first, second);
    const resolver = new ImportResolver(
      inner(dataset, [endpointProbe(first), endpointProbe(second)], second),
      {
        importer: { candidates: everyDump, import: vi.fn() },
        server: makeServer(),
        profiles: [profile],
      },
    );

    const probed = await resolver.probe(dataset);

    expect(probed.source?.distribution).toBe(second);
  });

  it('skips an eligible endpoint that failed probing', async () => {
    const down = graphEndpoint('down', [profile]);
    const up = graphEndpoint('up', [profile]);
    const dataset = datasetOf(down, up);
    const failed = new SparqlProbeResult(
      down.accessUrl.toString(),
      new Response('', { status: 503 }),
      0,
      'application/sparql-results+json',
    );
    const resolver = new ImportResolver(
      inner(dataset, [failed, endpointProbe(up)]),
      {
        importer: { candidates: everyDump, import: vi.fn() },
        server: makeServer(),
        profiles: [profile],
      },
    );

    const probed = await resolver.probe(dataset);

    expect(probed.source?.distribution).toBe(up);
  });

  it('keeps using every distribution when none declares the profile', async () => {
    const other = dump('other', [otherProfile]);
    const undeclared = dump('undeclared');
    const dataset = datasetOf(other, undeclared);
    const importer = {
      candidates: everyDump,
      import: vi.fn().mockResolvedValue({ type: 'not-supported' }),
    };
    const resolver = new ImportResolver(
      inner(dataset, [dumpProbe(other), dumpProbe(undeclared)]),
      {
        importer,
        server: makeServer(),
        sources: ['dump'],
        profiles: [profile],
      },
    );

    await resolve(resolver, dataset);

    expect(importer.import).toHaveBeenCalledWith([other, undeclared]);
  });
});

describe('ImportResolver import candidate', () => {
  const dumpProbe =
    (headers: Record<string, string> = {}) =>
    (distribution: Distribution) =>
      new DataDumpProbeResult(
        distribution.accessUrl.toString(),
        new Response('', {
          status: 200,
          headers: { 'Content-Length': '1000', ...headers },
        }),
        0,
      );
  const probe = async (
    candidates: Importer['candidates'],
    dumps: Distribution[],
    probeOf = dumpProbe(),
  ) => {
    const dataset = new Dataset({
      iri: new URL('http://example.org/dataset'),
      distributions: dumps,
    });
    const resolver = new ImportResolver(
      innerNoSparqlEndpoint(dataset, dumps.map(probeOf)),
      {
        importer: { candidates, import: vi.fn() },
        server: makeServer(),
        sources: ['dump'],
      },
    );
    return resolver.probe(dataset);
  };
  const dump = (
    name: string,
    { modified, compressed }: { modified?: string; compressed?: boolean } = {},
  ) => {
    const distribution = new Distribution(
      new URL(`http://example.org/${name}`),
      'application/n-triples',
    );
    if (modified) distribution.lastModified = new Date(modified);
    if (compressed) distribution.compressFormat = 'application/gzip';
    return distribution;
  };
  const urlsOf = (probed: ProbedDistributions) =>
    probed.dumps.map(({ distribution }) => distribution.accessUrl.toString());

  it('chooses the dump the importer would try first, not the first compressed one', async () => {
    const compressed = dump('dump.rdf.gz', { compressed: true });
    const preferred = dump('dump.nt');
    const candidates = vi.fn((distributions: Distribution[]) =>
      distributions.filter((distribution) => distribution === preferred),
    );

    const probed = await probe(candidates, [compressed, preferred]);

    expect(candidates).toHaveBeenCalledWith([compressed, preferred]);
    expect(probed.source?.distribution).toBe(preferred);
    expect(probed.dumps.map(({ distribution }) => distribution)).toEqual([
      preferred,
    ]);
  });

  it('leaves out a dump the importer made up', async () => {
    const given = dump('dump.nt');
    const probed = await probe(
      (distributions) => [dump('elsewhere.nt'), ...distributions],
      [given],
    );

    expect(probed.dumps.map(({ distribution }) => distribution)).toEqual([
      given,
    ]);
  });

  it('chooses no dump when the importer would try none', async () => {
    const probed = await probe(() => [], [dump('dump.nt')]);

    expect(probed.source).toBeNull();
    expect(probed.dumps).toEqual([]);
  });

  it('ranks dumps alike by compression, then by URL, whatever the register’s order', async () => {
    const dumps = [
      dump('b.nt'),
      dump('c.nt.gz', { compressed: true }),
      dump('a.nt'),
    ];
    const expected = [
      'http://example.org/c.nt.gz',
      'http://example.org/a.nt',
      'http://example.org/b.nt',
    ];

    expect(urlsOf(await probe(everyDump, dumps))).toEqual(expected);
    expect(urlsOf(await probe(everyDump, [...dumps].reverse()))).toEqual(
      expected,
    );
  });

  it('keeps the importer’s ranking over compression and URL', async () => {
    const turtle = new Distribution(
      new URL('http://example.org/a.ttl.gz'),
      'text/turtle',
    );
    turtle.compressFormat = 'application/gzip';
    const nTriples = dump('b.nt');
    const nTriplesFirst = (distributions: Distribution[]) =>
      [...distributions].sort(
        (a, b) =>
          Number(b.mimeType === 'application/n-triples') -
          Number(a.mimeType === 'application/n-triples'),
      );

    const probed = await probe(nTriplesFirst, [turtle, nTriples]);

    expect(urlsOf(probed)).toEqual([
      'http://example.org/b.nt',
      'http://example.org/a.ttl.gz',
    ]);
  });

  it('ignores modification dates, which a partial dump may have newest', async () => {
    const probed = await probe(everyDump, [
      dump('b-full.nt', { modified: '2025-12-04' }),
      dump('c-sample.nt', { modified: '2026-10-02' }),
    ]);

    expect(urlsOf(probed)).toEqual([
      'http://example.org/b-full.nt',
      'http://example.org/c-sample.nt',
    ]);
  });
});
