// Text of an HTML page (including Word's "save as web page"): block elements as paragraphs, table rows as
// tab-separated lines, headings marked with #. Scripts, styles and comments are dropped. Plain module:
// site/scripts/import-test.mjs imports it directly.
import { decodeAs, decodeText, type Encoding } from './decode.ts';

const NAMED: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  times: '×',
  divide: '÷',
  yen: '¥',
  euro: '€',
  pound: '£',
  copy: '©',
  reg: '®',
  deg: '°',
  plusmn: '±',
  permil: '‰',
};
const entities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return NAMED[e.toLowerCase()] ?? m;
  });

/** Decodes the bytes with the charset the page declares when it fits, otherwise by detection. */
function decodeHtml(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const declared = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]?.toLowerCase();
  const map: Record<string, Encoding> = {
    'utf-8': 'utf-8',
    utf8: 'utf-8',
    gb2312: 'gb18030',
    gbk: 'gb18030',
    gb18030: 'gb18030',
    big5: 'big5',
    'utf-16': 'utf-16le',
  };
  const enc = declared ? map[declared] : undefined;
  return (enc && decodeAs(bytes, enc)) ?? decodeText(bytes).text;
}

export const htmlBytesToText = (bytes: Uint8Array) => htmlToText(decodeHtml(bytes));

/** The tables of a page as sheets: some systems export "Excel" files that are really HTML tables. */
export function htmlTables(bytes: Uint8Array): { name: string; rows: string[][] }[] {
  const html = decodeHtml(bytes);
  const cell = (s: string) =>
    entities(s.replace(/<br\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
  return Array.from(html.matchAll(/<table\b[\s\S]*?<\/table>/gi), (t, i) => ({
    name: `表格 ${i + 1}`,
    rows: Array.from(t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi), (r) =>
      Array.from(r[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), (c) => cell(c[1])),
    ),
  })).filter((s) => s.rows.length);
}

export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+/g, ' ') // as a browser shows it: line breaks in the source are spaces
    .replace(
      /<tr\b[\s\S]*?<\/tr>/gi,
      (row) =>
        '\n\n' +
        Array.from(row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), (m) =>
          m[1]
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        ).join('\t') +
        '\n\n',
    )
    .replace(
      /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_, n: string, t: string) =>
        '\n\n' +
        '#'.repeat(Math.min(Number(n), 3)) +
        ' ' +
        t
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim() +
        '\n\n',
    )
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(
      /<\/?(p|div|li|ul|ol|table|section|article|blockquote|pre|header|footer|main|nav|aside|dd|dt|dl|figure|figcaption|caption|h[1-6])\b[^>]*>/gi,
      '\n\n',
    )
    .replace(/<[^>]+>/g, '');
  s = entities(s).replace(/[  \r\f\v]+/g, ' ');
  // A page may hold its text twice, one copy for small screens that style sheets hide on large ones: a long paragraph
  // the same, word for word, as one before it is that copy. Table rows and short lines (a unit, a source) may repeat.
  const seen = new Set<string>();
  return (
    s
      .split('\n')
      .map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ''))
      .join('\n')
      .split(/\n{2,}/)
      .filter((para) => {
        const key = para.replace(/\s+/g, '');
        if (key.length < REPEATED || para.includes('\t')) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .join('\n\n')
      .trim() + '\n'
  );
}

/** The shortest paragraph dropped when it repeats one before it. */
const REPEATED = 20;
