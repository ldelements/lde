import {
  NESTED_DOCUMENT_TYPE,
  type LocalizedValue,
  type NestedDocument,
  type ReferenceField,
  type RootType,
  type SearchField,
  type SearchSchema,
  type SearchType,
  type StoredDate,
} from '@lde/search';
import {
  labelFieldNameOf,
  labelSourceNamesOf,
  nestedReferenceType,
  outputFields,
  rootTypeNamed,
  unixSecondsToIso,
} from '@lde/search/adapter';
import { SOURCE_TERM } from './context.js';
import { isUntagged, servedLanguageOf } from './negotiation.js';

/** What every representation in one response is rendered with. */
export interface Rendering {
  readonly schema: SearchSchema;
  /** The response language. */
  readonly language: string;
  /** The API URI of the entity a document IRI identifies. */
  readonly entityUri: (iri: string) => string;
  /**
   * Collects each node that links to another entity, with the Root Type that
   * entity would be found in: whether it is indexed is known only by asking,
   * so the node’s `id` stands until {@link confirmLinks} checks it.
   */
  readonly links: Link[];
}

/** A node linking to an entity by its `id`, kept while it is unconfirmed. */
export interface Link {
  readonly node: Node;
  readonly type: RootType;
  readonly iri: string;
}

/** A JSON-LD node as a response serves it. */
export type Node = Record<string, unknown>;

/** A localized string in the response: one value and the language it is in,
 *  absent for untagged text. */
interface LanguageString {
  readonly value: string;
  readonly language?: string;
}

/**
 * An entity: its API URI as `id`, its Root Type as `type`, its label as
 * `name`, the data provider’s IRI as {@link SOURCE_TERM}, and every served
 * field the document holds.
 */
export function entity(
  iri: string,
  document: Readonly<Record<string, unknown>>,
  searchType: RootType,
  rendering: Rendering,
): Node {
  return {
    id: rendering.entityUri(iri),
    ...describedNode(document, searchType, rendering, iri),
    [SOURCE_TERM]: iri,
  };
}

/**
 * The `name` a localized value serves as: its first value in the language the
 * response serves it in, as the plain string the specification asks for.
 */
export function nameOf(
  value: LocalizedValue | undefined,
  language: string,
): string | undefined {
  return value === undefined
    ? undefined
    : servedValues(value, language)[0]?.value;
}

/** A referent of a Root Type: `type`, `name` and its served fields, without
 *  an `id` – the caller adds one where the referent has one. Without a label,
 *  the name is `fallbackName`, if given: every resource has a name. */
function describedNode(
  document: Readonly<Record<string, unknown>>,
  searchType: RootType,
  rendering: Rendering,
  fallbackName?: string,
): Node {
  const labelField = labelFieldNameOf(searchType);
  const name =
    nameOf(
      document[labelField] as LocalizedValue | undefined,
      rendering.language,
    ) ?? fallbackName;
  const node: Node = { type: searchType.name };
  if (name !== undefined) {
    node.name = name;
  }
  Object.assign(
    node,
    fields(document, searchType, rendering, labelField === 'name'),
  );
  return node;
}

/** The served fields a document holds, by name. With `skipName`, the field
 *  named `name` is left out: it already is the node’s `name`. */
function fields(
  document: Readonly<Record<string, unknown>>,
  searchType: SearchType,
  rendering: Rendering,
  skipName = false,
): Node {
  const node: Node = {};
  for (const field of outputFields(searchType)) {
    if (skipName && field.name === 'name') {
      continue;
    }
    const value = fieldValue(document[field.name], field, rendering);
    if (value !== undefined) {
      node[field.name] = value;
    }
  }
  return node;
}

function fieldValue(
  value: unknown,
  field: SearchField,
  rendering: Rendering,
): unknown {
  if (value === undefined || value === null) {
    // A boolean states its own absence as false.
    return field.kind === 'boolean' ? false : undefined;
  }
  switch (field.kind) {
    case 'text': {
      const served = servedValues(value as LocalizedValue, rendering.language);
      if (served.length === 0) {
        return undefined;
      }
      return field.array === true ? served : served[0];
    }
    case 'boolean':
      return value === true;
    case 'date': {
      const stored = value as StoredDate;
      return unixSecondsToIso(stored.seconds, stored.precision);
    }
    case 'reference':
      return referenceValue(value, field, rendering);
    default:
      return value;
  }
}

/** A reference: bare IRIs for an `idOnly` one, nodes for the others – each
 *  lookup referent an entity of its target, each inline entry the fields of
 *  its Reference Type. A lookup reading literals as periods also holds the
 *  periods, as stated. */
function referenceValue(
  value: unknown,
  field: ReferenceField,
  rendering: Rendering,
): unknown {
  const entries = Array.isArray(value) ? (value as unknown[]) : [value];
  const served = entries
    .map((entry) => referenceEntry(entry, field, rendering))
    .filter((entry) => entry !== undefined);
  if (served.length === 0) {
    return undefined;
  }
  return field.array === true ? served : served[0];
}

function referenceEntry(
  entry: unknown,
  field: ReferenceField,
  rendering: Rendering,
): unknown {
  if (typeof entry === 'string') {
    return entry;
  }
  const document = entry as NestedDocument;
  if (field.ref?.strategy === 'idOnly') {
    return document.id;
  }
  const nested = nestedReferenceType(rendering.schema, field);
  if (nested !== undefined) {
    return fields(document, nested, rendering);
  }
  const target = referentType(document, field, rendering.schema);
  if (target === undefined) {
    return typeof document.id === 'string' ? document.id : undefined;
  }
  if (typeof document.id !== 'string') {
    return describedNode(document, target, rendering);
  }
  return linkedNode(
    document.id,
    describedNode(document, target, rendering, document.id),
    target,
    rendering,
  );
}

/**
 * A node for the entity an IRI identifies in `type`’s collection: its `id`,
 * its description and its source IRI, the `id` registered as a link to
 * confirm.
 */
export function linkedNode(
  iri: string,
  description: Node,
  type: RootType,
  rendering: Rendering,
): Node {
  const node = {
    id: rendering.entityUri(iri),
    ...description,
    [SOURCE_TERM]: iri,
  };
  rendering.links.push({ node, type, iri });
  return node;
}

/**
 * The Root Type a lookup referent is read through: the one it says, where the
 * lookup names several, else the lookup’s first target – which is also where
 * a referent no target’s collection answers for belongs.
 */
function referentType(
  document: NestedDocument,
  field: ReferenceField,
  schema: SearchSchema,
): RootType | undefined {
  const name = document[NESTED_DOCUMENT_TYPE] ?? labelSourceNamesOf(field)[0];
  return name === undefined ? undefined : rootTypeNamed(schema, name);
}

/** The values of a localized value in the one language served for it. */
function servedValues(
  value: LocalizedValue,
  language: string,
): LanguageString[] {
  const available = Object.keys(value).filter(
    (tag) => (value[tag]?.length ?? 0) > 0,
  );
  const served = servedLanguageOf(available, language);
  if (served === undefined) {
    return [];
  }
  return (value[served] ?? []).map((text) =>
    isUntagged(served) ? { value: text } : { value: text, language: served },
  );
}
