# @lde/date-normalization

Repair date literals. A date that is valid for its datatype stays as it is. Anything else is read as a catalogue notation (`ca. 1548`, `1710/11`, `17e eeuw`, `361 v. Chr.`) and rewritten as an ISO 8601 date or an EDTF value, following the date rules of SCHEMA-AP-NDE. If the value can’t be read without guessing, you get `undefined`.

## Installation

```sh
npm install @lde/date-normalization
```

```ts
import { normalizeDate } from '@lde/date-normalization';

normalizeDate({
  value: 'ca. 1548',
  datatype: 'http://www.w3.org/2001/XMLSchema#string',
});
// { value: '1548~', datatype: 'http://id.loc.gov/datatypes/edtf/EDTF' }
```

## Documentation

See the [full documentation](https://ldelements.org/reference/date-normalization).
