// edtf ships no types; this covers what the tests use.
declare module 'edtf' {
  /** Parses within the constraints, throwing for a value above `level`. */
  export function parse(
    input: string,
    constraints?: { level?: number },
  ): object;
  /** Builds the date, throwing for an impossible one such as `1606-02-30`. */
  export default function edtf(input: string): { min: number; max: number };
}
