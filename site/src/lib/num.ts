// Display-only formatting of the engine's exact fractions. No verdict logic lives here.
import type { Exact } from '../types';

const abs = (x: bigint) => (x < 0n ? -x : x);

/** Rounds n/d half away from zero to `dp` decimals; returns the decimal string and whether it was exact. */
export function fracToFixed(n: bigint, d: bigint, dp: number): { text: string; exact: boolean } {
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const neg = n < 0n;
  const scale = 10n ** BigInt(dp);
  const scaled = abs(n) * scale;
  let q = scaled / d;
  const r = scaled % d;
  if (r * 2n >= d) q += 1n;
  let s = q.toString().padStart(dp + 1, '0');
  if (dp > 0) s = s.slice(0, -dp) + '.' + s.slice(-dp);
  const zero = q === 0n;
  return { text: (neg && !zero ? '-' : '') + s, exact: r === 0n };
}

export function groupThousands(s: string): string {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [i, f] = body.split('.');
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '−' : '') + g + (f !== undefined ? '.' + f : '');
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** Formats an exact value with up to `maxDp` decimals, trimming trailing zeros; marks approximations with ≈. */
export function formatExact(e: Exact, opts: { multiply?: number; maxDp?: number; minDp?: number } = {}): { text: string; exact: boolean } {
  const mult = BigInt(opts.multiply ?? 1);
  const n = BigInt(e.numerator) * mult;
  const d = BigInt(e.denominator);
  const maxDp = opts.maxDp ?? 4;
  const r = fracToFixed(n, d, maxDp);
  let text = trimZeros(r.text);
  if (opts.minDp && opts.minDp > 0) {
    const [i, f = ''] = text.split('.');
    text = i + '.' + f.padEnd(opts.minDp, '0');
  }
  return { text: groupThousands(text), exact: r.exact };
}

const CURRENCY_PREFIX: Record<string, string> = { USD: '$', AUD: 'A$', CAD: 'C$', NZD: 'NZ$', SGD: 'S$', HKD: 'HK$', EUR: '€', GBP: '£' };

export function decimalsOf(literal: string): number {
  const m = literal.replace(/,/g, '').match(/\d+\.(\d+)/);
  return m ? m[1].length : 0;
}

/** Formats a value in a column/result unit for display. ratio → percent. */
// Magnitude words a number may be written with, largest first: 5000.0 亿元 is 5000 × 10^8 yuan.
const MAGNITUDE: [string, bigint][] = [
  ['万亿', 10n ** 12n],
  ['千亿', 10n ** 11n],
  ['亿', 10n ** 8n],
  ['千万', 10n ** 7n],
  ['百万', 10n ** 6n],
  ['万', 10n ** 4n],
];

/** What follows a number as the report writes it (5000.0 亿元 → "亿元"), and how many base units its magnitude word
 *  stands for (10^8), so a value can be shown the way the report shows it. Factor 1 and no words for a plain number. */
export function writtenUnit(literal: string): { factor: bigint; suffix: string } {
  const suffix = (/^[-+−]?[$€£¥]?\s*[\d,]*\.?\d+\s*(.*)$/.exec(literal.trim())?.[1] ?? '').trim();
  const word = MAGNITUDE.find(([w]) => suffix.startsWith(w));
  return { factor: word ? word[1] : 1n, suffix: suffix.startsWith('%') ? '' : suffix };
}

/** A value in the report's own unit: 501500000000 yuan → "5,015 亿元" for a number written in 亿元. */
export function inWritten(e: Exact, literal: string, dp = Math.max(decimalsOf(literal) + 1, 1)): string {
  const { factor, suffix } = writtenUnit(literal);
  const f = formatExact({ numerator: e.numerator, denominator: (BigInt(e.denominator) * factor).toString() }, { maxDp: dp });
  return (f.exact ? '' : '≈ ') + f.text + (suffix ? ' ' + suffix : '');
}

export function formatInUnit(
  e: Exact,
  unit: string | undefined,
  kind: 'value' | 'relative_change' | 'rate_difference' | string,
  refDp = 0,
): string {
  if (unit === 'ratio') {
    const dp = Math.max(refDp + 2, 2);
    const f = formatExact(e, { multiply: 100, maxDp: dp });
    const suffix = kind === 'rate_difference' ? ' pp' : '%';
    return (f.exact ? '' : '≈') + f.text + suffix;
  }
  const f = formatExact(e, { maxDp: Math.max(refDp + 2, 2) });
  const prefix = unit && CURRENCY_PREFIX[unit];
  const body = (f.exact ? '' : '≈') + (prefix ? (f.text.startsWith('−') ? '−' + prefix + f.text.slice(1) : prefix + f.text) : f.text);
  return body;
}

/** A raw CSV cell with thousands grouping when it is a plain number. */
export function formatRaw(raw: string): string {
  return /^-?\d+(\.\d+)?$/.test(raw) ? groupThousands(raw) : raw;
}

/** A number as the report writes it: the literal and a sign right after it that the reader leaves out of the literal
 *  (‰ in "差错率为2.3‰"), so a list never shows 2.3 for 2.3‰. */
export function writtenLiteral(text: string, literal: string, end: number): string {
  const sign = /^[‰‱℃]/.exec(text.slice(end, end + 1))?.[0];
  return sign && !literal.endsWith(sign) ? literal + sign : literal;
}
