import { SparqlItemSelector } from '../../src/sparql/selector.js';
import type { ItemSelector, SelectOptions } from '../../src/stage.js';
import type { VariableBindings } from '../../src/sparql/reader.js';
import { Distribution } from '@lde/dataset';
import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { DataFactory } from 'n3';

const { namedNode, literal, blankNode } = DataFactory;

const distribution = Distribution.sparql(new URL('http://example.com/sparql'));

type MockRecord = Record<string, { termType: string; value: string }>;

function bindingsStream(records: MockRecord[]): Promise<Readable> {
  const stream = new Readable({
    objectMode: true,
    read() {
      /* no-op */
    },
  });
  for (const record of records) {
    stream.push(record);
  }
  stream.push(null);
  return Promise.resolve(stream);
}

/**
 * A mock fetcher serving `pages` in request order (an empty page once
 * exhausted), recording every generated query so tests can assert the
 * LIMIT/OFFSET per request.
 */
function pagedFetcher(pages: MockRecord[][]) {
  const queries: string[] = [];
  const fetcher = {
    fetchBindings: vi
      .fn()
      .mockImplementation((_endpoint: string, generatedQuery: string) => {
        queries.push(generatedQuery);
        return bindingsStream(pages[queries.length - 1] ?? []);
      }),
  };
  return { fetcher, queries };
}

/** Drain a selector into an array of yielded binding rows. */
async function selectAll(
  selector: ItemSelector,
  batchSize?: number,
  options?: SelectOptions,
): Promise<VariableBindings[]> {
  const rows: VariableBindings[] = [];
  for await (const row of selector.select(distribution, batchSize, options)) {
    rows.push(row);
  }
  return rows;
}

describe('SparqlItemSelector', () => {
  const query = 'SELECT ?uri WHERE { ?uri a <http://example.com/Class> }';

  it('yields all bindings when results are fewer than page size', async () => {
    const { fetcher } = pagedFetcher([
      [
        { uri: namedNode('http://example.com/1') },
        { uri: namedNode('http://example.com/2') },
      ],
    ]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    const rows = await selectAll(selector, 10);

    expect(rows).toHaveLength(2);
    expect(rows[0].uri.value).toBe('http://example.com/1');
    expect(rows[1].uri.value).toBe('http://example.com/2');
  });

  it('scopes the graph named in the access URL with FROM, not the URL', async () => {
    const { fetcher, queries } = pagedFetcher([[]]);
    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });
    const scoped = new Distribution(
      new URL(
        'http://example.com/sparql?default-graph-uri=http://example.com/graph',
      ),
      undefined,
      [new URL('https://www.w3.org/TR/sparql11-protocol/')],
    );

    for await (const _ of selector.select(scoped, 10)) {
      // Drain.
    }

    expect(fetcher.fetchBindings).toHaveBeenCalledWith(
      'http://example.com/sparql',
      expect.any(String),
    );
    expect(queries[0]).toContain('FROM <http://example.com/graph>');
  });

  it('paginates with correct OFFSET increments', async () => {
    const { fetcher, queries } = pagedFetcher([
      [
        { uri: namedNode('http://example.com/1') },
        { uri: namedNode('http://example.com/2') },
      ],
      [{ uri: namedNode('http://example.com/3') }],
    ]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
      pageSize: 2,
    });

    const rows = await selectAll(selector, 2);

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.uri.value)).toEqual([
      'http://example.com/1',
      'http://example.com/2',
      'http://example.com/3',
    ]);

    expect(queries[0]).toMatch(/LIMIT\s+2/);
    expect(queries[0]).not.toMatch(/OFFSET\s+[1-9]/);
    expect(queries[1]).toMatch(/LIMIT\s+2/);
    expect(queries[1]).toMatch(/OFFSET\s+2/);
  });

  it('keeps the query’s ORDER BY on every page', async () => {
    // Without a total order, LIMIT/OFFSET pages may skip or repeat rows.
    const { fetcher, queries } = pagedFetcher([
      [
        { uri: namedNode('http://example.com/1') },
        { uri: namedNode('http://example.com/2') },
      ],
      [{ uri: namedNode('http://example.com/3') }],
    ]);

    const selector = new SparqlItemSelector({
      query: `${query} ORDER BY ?uri`,
      fetcher: fetcher as never,
    });

    await selectAll(selector, 2);

    expect(queries).toHaveLength(2);
    for (const pageQuery of queries) {
      expect(pageQuery).toMatch(/ORDER\s+BY\s+ASC\s*\(\s*\?uri\s*\)/);
    }
  });

  it('yields nothing for empty results', async () => {
    const { fetcher } = pagedFetcher([]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    expect(await selectAll(selector)).toHaveLength(0);
  });

  it('skips rows where projected variables bind a non-NamedNode', async () => {
    const { fetcher } = pagedFetcher([
      [
        { uri: namedNode('http://example.com/1') },
        { uri: literal('not a URI') },
        { uri: blankNode('b0') },
        { uri: namedNode('http://example.com/2') },
      ],
    ]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    const rows = await selectAll(selector, 10);

    expect(rows).toHaveLength(2);
    expect(rows[0].uri.value).toBe('http://example.com/1');
    expect(rows[1].uri.value).toBe('http://example.com/2');
  });

  it('keeps paginating when a full page contains skipped rows', async () => {
    // A skipped (blank-node) row still occupied a result slot at the endpoint:
    // the page is full, so pagination must continue – and OFFSET must advance
    // by the fetched count, not the yielded count, or rows are re-read.
    const { fetcher, queries } = pagedFetcher([
      [{ uri: blankNode('b0') }, { uri: namedNode('http://example.com/1') }],
      [{ uri: namedNode('http://example.com/2') }],
    ]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
      pageSize: 2,
    });

    const rows = await selectAll(selector, 2);

    expect(rows.map((row) => row.uri.value)).toEqual([
      'http://example.com/1',
      'http://example.com/2',
    ]);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toMatch(/OFFSET\s+2/);
  });

  it('keeps paginating past a page of only skipped rows', async () => {
    // All rows dropped is not the end of the results – the endpoint returned a
    // full page, so the next page may still hold yieldable rows.
    const { fetcher, queries } = pagedFetcher([
      [{ uri: blankNode('b0') }, { uri: blankNode('b1') }],
      [{ uri: namedNode('http://example.com/1') }],
    ]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
      pageSize: 2,
    });

    const rows = await selectAll(selector, 2);

    expect(rows.map((row) => row.uri.value)).toEqual(['http://example.com/1']);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toMatch(/OFFSET\s+2/);
  });

  /** The LIMIT of the first SELECT a fresh selector sends. */
  async function firstLimit(
    batchSize?: number,
    options?: SelectOptions,
  ): Promise<string | undefined> {
    const { fetcher, queries } = pagedFetcher([]);
    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });
    await selectAll(selector, batchSize, options);
    return /LIMIT\s+(\d+)/.exec(queries[0] ?? '')?.[1];
  }

  it('pages a live endpoint in the batchSize', async () => {
    // A streaming endpoint stops early on a small LIMIT; a larger page of a
    // heavy SELECT may time out where small pages would not.
    expect(await firstLimit(25)).toBe('25');
    expect(await firstLimit(25, { source: 'endpoint' })).toBe('25');
  });

  it('pages a live endpoint in 10 without a batchSize', async () => {
    expect(await firstLimit()).toBe('10');
  });

  it('pages an imported dump in 1000 when the batchSize is smaller', async () => {
    // Batches are cut from the page, so a page per batch would cost the stage
    // a SELECT round trip before every batch.
    expect(await firstLimit(10, { source: 'dump' })).toBe('1000');
    expect(await firstLimit(undefined, { source: 'dump' })).toBe('1000');
  });

  it('caps an imported dump’s page at what maxResults needs, but not below a batch', async () => {
    const limitFor = async (maxResults: number, batchSize: number) => {
      const { fetcher, queries } = pagedFetcher([]);
      const selector = new SparqlItemSelector({
        query,
        maxResults,
        fetcher: fetcher as never,
      });
      await selectAll(selector, batchSize, { source: 'dump' });
      return /LIMIT\s+(\d+)/.exec(queries[0] ?? '')?.[1];
    };
    expect(await limitFor(50, 10)).toBe('50');
    // Smaller than a batch would crawl dropped rows a few per request.
    expect(await limitFor(5, 10)).toBe('10');
    expect(await limitFor(5000, 10)).toBe('1000');
  });

  it('validates the batchSize even when maxResults is 0', async () => {
    const selector = new SparqlItemSelector({ query, maxResults: 0 });
    await expect(selectAll(selector, 0)).rejects.toThrow(
      'Batch size must be a positive integer',
    );
  });

  it('pages an imported dump in the batchSize when it is larger than 1000', async () => {
    expect(await firstLimit(1500, { source: 'dump' })).toBe('1500');
  });

  it('uses pageSize over the batchSize', async () => {
    const { fetcher, queries } = pagedFetcher([]);

    const selector = new SparqlItemSelector({
      query,
      pageSize: 5,
      fetcher: fetcher as never,
    });

    await selectAll(selector, 10);

    expect(queries[0]).toMatch(/LIMIT\s+5\b/);
  });

  it('prefers query LIMIT over pageSize', async () => {
    const { fetcher, queries } = pagedFetcher([]);

    const selector = new SparqlItemSelector({
      query: 'SELECT ?class WHERE { ?s a ?class } LIMIT 25',
      pageSize: 500,
      fetcher: fetcher as never,
    });

    await selectAll(selector);

    expect(queries[0]).toMatch(/LIMIT\s+25\b/);
  });

  it.each([0, Number.NaN, 2.5])('rejects pageSize %s', (pageSize) => {
    expect(() => new SparqlItemSelector({ query, pageSize })).toThrow(
      'pageSize must be a positive integer',
    );
  });

  it('reads the whole page before yielding its first binding', async () => {
    // A stage takes a batch, then extracts it before taking the next: were the
    // page streamed, its response would stay open for the whole page’s
    // extraction.
    let stream: Readable | undefined;
    const fetcher = {
      fetchBindings: vi.fn().mockImplementation(async () => {
        stream = await bindingsStream([
          { uri: namedNode('http://example.com/1') },
          { uri: namedNode('http://example.com/2') },
        ]);
        return stream;
      }),
    };

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    const rows = selector.select(distribution, 1);
    await rows.next();
    await rows.return?.(undefined);

    expect(stream?.readableEnded).toBe(true);
  });

  it('uses query LIMIT as page size', async () => {
    const { fetcher, queries } = pagedFetcher([
      [{ class: namedNode('http://example.com/a') }],
    ]);

    const selector = new SparqlItemSelector({
      query: 'SELECT ?class WHERE { ?s a ?class } LIMIT 25',
      fetcher: fetcher as never,
    });

    await selectAll(selector);

    expect(queries[0]).toMatch(/LIMIT\s+25/);
  });

  it('prefers query LIMIT over batchSize from select()', async () => {
    const { fetcher, queries } = pagedFetcher([
      [{ class: namedNode('http://example.com/a') }],
    ]);

    const selector = new SparqlItemSelector({
      query: 'SELECT ?class WHERE { ?s a ?class } LIMIT 25',
      fetcher: fetcher as never,
    });

    await selectAll(selector, 500);

    // Query LIMIT 25 takes priority over batchSize from select().
    expect(queries[0]).toMatch(/LIMIT\s+25/);
  });

  it('rejects a non-positive batchSize instead of querying pointlessly', async () => {
    // batchSize 0 is a configuration error: a batch of 0 would never fill, and
    // silently yielding nothing would make a misconfigured stage look like an
    // empty source.
    const { fetcher } = pagedFetcher([]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    await expect(selectAll(selector, 0)).rejects.toThrow(
      'Batch size must be a positive integer',
    );
    expect(fetcher.fetchBindings).not.toHaveBeenCalled();
  });

  it('rejects a query LIMIT 0 as the page size', () => {
    expect(() => new SparqlItemSelector({ query: `${query} LIMIT 0` })).toThrow(
      'Page size must be positive',
    );
  });

  it('collects all projected variables per row', async () => {
    const { fetcher } = pagedFetcher([
      [
        {
          class: namedNode('http://example.com/Person'),
          property: namedNode('http://example.com/name'),
        },
      ],
    ]);

    const selector = new SparqlItemSelector({
      query: 'SELECT ?class ?property WHERE { ?s a ?class ; ?property ?o }',
      fetcher: fetcher as never,
    });

    const rows = await selectAll(selector);

    expect(rows[0].class.value).toBe('http://example.com/Person');
    expect(rows[0].property.value).toBe('http://example.com/name');
  });

  it('drops a row when any projected variable binds a non-NamedNode', async () => {
    // A partially-usable row is not yielded partially: the bindings are
    // re-injected into reader queries as a VALUES block, which needs uniform
    // rows – a row missing one variable would silently weaken the join.
    const { fetcher } = pagedFetcher([
      [
        {
          class: namedNode('http://example.com/Person'),
          label: literal('Person'),
        },
        {
          class: namedNode('http://example.com/Organization'),
          label: namedNode('http://example.com/org-label'),
        },
      ],
    ]);

    const selector = new SparqlItemSelector({
      query:
        'SELECT ?class ?label WHERE { ?s a ?class ; <http://www.w3.org/2000/01/rdf-schema#label> ?label }',
      fetcher: fetcher as never,
    });

    const rows = await selectAll(selector);

    expect(rows).toHaveLength(1);
    expect(rows[0].class.value).toBe('http://example.com/Organization');
  });

  it('drops a row when a projected variable is unbound', async () => {
    // Same uniformity requirement: an unbound (e.g. OPTIONAL) variable would
    // leave a hole in the VALUES block.
    const { fetcher } = pagedFetcher([
      [
        { class: namedNode('http://example.com/Person') },
        {
          class: namedNode('http://example.com/Organization'),
          label: namedNode('http://example.com/org-label'),
        },
      ],
    ]);

    const selector = new SparqlItemSelector({
      query:
        'SELECT ?class ?label WHERE { ?s a ?class ; <http://www.w3.org/2000/01/rdf-schema#label> ?label }',
      fetcher: fetcher as never,
    });

    const rows = await selectAll(selector);

    expect(rows).toHaveLength(1);
    expect(rows[0].class.value).toBe('http://example.com/Organization');
  });

  it('throws on non-SELECT queries', () => {
    expect(
      () =>
        new SparqlItemSelector({
          query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
        }),
    ).toThrow('Query must be a SELECT query');
  });

  it('throws on SELECT * queries', () => {
    expect(
      () =>
        new SparqlItemSelector({
          query: 'SELECT * WHERE { ?s ?p ?o }',
        }),
    ).toThrow('SELECT * is not supported');
  });

  it('is assignable to ItemSelector', async () => {
    const { fetcher } = pagedFetcher([
      [{ uri: namedNode('http://example.com/1') }],
    ]);

    // Verify SparqlItemSelector satisfies ItemSelector.
    const selector: ItemSelector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    expect(await selectAll(selector)).toHaveLength(1);
  });

  it('uses distribution endpoint for SPARQL queries', async () => {
    const { fetcher } = pagedFetcher([]);

    const selector = new SparqlItemSelector({
      query,
      fetcher: fetcher as never,
    });

    await selectAll(selector);

    expect(fetcher.fetchBindings).toHaveBeenCalledWith(
      'http://example.com/sparql',
      expect.any(String),
    );
  });

  describe('maxResults', () => {
    it('caps total bindings yielded across pages', async () => {
      const { fetcher } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1') },
          { uri: namedNode('http://example.com/2') },
          { uri: namedNode('http://example.com/3') },
          { uri: namedNode('http://example.com/4') },
          { uri: namedNode('http://example.com/5') },
        ],
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        maxResults: 3,
      });

      expect(await selectAll(selector, 100)).toHaveLength(3);
    });

    it('does not clamp the first page LIMIT to maxResults (page size and total cap stay orthogonal)', async () => {
      const { fetcher, queries } = pagedFetcher([
        Array.from({ length: 100 }, (_, i) => ({
          uri: namedNode(`http://example.com/${i + 1}`),
        })),
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        pageSize: 100,
        maxResults: 5,
      });

      const rows = await selectAll(selector, 100);

      // The first page asks for the configured page size (100), even though
      // we only yield 5 rows from it.
      expect(queries[0]).toMatch(/LIMIT\s+100\b/);
      expect(rows).toHaveLength(5);
    });

    it('shrinks the last page LIMIT to the remaining cap', async () => {
      // First page returns 10 rows; the second page request is shrunk to
      // LIMIT 2 (12 total cap minus 10 already yielded).
      const { fetcher, queries } = pagedFetcher([
        Array.from({ length: 10 }, (_, i) => ({
          uri: namedNode(`http://example.com/1-${i + 1}`),
        })),
        Array.from({ length: 2 }, (_, i) => ({
          uri: namedNode(`http://example.com/2-${i + 1}`),
        })),
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        pageSize: 10,
        maxResults: 12,
      });

      const rows = await selectAll(selector, 10);

      expect(queries[0]).toMatch(/LIMIT\s+10\b/);
      expect(queries[1]).toMatch(/LIMIT\s+2\b/);
      expect(rows).toHaveLength(12);
    });

    it('keeps full-size pages once rows have been dropped', async () => {
      // With dropped rows, yields lag fetches – shrinking pages to the yielded
      // remainder would crawl a dropped-row region at down to one row per
      // request. Page 1 (LIMIT 3) yields 2 of 3 rows; the cap has 1 left, but
      // page 2 must still ask for LIMIT 3, and the cap still holds.
      const { fetcher, queries } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1') },
          { uri: blankNode('b0') },
          { uri: namedNode('http://example.com/2') },
        ],
        [
          { uri: blankNode('b1') },
          { uri: namedNode('http://example.com/3') },
          { uri: namedNode('http://example.com/4') },
        ],
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        pageSize: 3,
        maxResults: 3,
      });

      const rows = await selectAll(selector, 3);

      expect(rows.map((row) => row.uri.value)).toEqual([
        'http://example.com/1',
        'http://example.com/2',
        'http://example.com/3',
      ]);
      expect(queries[1]).toMatch(/LIMIT\s+3/);
      expect(queries[1]).toMatch(/OFFSET\s+3/);
    });

    it('does not paginate beyond maxResults', async () => {
      const { fetcher, queries } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1-1') },
          { uri: namedNode('http://example.com/1-2') },
        ],
        [
          { uri: namedNode('http://example.com/2-1') },
          { uri: namedNode('http://example.com/2-2') },
        ],
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        maxResults: 2,
      });

      expect(await selectAll(selector, 2)).toHaveLength(2);
      // Only one page fetched; we don't keep asking for more.
      expect(queries).toHaveLength(1);
    });

    it('yields nothing when maxResults is 0', async () => {
      const { fetcher } = pagedFetcher([
        [{ uri: namedNode('http://example.com/1') }],
      ]);

      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        maxResults: 0,
      });

      expect(await selectAll(selector, 10)).toHaveLength(0);
      expect(fetcher.fetchBindings).not.toHaveBeenCalled();
    });

    it('rejects a negative maxResults', () => {
      // A negative cap (e.g. an underflowed computed value) would silently
      // behave as maxResults 1: the first yield satisfies totalYielded >= -1.
      expect(
        () =>
          new SparqlItemSelector({
            query,
            maxResults: -1,
          }),
      ).toThrow('maxResults must not be negative');
    });
  });

  describe('timeout policy', () => {
    function recordingPolicy() {
      return {
        beforeRequest: vi.fn().mockReturnValue({ timeoutMs: 5_000 }),
        afterRequest: vi.fn(),
      };
    }

    it('calls beforeRequest and afterRequest({outcome: "ok"}) per page', async () => {
      const { fetcher } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1') },
          { uri: namedNode('http://example.com/2') },
        ],
        [{ uri: namedNode('http://example.com/3') }],
      ]);

      const policy = recordingPolicy();
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        pageSize: 2,
      });

      const rows: VariableBindings[] = [];
      for await (const row of selector.select(distribution, 2, {
        timeout: policy,
      })) {
        rows.push(row);
      }

      expect(rows).toHaveLength(3);
      expect(policy.beforeRequest).toHaveBeenCalledTimes(2);
      expect(policy.beforeRequest).toHaveBeenCalledWith({
        endpoint: distribution.accessUrl,
      });
      expect(policy.afterRequest).toHaveBeenCalledTimes(2);
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'ok', budget: { timeoutMs: 5000 } }),
      );
      // The policy tells attempts apart by identity, so no copy.
      expect(policy.afterRequest.mock.calls[0][0].budget).toBe(
        policy.beforeRequest.mock.results[0].value,
      );
    });

    it('reports HTTP 504 as outcome "timeout"', async () => {
      const mockFetcher = {
        fetchBindings: vi
          .fn()
          .mockRejectedValue(
            new Error(
              'Invalid SPARQL endpoint response from http://example.com/sparql (HTTP status 504):\nGateway Timeout',
            ),
          ),
      };

      const policy = recordingPolicy();
      const selector = new SparqlItemSelector({
        query,
        fetcher: mockFetcher as never,
      });

      const iterate = async () => {
        for await (const _row of selector.select(distribution, 10, {
          timeout: policy,
        })) {
          // consume
        }
      };

      await expect(iterate()).rejects.toThrow('504');
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'timeout',
          budget: { timeoutMs: 5000 },
        }),
      );
    });

    it('reports an HTTP 502 that took long as outcome "timeout"', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const mockFetcher = {
        fetchBindings: vi.fn().mockImplementation(async () => {
          // The gateway gave up on its upstream after three minutes.
          vi.setSystemTime(Date.now() + 180_000);
          throw new Error(
            'Invalid SPARQL endpoint response from http://example.com/sparql (HTTP status 502):\nProxy Error',
          );
        }),
      };

      const policy = recordingPolicy();
      const selector = new SparqlItemSelector({
        query,
        fetcher: mockFetcher as never,
      });

      try {
        await expect(
          (async () => {
            for await (const _row of selector.select(distribution, 10, {
              timeout: policy,
            })) {
              // consume
            }
          })(),
        ).rejects.toThrow('502');
      } finally {
        vi.useRealTimers();
      }
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'timeout', durationMs: 180_000 }),
      );
    });

    it('reports a page that fails mid-body as an error, not ok', async () => {
      const stream = new Readable({
        objectMode: true,
        read() {
          this.push({ uri: namedNode('http://example.com/1') });
          this.destroy(new Error('socket hang up'));
        },
      });
      const policy = recordingPolicy();
      const selector = new SparqlItemSelector({
        query,
        fetcher: { fetchBindings: vi.fn().mockResolvedValue(stream) } as never,
      });

      const iterate = async () => {
        for await (const _row of selector.select(distribution, 10, {
          timeout: policy,
        })) {
          // consume
        }
      };

      await expect(iterate()).rejects.toThrow('socket hang up');
      expect(policy.afterRequest).toHaveBeenCalledTimes(1);
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'error',
          budget: { timeoutMs: 5000 },
        }),
      );
    });

    it('reports non-timeout errors as outcome "error"', async () => {
      const mockFetcher = {
        fetchBindings: vi
          .fn()
          .mockRejectedValue(
            new Error(
              'Invalid SPARQL endpoint response from http://example.com/sparql (HTTP status 400):\nBad Request',
            ),
          ),
      };

      const policy = recordingPolicy();
      const selector = new SparqlItemSelector({
        query,
        fetcher: mockFetcher as never,
      });

      const iterate = async () => {
        for await (const _row of selector.select(distribution, 10, {
          timeout: policy,
        })) {
          // consume
        }
      };

      await expect(iterate()).rejects.toThrow();
      expect(policy.afterRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'error',
          budget: { timeoutMs: 5000 },
        }),
      );
    });

    it('uses a default policy when select() omits one', async () => {
      const mockFetcher = {
        fetchBindings: vi.fn().mockImplementation(() => bindingsStream([])),
      };

      const selector = new SparqlItemSelector({
        query,
        fetcher: mockFetcher as never,
      });

      // No policy supplied at construction or per call – pagination still
      // works against the module-level default policy.
      const rows: VariableBindings[] = [];
      for await (const row of selector.select(distribution, 10)) {
        rows.push(row);
      }
      expect(rows).toHaveLength(0);
      expect(mockFetcher.fetchBindings).toHaveBeenCalledTimes(1);
    });
  });

  describe('graph scoping', () => {
    /** A distribution scoped to one named graph, as a registry-sourced stage
     *  builds per dataset. */
    function scopedTo(graph: string): Distribution {
      const scoped = Distribution.sparql(new URL('http://example.com/sparql'));
      scoped.namedGraph = graph;
      return scoped;
    }

    it('selects within the distribution’s named graph', async () => {
      const { fetcher, queries } = pagedFetcher([
        [{ uri: namedNode('http://example.com/1') }],
      ]);
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
      });

      const rows: VariableBindings[] = [];
      for await (const row of selector.select(
        scopedTo('http://example.com/graph'),
        10,
      )) {
        rows.push(row);
      }

      expect(rows).toHaveLength(1);
      expect(queries[0]).toContain('FROM <http://example.com/graph>');
    });

    it('leaves the query unscoped when the distribution names no graph', async () => {
      const { fetcher, queries } = pagedFetcher([[]]);
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
      });

      await selectAll(selector, 10);

      expect(queries[0]).not.toContain('FROM');
    });

    it('keeps the scope on every page, not just the first', async () => {
      // Pagination rewrites the query per page; were the scope applied to the
      // page rather than the selection, page 2 onwards would silently widen to
      // the whole endpoint.
      const { fetcher, queries } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1') },
          { uri: namedNode('http://example.com/2') },
        ],
        [{ uri: namedNode('http://example.com/3') }],
      ]);
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
        pageSize: 2,
      });

      for await (const _row of selector.select(
        scopedTo('http://example.com/graph'),
        2,
      )) {
        // consume
      }

      expect(queries).toHaveLength(2);
      expect(queries[1]).toContain('FROM <http://example.com/graph>');
      expect(queries[1]).toMatch(/OFFSET\s+2/);
    });

    it('scopes each selection independently', async () => {
      // One selector instance serves every dataset, so a per-call scope must
      // not leak into the next call – nor stay behind once a call is unscoped.
      const { fetcher, queries } = pagedFetcher([[], [], []]);
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
      });

      await selectAll(selector, 10);
      for await (const _row of selector.select(scopedTo('urn:graph:1'), 10)) {
        // consume
      }
      for await (const _row of selector.select(scopedTo('urn:graph:2'), 10)) {
        // consume
      }

      expect(queries[0]).not.toContain('FROM');
      expect(queries[1]).toContain('FROM <urn:graph:1>');
      expect(queries[2]).toContain('FROM <urn:graph:2>');
      expect(queries[2]).not.toContain('urn:graph:1');
    });
  });

  describe('datasetBindings', () => {
    it('injects dataset bindings on every page', async () => {
      const { fetcher, queries } = pagedFetcher([
        [
          { uri: namedNode('http://example.com/1') },
          { uri: namedNode('http://example.com/2') },
        ],
        [{ uri: namedNode('http://example.com/3') }],
      ]);
      const selector = new SparqlItemSelector({
        query:
          'SELECT ?uri WHERE { ?uri <http://example.com/in> ?dataset } ORDER BY ?uri',
        fetcher: fetcher as never,
      });

      for await (const _row of selector.select(distribution, 2, {
        datasetBindings: [
          [{ dataset: namedNode('http://example.com/dataset') }],
        ],
      })) {
        // consume
      }

      expect(queries).toHaveLength(2);
      expect(queries[0]).toContain('<http://example.com/dataset>');
      expect(queries[1]).toContain('<http://example.com/dataset>');
    });

    it('injects nothing when datasetBindings is omitted', async () => {
      const { fetcher, queries } = pagedFetcher([[]]);
      const selector = new SparqlItemSelector({
        query,
        fetcher: fetcher as never,
      });

      await selectAll(selector, 10);

      expect(queries[0]).not.toContain('VALUES');
    });
  });
});
