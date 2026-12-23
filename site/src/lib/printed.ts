// A web page printed to PDF wider than the paper loses the ends of its lines (marked CLIPPED by the PDF reader). The
// footer of such a print carries the page's address: the page is read through the site's /api/page, and when it is the
// same document, each cut is filled with the words the page has between the text on either side of it. Plain module:
// site/scripts/regression-test.mjs imports it directly.
import { decodeText } from './decode.ts';
import { htmlBytesToText } from './html.ts';
import { CLIPPED } from './pdftext.ts';

/** What reading the printed page's address gave: the cuts filled from it, or why none was. */
export type Fill = { host: string; kind: 'filled' | 'unreachable' | 'mismatch'; count: number };

/** A page as /api/page gives it: the address it was read from (after redirects), its type and its bytes. */
export type Page = { url: string; type: string; bytes: Uint8Array };
export type GetPage = (address: string) => Promise<Page>;

/** Errors fetchPage throws, as error codes the page has words for. */
const PAGE_ERRORS: Record<string, string> = {
  address: 'page_address',
  page_limit: 'page_limit',
  page_not_html: 'page_not_html',
  page_too_large: 'page_too_large',
};

/** A web page through the site's /api/page. */
export async function fetchPage(address: string, get: typeof fetch = fetch): Promise<Page> {
  let res: Response;
  try {
    res = await get('/api/page?url=' + encodeURIComponent(address), { headers: { 'x-reportcheck': 'page' } });
  } catch {
    throw new Error('page_unreachable');
  }
  // Without the endpoint (a preview of the site), the answer is the site's own page: not the one asked for.
  const url = res.headers.get('x-page-url');
  if (!res.ok || !url) {
    const type = res.ok ? '' : String(((await res.json().catch(() => null)) as { error?: { type?: string } } | null)?.error?.type ?? '');
    throw new Error(PAGE_ERRORS[type] ?? 'page_unreachable');
  }
  return { url, type: res.headers.get('x-page-type') ?? '', bytes: new Uint8Array(await res.arrayBuffer()) };
}

/** The text of a page: HTML as the web page reader reads it, plain text decoded. */
export function pageText(page: Pick<Page, 'type' | 'bytes'>): string {
  return /^\s*text\/plain/i.test(page.type) ? decodeText(page.bytes).text : htmlBytesToText(page.bytes);
}

/** A text without white space and with full-width forms made plain (NFKC), and where each of its units came from. */
function flatten(s: string): { flat: string; at: number[] } {
  let flat = '';
  const at: number[] = [];
  for (let i = 0; i < s.length;) {
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    for (const c of ch.normalize('NFKC'))
      if (!/\s/.test(c)) {
        flat += c;
        for (let k = 0; k < c.length; k++) at.push(i);
      }
    i += ch.length;
  }
  return { flat, at };
}

/** Pieces of the PDF's text, CLIPPED left out, checked against the page to tell it is the same document. */
const PIECE = 20;
/** Share of the pieces the page must have. */
export const SAME_SHARE = 0.8;
/** Characters of text on each side of a cut looked up in the page, and how far after the first the second may be. */
const ANCHOR = [16, 24, 32, 48];
const REACH = 1200;
/** The longest line between two cuts that a fill may pass over (a menu bar printed at the top of a sheet). */
const BRIDGED = 60;

const all = (hay: string, needle: string, from = 0, to = hay.length) => {
  const out: number[] = [];
  for (let k = hay.indexOf(needle, from); k >= 0 && k + needle.length <= to; k = hay.indexOf(needle, k + 1)) out.push(k);
  return out;
};

/** The PDF's text with each cut filled from the page's text: what the page has between the words before the cut and
 *  the words after it, found once and only once. `same` says whether the page is the same document (SAME_SHARE of
 *  the PDF's pieces are in it); when it is not, nothing is filled. */
export function fillCuts(text: string, page: string): { text: string; filled: number; same: boolean } {
  const P = flatten(page);
  const parts = text.split(CLIPPED);
  const flats = parts.map((p) => flatten(p).flat);
  const pieces = flats.flatMap((f) => Array.from({ length: Math.floor(f.length / PIECE) }, (_, k) => f.slice(k * PIECE, (k + 1) * PIECE)));
  const found = pieces.filter((p) => P.flat.includes(p)).length;
  const same = pieces.length > 0 && found >= pieces.length * SAME_SHARE;
  if (!same) return { text, filled: 0, same };
  // The words next to a cut, from its own paragraph: the page may set what follows the paragraph elsewhere (a footer).
  const paragraphs = (s: string) => s.split(/\n\s*\n/).filter((x) => x.trim());
  const before = (k: number) => {
    const own = flatten(paragraphs(parts[k]).pop() ?? '').flat;
    return own.length >= 6 ? own : flats[k];
  };
  const after = (k: number) => {
    const own = flatten(paragraphs(parts[k])[0] ?? '').flat;
    return own.length >= 3 ? own : flats[k];
  };
  let out = parts[0];
  let filled = 0;
  for (let k = 1; k < parts.length; k++) {
    let gap = fillOne(P, page, before(k - 1), after(k));
    if (gap === null && k + 1 < parts.length && flats[k].length <= BRIDGED) {
      // A short line between two cuts that the page does not have there: the site's menu bar a browser prints at the
      // top of each sheet. The words lost at the first cut run on to those after the second, and that line goes.
      const over = fillOne(P, page, before(k - 1), after(k + 1));
      if (over !== null && !flatten(over).flat.includes(flats[k])) {
        gap = over;
        filled++;
        k++;
      }
    }
    if (gap === null) {
      out += CLIPPED + parts[k];
      continue;
    }
    filled++;
    // The page's own spacing at the two ends: the PDF reader starts a paragraph after a cut line, which the page may
    // not have there (a sentence goes on).
    const space = (s: string) => (/\n/.test(s) ? '\n\n' : s ? ' ' : '');
    const lead = /\s$/.test(out) ? '' : space(/^\s*/.exec(gap)![0]);
    const next = parts[k].replace(/^\s+/, '');
    out += lead + gap.trim() + (next ? space(/\s*$/.exec(gap)![0]) : parts[k]) + next;
  }
  return { text: out, filled, same };
}

/** The page's text lost at one cut, or null when it cannot be told: the words before it not found, found in several
 *  places, or not followed closely by the words after it. With no words after it (the end of the text), up to the end
 *  of the page's paragraph. */
function fillOne(P: { flat: string; at: number[] }, page: string, before: string, after: string): string | null {
  const right = after.slice(0, ANCHOR[0]);
  if (before.length < 6 || (right && right.length < 3)) return null;
  for (const size of ANCHOR) {
    const left = before.slice(-size);
    const places = all(P.flat, left)
      .map((k) => k + left.length)
      .map((end) => ({ end, next: right ? all(P.flat, right, end, end + REACH + right.length)[0] : P.flat.length }))
      .filter((p) => p.next !== undefined);
    const lost = places.map(({ end, next }) => {
      // From just after the last character of the words before the cut, spacing included.
      const last = P.at[end - 1];
      const words = page.slice(last + String.fromCodePoint(page.codePointAt(last)!).length, next < P.at.length ? P.at[next] : page.length);
      return right ? words : words.split(/\n\s*\n/)[0];
    });
    // A page may hold its text twice (a copy for printing, say): the same words at every place are still one answer.
    if (lost.length && lost.every((w) => flatten(w).flat === flatten(lost[0]).flat)) return lost[0];
    if (places.length === 0 || left.length === before.length) return null;
  }
  return null;
}

/** A PDF of a printed web page, its cuts filled from the page at the address it printed. The PDF's text as it was when
 *  the page cannot be read or is another document. */
export async function fillFromPage(text: string, address: string, get: GetPage): Promise<{ text: string; fill: Fill }> {
  const host = new URL(address).hostname;
  let page: string;
  try {
    page = pageText(await get(address));
  } catch {
    return { text, fill: { host, kind: 'unreachable', count: 0 } };
  }
  const out = fillCuts(text, page);
  if (!out.same || !out.filled) return { text, fill: { host, kind: 'mismatch', count: 0 } };
  return { text: out.text, fill: { host, kind: 'filled', count: out.filled } };
}

/** The one line that says what reading the printed page's address did. */
export function fillNote(fill: Fill, lang: 'en' | 'zh'): string {
  const { host, count } = fill;
  if (lang === 'zh')
    return fill.kind === 'filled'
      ? `这份 PDF 是打印的网页，行尾被截掉了；已从原网页（${host}）补全 ${count} 处。`
      : fill.kind === 'unreachable'
        ? `这份 PDF 是打印的网页，行尾被截掉了；原网页（${host}）打不开，没有补全。`
        : `这份 PDF 是打印的网页，行尾被截掉了；已读取原网页（${host}），但网页内容和 PDF 对不上，没有补全。`;
  return fill.kind === 'filled'
    ? `This PDF is a printed web page whose line ends were cut off; ${count} were filled in from the original page (${host}).`
    : fill.kind === 'unreachable'
      ? `This PDF is a printed web page whose line ends were cut off; the original page (${host}) could not be opened, so they were not filled in.`
      : `This PDF is a printed web page whose line ends were cut off; the original page (${host}) was read, but it does not match the PDF, so they were not filled in.`;
}

/** A page read by its address as a file, so it is read, kept and read again like one: named by its address, with
 *  the extension its type calls for. */
export function pageFile(page: Page): File {
  const u = new URL(page.url);
  const raw = u.pathname.split('/').filter(Boolean).pop() ?? '';
  let last = raw;
  try {
    last = decodeURIComponent(raw);
  } catch {
    // kept as written
  }
  last = last.replace(/[\/:*?"<>|]+/g, '_');
  const text = /^\s*text\/plain/i.test(page.type);
  const name = `${u.hostname}${last ? ' · ' + last : ''}`;
  const ext = text ? (/\.txt$/i.test(name) ? '' : '.txt') : /\.x?html?$/i.test(name) ? '' : '.html';
  return new File([page.bytes as Uint8Array<ArrayBuffer>], name + ext, { type: text ? 'text/plain' : 'text/html' });
}
