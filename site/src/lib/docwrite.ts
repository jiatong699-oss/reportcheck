// An export as a document: headings, paragraphs and tables, written as a Word file (.docx) or as a page for the
// browser to print or save as PDF. Plain module: site/scripts/import-test.mjs writes a Word file and reads it back.
import { type Cell, xml, zip } from './xlsxwrite.ts';

export type Block = { heading: string } | { text: string } | { table: Cell[][] };
export type Doc = { title: string; blocks: Block[] };

const str = (c: Cell) => (c === null || c === undefined ? '' : String(c));
/** Wide tables read better across the page. */
const wide = (doc: Doc) => doc.blocks.some((b) => 'table' in b && Math.max(0, ...b.table.map((r) => r.length)) > 5);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function run(text: string, opts: { bold?: boolean; size?: number } = {}): string {
  const props =
    (opts.bold ? '<w:b/>' : '') +
    (opts.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : '') +
    '<w:rFonts w:eastAsia="Microsoft YaHei"/>';
  const lines = text.split('\n').map((l) => `<w:t xml:space="preserve">${xml(l)}</w:t>`);
  return `<w:r><w:rPr>${props}</w:rPr>${lines.join('<w:br/>')}</w:r>`;
}

const para = (text: string, opts: { bold?: boolean; size?: number; after?: number } = {}) =>
  `<w:p><w:pPr><w:spacing w:after="${opts.after ?? 120}"/></w:pPr>${run(text, opts)}</w:p>`;

function table(rows: Cell[][]): string {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('');
  const body = rows
    .map((r, y) => {
      const cells = Array.from({ length: cols }, (_, x) => {
        const shade = y === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : '';
        return `<w:tc><w:tcPr>${shade}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run(str(r[x]), { bold: y === 0, size: 18 })}</w:p></w:tc>`;
      }).join('');
      return `<w:tr>${y === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells}</w:tr>`;
    })
    .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders>` +
    `<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${'<w:gridCol/>'.repeat(cols)}</w:tblGrid>${body}</w:tbl>` +
    para('', { after: 120 })
  );
}

export function wordFile(doc: Doc): Uint8Array {
  const body = [
    para(doc.title, { bold: true, size: 32, after: 240 }),
    ...doc.blocks.map((b) =>
      'heading' in b ? para(b.heading, { bold: true, size: 26, after: 120 }) : 'text' in b ? para(b.text) : table(b.table),
    ),
  ].join('');
  // A4, turned sideways when a table is wide.
  const page = wide(doc) ? '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>' : '<w:pgSz w:w="11906" w:h="16838"/>';
  const files = {
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}` +
      `<w:sectPr>${page}<w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr>` +
      '</w:body></w:document>',
  };
  const enc = new TextEncoder();
  return zip(Object.entries(files).map(([name, text]) => ({ name, data: enc.encode(text) })));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The document as a page of its own, laid out for paper. */
export function printPage(doc: Doc): string {
  const body = doc.blocks
    .map((b) => {
      if ('heading' in b) return `<h2>${esc(b.heading)}</h2>`;
      if ('text' in b) return `<p>${esc(b.text)}</p>`;
      const [head, ...rows] = b.table;
      const cells = (r: Cell[], tag: string) => `<tr>${r.map((c) => `<${tag}>${esc(str(c))}</${tag}>`).join('')}</tr>`;
      return `<table><thead>${cells(head ?? [], 'th')}</thead><tbody>${rows.map((r) => cells(r, 'td')).join('')}</tbody></table>`;
    })
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.title)}</title><style>
@page { size: A4 ${wide(doc) ? 'landscape' : 'portrait'}; margin: 14mm; }
body { font: 10.5pt/1.55 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: #111; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 10pt; }
h2 { font-size: 12pt; margin: 14pt 0 6pt; }
p { margin: 0 0 5pt; }
table { width: 100%; border-collapse: collapse; margin: 4pt 0 10pt; font-size: 9pt; }
th, td { border: 0.5pt solid #bbb; padding: 3pt 5pt; text-align: left; vertical-align: top; word-break: break-word; white-space: pre-wrap; }
thead { display: table-header-group; }
th { background: #f2f2f2; }
tr { break-inside: avoid; }
</style></head><body><h1>${esc(doc.title)}</h1>
${body}
</body></html>`;
}

/** Open the browser's print dialog on the document, where it can be saved as PDF. */
export function printDoc(doc: Doc) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  win.document.open();
  win.document.write(printPage(doc));
  win.document.close();
  const go = () => {
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  // Fonts and layout first; printing at once can give an empty page.
  setTimeout(go, 300);
}
