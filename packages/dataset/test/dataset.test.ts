import { describe, expect, it } from 'vitest';
import { Dataset } from '../src/dataset.js';
import { Distribution, SPARQL_URI } from '../src/distribution.js';

describe('Dataset.localFile', () => {
  it('creates a dataset of one local file, identified by its URL', () => {
    const dataset = Dataset.localFile('/rdf/catalog.ttl');

    expect(dataset).toBeInstanceOf(Dataset);
    expect(dataset.iri.toString()).toBe('file:///rdf/catalog.ttl');
    expect(dataset.distributions).toHaveLength(1);
    expect(dataset.distributions[0]!.localPath).toBe('/rdf/catalog.ttl');
    expect(dataset.getDownloadDistributions()).toEqual(dataset.distributions);
  });

  it('does not share its IRI object with the distribution’s URL', () => {
    const dataset = Dataset.localFile('/rdf/catalog.ttl');

    dataset.iri.hash = 'changed';

    expect(dataset.distributions[0]!.accessUrl.hash).toBe('');
  });

  it('rejects a file whose format it cannot tell', () => {
    expect(() => Dataset.localFile('/rdf/notes.txt')).toThrow(
      'Cannot tell the RDF format of “/rdf/notes.txt”',
    );
  });
});

describe('Dataset.distributionsConformingTo', () => {
  const profile = new URL('https://example.org/profile/');
  const otherProfile = new URL('https://example.org/other-profile/');
  const sparqlProtocol = new URL(SPARQL_URI);
  const download = (name: string, conformsTo: URL[] = []) =>
    new Distribution(
      new URL(`https://example.org/${name}.nt`),
      'application/n-triples',
      conformsTo,
    );
  const endpoint = (graph: string, conformsTo: URL[]) =>
    new Distribution(
      new URL(`https://example.org/sparql?default-graph-uri=${graph}`),
      undefined,
      [sparqlProtocol, ...conformsTo],
    );
  const datasetOf = (...distributions: Distribution[]) =>
    new Dataset({ iri: new URL('https://example.org/dataset'), distributions });

  it('returns only the distributions declaring the profile when any does', () => {
    const declared = download('declared', [profile]);
    const declaredEndpoint = endpoint('https://example.org/g/profile', [
      profile,
    ]);
    const dataset = datasetOf(
      download('undeclared'),
      declared,
      download('other', [otherProfile]),
      endpoint('https://example.org/g/other', [otherProfile]),
      declaredEndpoint,
    );

    expect(dataset.distributionsConformingTo([profile])).toEqual([
      declared,
      declaredEndpoint,
    ]);
  });

  it('returns all distributions when none declares the profile', () => {
    const dataset = datasetOf(
      download('other', [otherProfile]),
      // A format specification, as some publishers declare.
      download('format', [new URL('https://www.w3.org/TR/rdf12-n-triples/')]),
      download('undeclared'),
      endpoint('https://example.org/g/other', [otherProfile]),
    );

    expect(dataset.distributionsConformingTo([profile])).toEqual(
      dataset.distributions,
    );
  });

  it('returns all distributions without profiles to conform to', () => {
    const dataset = datasetOf(
      download('declared', [profile]),
      download('other', [otherProfile]),
    );

    expect(dataset.distributionsConformingTo([])).toEqual(
      dataset.distributions,
    );
  });

  it('narrows the download distributions', () => {
    const declared = download('declared', [profile]);
    const compressed = download('undeclared');
    compressed.compressFormat = 'application/gzip';
    const dataset = datasetOf(compressed, declared);

    expect(dataset.getDownloadDistributions([profile])).toEqual([declared]);
    expect(dataset.getDownloadDistributions()).toEqual([compressed, declared]);
  });

  it('orders the download distributions by URL after compression', () => {
    const b = download('b');
    const a = download('a');
    const compressed = download('c');
    compressed.compressFormat = 'application/gzip';

    expect(datasetOf(b, compressed, a).getDownloadDistributions()).toEqual([
      compressed,
      a,
      b,
    ]);
  });
});
