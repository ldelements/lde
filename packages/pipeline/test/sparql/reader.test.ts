import {
  deduplicateQuads,
  SparqlConstructReader,
  LineBufferTransform,
  readQueryFile,
  adaptiveTimeoutPolicy,
} from '../../src/sparql/index.js';
import {
  datasetBindingsFor,
  predefinedDatasetBindings,
} from '../../src/sparql/datasetBindings.js';
import type { ReadOptions } from '../../src/sparql/reader.js';
import { Dataset, Distribution } from '@lde/dataset';
import {
  startSparqlEndpoint,
  teardownSparqlEndpoint,
} from '@lde/local-sparql-endpoint';
import { DataFactory } from 'n3';
import type { HostLimiter } from '@lde/host-limiter';
import { SparqlEndpointFetcher } from 'fetch-sparql-endpoint';
import { Readable } from 'node:stream';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const { namedNode } = DataFactory;

describe('SparqlConstructReader', () => {
  const port = 3003;

  beforeAll(async () => {
    await startSparqlEndpoint(port, 'test/fixtures/analysisTarget.trig');
  }, 60_000);

  afterAll(async () => {
    await teardownSparqlEndpoint();
  });

  describe('constructor', () => {
    it('throws on a non-CONSTRUCT query', () => {
      expect(
        () =>
          new SparqlConstructReader({
            query: 'SELECT ?s WHERE { ?s ?p ?o }',
          }),
      ).toThrow('Query must be a CONSTRUCT query');
    });

    it('does not throw when query contains #subjectFilter# (deferred parsing)', () => {
      expect(
        () =>
          new SparqlConstructReader({
            query: `CONSTRUCT { ?s ?p ?o } WHERE { #subjectFilter# ?s ?p ?o }`,
          }),
      ).not.toThrow();
    });
  });

  describe('read', () => {
    it('executes query and returns stream', async () => {
      const datasetIri = 'http://foo.org/id/dataset/foo';

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT {
          <${datasetIri}> ?p ?o .
        }
        WHERE {
          <${datasetIri}> ?p ?o .
        }`,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
        'http://foo.org/id/graph/foo',
      );

      const dataset = new Dataset({
        iri: new URL(datasetIri),
        distributions: [distribution],
      });

      const result = await reader.read(dataset, distribution);

      const quads = [];
      for await (const quad of result) {
        quads.push(quad);
      }
      expect(quads.length).toBe(2);
    });

    it('adds FROM clause via withDefaultGraph when distribution has a named graph', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT {
          ?dataset ?p ?o .
        }
        WHERE {
          ?dataset ?p ?o .
        }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
        'http://foo.org/id/graph/foo',
      );

      const datasetIri = 'http://foo.org/id/dataset/foo';
      const dataset = new Dataset({
        iri: new URL(datasetIri),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        `http://localhost:${port}/sparql`,
        expect.stringContaining('FROM <http://foo.org/id/graph/foo>'),
      );
    });

    it('scopes the graph named in the access URL with FROM, not the URL', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 1`,
        fetcher,
      });

      const distribution = new Distribution(
        new URL(
          `http://localhost:${port}/sparql?default-graph-uri=http://foo.org/id/graph/foo`,
        ),
        undefined,
        [new URL('https://www.w3.org/TR/sparql11-protocol/')],
      );
      const dataset = new Dataset({
        iri: new URL('http://foo.org/id/dataset/foo'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        `http://localhost:${port}/sparql`,
        expect.stringContaining('FROM <http://foo.org/id/graph/foo>'),
      );
    });

    it('binds ?dataset to the dataset IRI via a VALUES clause', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?dataset ?p ?o } WHERE { ?dataset ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const datasetIri = 'http://foo.org/id/dataset/foo';
      const dataset = new Dataset({
        iri: new URL(datasetIri),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution, {
        datasetBindings: predefinedDatasetBindings(dataset),
      });

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('VALUES'),
      );
      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining(`<${datasetIri}>`),
      );
      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('?dataset'),
      );
    });

    it('uses distribution accessUrl as endpoint', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 1`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        `http://localhost:${port}/sparql`,
        expect.any(String),
      );
    });
  });

  describe('#subjectFilter# template', () => {
    it('substitutes #subjectFilter# with distribution.subjectFilter at read time', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { #subjectFilter# ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );
      distribution.subjectFilter = 'FILTER(?s = <http://example.org/s>)';

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('FILTER'),
      );
    });

    it('identifies dataset binding targets after substituting #subjectFilter#', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s <urn:license> ?datasetLicense } WHERE { #subjectFilter# ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );
      distribution.subjectFilter = 'BIND(<urn:own> AS ?datasetLicense)';

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
        license: new URL('http://example.org/license'),
      });

      await reader.read(dataset, distribution, {
        datasetBindings: predefinedDatasetBindings(dataset),
      });

      const query = querySpy.mock.calls[0][1];
      expect(query).toContain('<urn:own>');
      expect(query).not.toContain('<http://example.org/license>');
    });

    it('substitutes all occurrences of #subjectFilter#', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { { #subjectFilter# ?s ?p ?o } UNION { #subjectFilter# ?s ?p ?o } }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );
      distribution.subjectFilter = 'FILTER(?s = <http://example.org/s>)';

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      const query = querySpy.mock.calls[0][1];
      const filterCount = (query.match(/FILTER/g) ?? []).length;
      expect(filterCount).toBe(2);
      expect(query).not.toContain('#subjectFilter#');
    });

    it('substitutes #subjectFilter# with empty string when subjectFilter is undefined', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { #subjectFilter# ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.not.stringContaining('#subjectFilter#'),
      );
    });
  });

  describe('bindings', () => {
    it('injects a VALUES clause when bindings are provided', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution, {
        bindings: [{ s: namedNode('http://example.org/subject') }],
      });

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('VALUES'),
      );
      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('<http://example.org/subject>'),
      );
    });

    it('injects no VALUES clause without selector bindings', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.not.stringContaining('VALUES'),
      );
    });

    it('injects no VALUES clause when the selector bindings array is empty', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }`,
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution, { bindings: [] });

      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.not.stringContaining('VALUES'),
      );
    });
  });

  describe('datasetBindings', () => {
    const datasetIri = 'http://foo.org/id/dataset/foo';
    const distribution = () =>
      Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
        'http://foo.org/id/graph/foo',
      );
    const dataset = () =>
      new Dataset({
        iri: new URL(datasetIri),
        distributions: [distribution()],
        language: ['urn:lang:nl', 'urn:lang:en'],
      });

    async function read(query: string, options: ReadOptions) {
      const reader = new SparqlConstructReader({ query });
      const result = await reader.read(dataset(), distribution(), options);
      const triples: string[] = [];
      for await (const quad of result) {
        triples.push(`${quad.subject.value} ${quad.object.value}`);
      }
      return triples;
    }

    it('joins a single custom row with a multi-valued binding, visible outside a sub-SELECT', async () => {
      const triples = await read(
        `CONSTRUCT {
          ?s a ?type .
          ?type <urn:language> ?datasetLanguage .
        }
        WHERE {
          { SELECT ?s WHERE { ?s ?p ?o } }
        }`,
        {
          bindings: [{ s: namedNode(datasetIri) }],
          datasetBindings: datasetBindingsFor(dataset(), [
            { type: namedNode('urn:A') },
          ]),
        },
      );

      expect(new Set(triples)).toEqual(
        new Set([
          `${datasetIri} urn:A`,
          'urn:A urn:lang:nl',
          'urn:A urn:lang:en',
        ]),
      );
    });

    it('lets an item binding take precedence over a dataset binding of the same name', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const querySpy = vi.spyOn(fetcher, 'fetchTriples');
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s a ?type } WHERE { ?s ?p ?o }',
        fetcher,
      });

      await reader.read(dataset(), distribution(), {
        bindings: [
          { s: namedNode('urn:a'), type: namedNode('urn:X') },
          { s: namedNode('urn:b'), type: namedNode('urn:Y') },
        ],
        datasetBindings: datasetBindingsFor(dataset(), [
          { type: namedNode('urn:Y') },
        ]),
      });

      const query = querySpy.mock.calls[0][1];
      expect(query).toContain('<urn:X>');
      expect(query.match(/<urn:Y>/g)).toHaveLength(1);
    });

    it('binds nothing when no dataset bindings are passed', async () => {
      const triples = await read(
        'CONSTRUCT { <urn:1> <urn:publisher> ?datasetPublisher ; <urn:p> <urn:2> } WHERE {}',
        {},
      );

      expect(triples).toEqual(['urn:1 urn:2']);
    });
  });

  describe('when the endpoint fails', () => {
    const endpoint = 'http://example.org/sparql';
    const distribution = Distribution.sparql(new URL(endpoint));
    // The dataset IRI is on another host than its endpoint.
    const dataset = new Dataset({
      iri: new URL('http://data.example.com/dataset'),
      distributions: [distribution],
    });
    const query = 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }';
    const httpError = (status: number) =>
      new Error(
        `Invalid SPARQL endpoint response from ${endpoint} (HTTP status ${status}):\nbody`,
      );
    const connectionReset = () =>
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('read ECONNRESET'), {
          code: 'ECONNRESET',
        }),
      });
    const secondsUntil = (untilMs: number) =>
      Math.round((untilMs - Date.now()) / 1000);

    it.each([
      ['HTTP 408', () => httpError(408)],
      ['HTTP 429', () => httpError(429)],
      ['HTTP 502', () => httpError(502)],
      ['HTTP 503', () => httpError(503)],
      ['HTTP 504', () => httpError(504)],
      ['a network error', () => new TypeError('fetch failed')],
      ['a reset connection', connectionReset],
    ])(
      'pauses the endpoint on %s, lowers its limit and tries again',
      async (_name, failure) => {
        const fetcher = new SparqlEndpointFetcher();
        const spy = vi
          .spyOn(fetcher, 'fetchTriples')
          .mockRejectedValueOnce(failure())
          .mockResolvedValueOnce([] as never);
        const { limiter, pauses, log } = recordingLimiter();

        await new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter },
        );

        expect(spy).toHaveBeenCalledTimes(2);
        // Paused before the failed query frees its slot.
        expect(log).toEqual(['pause', 'overloaded', 'success']);
        expect(pauses).toHaveLength(1);
        expect(pauses[0].host).toBe('example.org/sparql');
        expect(secondsUntil(pauses[0].untilMs)).toBe(5);
      },
    );

    it('backs off 5, 15, 45, 135 and 405 s, then fails the read', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(httpError(502));
      const { limiter, pauses } = recordingLimiter();

      await expect(
        new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter },
        ),
      ).rejects.toThrow('HTTP status 502');

      expect(fetcher.fetchTriples).toHaveBeenCalledTimes(6);
      expect(pauses.map(({ untilMs }) => secondsUntil(untilMs))).toEqual([
        5, 15, 45, 135, 405,
      ]);
    });

    it.each([
      ['30', 30],
      ['0', 5],
      ['405', 405],
    ])('pauses for Retry-After: %s as %i s', async (retryAfter, seconds) => {
      const answers = [
        new Response('down', {
          status: 503,
          headers: { 'Retry-After': retryAfter },
        }),
        new Response('<http://a> <http://b> <http://c> .\n', {
          headers: { 'Content-Type': 'application/n-triples' },
        }),
      ];
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => answers.shift()),
      );
      const { limiter, pauses } = recordingLimiter();

      try {
        const quads = await new SparqlConstructReader({ query }).read(
          dataset,
          distribution,
          { limiter },
        );
        expect(await collect(quads)).toHaveLength(1);
      } finally {
        vi.unstubAllGlobals();
      }

      expect(pauses.map(({ untilMs }) => secondsUntil(untilMs))).toEqual([
        seconds,
      ]);
    });

    it('fails the read at once when Retry-After outlasts the longest step', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response('slow down', {
              status: 429,
              headers: { 'Retry-After': '3600' },
            }),
        ),
      );
      const { limiter, pauses } = recordingLimiter();

      try {
        await expect(
          new SparqlConstructReader({ query }).read(dataset, distribution, {
            limiter,
          }),
        ).rejects.toThrow('HTTP status 429');
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }

      expect(pauses).toEqual([]);
    });

    it('lowers the limit on a timeout, without trying again', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const timeout = Object.assign(new Error('The operation timed out'), {
        name: 'TimeoutError',
      });
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(timeout);
      const { limiter, pauses, outcomes } = recordingLimiter();

      await expect(
        new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter },
        ),
      ).rejects.toThrow('timed out');

      expect(outcomes).toEqual(['overloaded']);
      expect(pauses).toEqual([]);
    });

    it('tries again after HTTP 502s that took long, tightening the endpoint’s timeout', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.spyOn(fetcher, 'fetchTriples')
        .mockImplementationOnce(gatewayGaveUp)
        .mockImplementationOnce(gatewayGaveUp)
        .mockResolvedValueOnce([] as never);
      const { limiter, pauses } = recordingLimiter();
      const policy = adaptiveTimeoutPolicy({
        defaultMs: 300_000,
        tightenedMs: 10_000,
        tightenAfterTimeouts: 2,
      })();
      const beforeRequest = vi.spyOn(policy, 'beforeRequest');

      try {
        await new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter, timeout: policy },
        );
      } finally {
        vi.useRealTimers();
      }

      // Paused and retried like any 502.
      expect(pauses).toHaveLength(2);
      expect(fetcher.fetchTriples).toHaveBeenCalledTimes(3);
      expect(
        beforeRequest.mock.results.map(({ value }) => value.timeoutMs),
      ).toEqual([300_000, 300_000, 10_000]);

      async function gatewayGaveUp(): Promise<never> {
        // The gateway gave up on its upstream after three minutes.
        vi.setSystemTime(Date.now() + 180_000);
        throw httpError(502);
      }
    });

    it('fails on HTTP 400 at once, leaving the limit alone', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(httpError(400));
      const { limiter, pauses, outcomes } = recordingLimiter();

      await expect(
        new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter },
        ),
      ).rejects.toThrow('HTTP status 400');

      expect(fetcher.fetchTriples).toHaveBeenCalledTimes(1);
      expect(outcomes).toEqual(['ignored']);
      expect(pauses).toEqual([]);
    });

    it('splits a batch on HTTP 500 and skips the root that fails by itself', async () => {
      const names = ['a', 'b', 'c', 'd'];
      const iri = (name: string) => `http://example.org/${name}`;
      const asked: string[] = [];
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockImplementation(
        async (_endpoint, sparql) => {
          const named = names.filter((name) =>
            sparql.includes(`${iri(name)}>`),
          );
          asked.push(named.join(''));
          if (named.includes('b')) throw httpError(500);
          return named.map((name) =>
            DataFactory.quad(
              namedNode(iri(name)),
              namedNode('http://example.org/p'),
              namedNode('http://example.org/o'),
            ),
          ) as never;
        },
      );
      const { limiter, outcomes } = recordingLimiter();
      const skipped: string[] = [];

      const quads = await new SparqlConstructReader({
        query: 'CONSTRUCT { ?item ?p ?o } WHERE { ?item ?p ?o }',
        fetcher,
      }).read(dataset, distribution, {
        bindings: names.map((name) => ({ item: namedNode(iri(name)) })),
        limiter,
        onRootSkipped: (root, error) => {
          skipped.push(`${root.item.value}: ${statusLine(error)}`);
        },
      });

      // The halves are asked for as the batch is read, not before.
      expect(asked).toEqual(['abcd']);
      expect((await collect(quads)).map((quad) => quad.subject.value)).toEqual([
        iri('a'),
        iri('c'),
        iri('d'),
      ]);
      expect(asked).toEqual(['abcd', 'ab', 'a', 'b', 'cd']);
      expect(skipped).toEqual([`${iri('b')}: HTTP status 500`]);
      expect(outcomes).toEqual([
        'ignored',
        'ignored',
        'success',
        'ignored',
        'success',
      ]);
    });

    it('fails a split batch in which no root answers', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(httpError(500));
      const skipped: string[] = [];

      const quads = await new SparqlConstructReader({
        query: 'CONSTRUCT { ?item ?p ?o } WHERE { ?item ?p ?o }',
        fetcher,
      }).read(dataset, distribution, {
        bindings: ['a', 'b'].map((name) => ({
          item: namedNode(`http://example.org/${name}`),
        })),
        limiter: recordingLimiter().limiter,
        onRootSkipped: (root) => skipped.push(root.item.value),
      });

      await expect(collect(quads)).rejects.toThrow('HTTP status 500');
      expect(fetcher.fetchTriples).toHaveBeenCalledTimes(3);
      expect(skipped).toHaveLength(2);
    });

    it('fails on HTTP 500 when there is no batch to split', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(httpError(500));

      await expect(
        new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
          { limiter: recordingLimiter().limiter },
        ),
      ).rejects.toThrow('HTTP status 500');
      expect(fetcher.fetchTriples).toHaveBeenCalledTimes(1);
    });

    it('runs on a limiter of its own when given none', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(httpError(400));

      await expect(
        new SparqlConstructReader({ query, fetcher }).read(
          dataset,
          distribution,
        ),
      ).rejects.toThrow('HTTP status 400');
    });
  });

  /** The `HTTP status …` part of a fetcher error. */
  function statusLine(error: Error): string | undefined {
    return error.message.match(/HTTP status \d+/)?.[0];
  }

  describe('lineBuffer', () => {
    it('returns quads when lineBuffer is enabled', async () => {
      const datasetIri = 'http://foo.org/id/dataset/foo';

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT {
          <${datasetIri}> ?p ?o .
        }
        WHERE {
          <${datasetIri}> ?p ?o .
        }`,
        lineBuffer: true,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
        'http://foo.org/id/graph/foo',
      );

      const dataset = new Dataset({
        iri: new URL(datasetIri),
        distributions: [distribution],
      });

      const result = await reader.read(dataset, distribution);

      const quads = [];
      for await (const quad of result) {
        quads.push(quad);
      }
      expect(quads.length).toBe(2);
      // The first request after the tests above, which leave the endpoint idle
      // for seconds: when it lands on a connection the endpoint has just closed
      // (“other side closed”), the reader waits 5 s and tries again.
    }, 15_000);

    it('uses fetchRawStream instead of fetchTriples', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const triplesSpy = vi.spyOn(fetcher, 'fetchTriples');
      const rawSpy = vi.spyOn(fetcher, 'fetchRawStream');

      const reader = new SparqlConstructReader({
        query: `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 1`,
        fetcher,
        lineBuffer: true,
      });

      const distribution = Distribution.sparql(
        new URL(`http://localhost:${port}/sparql`),
      );

      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      await reader.read(dataset, distribution);

      expect(triplesSpy).not.toHaveBeenCalled();
      expect(rawSpy).toHaveBeenCalled();
    });
  });

  describe('deduplicate', () => {
    it('removes duplicate quads from CONSTRUCT output', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const q = DataFactory.quad(
        namedNode('http://example.org/s'),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      );
      vi.spyOn(fetcher, 'fetchTriples').mockResolvedValue(
        (async function* () {
          yield q;
          yield q;
          yield q;
        })() as never,
      );

      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
        deduplicate: true,
      });

      const distribution = Distribution.sparql(
        new URL('http://example.org/sparql'),
      );
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      const result = await reader.read(dataset, distribution);
      const quads = [];
      for await (const quad of result) {
        quads.push(quad);
      }

      expect(quads).toHaveLength(1);
    });

    it('does not deduplicate when option is false', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const q = DataFactory.quad(
        namedNode('http://example.org/s'),
        namedNode('http://example.org/p'),
        namedNode('http://example.org/o'),
      );
      vi.spyOn(fetcher, 'fetchTriples').mockResolvedValue(
        (async function* () {
          yield q;
          yield q;
        })() as never,
      );

      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });

      const distribution = Distribution.sparql(
        new URL('http://example.org/sparql'),
      );
      const dataset = new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });

      const result = await reader.read(dataset, distribution);
      const quads = [];
      for await (const quad of result) {
        quads.push(quad);
      }

      expect(quads).toHaveLength(2);
    });
  });

  describe('fromFile', () => {
    it('creates reader from a file', async () => {
      const reader = await SparqlConstructReader.fromFile(
        'test/fixtures/query.rq',
      );

      expect(reader).toBeInstanceOf(SparqlConstructReader);
    });
  });

  describe('timeout policy', () => {
    function recordingPolicy() {
      const before = vi.fn().mockReturnValue({ timeoutMs: 1234 });
      const after = vi.fn();
      return {
        beforeRequest: before,
        afterRequest: after,
      };
    }

    function makeDistribution(url = 'http://policy.example.org/sparql') {
      return Distribution.sparql(new URL(url));
    }

    function makeDataset(distribution: Distribution) {
      return new Dataset({
        iri: new URL('http://example.org/dataset'),
        distributions: [distribution],
      });
    }

    it('calls beforeRequest and afterRequest({outcome: "ok"}) on success', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockResolvedValue([] as never);

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });

      const distribution = makeDistribution();
      await reader.read(makeDataset(distribution), distribution, {
        timeout: policy,
      });

      expect(policy.beforeRequest).toHaveBeenCalledTimes(1);
      expect(policy.beforeRequest).toHaveBeenCalledWith({
        endpoint: distribution.accessUrl,
      });
      expect(policy.afterRequest).toHaveBeenCalledTimes(1);
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: distribution.accessUrl,
          outcome: 'ok',
          budget: { timeoutMs: 1234 },
        }),
      );
      // The policy tells attempts apart by identity, so no copy.
      expect(policy.afterRequest.mock.calls[0][0].budget).toBe(
        policy.beforeRequest.mock.results[0].value,
      );
    });

    it('classifies HTTP 504 as outcome "timeout"', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(
        new Error(
          'Invalid SPARQL endpoint response from http://policy.example.org/sparql (HTTP status 504):\nGateway Timeout',
        ),
      );

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await expect(
        reader.read(makeDataset(distribution), distribution, {
          timeout: policy,
          limiter: recordingLimiter().limiter,
        }),
      ).rejects.toThrow('504');

      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 1234 },
        }),
      );
    });

    it('classifies AbortError as outcome "timeout"', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(abortError);

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await expect(
        reader.read(makeDataset(distribution), distribution, {
          timeout: policy,
        }),
      ).rejects.toThrow();

      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 1234 },
        }),
      );
    });

    it('classifies TimeoutError (AbortSignal.timeout) as outcome "timeout"', async () => {
      const fetcher = new SparqlEndpointFetcher();
      const timeoutError = new Error('The operation timed out');
      timeoutError.name = 'TimeoutError';
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(timeoutError);

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await expect(
        reader.read(makeDataset(distribution), distribution, {
          timeout: policy,
        }),
      ).rejects.toThrow();

      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 1234 },
        }),
      );
    });

    it('classifies HTTP 400 as outcome "error" (neutral)', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockRejectedValue(
        new Error(
          'Invalid SPARQL endpoint response from http://policy.example.org/sparql (HTTP status 400):\nBad Request',
        ),
      );

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await expect(
        reader.read(makeDataset(distribution), distribution, {
          timeout: policy,
        }),
      ).rejects.toThrow();

      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'error',
          budget: { timeoutMs: 1234 },
        }),
      );
    });

    it('invokes the policy per attempt, retries included', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples')
        .mockRejectedValueOnce(
          new Error(
            'Invalid SPARQL endpoint response from http://policy.example.org/sparql (HTTP status 504):\nGateway Timeout',
          ),
        )
        .mockResolvedValueOnce([] as never);

      const policy = recordingPolicy();
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await reader.read(makeDataset(distribution), distribution, {
        timeout: policy,
        limiter: recordingLimiter().limiter,
      });

      expect(policy.beforeRequest).toHaveBeenCalledTimes(2);
      expect(policy.afterRequest).toHaveBeenCalledTimes(2);
      expect(policy.afterRequest).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 1234 },
        }),
      );
      expect(policy.afterRequest).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ outcome: 'ok', budget: { timeoutMs: 1234 } }),
      );
    });

    it('uses a default policy when ReadOptions omits one', async () => {
      const fetcher = new SparqlEndpointFetcher();
      vi.spyOn(fetcher, 'fetchTriples').mockResolvedValue([] as never);

      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      // No policy supplied at construction or per call – the reader falls
      // back to its module-level default and the request still completes.
      await expect(
        reader.read(makeDataset(distribution), distribution),
      ).resolves.toBeDefined();
    });

    it('aborts the underlying fetch when the policy budget elapses', async () => {
      const slowFetch = vi
        .fn<
          (input: Request | string, init?: RequestInit) => Promise<Response>
        >()
        .mockImplementation((_input, init) => {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          });
        });
      const fetcher = new SparqlEndpointFetcher({
        fetch: slowFetch,
        timeout: 10,
      });

      const policy = {
        beforeRequest: vi.fn().mockReturnValue({ timeoutMs: 10 }),
        afterRequest: vi.fn(),
      };
      const reader = new SparqlConstructReader({
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        fetcher,
      });
      const distribution = makeDistribution();

      await expect(
        reader.read(makeDataset(distribution), distribution, {
          timeout: policy,
        }),
      ).rejects.toThrow();

      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 10 },
        }),
      );
      expect(slowFetch).toHaveBeenCalled();
      const init = slowFetch.mock.calls[0][1];
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    });
  });
});

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
}

/**
 * A limiter that runs every task at once, ignoring pauses, and records the
 * pauses and what each task said about its host.
 */
function recordingLimiter() {
  const pauses: { host: string; untilMs: number }[] = [];
  const outcomes: ('success' | 'overloaded' | 'ignored')[] = [];
  /** Pauses and settled tasks, in the order they happened. */
  const log: string[] = [];
  const limiter: HostLimiter = {
    async run(_host, task) {
      // As the real limiter reads it: a rejection is overload, and `ignore`
      // wins over both.
      let said: 'overloaded' | 'ignored' | undefined;
      const settle = (outcome: (typeof outcomes)[number]) => {
        outcomes.push(outcome);
        log.push(outcome);
      };
      try {
        const result = await task({
          overloaded: () => {
            said ??= 'overloaded';
          },
          ignore: () => {
            said = 'ignored';
          },
        });
        settle(said ?? 'success');
        return result;
      } catch (error) {
        settle(said === 'ignored' ? 'ignored' : 'overloaded');
        throw error;
      }
    },
    pause(host, untilMs) {
      pauses.push({ host, untilMs });
      log.push('pause');
    },
  };
  return { limiter, pauses, outcomes, log };
}

describe('LineBufferTransform', () => {
  async function collect(stream: Readable): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString();
  }

  it('passes complete lines through', async () => {
    const transform = new LineBufferTransform();
    const input = Readable.from([
      '<s> <p> "hello"@nl .\n<s> <p> "world"@en .\n',
    ]);
    const result = await collect(input.pipe(transform));
    expect(result).toBe('<s> <p> "hello"@nl .\n<s> <p> "world"@en .\n');
  });

  it('buffers a line split across chunks', async () => {
    const transform = new LineBufferTransform();
    // Simulate a language tag split across chunk boundaries
    const input = Readable.from(['<s> <p> "hallo"@', 'nl-nl .\n']);
    const result = await collect(input.pipe(transform));
    expect(result).toBe('<s> <p> "hallo"@nl-nl .\n');
  });

  it('flushes a trailing partial line on end', async () => {
    const transform = new LineBufferTransform();
    const input = Readable.from(['<s> <p> "no newline"']);
    const result = await collect(input.pipe(transform));
    expect(result).toBe('<s> <p> "no newline"');
  });

  it('handles multiple chunks with interleaved splits', async () => {
    const transform = new LineBufferTransform();
    const input = Readable.from([
      '<a> <b> "één"@',
      'nl .\n<c> <d> "tw',
      'ee"@nl .\n',
    ]);
    const result = await collect(input.pipe(transform));
    expect(result).toBe('<a> <b> "één"@nl .\n<c> <d> "twee"@nl .\n');
  });
});

describe('deduplicateQuads', () => {
  const { namedNode, literal, blankNode, quad } = DataFactory;

  it('removes duplicate quads', async () => {
    const q1 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );
    const q2 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );

    async function* source() {
      yield q1;
      yield q2;
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(1);
  });

  it('preserves distinct quads', async () => {
    const q1 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o1'),
    );
    const q2 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o2'),
    );

    async function* source() {
      yield q1;
      yield q2;
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(2);
  });

  it('distinguishes literals by language tag', async () => {
    const q1 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      literal('hello', 'en'),
    );
    const q2 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      literal('hello', 'nl'),
    );

    async function* source() {
      yield q1;
      yield q2;
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(2);
  });

  it('distinguishes literals by datatype', async () => {
    const q1 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      literal('42', namedNode('http://www.w3.org/2001/XMLSchema#integer')),
    );
    const q2 = quad(
      namedNode('http://example.org/s'),
      namedNode('http://example.org/p'),
      literal('42', namedNode('http://www.w3.org/2001/XMLSchema#decimal')),
    );

    async function* source() {
      yield q1;
      yield q2;
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(2);
  });

  it('deduplicates blank nodes by label', async () => {
    const q1 = quad(
      blankNode('b0'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );
    const q2 = quad(
      blankNode('b0'),
      namedNode('http://example.org/p'),
      namedNode('http://example.org/o'),
    );

    async function* source() {
      yield q1;
      yield q2;
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(1);
  });

  it('handles an empty stream', async () => {
    async function* source() {
      // empty
    }

    const result = await collect(deduplicateQuads(source()));
    expect(result).toHaveLength(0);
  });
});

describe('readQueryFile', () => {
  it('reads query from file', async () => {
    const query = await readQueryFile('test/fixtures/query.rq');

    expect(query).toContain('CONSTRUCT');
  });
});
