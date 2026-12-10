import { describe, expect, it } from 'vitest';
import {
  Distribution,
  IANA_MEDIA_TYPE_PREFIX,
  RdfFormat,
  rdfFormatToFileExtension,
} from '../src/distribution.js';

const iana = (type: string) => IANA_MEDIA_TYPE_PREFIX + type;
const SPARQL_URI = 'https://www.w3.org/TR/sparql11-protocol/';

describe('Distribution.localFile', () => {
  it.each([
    ['data.nt', 'application/n-triples'],
    ['data.nq', 'application/n-quads'],
    ['data.ttl', 'text/turtle'],
    ['DATA.TTL', 'text/turtle'],
    ['data.trig', 'application/trig'],
    ['data.jsonld', 'application/ld+json'],
    ['data.rdf', 'application/rdf+xml'],
  ])('derives the format of %s', (path, mimeType) => {
    const distribution = Distribution.localFile(path);
    expect(distribution.mimeType).toBe(mimeType);
    expect(distribution.compressFormat).toBeUndefined();
    expect(distribution.isSparql()).toBe(false);
  });

  it.each([
    ['data.nt.gz', 'application/n-triples', 'application/gzip'],
    ['data.ttl.zip', 'text/turtle', 'application/zip'],
  ])('derives the format and compression of %s', (path, mimeType, compress) => {
    const distribution = Distribution.localFile(path);
    expect(distribution.mimeType).toBe(mimeType);
    expect(distribution.compressMimeType).toBe(compress);
  });

  it('resolves the path and its URL', () => {
    const distribution = Distribution.localFile('/rdf/with space.ttl');
    expect(distribution.localPath).toBe('/rdf/with space.ttl');
    expect(distribution.accessUrl.toString()).toBe(
      'file:///rdf/with%20space.ttl',
    );
  });

  it.each(['notes.txt', 'data', 'data.gz', '.ttl'])(
    'rejects %s, whose format it cannot tell',
    (path) => {
      expect(() => Distribution.localFile(path)).toThrow(
        `Cannot tell the RDF format of “${path}”`,
      );
    },
  );

  it('leaves a file: URL from the constructor without a local path', () => {
    const distribution = new Distribution(
      new URL('file:///etc/passwd'),
      'text/turtle',
    );
    expect(distribution.localPath).toBeUndefined();
  });

  it('does not let a local path be assigned', () => {
    const distribution = new Distribution(new URL('file:///etc/passwd'));
    expect(() => {
      (distribution as { localPath?: string }).localPath = '/etc/passwd';
    }).toThrow(TypeError);
  });
});

describe('Distribution.mimeType', () => {
  it('strips the IANA prefix from an IANA media type URI', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq'),
      iana('application/n-quads'),
    );

    expect(distribution.mimeType).toBe('application/n-quads');
  });

  it('passes a plain content type through unchanged', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq'),
      'application/n-quads',
    );

    expect(distribution.mimeType).toBe('application/n-quads');
  });

  it('is undefined when no media type is declared', () => {
    const distribution = new Distribution(new URL('http://example.org/data'));

    expect(distribution.mimeType).toBeUndefined();
  });
});

describe('Distribution.compressMimeType', () => {
  it('strips the IANA prefix from an IANA compress format URI', () => {
    const distribution = new Distribution(new URL('http://example.org/x'));
    distribution.compressFormat = iana('application/gzip');

    expect(distribution.compressMimeType).toBe('application/gzip');
  });

  it('passes a plain compress format through unchanged', () => {
    const distribution = new Distribution(new URL('http://example.org/x'));
    distribution.compressFormat = 'application/gzip';

    expect(distribution.compressMimeType).toBe('application/gzip');
  });

  it('is undefined when no compress format is declared', () => {
    const distribution = new Distribution(new URL('http://example.org/x'));

    expect(distribution.compressMimeType).toBeUndefined();
  });
});

describe('Distribution.compressedMimeType', () => {
  it('appends +gzip when the compress format is gzip', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq.gz'),
      iana('application/n-quads'),
    );
    distribution.compressFormat = iana('application/gzip');

    expect(distribution.compressedMimeType).toBe('application/n-quads+gzip');
  });

  it('appends +zip when the compress format is zip', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.ttl.zip'),
      iana('text/turtle'),
    );
    distribution.compressFormat = iana('application/zip');

    expect(distribution.compressedMimeType).toBe('text/turtle+zip');
  });

  it('treats application/x-gzip as gzip', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nt.gz'),
      iana('application/n-triples'),
    );
    distribution.compressFormat = iana('application/x-gzip');

    expect(distribution.compressedMimeType).toBe('application/n-triples+gzip');
  });

  it('is undefined when no compress format is declared', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq'),
      iana('application/n-quads'),
    );

    expect(distribution.compressedMimeType).toBeUndefined();
  });

  it('is undefined when no media type is declared', () => {
    const distribution = new Distribution(new URL('http://example.org/data'));
    distribution.compressFormat = iana('application/gzip');

    expect(distribution.compressedMimeType).toBeUndefined();
  });

  it('is undefined for an unrecognised compress format', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq.br'),
      iana('application/n-quads'),
    );
    distribution.compressFormat = iana('application/brotli');

    expect(distribution.compressedMimeType).toBeUndefined();
  });
});

describe('Distribution.isSparql', () => {
  it('is true when conformsTo is the SPARQL protocol', () => {
    const distribution = new Distribution(
      new URL('http://example.org/sparql'),
      undefined,
      [new URL(SPARQL_URI)],
    );

    expect(distribution.isSparql()).toBe(true);
  });

  it('is true when conformsTo lists a profile next to the SPARQL protocol', () => {
    const distribution = new Distribution(
      new URL('http://example.org/sparql'),
      undefined,
      [new URL('https://example.org/profile/'), new URL(SPARQL_URI)],
    );

    expect(distribution.isSparql()).toBe(true);
  });

  it('is true for the application/sparql-query media type', () => {
    const distribution = new Distribution(
      new URL('http://example.org/sparql'),
      iana('application/sparql-query'),
    );

    expect(distribution.isSparql()).toBe(true);
  });

  it('is true for the application/sparql-results+json media type', () => {
    const distribution = new Distribution(
      new URL('http://example.org/sparql'),
      iana('application/sparql-results+json'),
    );

    expect(distribution.isSparql()).toBe(true);
  });

  it('is false for a plain RDF download', () => {
    const distribution = new Distribution(
      new URL('http://example.org/data.nq'),
      iana('application/n-quads'),
    );

    expect(distribution.isSparql()).toBe(false);
  });
});

describe('Distribution.sparql', () => {
  it('builds a SPARQL distribution with the protocol and a named graph', () => {
    const distribution = Distribution.sparql(
      new URL('http://example.org/sparql'),
      'http://example.org/graph',
    );

    expect(distribution.isSparql()).toBe(true);
    expect(distribution.conformsTo.map(String)).toEqual([SPARQL_URI]);
    expect(distribution.namedGraph).toBe('http://example.org/graph');
  });
});

describe('Distribution.conformsToAny', () => {
  const distribution = new Distribution(
    new URL('http://example.org/data.nt'),
    iana('application/n-triples'),
    [new URL('https://example.org/profile/')],
  );

  it('is true when one of the specifications is declared', () => {
    expect(
      distribution.conformsToAny([
        new URL('https://example.org/other/'),
        new URL('https://example.org/profile/'),
      ]),
    ).toBe(true);
  });

  it('is false when none is declared', () => {
    expect(
      distribution.conformsToAny([new URL('https://example.org/other/')]),
    ).toBe(false);
  });

  it('is false without declarations', () => {
    expect(
      new Distribution(new URL('http://example.org/data.nt')).conformsToAny([
        new URL('https://example.org/profile/'),
      ]),
    ).toBe(false);
  });
});

describe('Distribution graph from the access URL', () => {
  const sparql = (url: string) =>
    new Distribution(new URL(url), undefined, [new URL(SPARQL_URI)]);

  it('reads one default-graph-uri as the named graph and leaves it out of the query URL', () => {
    const distribution = sparql(
      'https://example.org/sparql?default-graph-uri=https://example.org/graph/a',
    );

    expect(distribution.namedGraph).toBe('https://example.org/graph/a');
    expect(distribution.queryUrl.toString()).toBe('https://example.org/sparql');
    expect(distribution.accessUrl.toString()).toBe(
      'https://example.org/sparql?default-graph-uri=https://example.org/graph/a',
    );
  });

  it('decodes an encoded graph IRI and keeps other parameters', () => {
    const distribution = sparql(
      'https://example.org/sparql?key=1&default-graph-uri=https%3A%2F%2Fexample.org%2Fgraph%2Fa',
    );

    expect(distribution.namedGraph).toBe('https://example.org/graph/a');
    expect(distribution.queryUrl.toString()).toBe(
      'https://example.org/sparql?key=1',
    );
  });

  it('keeps a URL with several default graphs as declared', () => {
    const distribution = sparql(
      'https://example.org/sparql?default-graph-uri=https://example.org/a&default-graph-uri=https://example.org/b',
    );

    expect(distribution.namedGraph).toBeUndefined();
    expect(distribution.queryUrl).toBe(distribution.accessUrl);
  });

  it('keeps a URL that also names graphs as declared', () => {
    const distribution = sparql(
      'https://example.org/sparql?default-graph-uri=https://example.org/a&named-graph-uri=https://example.org/b',
    );

    expect(distribution.namedGraph).toBeUndefined();
    expect(distribution.queryUrl).toBe(distribution.accessUrl);
  });

  it.each([
    ['an empty graph', ''],
    ['a relative graph', 'graph'],
    ['a graph that cannot go into FROM', 'https://example.org/a+b'],
  ])('keeps a URL with %s as declared', (_case, graph) => {
    const distribution = sparql(
      `https://example.org/sparql?default-graph-uri=${graph}`,
    );

    expect(distribution.namedGraph).toBeUndefined();
    expect(distribution.queryUrl).toBe(distribution.accessUrl);
  });

  it('leaves the other parameters exactly as written', () => {
    const distribution = sparql(
      'https://example.org/sparql?token=a%20b&flag&default-graph-uri=https://example.org/g',
    );

    expect(distribution.queryUrl.toString()).toBe(
      'https://example.org/sparql?token=a%20b&flag',
    );
  });

  it('tolerates a malformed parameter next to the graph', () => {
    const distribution = sparql(
      'https://example.org/sparql?default-graph-uri=https://example.org/g&a%=1',
    );

    expect(distribution.queryUrl.toString()).toBe(
      'https://example.org/sparql?a%=1',
    );
  });

  it('keeps the graph when Distribution.sparql is given none', () => {
    const distribution = Distribution.sparql(
      new URL(
        'https://example.org/sparql?default-graph-uri=https://example.org/g',
      ),
    );

    expect(distribution.namedGraph).toBe('https://example.org/g');
    expect(distribution.queryUrl.toString()).toBe('https://example.org/sparql');
  });

  it('queries the access URL as declared once the graph is cleared', () => {
    const distribution = sparql(
      'https://example.org/sparql?default-graph-uri=https://example.org/g',
    );
    distribution.namedGraph = undefined;

    expect(distribution.queryUrl).toBe(distribution.accessUrl);
  });

  it('ignores the parameter on a download', () => {
    const distribution = new Distribution(
      new URL(
        'https://example.org/data.nt?default-graph-uri=https://example.org/a',
      ),
      iana('application/n-triples'),
    );

    expect(distribution.namedGraph).toBeUndefined();
    expect(distribution.queryUrl).toBe(distribution.accessUrl);
  });
});

describe('rdfFormatToFileExtension', () => {
  it('maps N-Triples to nt', () => {
    expect(rdfFormatToFileExtension(RdfFormat['N-Triples'])).toBe('nt');
  });

  it('maps N-Quads to nq', () => {
    expect(rdfFormatToFileExtension(RdfFormat['N-Quads'])).toBe('nq');
  });

  it('maps Turtle to ttl', () => {
    expect(rdfFormatToFileExtension(RdfFormat.Turtle)).toBe('ttl');
  });

  it('throws for an unknown format', () => {
    expect(() =>
      rdfFormatToFileExtension('application/rdf+xml' as RdfFormat),
    ).toThrow('Unknown mime type: application/rdf+xml');
  });
});
