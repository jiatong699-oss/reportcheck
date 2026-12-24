// Text of a PDF from the text items pdf.js returns: lines in reading order, paragraphs where the vertical gap
// grows, page numbers dropped, lines of one paragraph joined (no space between Chinese characters). A wide gap
// between items of one line separates the cells of a table row: it becomes a tab, and the row stays a line of its
// own, so the tables of a report can be read as tables. Plain module:
// site/scripts/import-test.mjs imports it directly.

export type PdfItem = { str: string; hasEOL?: boolean; transform: number[]; height: number; width?: number };

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;
const PAGE_NUMBER =
  /^\s*(?:[-–—]?\s*\d{1,4}\s*[-–—]?|第\s*\d+\s*页(?:\s*[/／,，]?\s*共\s*\d+\s*页)?|\d+\s*[/／]\s*\d+|page\s+\d+(?:\s+of\s+\d+)?)\s*$/i;

// What a browser prints at the top and the bottom of each page of a web page: the date and time with the title, and
// the address with the page number.
const PRINTED_HEADER = /^\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s/;
const PRINTED_FOOTER = /^(?:https?|file):\/\/\S+\s+\d+\s*\/\s*\d+$/;

/** x1: where the line ends on the page, when pdf.js gives the widths of its items. */
type Line = { text: string; y: number; h: number; x1?: number };

/** Marks the end of a line a browser cut off at the edge of the page: the rest of that line is not in the file. */
export const CLIPPED = '⟨…⟩';

/** Whether a report read from a PDF has lines the printing cut off: the page says so once, plainly. */
export const isClipped = (report: string) => report.split(CLIPPED).length > 2;

function lines(items: PdfItem[]): Line[] {
  const out: Line[] = [];
  let text = '';
  let y = 0;
  let h = 0;
  let open = false;
  /** Where the last item of the open line ended, to tell a wide gap (a new cell) from a space. */
  let end = 0;
  const flush = () => {
    const clean = text.replace(/[^\S\t]+/g, ' ').replace(/ ?\t[\t ]*/g, '\t').trim();
    if (clean) out.push({ text: clean, y, h, ...(end ? { x1: end } : {}) });
    text = '';
    open = false;
    end = 0;
  };
  for (const it of items) {
    const iy = it.transform?.[5] ?? 0;
    const ih = Math.abs(it.height || it.transform?.[3] || 0);
    if (open && it.str && Math.abs(iy - y) > Math.max(h, ih, 1) * 0.5) flush();
    if (it.str) {
      const x = it.transform?.[4] ?? 0;
      if (!open) {
        y = iy;
        h = ih;
        open = true;
      } else if (it.width !== undefined && it.str.trim() && text.trim() && x - end > Math.max(h, ih, 1) * 1.5) text += '\t';
      // A space as wide as several characters is the gap between two cells (browsers print table cells that way).
      const gap = !it.str.trim() && it.width !== undefined && it.width > Math.max(h, 1) * 1.5;
      text += gap && text.trim() ? '\t' : it.str;
      if (it.width !== undefined && it.str.trim()) end = x + it.width;
      h = Math.max(h, ih);
    }
    if (it.hasEOL) flush();
  }
  flush();
  return out;
}

function join(a: string, b: string): string {
  return CJK.test(a.slice(-1)) || CJK.test(b[0] ?? '') ? a + b : a + ' ' + b;
}

/** The address a browser printed in the footer of a web page, when it is a whole http(s) address (a long one is
 *  shortened with an ellipsis, and that one cannot be read). */
export function printedAddress(pages: PdfItem[][]): string | undefined {
  for (const page of pages)
    for (const l of lines(page)) {
      const m = PRINTED_FOOTER.test(l.text) ? /^(https?:\/\/\S+)\s/.exec(l.text) : null;
      if (m && !/…|\.\.\./.test(m[1])) return m[1];
    }
  return undefined;
}

/** The site of a printed web page whose footer address was shortened with an ellipsis, when its host is whole. */
export function printedSite(pages: PdfItem[][]): string | undefined {
  for (const page of pages)
    for (const l of lines(page)) {
      const m = PRINTED_FOOTER.test(l.text) ? /^https?:\/\/([^/\s…]+)\//.exec(l.text) : null;
      if (m && !/\.\.\./.test(m[1])) return m[1];
    }
  return undefined;
}

/** The title a browser printed at the top of a web page, after the date and time. */
export function printedTitle(pages: PdfItem[][]): string | undefined {
  for (const page of pages)
    // NFKC: a font may map a character to its radical form (⽰ for 示).
    for (const l of lines(page)) if (PRINTED_HEADER.test(l.text)) return l.text.replace(PRINTED_HEADER, '').normalize('NFKC').trim() || undefined;
  return undefined;
}

/** One string for the whole document: paragraphs separated by a blank line, as the report reader expects. */
export function pdfPagesToText(pages: PdfItem[][]): string {
  const paragraphs: string[] = [];
  const all = pages.map(lines);
  // A web page printed wider than the paper: the browser cuts every line at the printable edge, where the page number
  // of its footer ends, and leaves the rest out of the file. Lines that run past that edge show the cut; then every
  // line that reaches it, to within a character, lost its end.
  const edgeOf = (ls: Line[]) => ls.find((l) => PRINTED_FOOTER.test(l.text))?.x1;
  const furniture = (l: Line) => PRINTED_HEADER.test(l.text) || PRINTED_FOOTER.test(l.text);
  const cut = all.some((ls) => {
    const edge = edgeOf(ls);
    return edge !== undefined && ls.filter((l) => !furniture(l) && l.x1 !== undefined && l.x1 > edge + 0.5).length >= 2;
  });
  for (const found of all) {
    const edge = edgeOf(found);
    // The date and title a browser prints at the top of a page and the address at the bottom, wherever pdf.js puts them.
    const ls = found.filter((l) => !furniture(l));
    if (cut && edge !== undefined) for (const l of ls) if (l.x1 !== undefined && l.x1 >= edge - l.h) l.text += CLIPPED;
    while (ls.length && PAGE_NUMBER.test(ls[0].text)) ls.shift();
    while (ls.length && PAGE_NUMBER.test(ls[ls.length - 1].text)) ls.pop();
    // A paragraph ends where the gap to the next line is clearly larger than this page's usual line spacing or
    // than two font sizes, where the font size changes (headings), or where the text jumps back up (columns).
    const gaps = ls
      .slice(1)
      .map((l, i) => ls[i].y - l.y)
      .filter((g) => g > 0)
      .sort((a, b) => a - b);
    const usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    let current = '';
    let prev: Line | null = null;
    for (const line of ls) {
      const gap = prev ? prev.y - line.y : 0;
      const size = prev ? Math.max(prev.h, line.h) / Math.max(Math.min(prev.h, line.h), 0.1) : 1;
      // A table row is a paragraph of its own.
      const row = line.text.includes('\t') || !!prev?.text.includes('\t');
      const newParagraph =
        prev && (row || gap < 0 || size > 1.25 || gap > Math.max(prev.h, line.h) * 2 || (usual > 0 && gap > usual * 1.35));
      if (newParagraph && current) {
        paragraphs.push(current);
        current = '';
      }
      current = current ? join(current, line.text) : line.text;
      prev = line;
    }
    if (current) paragraphs.push(current);
  }
  return paragraphs.join('\n\n') + '\n';
}
