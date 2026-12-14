// Checks reading files people bring: text encodings (site/src/lib/decode.ts), Excel workbooks (xlsx.ts) and the
// text of a PDF (pdftext.ts, with pdf.js on a real Chinese PDF printed by a browser). No network.
//   node --experimental-strip-types --no-warnings site/scripts/import-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { decodeAs, decodeText } from '../src/lib/decode.ts';
import { decimalsOf, fixed, fromHeader, plain, toCsv, xlsxSheets } from '../src/lib/xlsx.ts';
import { sheetText } from '../src/lib/book.ts';
import { pdfPagesToText } from '../src/lib/pdftext.ts';
import { readEntry } from '../src/lib/zip.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};
const b64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const throws = (f, code) => {
  try {
    f();
    return false;
  } catch (e) {
    return e.message === code;
  }
};

// ---- encodings
const gbkCsv = b64('sOW/6SzP7sS/LMr9wb8KxeKzpSyxysr9LDEyCtLGs/0sx+W79SwxOTA1Cg=='); // 板块,项目,数量 … in GBK
const big5Txt = b64('MjAyNaZ+vXWkV7DTqbGlW66zpGqvuKFHsk2zZiAxLDkwNSCl86FBvd/AdiAxMiC1p6FBvlCw4sNCplCk8bxXqvggMTIloUMK');
const gbkTxt = b64('MjAyNcTqz9/Jz8nMteq808TDtPPVvqO6x+W79SAxLDkwNSC8/qOsxeKzpSAxMiCxyqOsz/rK27buzayxyNT2s6QgMTIloaMK');
let r = decodeText(gbkCsv);
check('GBK CSV', r.encoding === 'gb18030' && r.text === '板块,项目,数量\n赔偿,笔数,12\n移除,清货,1905\n', JSON.stringify(r));
r = decodeText(big5Txt);
check('Big5 text', r.encoding === 'big5' && r.text.startsWith('2025年線上商店加拿大站：清貨 1,905 件'), JSON.stringify(r));
r = decodeText(gbkTxt);
check('GBK text', r.encoding === 'gb18030' && r.text.startsWith('2025年线上商店加拿大站：清货 1,905 件'), JSON.stringify(r));
const utf8 = new TextEncoder().encode('数量,金额\n14,418.65\n');
check('UTF-8', decodeText(utf8).encoding === 'utf-8' && decodeText(utf8).text === '数量,金额\n14,418.65\n');
check('UTF-8 with BOM', decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])).text === '数量,金额\n14,418.65\n');
const le = Buffer.from('﻿region,sales\nNorth,12\n', 'utf16le');
check(
  'UTF-16 with BOM',
  decodeText(new Uint8Array(le)).encoding === 'utf-16le' && decodeText(new Uint8Array(le)).text === 'region,sales\nNorth,12\n',
);
const leBare = new Uint8Array(Buffer.from('region,sales\nNorth,12\nSouth,9\n', 'utf16le'));
check('UTF-16 without BOM', decodeText(leBare).encoding === 'utf-16le' && decodeText(leBare).text.startsWith('region,sales'));
check(
  'binary is refused',
  throws(() => decodeText(new TextEncoder().encode('ab\0cd')), 'unreadable_text'),
);
check('reading in another encoding', decodeAs(gbkCsv, 'utf-8') === null && decodeAs(gbkCsv, 'gb18030')?.startsWith('板块'));

// ---- xlsx: a workbook written the way Excel writes one (shared strings, styles, two sheets, one entry stored)
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text, store] of files) {
    const data = Buffer.from(text, 'utf8');
    const body = store ? data : zlib.deflateRawSync(data);
    const n = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(store ? 0 : 8, 8);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(body.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(store ? 0 : 8, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    local.push(h, n, body);
    central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, cd, end]));
}
const NS =
  'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const workbook = zip([
  ['[Content_Types].xml', '<?xml version="1.0"?><Types/>', true],
  [
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${NS}><workbookPr/><sheets><sheet name="汇总" sheetId="1" r:id="rId1"/><sheet name="R&amp;D" sheetId="2" r:id="rId2"/><sheet name="图表" sheetId="3" r:id="rId9"/></sheets></workbook>`,
  ],
  [
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId9" Type="x/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>',
  ],
  [
    'xl/sharedStrings.xml',
    `<?xml version="1.0"?><sst ${NS} count="6" uniqueCount="6"><si><t>板块</t></si><si><t>项目</t></si><si><t>数量</t></si><si><r><rPr><b/></rPr><t>赔偿</t></r><r><t xml:space="preserve">明细</t></r><rPh sb="0" eb="1"><t>ペイ</t></rPh></si><si><t>A &amp; B, "quoted"</t></si><si><t>占比</t></si></sst>`,
  ],
  [
    'xl/styles.xml',
    `<?xml version="1.0"?><styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy/mm/dd;@"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="10" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="3" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  ],
  [
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0"?><worksheet ${NS}><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c><c r="E1" t="s"><v>5</v></c><c r="F1" t="inlineStr"><is><t>日期</t></is></c><c r="G1" t="inlineStr"><is><t>备注</t></is></c></row>
    <row r="2"><c r="A2" t="s"><v>3</v></c><c r="C2" t="str"><f>"笔"&amp;"数"</f><v>笔数</v></c><c r="D2" s="4"><v>3860</v></c><c r="E2" s="1"><v>0.125</v></c><c r="F2" s="2"><v>45658</v></c><c r="G2" t="s"><v>4</v></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>移除</t></is></c><c r="C4"><f>1+2</f><v>3</v></c><c r="D4"><v>0.30000000000000004</v></c><c r="E4" s="1"><v>0.07</v></c><c r="F4" s="3"><v>45689.5</v></c><c r="G4" t="b"><v>1</v></c></row>
    <row r="5"><c r="A5" s="1"/></row>
  </sheetData></worksheet>`,
    true,
  ],
  [
    'xl/worksheets/sheet2.xml',
    `<?xml version="1.0"?><x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row><x:c t="inlineStr"><x:is><x:t>year</x:t></x:is></x:c><x:c t="inlineStr"><x:is><x:t>cost</x:t></x:is></x:c></x:row><x:row><x:c><x:v>2024</x:v></x:c><x:c><x:v>-1.5</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
  ],
]);
const sheets = await xlsxSheets(workbook);
check(
  'sheet names and order, chart sheet skipped',
  sheets.map((s) => s.name).join('|') === '汇总|R&D',
  sheets.map((s) => s.name).join('|'),
);
const expect1 = [
  ['板块', '项目', '数量', '占比', '日期', '备注'],
  ['赔偿明细', '笔数', '3860', '12.5%', '2025-01-01', 'A & B, "quoted"'],
  ['移除', '3', '0.3', '7%', '2025/02/01 12:00'.replace(/\//g, '-'), 'TRUE'],
];
check(
  'cells, styles, empty column and rows dropped',
  JSON.stringify(sheets[0].rows) === JSON.stringify(expect1),
  JSON.stringify(sheets[0].rows),
);
check(
  'prefixed XML and rows without r',
  JSON.stringify(sheets[1].rows) ===
    JSON.stringify([
      ['year', 'cost'],
      ['2024', '-1.5'],
    ]),
  JSON.stringify(sheets[1].rows),
);
check(
  'CSV quoting',
  toCsv(sheets[0].rows).split('\n')[1] === '赔偿明细,笔数,3860,12.5%,2025-01-01,"A & B, ""quoted"""',
  toCsv(sheets[0].rows),
);
// Formula results carry the noise of binary arithmetic; the data keeps the number meant, the report what Excel shows.
const noisy = zip([
  ['[Content_Types].xml', '<?xml version="1.0"?><Types/>', true],
  ['xl/workbook.xml', `<?xml version="1.0"?><workbook ${NS}><sheets><sheet name="汇总表" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  [
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  ],
  [
    'xl/styles.xml',
    `<?xml version="1.0"?><styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="165" formatCode="#,##0.00_);[Red]\\(#,##0.00\\)"/><numFmt numFmtId="166" formatCode="0.0"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="2" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1"/><xf numFmtId="10" applyNumberFormat="1"/><xf numFmtId="166" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  ],
  [
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0"?><worksheet ${NS}><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>项目</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>收入合计</t></is></c><c r="B2" s="1"><f>SUM(X1:X9)</f><v>7310.059999999979</v></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>费用</t></is></c><c r="B3" s="2"><v>4815.99999999996</v></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>差额</t></is></c><c r="B4"><v>-912.380000000015</v></c></row>
    <row r="5"><c r="A5" t="inlineStr"><is><t>占比</t></is></c><c r="B5" s="3"><v>0.125</v></c></row>
    <row r="6"><c r="A6" t="inlineStr"><is><t>均价</t></is></c><c r="B6" s="4"><v>12.25</v></c></row>
    <row r="7"><c r="A7" t="inlineStr"><is><t>单号</t></is></c><c r="B7"><v>123456789012345</v></c></row>
    <row r="8"><c r="A8" t="inlineStr"><is><t>汇率</t></is></c><c r="B8"><v>5.6875</v></c></row>
  </sheetData></worksheet>`,
  ],
]);
const [noisySheet] = await xlsxSheets(noisy);
check(
  'formula noise is dropped from stored values',
  JSON.stringify(noisySheet.rows.slice(1).map((r) => r[1])) ===
    JSON.stringify(['7310.06', '4816', '-912.38', '12.5%', '12.25', '123456789012345', '5.6875']),
  JSON.stringify(noisySheet.rows),
);
check(
  'the report reads numbers as the format shows them',
  JSON.stringify(noisySheet.shown.slice(1).map((r) => r[1])) ===
    JSON.stringify(['7310.06', '4816.00', '-912.38', '12.50%', '12.3', '123456789012345', '5.6875']),
  JSON.stringify(noisySheet.shown),
);
check(
  'report text of a sheet uses the shown numbers',
  sheetText(noisySheet).includes('费用\t4816.00') && sheetText(noisySheet).includes('收入合计\t7310.06'),
  sheetText(noisySheet),
);
check(
  'decimal places of number formats',
  JSON.stringify(
    ['#,##0.00_);[Red](#,##0.00)', '0.0%', 'General', '# ?/?', '0.00E+00', '"¥"#,##0', '_(* #,##0.00_)', 'yyyy-mm-dd'].map(decimalsOf),
  ) === JSON.stringify([2, 1, null, null, null, 0, 2, null]),
);
check(
  'plain and fixed',
  plain(0.1 + 0.2) === '0.3' &&
    plain(100000000000.5) === '100000000000.5' &&
    plain(1 / 3) === '0.333333333333' &&
    plain(3.14159265) === '3.14159265' &&
    fixed(1.005, 2) === '1.01' &&
    fixed(-0.001, 2) === '0.00' &&
    fixed(-2.5, 0) === '-3' &&
    fixed(5317.2400000003, 2) === '5317.24',
);

let refused = false;
try {
  await xlsxSheets(new TextEncoder().encode('not a zip'));
} catch (e) {
  refused = e.message === 'xlsx_unreadable';
}
check('not a workbook', refused);

// ---- PDF text: synthetic items, then pdf.js on a real file
const item = (str, y, hasEOL = true, h = 10) => ({ str, hasEOL, transform: [h, 0, 0, h, 50, y], height: h });
const text = pdfPagesToText([
  [
    item('3', 800),
    item('收入合计 3,860 件，其中', 700),
    item('清货 1,905 件。', 688),
    item('Fees rose 12.5%', 640),
    item('year on year.', 628),
    item('— 1 —', 60),
  ],
  [item('第 2 页 / 共 2 页', 800), item('下一页 296 件', 700)],
]);
check(
  'PDF lines and paragraphs',
  text === '收入合计 3,860 件，其中清货 1,905 件。\n\nFees rose 12.5% year on year.\n\n下一页 296 件\n',
  JSON.stringify(text),
);

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const cmaps = path.join(here, '..', 'node_modules', 'pdfjs-dist', 'cmaps') + path.sep;
const task = pdfjs.getDocument({
  data: new Uint8Array(fs.readFileSync(path.join(here, 'fixtures', 'zh-report.pdf'))),
  cMapUrl: cmaps,
  cMapPacked: true,
  disableFontFace: true,
  useWasm: false,
  verbosity: 0,
});
const doc = await task.promise;
const pages = [];
for (let n = 1; n <= doc.numPages; n++) pages.push((await (await doc.getPage(n)).getTextContent()).items.filter((x) => 'str' in x));
await task.destroy();
const real = pdfPagesToText(pages);
const paragraphs = real.trim().split('\n\n');
check(
  'real PDF: Chinese paragraph joined across lines',
  paragraphs.some(
    (p) => p.includes('移除合计（请求量）3,860 件，完成 2,640 件') && p.includes('用来检查同一段落里的换行会被合并成一句话。'),
  ),
  real,
);
check(
  'real PDF: numbers kept',
  ['418.65', '205.35', '1,042', '1,905'].every((n) => real.includes(n)),
  real,
);
check('real PDF: English spacing', real.includes('Fees rose 12.5% year on year, to 418.65 dollars.'), real);
check('real PDF: page number dropped', !real.includes('— 1 —'), real);

// ---- files made by Word, Excel and PowerPoint (site/scripts/fixtures/office): every format gives the same text or table
const { docToText } = await import('../src/lib/doc.ts');
const { rtfToText } = await import('../src/lib/rtf.ts');
const { odtToText, odsSheets } = await import('../src/lib/odf.ts');
const { pptxToText } = await import('../src/lib/pptx.ts');
const { htmlBytesToText, htmlTables } = await import('../src/lib/html.ts');
const { xlsSheets } = await import('../src/lib/xls.ts');
const { sniff } = await import('../src/lib/sniff.ts');
const { detectSeparator, parseDelimited } = await import('../src/lib/delimited.ts');
const office = (n) => new Uint8Array(fs.readFileSync(path.join(here, 'fixtures', 'office', n)));
const REPORT =
  '2025 年移除与弃置汇总\n\n移除合计（请求量）3,860 件，完成 2,640 件，其中清货 1,905 件。\n\nFees rose 12.5% year on year, to 418.65 dollars.\n\n项目\t数量\n\n退回\t296\n\n弃置\t439\n\n已取消 1,042 件，不计损耗。\n';
check('Word 97-2003 .doc', docToText(office('report.doc')) === REPORT, docToText(office('report.doc')));
check('RTF (GBK code page, \\u escapes)', rtfToText(office('report.rtf')) === REPORT, rtfToText(office('report.rtf')));
check('OpenDocument text', (await odtToText(office('report.odt'))) === '# ' + REPORT, await odtToText(office('report.odt')));
check('Word web page (gb2312)', htmlBytesToText(office('report.htm')) === '# ' + REPORT, htmlBytesToText(office('report.htm')));
check(
  'PowerPoint',
  (await pptxToText(office('slides.pptx'))) ===
    '移除执行情况\n\n移除合计 3,860 件\n\n完成 2,640 件\n\n费用\n\n处理费 418.65 美元，同比增长 12.5%\n',
  await pptxToText(office('slides.pptx')),
);
const SHEET = [
  ['板块', '项目', '数量', '金额', '占比', '日期'],
  ['移除', '清货', '1905', '1234.5', '12.5%', '2025-12-31'],
  ['移除', '退回', '296', '0', '7%', '2025-01-01'],
  ['赔偿', '笔数', '12', '418.65', '100%', '2025-06-30'],
  ['合计', '', '2213', '', '', ''],
];
const same = (sheets) =>
  sheets.length === 2 &&
  sheets[0].name === '说明' &&
  sheets[1].name === '移除汇总' &&
  JSON.stringify(sheets[1].rows) === JSON.stringify(SHEET);
check('Excel .xlsx', same(await xlsxSheets(office('data.xlsx'))), JSON.stringify(await xlsxSheets(office('data.xlsx'))));
check('Excel 97-2003 .xls', same(xlsSheets(office('data.xls'))), JSON.stringify(xlsSheets(office('data.xls'))));
check('OpenDocument spreadsheet', same(await odsSheets(office('data.ods'))), JSON.stringify(await odsSheets(office('data.ods'))));
const uni = decodeText(office('data-unicode.txt'));
check(
  'Excel Unicode text: UTF-16, tabs',
  uni.encoding === 'utf-16le' &&
    detectSeparator(uni.text) === '\t' &&
    parseDelimited(uni.text, '\t')[1].join('|') === '移除|清货|1905|1,234.50|12.5%|2025-12-31',
);
const ansi = decodeText(office('data-ansi.csv'));
check(
  'Excel CSV in the system code page (GBK)',
  ansi.encoding === 'gb18030' && detectSeparator(ansi.text) === ',' && ansi.text.startsWith('板块,项目,数量'),
);
check(
  'semicolon and pipe tables',
  detectSeparator('a;b;c\n1;2,5;3\n') === ';' && detectSeparator('a|b\n1|2\n') === '|' && detectSeparator('a,b\n"1;2",3\n') === ',',
);
const kinds = Object.fromEntries(fs.readdirSync(path.join(here, 'fixtures', 'office')).map((n) => [n, sniff(n, office(n))]));
check(
  'formats told apart by content',
  JSON.stringify(kinds) ===
    JSON.stringify({
      'data-ansi.csv': 'text',
      'data-unicode.txt': 'text',
      'data.ods': 'ods',
      'data.xls': 'xls',
      'data.xlsx': 'xlsx',
      'report.doc': 'doc',
      'report.docx': 'docx',
      'report.htm': 'html',
      'report.odt': 'odt',
      'report.rtf': 'rtf',
      'slides.pptx': 'pptx',
    }),
  JSON.stringify(kinds),
);
check(
  'content wins over the name',
  sniff('report.doc', office('report.rtf')) === 'rtf' &&
    sniff('data.csv', office('data.xls')) === 'xls' &&
    sniff('scan.jpg', new Uint8Array([0xff, 0xd8, 0xff])) === 'image',
);
const htmlXls = new TextEncoder().encode(
  '<html><body><table><tr><th>项目</th><th>数量</th></tr><tr><td>清货</td><td>1,905</td></tr></table></body></html>',
);
check(
  'an "Excel" export that is an HTML table',
  sniff('export.xls', htmlXls) === 'html' &&
    JSON.stringify(htmlTables(htmlXls)[0].rows) ===
      JSON.stringify([
        ['项目', '数量'],
        ['清货', '1,905'],
      ]),
);

// ---- title lines above a table: the table starts at the row of column names
const titled = [
  ['年度总览：这一年处理了多少件', '', '', ''],
  ['统计期间：2025-04-01~2026-03-31', '', '', ''],
  ['处理情况', '数量(件)', '货的去向', '备注'],
  ['可售·退回库存', '950', '重新上架', '占退货76%'],
];
check('title lines skipped', JSON.stringify(fromHeader(titled)) === JSON.stringify(titled.slice(2)), JSON.stringify(fromHeader(titled)));
const noted = [
  ['退货汇总', '', ''],
  ['SKU', '站点', '退货总量'],
  ['A12', 'US', '64'],
];
check(
  'a title over fewer columns is dropped with its column',
  JSON.stringify(fromHeader([['说明'], ...noted.slice(1)])) === JSON.stringify(noted.slice(1)) &&
    JSON.stringify(fromHeader(noted)) === JSON.stringify(noted.slice(1)),
);
const plainTable = [
  ['项目', '数量'],
  ['清货', '1905'],
];
check('a table that starts with its column names stays as it is', fromHeader(plainTable) === plainTable);
const numberRow = [
  ['合计', '', ''],
  ['退货总量', '1250', '件'],
  ['SKU', '站点', '数量'],
  ['A12', 'US', '1'],
];
check(
  'a row with a bare number is not taken as column names',
  JSON.stringify(fromHeader(numberRow)) === JSON.stringify(numberRow.slice(2)),
  JSON.stringify(fromHeader(numberRow)),
);

// ---- what the export buttons write reads back the same
{
  const { workbook } = await import('../src/lib/xlsxwrite.ts');
  const { wordFile, printPage } = await import('../src/lib/docwrite.ts');
  const sheets = [
    {
      name: '核验结果',
      rows: [
        ['序号', '数字', '说明'],
        [1, '1,180', 'A & B <一致>'],
        [2, '007', '换行\n第二行'],
      ],
    },
    { name: 'a/b:c*d?e[f]g with a name far longer than thirty-one', rows: [['x'], ['0.25'], ['-3']] },
    { name: '核验结果', rows: [['same name']] },
  ];
  const back = await xlsxSheets(workbook(sheets));
  check(
    'an exported workbook keeps its sheets and names',
    back.map((s) => s.name).join('|') === '核验结果|a b c d e f g with a name far l|核验结果-2',
    back.map((s) => s.name).join('|'),
  );
  check(
    'an exported workbook keeps text, codes and numbers',
    JSON.stringify(back[0].rows) ===
      JSON.stringify([
        ['序号', '数字', '说明'],
        ['1', '1,180', 'A & B <一致>'],
        ['2', '007', '换行\n第二行'],
      ]) && JSON.stringify(back[1].rows) === JSON.stringify([['x'], ['0.25'], ['-3']]),
    JSON.stringify(back.map((s) => s.rows)),
  );
  const doc = { title: '月度汇总 - 核验结果', blocks: [{ heading: '摘要' }, { text: 'A & B <一致>' }, { table: sheets[0].rows }] };
  const word = new TextDecoder().decode(await readEntry(wordFile(doc), 'word/document.xml'));
  check(
    'an exported Word file holds the title, text and table',
    ['月度汇总 - 核验结果', 'A &amp; B &lt;一致&gt;', '<w:tbl>', '1,180', '<w:br/>'].every((x) => word.includes(x)) &&
      (word.match(/<w:tr>/g) ?? []).length === 3,
  );
  const page = printPage(doc);
  check('the page to print escapes text and keeps the table', page.includes('A &amp; B &lt;一致&gt;') && page.includes('<td>1,180</td>'));
}

const ok = results.every(Boolean);
console.log(ok ? 'IMPORT_TEST_OK' : 'IMPORT_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
