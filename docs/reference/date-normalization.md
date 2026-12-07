# @lde/date-normalization

Repair date literals. A date that is already valid for its datatype is left as it is. Anything else is read as a catalogue notation (`ca. 1548`, `1710/11`, `17e eeuw`, `361 v. Chr.`) and rewritten as an ISO 8601 date or an [EDTF](https://www.loc.gov/standards/datetime/) value. If the value can’t be read without guessing, you get `undefined`.

```ts
import { normalizeDate } from '@lde/date-normalization';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

normalizeDate({ value: '2004-01-01T10:10:10Z', datatype: `${XSD}dateTime` });
// unchanged

normalizeDate({ value: 'ca. 1548', datatype: `${XSD}string` });
// { value: '1548~', datatype: 'http://id.loc.gov/datatypes/edtf/EDTF' }

normalizeDate({ value: '1932-00-00', datatype: `${XSD}date` });
// { value: '1932', datatype: 'http://www.w3.org/2001/XMLSchema#gYear' }

normalizeDate({ value: 'Qing dynasty (1644', datatype: `${XSD}string` });
// undefined
```

The output follows the date rules of [SCHEMA-AP-NDE](https://docs.nde.nl/schema-profile/) 1.12.0. A single date is a plain ISO 8601 date, which more consumers understand. It is typed by its precision (`xsd:gYear`, `xsd:gYearMonth` or `xsd:date`), or stays `schema:Date` if it was. Only an interval, a qualified date or a date with unspecified digits is typed `edtf:EDTF`, and only at EDTF Level 0 or 1.

## Installation

```sh
npm install @lde/date-normalization
```

## What stays as it is

A value that is valid for its own datatype comes back unchanged, with times of day and time zones:

- `xsd:date`, `xsd:dateTime`, `xsd:dateTimeStamp`, `xsd:gYear`, `xsd:gYearMonth`
- `schema:Date` and `schema:DateTime`, with either `http:` or `https:`
- `edtf:EDTF` at Level 0 or 1, without a time of day

Valid means valid on the calendar too: `1700-02-29` is not, because 1700 was no leap year.

An `edtf:EDTF` value that is just one plain date (`1606`, `Y-38000`) is retyped as the XSD type of its precision, as the profile asks.

## What it repairs

A value with any other datatype (`xsd:string`, a language-tagged string) is read as a notation, and so is a value that is invalid for its own. An exact date with a time of day or a time zone keeps it, and is typed `xsd:dateTime`, `xsd:date` or `xsd:gYearMonth`: `2004-01-01T10:10:10Z` typed `schema:Date` becomes an `xsd:dateTime`.

Most notations below come from the birth and death dates of two Dutch person thesauri, measured in December 2026. In the Nederlandse Thesaurus van Auteursnamen (NTA), the 200 most common notations that are not ISO 8601 cover 37577 of its 1044747 dates. Taking one example per notation, the package reads 32522 of those (86%). In Muziekschatten it reads 4875 of the 5042 dates that are not plain years (97%). A few forms were added beside the measured ones, such as `circa 1548` and `ca. 1834?`.

| Notation                                       | Result                 |
| ---------------------------------------------- | ---------------------- |
| `1932-00-00`, `1932-05-00`                     | `1932`, `1932-05`      |
| `678`                                          | `0678`                 |
| `ca. 1548`, `c.1548`, `ca1548`, `circa 1548`   | `1548~`                |
| `1834?`, `1834 ?`                              | `1834?`                |
| `ca. 1834?`                                    | `1834%`                |
| `1710/11`, `1495/6`, `1599/00`, `1920 of 1921` | `1710/1711` and so on  |
| `1878-1954`                                    | `1878/1954`            |
| `ca. 1280/85`                                  | `1280~/1285~`          |
| `16XX`, `19xx`, `19..`, `194.`                 | `16XX`, `19XX`, `194X` |
| `17e eeuw`, `17e`, `17th century`, `17th`      | `16XX`                 |
| `361 v. Chr.`, `221 B.C.`                      | `-0360`, `-0220`       |
| `ca. 182 v. Chr.`                              | `-0181~`               |
| `62 na Chr.`, `62 A.D.`                        | `0062`                 |

Some of these are judgment calls:

- **A pair of years is an interval.** In a catalogue, `1710/11` means 1710 or 1711, but EDTF Level 1 has no way to say ‘one of these’. The interval `1710/1711` is the closest it gets.
- **A shortened end rolls over only across a short span.** `1599/00` is 1599 to 1600, but `1914/12` is no interval of 98 years and gives `undefined`.
- **After a hyphen, only a full year makes a pair.** `1878-1954` is 1878 to 1954, and `1914-11` is November 1914. `1914-18` and `1914-21` give `undefined`: they could be a pair, an invalid month, or for `1914-21` EDTF’s spring of 1914. None of the measured data used the short form.
- **A century is its hundreds.** `17e eeuw` becomes `16XX`, the 1600s, which is one year off the strict 1601 to 1700.
- **Years before the common era count astronomically,** as ISO 8601 and the profile do: 1 BCE is `0000` and 361 BCE is `-0360`.
- **A bare one- or two-digit number is no year.** It is as likely a day or a count. With an era or a circa it is: `43 v. Chr.` and `ca. 70` are read.

## What gives `undefined`

A value is read whole or not at all. No character is dropped to make it fit, so `1912)` stays unread. In the NTA, about 1700 persons have a Chinese dynasty’s range as their dates, split on the hyphen into a birth date `Qing dynasty (1644` and a death date `1912)`.

The package also gives `undefined` for:

- before and after (`voor 1721`, `na 1610`, `niet voor 1702`). EDTF Level 1 can only state them as an open interval, which says something else, and the profile does not accept Level 2.
- parts of a century (`2e helft 17e eeuw`, `begin 18e eeuw`, `early 20th century`), whose bounds would be invented.
- other calendars (`1351 H`).
- a run of five or more digits without a minus (`19280115`), which is more likely a date with its hyphens dropped than a year.
- what EDTF Level 1 cannot state, such as a qualified unspecified year (`c.177.`) or a century before the common era.
- impossible dates (`1606-02-30`) and intervals that end before they start.
