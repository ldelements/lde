import { Dataset, Distribution } from '@lde/dataset';
import type { DatasetWriter } from '@lde/pipeline';
import {
  startSparqlEndpoint,
  teardownSparqlEndpoint,
} from '@lde/local-sparql-endpoint';
import type { Quad } from '@rdfjs/types';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { shaclSampleStages } from '../src/sampleStages.js';

const shapesFile = fileURLToPath(
  new URL('./fixtures/class-without-paths-shapes.ttl', import.meta.url),
);
const fixture = fileURLToPath(
  new URL('./fixtures/class-without-paths-data.ttl', import.meta.url),
);

const dataset = new Dataset({
  iri: new URL('https://example.org/dataset'),
  distributions: [],
});

describe('shaclSampleStages for a class whose shape declares no paths (end to end)', () => {
  // Unique across the repo's integration suites – nx runs packages' tests
  // concurrently, so a shared port is a flaky EADDRINUSE.
  const port = 3023;
  const distribution = Distribution.sparql(
    new URL(`http://localhost:${port}/sparql`),
  );

  beforeAll(async () => {
    await startSparqlEndpoint(port, fixture);
  }, 60_000);

  afterAll(async () => {
    await teardownSparqlEndpoint();
  }, 30_000);

  it('fetches the nested nodes that other shapes check on the sampled instances', async () => {
    // The VisualArtwork shape declares no paths, but the sampled work is a
    // CreativeWork too, so the validator checks it against the CreativeWork
    // shape: without the material term’s name in the sample, that check fails.
    const stages = await shaclSampleStages({ shapesFile });
    const stage = stages.find(
      (candidate) => candidate.name === 'shacl-sample-VisualArtwork',
    );
    if (!stage) throw new Error('No shacl-sample-VisualArtwork stage');

    const quads: Quad[] = [];
    const writer: DatasetWriter = {
      async write(_dataset, data) {
        for await (const quad of data) quads.push(quad);
      },
    };
    await stage.run(dataset, distribution, writer);

    expect(
      quads.some(
        (quad) =>
          quad.subject.value === 'https://example.org/paper' &&
          quad.predicate.value === 'https://schema.org/name',
      ),
    ).toBe(true);
  }, 30_000);
});
