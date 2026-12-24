// A web page printed to PDF wider than the paper loses the ends of its lines (marked CLIPPED by the PDF reader). The
// lost words are looked for first in the file itself (a heading or a sentence it prints again in full elsewhere), then
// in the page it was printed from: the address in its footer, or, without one, the page a web search finds by its
// title and first lines. A page is read through the site's /api/page, and used only when it is the same document.
// Plain module: site/scripts/regression-test.mjs imports it directly.
import { decodeText } from './decode.ts';
import { htmlBytesToText } from './html.ts';
import { CLIPPED } from './pdftext.ts';

/** What filling a printed web page's cut lines gave: how many were filled from the file itself and how many from the
 *  page, the page that filled them (read again when the check is made new), how many are left and why. */
export type Fill = {
  own: number;
  page: number;
  left: number;
  host?: string;
  url?: string;
  why?: 'unreachable' | 'mismatch' | 'not_found' | 'no_search';
};
/** The kind of Fill checks saved before the file itself was looked at. */
export type OldFill = { host: string; kind: 'filled' | 'unreachable' | 'mismatch'; count: number };

/** What the PDF tells of the page it was printed from. */
export type Hints = { name: string; address?: string; title?: string; site?: string };
/** Addresses of pages that may be the one a PDF was printed from, best first, found by a web search. */
export type Search = (q: Hints & { lines: string }) => Promise<string[]>;
/** How to find and read the page: a page it was found at before, a search, and the reader (the site's /api/page). */
export type Look = { url?: string; search?: Search; get?: GetPage };

/** A page as /api/page gives it: the address it was read from (after redirects), its type and its bytes. */
export type Page = { url: string; type: string; bytes: Uint8Array };
export type GetPage = (address: string) => Promise<Page>;

/** The reasons fetchPage throws, by the error /api/page gave. */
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
 *  the words after it, the same at every place they are found. `same` says whether the page is the same document
 *  (SAME_SHARE of the PDF's pieces are in it); when it is not, nothing is filled. With `own`, the page is the PDF's
 *  text itself, and a cut is filled from another place that prints the same words around it in full (see fillOne). */
export function fillCuts(text: string, page: string, own = false): { text: string; filled: number; same: boolean } {
  const P = flatten(page);
  const parts = text.split(CLIPPED);
  const flats = parts.map((p) => flatten(p).flat);
  const pieces = flats.flatMap((f) => Array.from({ length: Math.floor(f.length / PIECE) }, (_, k) => f.slice(k * PIECE, (k + 1) * PIECE)));
  const found = pieces.filter((p) => P.flat.includes(p)).length;
  const same = own || (pieces.length > 0 && found >= pieces.length * SAME_SHARE);
  if (!same) return { text, filled: 0, same };
  // The words next to a cut, from its own paragraph: the page may set what follows the paragraph elsewhere (a footer).
  const paragraphs = (s: string) => s.split(/\n\s*\n/).filter((x) => x.trim());
  const before = (k: number) => {
    const mine = flatten(paragraphs(parts[k]).pop() ?? '').flat;
    return mine.length >= 6 ? mine : flats[k];
  };
  const after = (k: number) => {
    const mine = flatten(paragraphs(parts[k])[0] ?? '').flat;
    return mine.length >= 3 ? mine : flats[k];
  };
  let out = parts[0];
  let filled = 0;
  for (let k = 1; k < parts.length; k++) {
    let gap = fillOne(P, page, before(k - 1), after(k), own);
    if (gap === null && k + 1 < parts.length && flats[k].length <= BRIDGED) {
      // A short line between two cuts that the page does not have there: the site's menu bar a browser prints at the
      // top of each sheet. The words lost at the first cut run on to those after the second, and that line goes.
      const over = fillOne(P, page, before(k - 1), after(k + 1), own);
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

/** Within the file itself, the shortest words looked up on each side of a cut: two places that merely share a phrase
 *  must not fill each other. */
const OWN_ANCHOR = [16, 8];

/** The page's text lost at one cut, or null when it cannot be told: the words before it not found, found in several
 *  places that disagree, or not followed closely by the words after it. With no words after it (the end of the text),
 *  up to the end of the page's paragraph. With `own` (the page is the file itself), only places that print the lost
 *  words in full count (no cut of their own, the cut place among them) and the words stay within one paragraph. */
function fillOne(P: { flat: string; at: number[] }, page: string, before: string, after: string, own = false): string | null {
  const right = after.slice(0, ANCHOR[0]);
  if (before.length < (own ? OWN_ANCHOR[0] : 6) || (right && right.length < 3) || (own && right.length < OWN_ANCHOR[1])) return null;
  for (const size of ANCHOR) {
    const left = before.slice(-size);
    const places = all(P.flat, left)
      .map((k) => k + left.length)
      .map((end) => ({ end, next: right ? all(P.flat, right, end, end + REACH + right.length)[0] : P.flat.length }))
      .filter((p) => p.next !== undefined);
    const lost = places
      .map(({ end, next }) => {
        // From just after the last character of the words before the cut, spacing included.
        const last = P.at[end - 1];
        const words = page.slice(
          last + String.fromCodePoint(page.codePointAt(last)!).length,
          next < P.at.length ? P.at[next] : page.length,
        );
        return right ? words : words.split(/\n\s*\n/)[0];
      })
      .filter((w) => !own || (!w.includes(CLIPPED) && !/\n\s*\n/.test(w.trim()) && w.trim() !== ''));
    // A page may hold its text twice (a copy for printing, say): the same words at every place are still one answer.
    if (lost.length && lost.every((w) => flatten(w).flat === flatten(lost[0]).flat)) return lost[0];
    if (lost.length === 0 || left.length === before.length) return null;
  }
  return null;
}

/** How many cuts a text has. */
export const cutsOf = (text: string) => text.split(CLIPPED).length - 1;
/** Candidates from a search that are read to find the page. */
export const CANDIDATES = 3;

/** A PDF of a printed web page with its cuts filled: first from the file itself, then from the page it was printed
 *  from (the one found before, the address in its footer, or the pages a search finds, best first). A page is used
 *  only when it is the same document and fills a cut; the PDF's text is kept as it is otherwise. */
export async function fillPrinted(text: string, hints: Hints, look: Look = {}): Promise<{ text: string; fill: Fill }> {
  const self = fillCuts(text, text, true);
  let out = self.text;
  const fill: Fill = { own: self.filled, page: 0, left: 0 };
  const get = look.get ?? ((a: string) => fetchPage(a));
  /** One page tried: the cuts it filled, or why it filled none. */
  const tryPage = async (address: string): Promise<'unreachable' | 'mismatch' | { text: string; filled: number; url: string }> => {
    let page: Page;
    try {
      page = await get(address);
    } catch {
      return 'unreachable';
    }
    const got = fillCuts(out, pageText(page));
    return got.same && got.filled ? { text: got.text, filled: got.filled, url: page.url || address } : 'mismatch';
  };
  const hostOf = (a: string) => {
    try {
      return new URL(a).hostname;
    } catch {
      return undefined;
    }
  };
  if (cutsOf(out)) {
    const known = look.url ?? hints.address;
    if (known) {
      fill.host = hostOf(known);
      const got = await tryPage(known);
      if (typeof got === 'string') fill.why = got;
      else ({ text: out, filled: fill.page, url: fill.url } = got);
    } else if (!look.search) fill.why = 'no_search';
    else {
      let found: string[] | null = null;
      try {
        found = await look.search({ ...hints, lines: out.replaceAll(CLIPPED, ' ').slice(0, 600) });
      } catch {
        fill.why = 'no_search';
      }
      if (found) {
        fill.why = 'not_found';
        const tried = new Set<string>();
        for (const address of found) {
          if (tried.size >= CANDIDATES) break;
          if (!/^https?:\/\//i.test(address) || tried.has(address)) continue;
          tried.add(address);
          const got = await tryPage(address);
          if (typeof got === 'string') continue;
          ({ text: out, filled: fill.page, url: fill.url } = got);
          fill.host = hostOf(got.url);
          fill.why = undefined;
          break;
        }
      }
    }
  }
  const left = cutsOf(out);
  // Always in the same order, so a saved check reads the same.
  const { own, page, host, url } = fill;
  const why = left ? fill.why : undefined;
  return { text: out, fill: { own, page, left, ...(host ? { host } : {}), ...(url ? { url } : {}), ...(why ? { why } : {}) } };
}

/** The one line that says what filling a printed web page's cut lines did: how many each source filled, and why the
 *  rest were not. */
export function fillNote(f: Fill | OldFill, lang: 'en' | 'zh'): string {
  if ('kind' in f) return oldNote(f, lang);
  const zh = lang === 'zh';
  const total = f.own + f.page + f.left;
  const host = f.host ?? '';
  const filled = [
    f.own ? (zh ? `从本文件补全 ${f.own} 处` : `${f.own} from this file`) : '',
    f.page ? (zh ? `从原网页（${host}）补全 ${f.page} 处` : `${f.page} from the original page (${host})`) : '',
  ].filter(Boolean);
  const why = !f.left
    ? ''
    : f.why === 'unreachable'
      ? zh
        ? `原网页（${host}）打不开`
        : `the original page (${host}) could not be opened`
      : f.why === 'mismatch'
        ? zh
          ? `读取了原网页（${host}），但网页内容和 PDF 对不上`
          : `the original page (${host}) was read, but it does not match the PDF`
        : f.why === 'not_found'
          ? zh
            ? 'PDF 页脚没有完整网址，按标题和开头的文字也没有找到和它对得上的原网页'
            : 'its footer has no whole address, and no page matching it was found by its title and first lines'
          : f.why === 'no_search'
            ? zh
              ? 'PDF 页脚没有完整网址，这次没能联网查找原网页'
              : 'its footer has no whole address, and the original page could not be searched for this time'
            : zh
              ? '原网页里也没有找到这几处的文字'
              : 'the original page does not have their words either';
  if (zh) {
    const head = `这份 PDF 是打印的网页，行尾被截掉了 ${total} 处`;
    if (!filled.length) return `${head}，没有补全：${why}。`;
    return `${head}：${filled.join('，')}${f.left ? `；其余 ${f.left} 处没有补全：${why}` : ''}。`;
  }
  const head = `This PDF is a printed web page; ${total} line ends were cut off`;
  if (!filled.length) return `${head}, and none was filled in: ${why}.`;
  return `${head}. Filled in: ${filled.join(', ')}${f.left ? `. The other ${f.left} were not: ${why}` : ''}.`;
}

/** The line for a check saved when only the footer's address was read. */
function oldNote(fill: OldFill, lang: 'en' | 'zh'): string {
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

/** How many cuts a saved fill filled, of either kind. */
export const filledOf = (f?: Fill | OldFill) => (!f ? 0 : 'kind' in f ? (f.kind === 'filled' ? f.count : 0) : f.own + f.page);
