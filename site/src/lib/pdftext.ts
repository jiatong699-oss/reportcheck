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

type Line = { text: string; y: number; h: number };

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
    if (clean) out.push({ text: clean, y, h });
    text = '';
    open = false;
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

/** One string for the whole document: paragraphs separated by a blank line, as the report reader expects. */
export function pdfPagesToText(pages: PdfItem[][]): string {
  const paragraphs: string[] = [];
  for (const items of pages) {
    const ls = lines(items);
    while (ls.length && (PAGE_NUMBER.test(ls[0].text) || PRINTED_HEADER.test(ls[0].text))) ls.shift();
    while (ls.length && (PAGE_NUMBER.test(ls[ls.length - 1].text) || PRINTED_FOOTER.test(ls[ls.length - 1].text))) ls.pop();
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
