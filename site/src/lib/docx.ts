// Minimal, dependency-free .docx text extraction (paragraphs + heading levels). Runs locally in the browser. A table
// becomes one line per row, its cells separated by tabs, so the report's own tables can be read as tables.
import { readEntry } from './zip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const is = (node: Element, name: string) => node.namespaceURI === W && node.localName === name;

/** The text of one paragraph: runs, tabs, and line breaks as spaces. */
function paragraphText(p: Element): string {
  let text = '';
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (is(child, 't')) text += child.textContent ?? '';
      else if (is(child, 'tab')) text += '\t';
      else if (is(child, 'br') || is(child, 'cr')) text += ' ';
      else if (!is(child, 'pPr')) walk(child);
    }
  };
  walk(p);
  return text;
}

/** Rows of a table: each cell's paragraphs joined by a space, cells by a tab. */
function tableRows(tbl: Element): string[] {
  return Array.from(tbl.children)
    .filter((tr) => is(tr, 'tr'))
    .map((tr) =>
      Array.from(tr.children)
        .filter((tc) => is(tc, 'tc'))
        .map((tc) =>
          Array.from(tc.children)
            .filter((p) => is(p, 'p'))
            .map((p) => paragraphText(p).replace(/\t/g, ' ').trim())
            .filter(Boolean)
            .join(' '),
        )
        .join('\t'),
    )
    .filter((row) => row.replace(/\t/g, '').trim());
}

export async function docxToText(file: ArrayBuffer): Promise<string> {
  const xmlBytes = await readEntry(new Uint8Array(file), 'word/document.xml');
  if (!xmlBytes) throw new Error('docx_unreadable');
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xmlBytes), 'application/xml');
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  const paras: string[] = [];
  const add = (node: Element) => {
    if (is(node, 'tbl')) return void paras.push(...tableRows(node));
    if (!is(node, 'p')) return Array.from(node.children).forEach(add);
    const text = paragraphText(node);
    if (!text.trim()) return;
    const style = node.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttributeNS(W, 'val') ?? '';
    const level = /^(?:Heading|heading)\s?(\d)$/.exec(style)?.[1] ?? (style === 'Title' ? '1' : null);
    paras.push(level ? '#'.repeat(Math.min(Number(level), 3)) + ' ' + text.trim() : text.trim());
  };
  if (body) Array.from(body.children).forEach(add);
  return paras.join('\n\n') + '\n';
}
