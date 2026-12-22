// The same figure written differently in two places of a report. Two numbers are the same figure when they were
// traced to the same calculation; they conflict when no single value rounds to both. Which one is wrong follows from
// the data, not from this module. Plain module: site/scripts/fault-test.mjs imports it directly.
import type { Claim, Exact, Finding } from '../types';

export type Place = { id: string; literal: string; verdict: string };
export type Conflict = { places: Place[] };

type Frac = [bigint, bigint];
const frac = (e: Exact): Frac => [BigInt(e.numerator), BigInt(e.denominator)];
const abs = (x: bigint) => (x < 0n ? -x : x);

/** What a number was traced to, independent of how the report words it; null when it was not traced. */
export function source(f: Finding): string | null {
  const sorted = (xs: unknown[] = []) => xs.map((x) => JSON.stringify(x)).sort();
  if (f.book?.add) {
    const side = (terms = f.book!.add!) =>
      sorted(
        terms.map((t) => [
          t.sign,
          t.table,
          t.function,
          t.column,
          sorted(t.filters.map((x) => ('values' in x ? [x.column, [...x.values].sort()] : x))),
        ]),
      );
    // An amount and a change over the same terms, or one converted and one not, are different figures.
    return JSON.stringify(['book', side(), side(f.book.divide_by ?? []), f.book.kind ?? 'amount', f.book.convert ?? null]);
  }
  const r = f.resolution;
  if (!r?.operation || !r.metric) return null;
  // A period named as a filter or as the period of a total is the same period.
  return JSON.stringify([
    r.operation,
    r.metric,
    sorted([...(r.filters ?? []), ...(r.period ? [r.period] : [])]),
    r.base ?? null,
    r.end ?? null,
    sorted(r.parts),
    r.total ?? null,
  ]);
}

/** The value as written, with its sign: "fell by 6%" is −6%. */
function written(c: Claim, f: Finding): { value: Frac; half: Frac } | null {
  if (!f.reported?.exact || !f.precision?.effective_quantum) return null;
  const [n, d] = frac(f.reported.exact);
  const [qn, qd] = frac(f.precision.effective_quantum);
  return { value: [c.direction === 'decrease' && n > 0n ? -n : n, d], half: [qn, qd * 2n] };
}

/** Whether some value rounds to both numbers. */
function compatible(a: { value: Frac; half: Frac }, b: { value: Frac; half: Frac }): boolean {
  const [n, d] = [abs(a.value[0] * b.value[1] - b.value[0] * a.value[1]), a.value[1] * b.value[1]];
  const [hn, hd] = [a.half[0] * b.half[1] + b.half[0] * a.half[1], a.half[1] * b.half[1]];
  return n * hd <= hn * d;
}

export function conflicts(claims: Claim[], findings: Finding[]): Conflict[] {
  const byId = new Map(findings.map((f) => [f.claim_id, f]));
  const groups = new Map<string, { place: Place; at: NonNullable<ReturnType<typeof written>> }[]>();
  for (const c of claims) {
    const f = byId.get(c.claim_id);
    const key = f && source(f);
    const at = f && key ? written(c, f) : null;
    // An approximate number or a bound ("about", "more than") does not contradict an exact one.
    if (!f || !key || !at || (c.approximation ?? 'none') !== 'none' || (c.comparator ?? 'eq') !== 'eq') continue;
    groups.set(key, [...(groups.get(key) ?? []), { place: { id: c.claim_id, literal: c.literal, verdict: f.verdict }, at }]);
  }
  return (
    [...groups.values()]
      // Numbers that each agree with the data do not contradict one another, whatever they were traced to.
      .filter((g) => g.some((x) => x.place.verdict !== 'match'))
      .filter((g) => g.some((a, i) => g.slice(i + 1).some((b) => !compatible(a.at, b.at))))
      .map((g) => ({ places: g.map((x) => x.place) }))
  );
}
