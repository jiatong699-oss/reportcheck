// Why a number stays unsettled after the automatic re-check. Nothing here asks the person to decide:
//   unclear  – the re-check found readings that each pick one data row, but the text does not say which one is meant,
//              so no verdict is given; the readings are shown as the reason
//   notfound – the re-check found no reading that picks a data row: the data does not cover this number
//   review   – not re-checked yet, or held for a reason a re-check does not address (units, precision, …)
// Repeats of the same number in one paragraph with the same outcome are shown once. Display only: verdicts come
// from the engine. Plain module: site/scripts/review-test.mjs imports it directly.

export type Step = { action: any; result?: any };
export type EpisodeLike = { steps: Step[]; end: string; labels?: Record<string, string> };
export type ItemLike = { id: string; reported: string; verdict: string; line: number; short: string; finding: { reason_code: string } };
export type Bucket = 'unclear' | 'notfound' | 'review';
export type Reading = { mapping: any; agrees: boolean | null; text: string };

const REF = /\b[A-Z]_[A-Z]+(?:_[A-Z]+)?\b/g;
const named = (s: string, labels?: Record<string, string>) => (labels ? s.replace(REF, (m) => labels[m] ?? m) : s);
const OPS: Record<string, [string, string]> = {
  value: ['value', '数值'],
  diff: ['difference', '差值'],
  pct_change: ['change', '增幅'],
  sum: ['total', '合计'],
  share: ['share', '占比'],
};

/** One reading in words, with the data's own column and value names. */
export function describe(mapping: any, labels: Record<string, string> | undefined, lang: 'en' | 'zh'): string {
  const m = mapping ?? {};
  const op = OPS[m.operation]?.[lang === 'zh' ? 1 : 0] ?? String(m.operation ?? '');
  const sep = lang === 'zh' ? '、' : ', ';
  const parts: string[] = [op];
  if (m.metric) parts.push(m.metric);
  const scope = [...(m.entity ?? []), ...(m.filters ?? [])].filter(Boolean);
  if (scope.length) parts.push(scope.join(sep));
  if (m.parts?.length) parts.push((lang === 'zh' ? '加总 ' : 'adding ') + m.parts.join(lang === 'zh' ? ' + ' : ' + '));
  if (m.total) parts.push((lang === 'zh' ? '占 ' : 'of ') + m.total);
  const periods = [m.period_a ?? m.base, m.period_b ?? m.end].filter(Boolean);
  if (periods.length) parts.push(periods.join(' → '));
  else if (m.period) parts.push(m.period);
  return named(parts.join(' · '), labels);
}

/** The readings the re-check tested that each pick exactly one data row, without repeats. */
export function readingsOf(ep: EpisodeLike | undefined, lang: 'en' | 'zh'): Reading[] {
  if (!ep) return [];
  const out: Reading[] = [];
  const seen = new Set<string>();
  for (const s of ep.steps ?? []) {
    if (s.action?.action !== 'test' || !Array.isArray(s.action.mappings) || !Array.isArray(s.result?.results)) continue;
    for (const r of s.result.results) {
      const mapping = s.action.mappings[r?.index];
      if (!mapping || r.selects_one_row !== true) continue;
      const key = JSON.stringify(mapping);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ mapping, agrees: typeof r.agrees === 'boolean' ? r.agrees : null, text: describe(mapping, ep.labels, lang) });
    }
  }
  // Readings that agree with the report first: the likelier ones.
  return out.sort((a, b) => Number(b.agrees === true) - Number(a.agrees === true));
}

export function bucketOf(item: ItemLike, ep: EpisodeLike | undefined, lang: 'en' | 'zh' = 'zh'): Bucket | null {
  if (item.verdict !== 'unresolved') return null;
  if (!ep || ep.end === 'submitted') return 'review';
  return readingsOf(ep, lang).length ? 'unclear' : 'notfound';
}

export type Group<T> = { lead: T; repeats: T[] };

/** Same number, same paragraph, same outcome: one row, with the other places listed. */
export function groupRepeats<T extends ItemLike>(
  items: T[],
  key: (i: T) => string = (i) => `${i.line}|${i.reported}|${i.verdict}|${i.short}|${i.finding.reason_code}`,
): Group<T>[] {
  const groups = new Map<string, Group<T>>();
  for (const i of items) {
    const k = key(i);
    const g = groups.get(k);
    if (g) g.repeats.push(i);
    else groups.set(k, { lead: i, repeats: [] });
  }
  return [...groups.values()];
}
