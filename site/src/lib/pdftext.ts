// Text of a PDF from the text items pdf.js returns: lines in reading order, paragraphs where the vertical gap
// grows, page numbers dropped, lines of one paragraph joined (no space between Chinese characters). Plain module:
// site/scripts/import-test.mjs imports it directly.

export type PdfItem = { str: string; hasEOL?: boolean; transform: number[]; height: number };

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;
const PAGE_NUMBER =
  /^\s*(?:[-–—]?\s*\d{1,4}\s*[-–—]?|第\s*\d+\s*页(?:\s*[/／,，]?\s*共\s*\d+\s*页)?|\d+\s*[/／]\s*\d+|page\s+\d+(?:\s+of\s+\d+)?)\s*$/i;

type Line = { text: string; y: number; h: number };

function lines(items: PdfItem[]): Line[] {
  const out: Line[] = [];
  let text = '';
  let y = 0;
  let h = 0;
  let open = false;
  const flush = () => {
    if (text.trim()) out.push({ text: text.replace(/\s+/g, ' ').trim(), y, h });
    text = '';
    open = false;
  };
  for (const it of items) {
    const iy = it.transform?.[5] ?? 0;
    const ih = Math.abs(it.height || it.transform?.[3] || 0);
    if (open && it.str && Math.abs(iy - y) > Math.max(h, ih, 1) * 0.5) flush();
    if (it.str) {
      if (!open) {
        y = iy;
        h = ih;
        open = true;
      }
      text += it.str;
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
      const newParagraph = prev && (gap < 0 || size > 1.25 || gap > Math.max(prev.h, line.h) * 2 || (usual > 0 && gap > usual * 1.35));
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
