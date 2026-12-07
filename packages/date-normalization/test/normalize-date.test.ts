import edtf, { parse } from 'edtf';
import { describe, expect, it } from 'vitest';
import { normalizeDate, type DateLiteral } from '../src/index.js';

const EDTF = 'http://id.loc.gov/datatypes/edtf/EDTF';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const STRING = `${XSD}string`;
const DATE = `${XSD}date`;
const DATE_TIME = `${XSD}dateTime`;
const DATE_TIME_STAMP = `${XSD}dateTimeStamp`;
const G_YEAR = `${XSD}gYear`;
const G_YEAR_MONTH = `${XSD}gYearMonth`;
const SCHEMA_DATE = 'http://schema.org/Date';
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

/** SCHEMA-AP-NDE 1.12.0’s `_:EdtfShape` pattern (`shacl.ttl`). */
const PROFILE_EDTF =
  /^(-?[0-9]{4}-2[1-4]|-?[0-9]{4}-((0[1-9]|1[0-2])-XX|XX(-XX)?)|-?[0-9]{2}([0-9]X|XX)|Y-?[1-9][0-9]{4,}|-?[0-9]{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?[?~%]?(\/(-?[0-9]{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?[?~%]?|\.\.)?)?|(\.\.)?\/-?[0-9]{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?[?~%]?)$/;

/** SCHEMA-AP-NDE’s `_:EdtfSingleDateShape`: an EDTF value that should have
 *  been a plain date. */
const PROFILE_EDTF_SINGLE_DATE =
  /^(-?[0-9]{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?|Y-?[1-9][0-9]{4,})$/;

/** SCHEMA-AP-NDE’s plain date patterns, per datatype. A time of day or a time
 *  zone falls outside them, and outside the profile’s date properties. */
const PROFILE_PLAIN = new Map([
  [SCHEMA_DATE, /^-?([1-9][0-9]{3,}|0[0-9]{3})(-[0-9]{2}(-[0-9]{2})?)?$/],
  [DATE, /^-?([1-9][0-9]{3,}|0[0-9]{3})-[0-9]{2}-[0-9]{2}$/],
  [G_YEAR_MONTH, /^-?([1-9][0-9]{3,}|0[0-9]{3})-[0-9]{2}$/],
  [G_YEAR, /^-?([1-9][0-9]{3,}|0[0-9]{3})$/],
]);

const text = (value: string): DateLiteral => ({ value, datatype: STRING });

const kept: [string, string][] = [
  ['1606-07-15', DATE],
  ['1606-07-15Z', DATE],
  ['1600-02-29', DATE],
  ['1606', G_YEAR],
  ['-0044', G_YEAR],
  ['-38000', G_YEAR],
  ['1606-07', G_YEAR_MONTH],
  ['1606-07+01:00', G_YEAR_MONTH],
  ['2004-01-01T10:10:10Z', DATE_TIME],
  ['2004-01-01T10:10:10.5', DATE_TIME],
  ['2004-01-01T24:00:00', DATE_TIME],
  ['2004-01-01T10:10:10+05:30', DATE_TIME_STAMP],
  ['1889-06-15', SCHEMA_DATE],
  ['1889', 'https://schema.org/Date'],
  ['2004-01-01T10:10', 'http://schema.org/DateTime'],
  ['1620~', EDTF],
  ['1643?', EDTF],
  ['1620%', EDTF],
  ['1606-07-15/1607', EDTF],
  ['1620~/1625', EDTF],
  ['../1607', EDTF],
  ['1606/..', EDTF],
  ['/1607', EDTF],
  ['1606/', EDTF],
  ['158X', EDTF],
  ['15XX', EDTF],
  ['1606-XX', EDTF],
  ['1606-07-XX', EDTF],
  ['1606-21', EDTF],
];

const retyped: [string, DateLiteral][] = [
  ['1606', { value: '1606', datatype: G_YEAR }],
  ['1606-07', { value: '1606-07', datatype: G_YEAR_MONTH }],
  ['1606-07-15', { value: '1606-07-15', datatype: DATE }],
  ['Y-38000', { value: '-38000', datatype: G_YEAR }],
  ['Y170000', { value: '170000', datatype: G_YEAR }],
  [
    '2004-01-01T10:10:10Z',
    { value: '2004-01-01T10:10:10Z', datatype: DATE_TIME },
  ],
  [
    '2004-01-01T10:10:10+05',
    { value: '2004-01-01T10:10:10+05:00', datatype: DATE_TIME },
  ],
];

const repairs: [DateLiteral, DateLiteral | undefined][] = [
  [
    { value: '1932-00-00', datatype: DATE },
    { value: '1932', datatype: G_YEAR },
  ],
  [
    { value: '1932-05-00', datatype: SCHEMA_DATE },
    { value: '1932-05', datatype: SCHEMA_DATE },
  ],
  [
    { value: '1699', datatype: DATE },
    { value: '1699', datatype: G_YEAR },
  ],
  [
    { value: 'ca. 1699', datatype: SCHEMA_DATE },
    { value: '1699~', datatype: EDTF },
  ],
  [
    { value: '62 na Chr.', datatype: SCHEMA_DATE },
    { value: '0062', datatype: SCHEMA_DATE },
  ],
  [
    { value: ' 1978', datatype: G_YEAR },
    { value: '1978', datatype: G_YEAR },
  ],
  // An exact date under another datatype keeps its time and time zone.
  [
    { value: '2004-01-01T10:10:10Z', datatype: SCHEMA_DATE },
    { value: '2004-01-01T10:10:10Z', datatype: DATE_TIME },
  ],
  [
    { value: '2004-01-01T10:10:10', datatype: STRING },
    { value: '2004-01-01T10:10:10', datatype: DATE_TIME },
  ],
  [
    { value: '2004-01-01T10:10:10Z', datatype: DATE },
    { value: '2004-01-01T10:10:10Z', datatype: DATE_TIME },
  ],
  [
    { value: '1606-07-15Z', datatype: STRING },
    { value: '1606-07-15Z', datatype: DATE },
  ],
  [
    { value: '1606-07+01:00', datatype: STRING },
    { value: '1606-07+01:00', datatype: G_YEAR_MONTH },
  ],
  [{ value: '1606-02-30', datatype: DATE }, undefined],
  [{ value: '1700-02-29', datatype: DATE }, undefined],
  [{ value: '1606-07-32', datatype: DATE }, undefined],
  [{ value: '2004-01-01T25:00:00', datatype: DATE_TIME }, undefined],
  [{ value: '2004-01-01T24:00:00.5', datatype: DATE_TIME }, undefined],
  [
    { value: '2004-01-01T24:00:00.000', datatype: STRING },
    { value: '2004-01-01T24:00:00.000', datatype: DATE_TIME },
  ],
  [{ value: 'XXXX', datatype: EDTF }, undefined],
  [{ value: '2004-01-01T10:60:00', datatype: DATE_TIME }, undefined],
  [{ value: '2004-01-01T10:10', datatype: DATE_TIME }, undefined],
  [
    { value: '2004-01-01T10:10:10', datatype: DATE_TIME_STAMP },
    { value: '2004-01-01T10:10:10', datatype: DATE_TIME },
  ],
  [{ value: '-0000', datatype: G_YEAR }, undefined],
  [{ value: '1607/1606', datatype: EDTF }, undefined],
  [{ value: '../..', datatype: EDTF }, undefined],
  [{ value: '1606/1607/1608', datatype: EDTF }, undefined],
  [{ value: '1950S2', datatype: EDTF }, undefined],
  [
    { value: 'ca. 1620', datatype: EDTF },
    { value: '1620~', datatype: EDTF },
  ],
  [
    { value: 'ca. 1600', datatype: LANG_STRING },
    { value: '1600~', datatype: EDTF },
  ],
];

/**
 * Notations measured in the birth and death dates of the Nederlandse
 * Thesaurus van Auteursnamen and Muziekschatten on 7 December 2026, with an
 * example of each; those marked otherwise were added beside them.
 */
const notations: [string, string, string][] = [
  ['1932-00-00', '1932', G_YEAR],
  ['1932-05-00', '1932-05', G_YEAR_MONTH],
  ['1978 ', '1978', G_YEAR],
  ['678', '0678', G_YEAR],
  ['ca. 1170', '1170~', EDTF],
  ['ca1672', '1672~', EDTF],
  ['c.1170', '1170~', EDTF],
  ['c. 1250', '1250~', EDTF],
  ['ca.1195', '1195~', EDTF],
  ['ca 1595', '1595~', EDTF],
  ['c1588', '1588~', EDTF],
  ['Circa 1588', '1588~', EDTF], // added
  ['ca. 995', '0995~', EDTF],
  ['ca. 70', '0070~', EDTF],
  ['ca. 1606-07', '1606-07~', EDTF], // added
  ['1461 ?', '1461?', EDTF],
  ['1670?', '1670?', EDTF],
  ['648 ?', '0648?', EDTF],
  ['ca. 1834?', '1834%', EDTF], // added
  ['1518/19', '1518/1519', EDTF],
  ['1495/6', '1495/1496', EDTF],
  ['1399/1400', '1399/1400', EDTF],
  ['1599/00', '1599/1600', EDTF], // added
  ['1499/0', '1499/1500', EDTF], // added
  ['457/8', '0457/0458', EDTF],
  ['388/89', '0388/0389', EDTF],
  ['1920 of 1921', '1920/1921', EDTF],
  ['1878-1954', '1878/1954', EDTF],
  ['1914–1918', '1914/1918', EDTF], // added
  ['ca. 1280/85', '1280~/1285~', EDTF],
  ['ca. 1660/5', '1660~/1665~', EDTF],
  ['1936/37 ?', '1936?/1937?', EDTF],
  ['37/41 na Chr.', '0037/0041', EDTF],
  ['ca. 29/33 na Chr.', '0029~/0033~', EDTF],
  ['165X', '165X', EDTF],
  ['16XX', '16XX', EDTF],
  ['19xx', '19XX', EDTF],
  ['19..', '19XX', EDTF],
  ['194.', '194X', EDTF],
  ['17e eeuw', '16XX', EDTF],
  ['17e', '16XX', EDTF],
  ['9e eeuw', '08XX', EDTF],
  ['1e eeuw', '00XX', EDTF], // added
  ['12th century', '11XX', EDTF],
  ['19th', '18XX', EDTF],
  ['19e E.', '18XX', EDTF],
  ['21st century', '20XX', EDTF], // added
  ['361 v. Chr.', '-0360', G_YEAR],
  ['43 v. Chr.', '-0042', G_YEAR],
  ['100 v.Chr.', '-0099', G_YEAR],
  ['221 B.C.', '-0220', G_YEAR],
  ['14 B.C.', '-0013', G_YEAR],
  ['14 BC', '-0013', G_YEAR], // added
  ['1 v. Chr.', '0000', G_YEAR], // added
  ['1250 v. Chr.', '-1249', G_YEAR],
  ['ca. 182 v. Chr.', '-0181~', EDTF],
  ['ca. 25 v. Chr.', '-0024~', EDTF],
  ['361? v. Chr.', '-0360?', EDTF], // added
  ['62 na Chr.', '0062', G_YEAR],
  ['112 na Chr.', '0112', G_YEAR],
  ['8 na Chr.', '0008', G_YEAR],
  ['17 n. Chr.', '0017', G_YEAR],
  ['49 A.D.', '0049', G_YEAR],
  ['ca. 45 na Chr.', '0045~', EDTF],
  ['ca.10 na Chr.', '0010~', EDTF],
  ['235 ? na Chr.', '0235?', EDTF],
  ['1606-07-15/1607', '1606-07-15/1607', EDTF],
  ['1620~', '1620~', EDTF],
  ['1606-XX', '1606-XX', EDTF],
  ['../1607', '../1607', EDTF],
];

const unread = [
  // Chinese dynasties, split on their hyphen into birth and death dates.
  'Qing dynasty (1644',
  'Qianlong-Jiaqing dynasty (1736',
  '1912)',
  '1912) ?',
  '907)',
  '207 B.C.)',
  '220 A.D.)',
  // Vague or relative notations.
  'na 1610',
  'na1682',
  'ná 1773',
  'voor 1721',
  'niet voor 1702',
  'in/na 1532',
  'in of na 1627',
  '1781 of later',
  '1964-',
  '2e helft 17e eeuw',
  'begin 18e eeuw',
  'early 20th century',
  'end 19th',
  'eind 15e',
  // Other calendars.
  '1351 H',
  '1936- (N.S. 1056',
  // A bare number of one or two digits, and a run of five or more.
  '34',
  '34/35',
  '0',
  '19280115',
  '12345',
  // What EDTF Level 1 cannot state, and a century with an era.
  'c.177.',
  'c.15..',
  '1...',
  '147-?',
  'ca. 17e eeuw',
  '1e eeuw v. Chr.',
  '1e eeuw na Chr.',
  '361/360 v. Chr.',
  // A hyphen before a shortened year: a pair, a month or a season.
  '1914-18',
  '1914-21',
  '1914 - 12',
  // Pairs that are no interval.
  '1914/12',
  '1910/99',
  'ca. 19280115',
  '19280?',
  '1495/3',
  '1607/1606',
  // Out of range.
  '22e eeuw',
  '0 na Chr.',
  '0 v. Chr.',
  '1606-02-30',
  '1606-13-01',
  '1932-00-15',
  // Day first.
  '06-04-2017',
  // Junk.
  '?',
  '...',
  '....',
  'z',
  'io',
  '18,.',
  '',
];

describe('normalizeDate', () => {
  it.each(kept)('keeps %s ^^ %s', (value, datatype) => {
    expect(normalizeDate({ value, datatype })).toEqual({ value, datatype });
  });

  it.each(retyped)(
    'retypes %s ^^ edtf:EDTF as a single date',
    (value, expected) => {
      expect(normalizeDate({ value, datatype: EDTF })).toEqual(expected);
    },
  );

  it.each(repairs)('repairs %o', (date, expected) => {
    expect(normalizeDate(date)).toEqual(expected);
  });

  it.each(notations)('reads %j', (value, expected, datatype) => {
    expect(normalizeDate(text(value))).toEqual({ value: expected, datatype });
  });

  it.each(unread)('leaves %j unread', (value) => {
    expect(normalizeDate(text(value))).toBeUndefined();
  });

  describe('gives what SCHEMA-AP-NDE accepts, and is idempotent', () => {
    const outputs: DateLiteral[] = [
      ...kept.map(([value, datatype]) => ({ value, datatype })),
      ...retyped.map(([, expected]) => expected),
      ...repairs.flatMap(([, expected]) =>
        expected === undefined ? [] : [expected],
      ),
      ...notations.map(([, value, datatype]) => ({ value, datatype })),
    ];

    it.each(outputs)('%o', (output) => {
      const { value, datatype } = output;
      if (datatype === EDTF) {
        expect(value).toMatch(PROFILE_EDTF);
        expect(value).not.toMatch(PROFILE_EDTF_SINGLE_DATE);
        expect(() => parse(value, { level: 1 })).not.toThrow();
        expect(() => edtf(value)).not.toThrow();
      } else if (!/T|Z$|[+-]\d{2}:\d{2}$/.test(value)) {
        // Unzoned plain dates; the profile names no schema:DateTime pattern.
        const pattern = PROFILE_PLAIN.get(datatype.replace('https:', 'http:'));
        if (pattern !== undefined) {
          expect(value).toMatch(pattern);
        }
      }
      expect(normalizeDate(output)).toEqual(output);
    });
  });
});
