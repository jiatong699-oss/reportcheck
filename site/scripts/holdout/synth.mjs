// Holdout step 3 (docs/holdout.md): synthetic workbooks in two currencies, made from the seed the person types, with
// their gold labels from the way they are made. Each has a detail sheet of orders in a foreign currency (fees and
// refunds stored as negative numbers, sometimes a column already converted to yuan that holds the net amount), and a
// summary whose numbers are formulas over it: sales, fees, refunds and net, in the foreign currency and in yuan at a
// rate the summary states. Every workbook gets one 漏乘汇率 (a yuan figure written as the foreign amount) and one
// 符号反转, and half of them one 多写小额. Writes <dir>/synth/*.xlsx and <dir>/synth-labels.csv; prints counts only.
//   RC_SEED=<seed> node --experimental-strip-types --no-warnings site/scripts/holdout/synth.mjs --dir <dir> [--count 4]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SITE, COLUMNS, columnName, mutate, paths, pick, readWorkbook, seeded, shuffle, writeCsv } from './lib.mjs';
import { ranAlready } from './inject.mjs';

const { zip, xml } = await import(pathToFileURL(path.join(SITE, 'src/lib/xlsxwrite.ts')).href);

const CURRENCIES = [
  { name: '美元', code: 'USD', low: 6.8, high: 7.3 },
  { name: '欧元', code: 'EUR', low: 7.4, high: 8.1 },
  { name: '英镑', code: 'GBP', low: 8.6, high: 9.4 },
  { name: '澳元', code: 'AUD', low: 4.4, high: 5.1 },
  { name: '新加坡元', code: 'SGD', low: 5.1, high: 5.6 },
];
const r2 = (x) => Math.round(x * 100) / 100;
const fixed2 = (x) => r2(x).toFixed(2);

/** One workbook as sheets of cells; a cell is text, a number, or { f, v } (a formula with its saved result). */
function make(rng, index) {
  const cur = pick(rng, CURRENCIES);
  const rate = Number((cur.low + rng() * (cur.high - cur.low)).toFixed(rng() < 0.5 ? 2 : 4));
  const netColumn = rng() < 0.5;
  const n = 15 + Math.floor(rng() * 16);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const sale = r2(20 + rng() * 180);
    const fee = -r2(sale * (0.08 + rng() * 0.07));
    const refund = rng() < 0.2 || i === 2 || i === 9 ? -r2(sale * (0.2 + rng() * 0.8)) : 0;
    const row = [`2026-10-${String(1 + (i % 28)).padStart(2, '0')}`, refund ? '退款' : '订单', `T-${4100 + index * 100 + i}`, sale, fee, refund];
    if (netColumn) row.push(Math.round((sale + fee + refund) * rate * 1000) / 1000);
    rows.push(row);
  }
  const first = 4;
  const last = 3 + n;
  const sum = (k) => r2(rows.reduce((a, r) => a + r[k], 0));
  const sales = sum(3);
  const fees = sum(4);
  const refunds = sum(5);
  const net = r2(sales + fees + refunds);
  const head = ['日期', '类型', '订单号', `销售${cur.code}`, `费用${cur.code}`, `退款${cur.code}`, ...(netColumn ? ['折合人民币'] : [])];
  const total = ['合计', '', '', ...[3, 4, 5].map((k) => ({ f: `SUM(${columnName(k)}${first}:${columnName(k)}${last})`, v: sum(k) }))];
  const detail = [['十月订单明细（编造数据）'], ['说明：费用和退款记为负数'], head, ...rows, total];
  const named = rng() < 0.5;
  const summaryName = named ? '月度汇总' : '十月';
  const rateLine = rng() < 0.5 ? `汇率：1 ${cur.name} = ${rate} 人民币` : `汇率 ${rate}（${cur.name}兑人民币）`;
  const lines = [
    ['销售收入', `SUM(明细!D${first}:D${last})`, sales, ''],
    ['平台费用', `SUM(明细!E${first}:E${last})`, fees, '费用记为负数'],
    ['退款', `SUM(明细!F${first}:F${last})`, refunds, '退款记为负数'],
    ['净额', 'B5+B6+B7', net, '销售加费用和退款'],
  ];
  const summary = [[`示例店铺十月汇总（编造数据）`], [rateLine], [], ['项目', cur.code, '人民币', '说明']];
  /** The value cells of the summary: address, value as written, gold, type. */
  const cells = [];
  lines.forEach(([label, f, v, note], i) => {
    const y = 5 + i;
    const yuan = r2(v * rate);
    summary.push([label, { f, v }, { f: `ROUND(B${y}*${rate},2)`, v: yuan }, note]);
    cells.push({ address: `B${y}`, row: summary.length - 1, col: 1, literal: fixed2(v), gold: '一致' });
    cells.push({ address: `C${y}`, row: summary.length - 1, col: 2, literal: fixed2(yuan), gold: '一致', from: fixed2(v) });
  });
  // The planted errors: one yuan figure written unconverted, one sign reversed on another row, maybe a small amount.
  const types = ['漏乘汇率', '符号反转', ...(rng() < 0.5 ? ['多写小额'] : [])];
  for (const type of types)
    for (const c of shuffle(rng, cells)) {
      if (cells.some((x) => x.type && x.row === c.row) || (type === '漏乘汇率' && !c.from)) continue;
      const to = mutate(c.literal, type, rng, c.from);
      if (!to) continue;
      summary[c.row][c.col].v = Number(to);
      Object.assign(c, { literal: to, gold: '不一致', type });
      break;
    }
  const name = `合成${String(index + 1).padStart(2, '0')}-${cur.code}.xlsx`;
  return { name, sheets: [[summaryName, summary], ['明细', detail]], cells, summaryName };
}

function xlsx(sheets) {
  const sheetXml = (rows) =>
    '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    rows
      .map(
        (r, y) =>
          `<row r="${y + 1}">` +
          r
            .map((c, x) => {
              if (c === null || c === undefined || c === '') return '';
              const ref = columnName(x) + (y + 1);
              if (typeof c === 'object') return `<c r="${ref}"><f>${xml(c.f)}</f><v>${c.v}</v></c>`;
              if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
              return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(c)}</t></is></c>`;
            })
            .join('') +
          '</row>',
      )
      .join('') +
    '</sheetData></worksheet>';
  const ns = 'http://schemas.openxmlformats.org';
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${sheets.map(([name], i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships xmlns="${ns}/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...sheets.map(([, rows], i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(rows)]),
  ];
  return zip(files.map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })));
}

export async function synthAll(dir, seed, count = 4, log = console.log) {
  const p = paths(dir);
  if (!seed) throw new Error('没有输入种子');
  if (ranAlready(dir)) throw new Error('评测已经运行过，不能再生成');
  fs.rmSync(p.synth, { recursive: true, force: true });
  fs.mkdirSync(p.synth, { recursive: true });
  const rng = seeded(`${seed}|synth`);
  const labels = [];
  let planted = 0;
  for (let i = 0; i < count; i++) {
    const w = make(rng, i);
    const bytes = xlsx(w.sheets);
    fs.writeFileSync(path.join(p.synth, w.name), bytes);
    // Gold for every number the site lists: each must be one of the value cells made above.
    const book = await readWorkbook(bytes, w.name);
    for (const n of book.numbers.filter((x) => !x.blocked)) {
      const c = w.cells.find((x) => n.sheet === w.summaryName && x.address === n.address);
      if (!c) throw new Error(`${w.name}: 网站列出了生成时没有安排的数 ${n.sheet}!${n.address}`);
      labels.push([w.name, n.sheet, n.address, n.literal, c.gold, c.type ?? '']);
    }
    planted += w.cells.filter((c) => c.type).length;
  }
  writeCsv(p.synthLabels, [...COLUMNS.slice(0, 5), '错误类型'], labels);
  log(`生成了 ${count} 个合成工作簿，${labels.length} 个要核的数，其中 ${planted} 处错误；金标在 ${p.synthLabels}（不在屏幕上显示）。`);
  return labels;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  try {
    if (!arg('--dir')) throw new Error('用法：RC_SEED=<种子> synth.mjs --dir <数据目录> [--count 4]');
    await synthAll(arg('--dir'), process.env.RC_SEED ?? '', Number(arg('--count') ?? 4));
    console.log('SYNTH_OK');
  } catch (e) {
    console.log(e.message);
    console.log('SYNTH_FAIL');
    process.exit(1);
  }
}
