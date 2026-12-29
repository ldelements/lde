import { Readable } from 'node:stream';
import type { Quad, Term } from '@rdfjs/types';
import { rdfDereferencer } from 'rdf-dereference';
import { JsonLdArray } from 'jsonld/jsonld-spec.js';
import jsonld from 'jsonld';
import { rdfSerializer } from 'rdf-serialize';
import streamToString from 'stream-to-string';
import { xsd } from '@tpluscode/rdf-ns-builders';

export async function parseRdfToJsonLd(filePath: string): Promise<JsonLdArray> {
  const { data } = await rdfDereferencer.dereference(filePath, {
    localFiles: true,
  });

  const quads: Quad[] = [];
  for await (const quad of data) {
    quads.push(quad);
  }

  // Convert to n-quads, the only input format that the jsonld library takes.
  const nq = rdfSerializer.serialize(Readable.from(quads), {
    contentType: 'application/n-quads',
  });

  const nqString = await streamToString(nq);

  const expanded = await jsonld.fromRDF(nqString, {
    useNativeTypes: true, // Convert xsd:integer to Number etc.
  });

  // jsonld v9 emits @type: xsd:string on every plain string literal; v8 omitted
  // it because xsd:string is the JSON-LD default datatype. Without this strip,
  // framing yields { @value, @type } objects that templates render as
  // ‘[object Object]’. See https://github.com/ldelements/lde/issues/369.
  return stripDefaultStringType(inSourceOrder(expanded, quads));
}

/**
 * jsonld orders nodes by their identifiers as strings, which loses the order of
 * the source file: IRIs sort alphabetically, blank node labels sort as strings
 * (`b10` before `b2`), and every blank node sorts before every `https:` IRI.
 * Sort the nodes in the order the parser first emits them as a subject, so that
 * shapes, and the sections a template renders from them, keep the order in
 * which the source file defines them, whether they are named by an IRI or a
 * blank node. A node that is never a subject, such as an IRI named only as an
 * object, follows in the order it first appears as one.
 */
function inSourceOrder(nodes: JsonLdArray, quads: Quad[]): JsonLdArray {
  const positions = new Map<string, number>();
  const terms = [
    ...quads.map((quad) => quad.subject),
    ...quads.map((quad) => quad.object),
  ];
  for (const term of terms) {
    const id = nodeId(term);
    if (id !== undefined && !positions.has(id)) {
      positions.set(id, positions.size);
    }
  }
  // Every node that jsonld returns has an @id, taken from a subject or object.
  const position = (node: object) =>
    positions.get((node as { '@id': string })['@id']) as number;
  return [...nodes].sort((first, second) => position(first) - position(second));
}

/**
 * The `@id` that jsonld gives the node for an RDF term, if the term is a node.
 */
function nodeId(term: Term): string | undefined {
  if (term.termType === 'NamedNode') {
    return term.value;
  }
  if (term.termType === 'BlankNode') {
    return `_:${term.value}`;
  }
  return undefined;
}

function stripDefaultStringType<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(stripDefaultStringType) as T;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      record['@value'] !== undefined &&
      record['@type'] === xsd.string.value
    ) {
      const { ['@type']: _, ...rest } = record;
      return rest as T;
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      result[key] = stripDefaultStringType(record[key]);
    }
    return result as T;
  }
  return value;
}
