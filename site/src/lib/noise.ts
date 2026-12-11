// Numbers that are not figures a reader would check: parts of dates and times, years and months used as labels,
// codes and IDs, and list numbering. The engine extracts some of them (for example a date in a table cell becomes
// three numbers); the site leaves them out of the marks, the counts and the re-check. Only numbers the rules left
// unresolved are dropped, so nothing the engine matched or found wrong is hidden. Display only: the engine result
// is unchanged. Plain module: site/scripts/noise-test.mjs imports it directly.

export type Noise = 'date' | 'code' | 'list';
type Span = { start: number; end: number; kind: Noise };

const MONTHS =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';

const PATTERNS: [RegExp, Noise][] = [
  // 2025-11-15, 2025/11/15, 2025.11.15, also with spaces around the separators; 2025-11 and 2025/11 without spaces
  [/(?<![\d,.])(?:19|20)\d{2}\s*([-/.])\s*(?:0?[1-9]|1[0-2])\s*\1\s*(?:0?[1-9]|[12]\d|3[01])(?![\d%])/g, 'date'],
  [/(?<![\d,.])(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?![\d%.,/-])/g, 'date'],
  // 2025年11月15日, 2025 年, 11月15日, 11月, 15号
  [/(?:19|20)\d{2}\s*年(?:度)?(?:\s*(?:0?[1-9]|1[0-2])\s*月(?:份)?(?:\s*(?:0?[1-9]|[12]\d|3[01])\s*[日号])?)?/g, 'date'],
  [/(?<![\d,.])(?:0?[1-9]|1[0-2])\s*月(?:份)?(?:\s*(?:0?[1-9]|[12]\d|3[01])\s*[日号])?/g, 'date'],
  // 11/15/2025, 15.11.2025
  [/(?<![\d,.])\d{1,2}([/.])\d{1,2}\1(?:19|20)?\d{2}(?![\d%])/g, 'date'],
  // 10:30, 10:30:15
  [/(?<![\d.])\d{1,2}:\d{2}(?::\d{2})?(?![\d%])/g, 'date'],
  // November 15, 2025 · Nov 15 · 15 November 2025
  [new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'g'), 'date'],
  [new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'g'), 'date'],
  [new RegExp(`\\b(?:${MONTHS})\\.?\\s+(?:19|20)\\d{2}\\b`, 'g'), 'date'],
  // Q3 2025, H1 2025, FY 2025
  [/\b(?:Q[1-4]|H[12]|FY)\s*(?:19|20)\d{2}\b/g, 'date'],
  // Order and phone style numbers: 114-1234567-1234567
  [/(?<![\d,.])\d{2,}(?:-\d{2,}){2,}(?![\d%])/g, 'code'],
  // List numbering at the start of a line: 1. 1、 (1) （一）; 第 3 条
  [/^[ \t>#*|-]*(?:[(（]\s*\d{1,3}\s*[)）]|\d{1,3}\s*[、.．)）](?!\d))/gm, 'list'],
  [/第\s*\d{1,3}\s*[条项章节部分页点款]/g, 'list'],
];

const LABEL = /(?:#|No\.?|编号|单号|订单号|运单号|追踪号|ID|SKU|ASIN|FNSKU|UPC|EAN)\s*[:：]?\s*$/i;

let cache: { text: string; spans: Span[] } | null = null;

/** Dates, times, codes and list numbers in the text. */
export function spansOf(text: string): Span[] {
  if (cache?.text === text) return cache.spans;
  const spans: Span[] = [];
  for (const [re, kind] of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      spans.push({ start: m.index, end: m.index + m[0].length, kind });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  cache = { text, spans };
  return spans;
}

/** Why the number at [start, end) of the report text is not a figure to check, or null when it is one. */
export function noiseOf(text: string, start: number, end: number): Noise | null {
  for (const s of spansOf(text)) if (s.start <= start && end <= s.end) return s.kind;
  // Part of a code that mixes letters and digits: B08XYZ1234, SKU-10293, FY2025
  let a = start;
  let b = end;
  while (a > 0 && /[A-Za-z0-9_-]/.test(text[a - 1])) a--;
  while (b < text.length && /[A-Za-z0-9_-]/.test(text[b])) b++;
  const token = text.slice(a, b);
  if ((a < start || b > end) && (token.match(/[A-Za-z]/g)?.length ?? 0) >= 2 && (token.match(/\d/g)?.length ?? 0) >= 3) return 'code';
  // A long bare digit run, or a number right after an ID label
  const lit = text.slice(start, end);
  if (/^\d{9,}$/.test(lit)) return 'code';
  if (LABEL.test(text.slice(Math.max(0, start - 12), start))) return 'code';
  return null;
}

type ClaimLike = { claim_id: string; location: { start: number; end: number } };
type FindingLike = { claim_id: string; verdict: string };

/** Ids of the unresolved claims that are not figures to check. */
export function noiseIds(text: string, result: { claims: ClaimLike[]; findings: FindingLike[] } | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!result) return out;
  const verdict = new Map(result.findings.map((f) => [f.claim_id, f.verdict]));
  for (const c of result.claims) {
    if (verdict.get(c.claim_id) !== 'unresolved') continue;
    if (noiseOf(text, c.location.start, c.location.end)) out.add(c.claim_id);
  }
  return out;
}
