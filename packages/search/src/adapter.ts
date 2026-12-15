/**
 * The adapter-author surface of `@lde/search` (import from
 * `@lde/search/adapter`): the plumbing an engine adapter or API surface needs
 * to compile queries and reconstruct results – field selectors, the physical
 * field-name convention, query validation and the storage codecs. A
 * deployment author declaring a schema and running searches needs none of
 * this; the main entry point carries that (small) authoring surface.
 */
export {
  assertTypeInSchema,
  physicalFields,
  irAlias,
  displayFieldName,
  displayFieldPattern,
  displayLangOf,
  searchableFields,
  facetableFields,
  filterableFields,
  sortableFields,
  outputFields,
  isInternalField,
  isInlineReference,
  nestedReferenceType,
  nestedFieldName,
  localLookupTargetsOf,
  referencedTargetsOf,
  storedTargetOf,
  TARGET_FIELD,
  facetNamed,
  facetsOf,
  isQueryableFacet,
  facetMatchesLabels,
  readsReferentLabels,
  copiedDatasetFieldOf,
  datasetTypeOf,
  facetMatchField,
  presenceFacetName,
  holdsNoIds,
  identityFieldOf,
  identityFieldName,
  inheritedFacetPolicies,
  referenceFields,
  referenceTypeNamed,
  endpointFieldOf,
  rootTypeNamed,
  inlineFramingDepth,
  fieldNamed,
  datasetField,
  ID_FIELD,
  AND_KEY,
  OR_KEY,
  labelFieldOf,
  labelFieldNameOf,
  labelSourceNamesOf,
  labelTargetNamesOf,
  literalKindOf,
  documentKeyOf,
  DEFAULT_LABEL_FIELD,
  isRangeFacet,
  isBinnedRangeFacet,
  storedFacetRanges,
  isAbsoluteIri,
  propertyIriOf,
  isoToUnixSeconds,
  storedRangeBound,
  lastSecondOf,
  unixSecondsToIso,
  isDatePrecision,
} from './schema.js';
export type {
  FacetDeclaration,
  PhysicalFields,
  DatePrecision,
  StoredDate,
} from './schema.js';
export { missingRequiredFields } from './project.js';
export { physicalNameTokens } from './physical-name.js';
export {
  labelMatchValue,
  labelMatchText,
  idOfLabelMatch,
} from './label-match.js';
export { matchLanguage } from './language.js';
export { joinGraph, MAX_JOIN_DEPTH } from './join-graph.js';
export type { JoinGraph } from './join-graph.js';
export {
  filterOperatorFor,
  filterOperator,
  filterOn,
  selectionOf,
  isWelded,
  isUnsatisfiable,
  facetSearches,
  validateQuery,
  assertValidQuery,
  resolvePath,
  pageForOffset,
} from './query.js';
export type {
  FacetSearch,
  FilterOperator,
  QueryIssue,
  ResolvedPath,
  PathFailure,
} from './query.js';
export type { RebuildRequests } from './rebuild.js';
