import Negotiator from 'negotiator';
import type { SearchSchema, SearchType } from '@lde/search';
import { matchLanguage, nestedReferenceType } from '@lde/search/adapter';

/** The untagged bucket of a localized value (JSON-LD `@none`). */
const UNTAGGED = 'und';

/**
 * The languages the API serves, best first: every language a text field
 * declares, in declaration order across the schema, with `und` left out. The
 * first is the default, served to a request that states no preference. A
 * schema whose text is all untagged serves `und` alone.
 */
export function supportedLanguages(schema: SearchSchema): readonly string[] {
  const languages = new Map<string, string>();
  const visited = new Set<SearchType>();
  const visit = (searchType: SearchType): void => {
    if (visited.has(searchType)) {
      return;
    }
    visited.add(searchType);
    for (const field of searchType.fields) {
      if (field.kind === 'text') {
        for (const locale of field.locales) {
          const lowerCase = locale.toLowerCase();
          if (!isUntagged(lowerCase) && !languages.has(lowerCase)) {
            languages.set(lowerCase, locale);
          }
        }
      }
      const nested = nestedReferenceType(schema, field);
      if (nested !== undefined) {
        visit(nested);
      }
    }
  };
  for (const searchType of schema.values()) {
    visit(searchType);
  }
  return languages.size > 0 ? [...languages.values()] : [UNTAGGED];
}

/**
 * The response language for an `Accept-Language` header: the supported
 * language with the highest quality, the first in `languages` among equals,
 * matched as RFC 4647 language ranges with lookup fallback (`nl` finds
 * `nl-NL`, `nl-NL` finds `nl`). No header means no preference, so the default.
 * `undefined` when the header accepts none of them – the caller answers 406.
 */
export function negotiateLanguage(
  header: string | null,
  languages: readonly string[],
): string | undefined {
  if (header === null || header.trim() === '') {
    return languages[0];
  }
  // Untagged text has no language to negotiate: it is served whatever the
  // request prefers.
  if (languages.length === 1 && isUntagged(languages[0]!)) {
    return UNTAGGED;
  }
  const negotiator = new Negotiator({ headers: { 'accept-language': header } });
  return negotiator.languages([...languages])[0];
}

/**
 * The most preferred of `mediaTypes` an `Accept` header accepts, or
 * `undefined` when it accepts none. The first is the default: no header
 * accepts it, and so does a header that names another type beside a
 * wildcard accepting the default (`application/json, *\/*`), because the
 * specification serves another type only when it is the one asked for.
 */
export function negotiateMediaType(
  header: string | null,
  mediaTypes: readonly string[],
): string | undefined {
  const negotiator = new Negotiator({
    headers: header === null ? {} : { accept: header },
  });
  const preferred = negotiator.mediaTypes([...mediaTypes])[0];
  const [fallback] = mediaTypes;
  if (
    preferred !== fallback &&
    fallback !== undefined &&
    negotiator.mediaTypes([fallback]).length > 0 &&
    !negotiator.mediaTypes().includes(fallback)
  ) {
    return fallback;
  }
  return preferred;
}

/**
 * The one language of a localized value to serve in a response: the response
 * language where the value has it (as a language range), else the first other
 * tagged language, else the untagged values. A response is in one language,
 * so a value never carries several; where it lacks the response language, the
 * language it falls back to is stated with each value.
 */
export function servedLanguageOf(
  available: readonly string[],
  language: string,
): string | undefined {
  return (
    matchLanguage(language, available)[0] ??
    available.find((tag) => !isUntagged(tag)) ??
    available[0]
  );
}

/** Whether a tag is the untagged bucket. */
export function isUntagged(language: string): boolean {
  return language.toLowerCase() === UNTAGGED;
}
