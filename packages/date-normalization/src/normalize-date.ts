/** A date as an RDF literal states it: the lexical value and the datatype IRI. */
export interface DateLiteral {
  readonly value: string;
  readonly datatype: string;
}

/** The datatype of an [EDTF](https://www.loc.gov/standards/datetime/) value. */
export const EDTF = 'http://id.loc.gov/datatypes/edtf/EDTF';

/**
 * A date literal as SCHEMA-AP-NDE wants it, or `undefined` when the value
 * states no date this function can read without guessing.
 *
 * - **A valid date keeps its datatype.** `xsd:date`, `xsd:dateTime`,
 *   `xsd:dateTimeStamp`, `xsd:gYear`, `xsd:gYearMonth`, `schema:Date` and
 *   `schema:DateTime` values come back unchanged when their value is valid for
 *   that datatype, times of day and time zones included. An `edtf:EDTF` value
 *   comes back unchanged when it is EDTF Level 0 or 1 as SCHEMA-AP-NDE admits
 *   it: without a time of day, and without `XXXX`.
 * - **A single date is never EDTF.** An `edtf:EDTF` value that is one plain
 *   date (`1606`, `Y-38000`, `2004-01-01T10:10:10Z`) is retyped as the XSD
 *   type of its precision, so consumers that do not read EDTF understand it.
 *   An offset of whole hours (`+05`) gets its minutes (`+05:00`).
 * - **Anything else is repaired.** A value of any other datatype (a plain
 *   string, a language-tagged string), or one that is invalid for its own
 *   datatype, is read as a catalogue notation. A result that is one plain
 *   date is typed by its precision (`xsd:gYear`, `xsd:gYearMonth`,
 *   `xsd:date`), or stays `schema:Date` if it was; an exact date with a time
 *   of day or a time zone is typed `xsd:dateTime`, `xsd:date` or
 *   `xsd:gYearMonth`; any other result is `edtf:EDTF`:
 *
 * | Notation                                  | Result                    |
 * | ----------------------------------------- | ------------------------- |
 * | `1932-00-00`, `1932-05-00`                | `1932`, `1932-05`         |
 * | `678`                                     | `0678`                    |
 * | `ca. 1548`, `c.1548`, `ca1548`, `circa 1548` | `1548~`                |
 * | `1834?`, `1834 ?`                         | `1834?`                   |
 * | `ca. 1834?`                               | `1834%`                   |
 * | `1710/11`, `1495/6`, `1599/00`, `1920 of 1921` | `1710/1711` …       |
 * | `1878-1954`                               | `1878/1954`               |
 * | `ca. 1280/85`                             | `1280~/1285~`             |
 * | `16XX`, `19xx`, `19..`, `194.`            | `16XX`, `19XX`, `194X`    |
 * | `17e eeuw`, `17e`, `17th century`, `17th` | `16XX`                    |
 * | `361 v. Chr.`, `221 B.C.`                 | `-0360`, `-0220`          |
 * | `ca. 182 v. Chr.`                         | `-0181~`                  |
 * | `62 na Chr.`, `62 A.D.`                   | `0062`                    |
 *
 * A pair of years is an interval, because EDTF Level 1 has no ‘one of these
 * years’. After a hyphen, only a full year makes a pair: `1914-11` is
 * November 1914, and `1914-21` (1914 to 1921, or EDTF’s spring of 1914) is
 * left unread. A century reads as the hundred years its number names in
 * speech (`17e eeuw` is the 1600s), which differs by one year from the strict
 * 1601 to 1700. A year before the common era counts astronomically: 1 BCE is
 * `0000`.
 *
 * A value is read whole or not at all: no character is dropped to make it
 * fit, so `1912)` and `Qing dynasty (1644` give `undefined`. So do vague
 * notations (`voor 1721`, `na 1610`, `2e helft 17e eeuw`, `begin 18e eeuw`),
 * other calendars (`1351 H`), a bare number of one or two digits, which is as
 * likely a day or a count as a year (`ca. 70` and `43 v. Chr.` are years), a
 * run of five or more digits without a minus (`19280115`), and what EDTF
 * Level 1 cannot state, such as a qualified unspecified year (`c.177.`) or
 * `1...`.
 */
export function normalizeDate(date: DateLiteral): DateLiteral | undefined {
  if (date.datatype === EDTF) {
    const single = singleDateOf(date.value);
    if (single !== undefined) {
      return single;
    }
    if (isEdtf(date.value)) {
      return date;
    }
  } else if (isValidAs(date.value, date.datatype)) {
    return date;
  }
  return repaired(
    date.value.trim().replace(/\s+/g, ' '),
    SCHEMA_DATE.has(date.datatype) ? date.datatype : undefined,
  );
}

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const XSD_DATE = `${XSD}date`;
const XSD_DATE_TIME = `${XSD}dateTime`;
const XSD_DATE_TIME_STAMP = `${XSD}dateTimeStamp`;
const XSD_G_YEAR = `${XSD}gYear`;
const XSD_G_YEAR_MONTH = `${XSD}gYearMonth`;
const SCHEMA_DATE = new Set([
  'http://schema.org/Date',
  'https://schema.org/Date',
]);
const SCHEMA_DATE_TIME = new Set([
  'http://schema.org/DateTime',
  'https://schema.org/DateTime',
]);

/** An ISO 8601 and XSD year: at least four digits, and no leading zero
 *  beyond four. */
const YEAR = '-?(?:[1-9]\\d{3,}|0\\d{3})';
const TIME_ZONE = '(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))';
const TIME = '(\\d{2}):(\\d{2})(?::(\\d{2})(\\.\\d+)?)?';

const PLAIN_DATE = new RegExp(`^(${YEAR})(?:-(\\d{2})(?:-(\\d{2}))?)?$`);
const XSD_PATTERNS = new Map<string, RegExp>([
  [XSD_G_YEAR, new RegExp(`^(${YEAR})${TIME_ZONE}?$`)],
  [XSD_G_YEAR_MONTH, new RegExp(`^(${YEAR})-(\\d{2})${TIME_ZONE}?$`)],
  [XSD_DATE, new RegExp(`^(${YEAR})-(\\d{2})-(\\d{2})${TIME_ZONE}?$`)],
]);
const HOURS_ONLY_OFFSET = /T[^+-]*[+-]\d{2}$/;
const DATE_TIME = new RegExp(
  `^(${YEAR})-(\\d{2})-(\\d{2})T${TIME}(${TIME_ZONE})?$`,
);

/** Whether a value is valid for its own date datatype. */
function isValidAs(value: string, datatype: string): boolean {
  if (SCHEMA_DATE.has(datatype)) {
    return plainDateOf(value) !== undefined;
  }
  if (
    datatype === XSD_DATE_TIME ||
    datatype === XSD_DATE_TIME_STAMP ||
    SCHEMA_DATE_TIME.has(datatype)
  ) {
    const match = DATE_TIME.exec(value);
    if (match === null) {
      return false;
    }
    const [, year, month, day, hours, minutes, seconds, fraction, zone] = match;
    const isMidnightEnd =
      hours === '24' &&
      minutes === '00' &&
      seconds === '00' &&
      !/[1-9]/.test(fraction ?? '');
    return (
      isCalendarDate(year, month, day) &&
      (Number(hours) < 24 || isMidnightEnd) &&
      Number(minutes) < 60 &&
      Number(seconds ?? 0) < 60 &&
      // XSD requires seconds; schema:DateTime is ISO 8601, which does not.
      (seconds !== undefined || SCHEMA_DATE_TIME.has(datatype)) &&
      (zone !== undefined || datatype !== XSD_DATE_TIME_STAMP)
    );
  }
  const match = XSD_PATTERNS.get(datatype)?.exec(value);
  return match != null && isCalendarDate(match[1], match[2], match[3]);
}

/** A plain ISO 8601 date with reduced precision, as one parsed date. */
interface PlainDate {
  readonly year: string;
  readonly month?: string;
  readonly day?: string;
}

function plainDateOf(value: string): PlainDate | undefined {
  return dateMatching(PLAIN_DATE, value);
}

/** A calendar date in a value, as a pattern’s year, month and day groups
 *  capture it. */
function dateMatching(pattern: RegExp, value: string): PlainDate | undefined {
  const match = pattern.exec(value);
  return match !== null && isCalendarDate(match[1], match[2], match[3])
    ? { year: match[1], month: match[2], day: match[3] }
    : undefined;
}

function isCalendarDate(
  year: string,
  month: string | undefined,
  day: string | undefined,
): boolean {
  if (year === '-0000') {
    return false;
  }
  if (month === undefined) {
    return true;
  }
  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) {
    return false;
  }
  return (
    day === undefined ||
    (Number(day) >= 1 && Number(day) <= daysIn(Number(year), monthNumber))
  );
}

function daysIn(year: number, month: number): number {
  if (month === 2) {
    const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return isLeapYear ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** The XSD datatype of a plain date’s precision. */
function datatypeOf(date: PlainDate): string {
  if (date.day !== undefined) {
    return XSD_DATE;
  }
  return date.month === undefined ? XSD_G_YEAR : XSD_G_YEAR_MONTH;
}

/** An EDTF value that is one plain date, retyped as the XSD type of its
 *  precision. */
function singleDateOf(value: string): DateLiteral | undefined {
  const deepYear = /^Y(-?[1-9]\d{4,})$/.exec(value);
  const plainValue = deepYear === null ? value : deepYear[1];
  const plain = plainDateOf(plainValue);
  if (plain !== undefined) {
    return { value: plainValue, datatype: datatypeOf(plain) };
  }
  // EDTF allows an offset of whole hours, which XSD writes with its minutes.
  const zonedValue = HOURS_ONLY_OFFSET.test(value) ? `${value}:00` : value;
  return isValidAs(zonedValue, XSD_DATE_TIME)
    ? { value: zonedValue, datatype: XSD_DATE_TIME }
    : undefined;
}

/** EDTF’s seasons, which a catalogue does not write: outside `edtf:EDTF`,
 *  `1914-21` is more likely 1914 to 1921, and is left unread. */
const SEASON_PATTERN = '-?\\d{4}-2[1-4]';
const SEASON = new RegExp(`^${SEASON_PATTERN}$`);

/** An EDTF Level 0 or 1 date that may stand in an interval: a plain date with
 *  at most a qualifier. */
const EDTF_INTERVAL_DATE = /^(-?\d{4})(?:-(\d{2})(?:-(\d{2}))?)?([?~%])?$/;

/** What EDTF Level 1 allows only on its own: a season, an unspecified month or
 *  day, or a year with unspecified digits. */
const EDTF_SINGLE_ONLY = new RegExp(
  `^(?:${SEASON_PATTERN}|-?\\d{4}-(?:(?:0[1-9]|1[0-2])-XX|XX(?:-XX)?)|-?\\d{2}(?:\\dX|XX))$`,
);

/**
 * Whether a value is EDTF Level 0 or 1 without a time of day: what
 * SCHEMA-AP-NDE admits as `edtf:EDTF`. An interval may be open (`..`) or
 * unknown (empty) at one end, not both, and must not end before it starts.
 */
function isEdtf(value: string): boolean {
  if (EDTF_SINGLE_ONLY.test(value)) {
    return true;
  }
  const sides = value.split('/');
  if (sides.length === 1) {
    return intervalDateOf(value) !== undefined;
  }
  if (sides.length > 2) {
    return false;
  }
  const [start, end] = sides.map((side) =>
    side === '' || side === '..' ? null : intervalDateOf(side),
  );
  if (
    start === undefined ||
    end === undefined ||
    (start === null && end === null)
  ) {
    return false;
  }
  return (
    start === null ||
    end === null ||
    ordinalOf(start, 1, 1) <= ordinalOf(end, 12, 31)
  );
}

function intervalDateOf(value: string): PlainDate | undefined {
  return dateMatching(EDTF_INTERVAL_DATE, value);
}

/** A date as one sortable number, its missing month and day filled in. */
function ordinalOf(
  date: PlainDate,
  missingMonth: number,
  missingDay: number,
): number {
  return (
    Number(date.year) * 10_000 +
    Number(date.month ?? missingMonth) * 100 +
    Number(date.day ?? missingDay)
  );
}

const CIRCA = /^(?:circa|ca|c)\.? ?(?=\d)/;
const UNCERTAIN = / ?\?$/;
const BEFORE_COMMON_ERA = / ?(?:v\. ?chr\.?|v ?chr|b\.? ?c\.?(?: ?e\.?)?)$/;
const COMMON_ERA = / ?(?:na ?chr\.?|n\. ?chr\.?|a\.? ?d\.?|c\.? ?e\.?)$/;
const YEAR_NOTATION = /^\d{1,4}$/;
/** Two years: shortened after a slash or `of`, in full after a hyphen, which
 *  before a shortened year could also start a month (`1914-12`). */
const YEAR_PAIR = /^(\d{1,4})(?: ?(?:\/| of ) ?(\d{1,4})| ?[-–] ?(\d{4}))$/;
const UNSPECIFIED = /^(?:(\d{2})(?:xx|\.\.)|(\d{3})[x.])$/;
const CENTURY =
  /^(\d{1,2}) ?(?:e|ste|de|st|nd|rd|th)\.?(?: ?(?:eeuw|century|cent\.|c\.|e\.))?$/;

/**
 * A free-text notation read as a date literal, with `keptDatatype` for a
 * plain result that should stay `schema:Date`.
 */
function repaired(
  text: string,
  keptDatatype: string | undefined,
): DateLiteral | undefined {
  const plain = plainDateRepaired(text);
  if (plain !== undefined) {
    return {
      value: [plain.year, plain.month, plain.day].filter(Boolean).join('-'),
      datatype: keptDatatype ?? datatypeOf(plain),
    };
  }
  // An exact date with a time of day or a time zone, under another datatype.
  for (const datatype of [XSD_DATE_TIME, XSD_DATE, XSD_G_YEAR_MONTH]) {
    if (isValidAs(text, datatype)) {
      return { value: text, datatype };
    }
  }
  return (
    notationRepaired(text.toLowerCase(), keptDatatype) ??
    (isEdtf(text) && !SEASON.test(text)
      ? { value: text, datatype: EDTF }
      : undefined)
  );
}

/** A plain date whose month or day is `00`, which catalogues write for an
 *  unknown one, read at the precision it does state. A year of more than four
 *  digits is a deep-time year only with a minus; without one, `19280115` is
 *  more likely a date with its hyphens dropped. */
function plainDateRepaired(text: string): PlainDate | undefined {
  const match = PLAIN_DATE.exec(text);
  if (match === null || /^\d{5,}$/.test(match[1])) {
    return undefined;
  }
  const [, year, month, day] = match;
  if (month === '00') {
    return day === undefined || day === '00' ? { year } : undefined;
  }
  const date = { year, month, day: day === '00' ? undefined : day };
  return isCalendarDate(date.year, date.month, date.day) ? date : undefined;
}

function notationRepaired(
  text: string,
  keptDatatype: string | undefined,
): DateLiteral | undefined {
  let rest = text;
  /** Whether the rest has an affix, which is then removed. */
  const stripped = (affix: RegExp) => {
    const found = affix.test(rest);
    rest = rest.replace(affix, '');
    return found;
  };
  const isApproximate = stripped(CIRCA);
  const isUncertainBeforeEra = stripped(UNCERTAIN);
  const isBeforeCommonEra = stripped(BEFORE_COMMON_ERA);
  const hasEra = stripped(COMMON_ERA) || isBeforeCommonEra;
  // The question mark can stand on either side of the era.
  const isUncertain = stripped(UNCERTAIN) || isUncertainBeforeEra;
  const qualifier =
    isApproximate && isUncertain
      ? '%'
      : isApproximate
        ? '~'
        : isUncertain
          ? '?'
          : '';
  const isQualified = qualifier !== '';

  // A bare number of one or two digits is as likely a day or a count; an era
  // or a circa makes it a year.
  const isYear = (digits: string) =>
    digits.length >= 3 || hasEra || isApproximate;
  if (YEAR_NOTATION.test(rest)) {
    // There is no year 0 in either era.
    if (!isYear(rest) || Number(rest) === 0) {
      return undefined;
    }
    const year = isBeforeCommonEra
      ? yearBeforeCommonEra(Number(rest))
      : yearOf(Number(rest));
    return isQualified
      ? { value: `${year}${qualifier}`, datatype: EDTF }
      : { value: year, datatype: keptDatatype ?? XSD_G_YEAR };
  }
  if (isBeforeCommonEra) {
    return undefined;
  }
  // A plain date with a qualifier, such as `ca. 1606-07`, and a year of four
  // digits, as EDTF Level 1 qualifies it.
  if (isQualified && intervalDateOf(`${rest}${qualifier}`) !== undefined) {
    return { value: `${rest}${qualifier}`, datatype: EDTF };
  }
  const pair = YEAR_PAIR.exec(rest);
  if (pair !== null) {
    return isYear(pair[1]) ? yearPair(pair, qualifier) : undefined;
  }
  // Unspecified digits and centuries cannot be qualified in EDTF Level 1.
  if (isQualified || hasEra) {
    return undefined;
  }
  const unspecified = UNSPECIFIED.exec(rest);
  if (unspecified !== null) {
    const [, century, decade] = unspecified;
    return {
      value: century === undefined ? `${decade}X` : `${century}XX`,
      datatype: EDTF,
    };
  }
  const century = CENTURY.exec(rest);
  if (century !== null) {
    const number = Number(century[1]);
    return number >= 1 && number <= 21
      ? { value: `${String(number - 1).padStart(2, '0')}XX`, datatype: EDTF }
      : undefined;
  }
  return undefined;
}

/**
 * Two years as an interval. A shortened end takes the start’s leading digits,
 * rolling over when it would end before the start (`1599/00` is 1599 to
 * 1600), and only across at most half its range: `1914/12` is no interval
 * of 98 years, nor `1910/99` one of 89.
 */
function yearPair(
  [, startText, shortenedEndText, fullEndText]: RegExpExecArray,
  qualifier: string,
): DateLiteral | undefined {
  const endText = shortenedEndText ?? fullEndText;
  const start = Number(startText);
  let end = Number(endText);
  if (endText.length < startText.length) {
    const scale = 10 ** endText.length;
    end = Math.floor(start / scale) * scale + end;
    if (end < start) {
      end += scale;
    }
    if (end - start > scale / 2) {
      return undefined;
    }
  }
  if (end <= start) {
    return undefined;
  }
  return {
    value: `${yearOf(start)}${qualifier}/${yearOf(end)}${qualifier}`,
    datatype: EDTF,
  };
}

function yearOf(year: number): string {
  return String(year).padStart(4, '0');
}

/** A year before the common era, numbered astronomically: 1 BCE is `0000`. */
function yearBeforeCommonEra(year: number): string {
  const astronomical = year - 1;
  return astronomical === 0 ? '0000' : `-${yearOf(astronomical)}`;
}
