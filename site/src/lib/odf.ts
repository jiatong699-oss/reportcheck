// OpenDocument files (LibreOffice, WPS and Word can save them): text of an .odt document, and worksheets of an .ods
// spreadsheet read like an Excel workbook. Plain module: site/scripts/import-test.mjs imports it directly.
import { readEntry } from './zip.ts';
import { plain, tidy, unescape, type Sheet } from './xlsx.ts';

const MAX_CELLS = 300_000;
const all = (text: string, re: RegExp) => Array.from(text.matchAll(re));
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

async function content(buf: Uint8Array, code: string): Promise<string> {
  const b = await readEntry(buf, 'content.xml');
  if (!b) throw new Error(code);
  return new TextDecoder().decode(b);
}

/** Inline ODF text to plain text: spaces, tabs and line breaks kept, other markup dropped. */
function inline(xml: string): string {
  return unescape(
    xml
      .replace(/<text:s\b[^>]*?(?:\/>|>[\s\S]*?<\/text:s>)/g, (m) => ' '.repeat(Number(attr(m, 'text:c') ?? 1)))
      .replace(/<text:tab\b[^>]*\/>/g, '\t')
      .replace(/<text:line-break\b[^>]*\/>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  );
}

const cellText = (cell: string) =>
  all(cell, /<text:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:p>)/g)
    .map((m) => inline(m[1] ?? ''))
    .join(' ')
    .trim();

export async function odtToText(file: Uint8Array): Promise<string> {
  let xml = await content(file, 'odt_unreadable');
  const body = /<office:text\b[^>]*>([\s\S]*)<\/office:text>/.exec(xml)?.[1];
  if (body === undefined) throw new Error('odt_unreadable');
  xml = body
    .replace(/<text:note\b[\s\S]*?<\/text:note>/g, '')
    .replace(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g, '')
    // A table row becomes one paragraph with its cells separated by tabs.
    .replace(/<table:table-row\b[\s\S]*?<\/table:table-row>/g, (row) => {
      const cells = all(row, /<table:table-cell\b[^>]*?(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g).map((m) => cellText(m[1] ?? ''));
      return '<text:p>' + cells.join('\t').replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text:p>';
    });
  const out: string[] = [];
  for (const m of all(xml, /<text:(h|p)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text:\1>)/g)) {
    const text = inline(m[3] ?? '').trim();
    if (!text) continue;
    const level = m[1] === 'h' ? Number(attr(m[2], 'text:outline-level') ?? 1) : 0;
    out.push(level ? '#'.repeat(Math.min(level, 3)) + ' ' + text : text);
  }
  return out.join('\n\n') + '\n';
}

function odsValue(tag: string, inner: string): string {
  const type = attr(tag, 'office:value-type');
  if (type === 'float' || type === 'currency') return plain(Number(attr(tag, 'office:value')));
  if (type === 'percentage') return plain(Number(attr(tag, 'office:value')) * 100) + '%';
  if (type === 'date') {
    const v = attr(tag, 'office:date-value') ?? '';
    const [d, t] = v.split('T');
    return t && !/^00:00(:00)?(\.0+)?$/.test(t) ? `${d} ${t.slice(0, t.endsWith(':00') ? 5 : 8)}` : d;
  }
  if (type === 'time') {
    const m = /PT(\d+)H(\d+)M(\d+)/.exec(attr(tag, 'office:time-value') ?? '');
    return m ? `${m[1].padStart(2, '0')}:${m[2].padStart(2, '0')}${Number(m[3]) ? ':' + m[3].padStart(2, '0') : ''}` : cellText(inner);
  }
  if (type === 'boolean') return attr(tag, 'office:boolean-value') === 'true' ? 'TRUE' : 'FALSE';
  return cellText(inner);
}

export async function odsSheets(file: Uint8Array): Promise<Sheet[]> {
  const xml = await content(file, 'xlsx_unreadable');
  let cells = 0;
  const sheets: Sheet[] = [];
  for (const t of all(xml, /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    const rows: string[][] = [];
    for (const r of all(t[2], /<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const row: string[] = [];
      let empty = 0; // empty cells seen but not written: runs at the end of a row pad it to the sheet edge
      for (const c of all(r[2] ?? '', /<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
        const value = odsValue(c[1], c[2] ?? '');
        const repeat = Math.max(1, Number(attr(c[1], 'table:number-columns-repeated') ?? 1));
        if (value === '') {
          empty += repeat;
          continue;
        }
        const n = Math.min(empty, 1000) + Math.min(repeat, 1000);
        cells += n;
        if (cells > MAX_CELLS) throw new Error('xlsx_too_large');
        for (let k = 0; k < Math.min(empty, 1000); k++) row.push('');
        for (let k = 0; k < Math.min(repeat, 1000); k++) row.push(value);
        empty = 0;
      }
      const repeat = Math.max(1, Number(attr(r[1], 'table:number-rows-repeated') ?? 1));
      const filled = row.some((x) => x.trim() !== '');
      for (let k = 0; k < (filled ? Math.min(repeat, 10000) : 1); k++) rows.push([...row]);
    }
    sheets.push({ name: unescape(attr(t[1], 'table:name') ?? ''), rows: tidy(rows) });
  }
  if (!sheets.length) throw new Error('xlsx_unreadable');
  return sheets;
}
