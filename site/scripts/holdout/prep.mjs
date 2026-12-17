// Holdout step 1 (docs/holdout.md): list, for each public workbook in <dir>/real, the numbers of its summary sheets
// that a full review on the site checks, as a label template <dir>/labels.csv. No model. Labels already filled in are
// kept when the template is made again (after a workbook is added, say).
//   node --experimental-strip-types --no-warnings site/scripts/holdout/prep.mjs --dir <dir>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BOOK_CAP, COLUMNS, keyOf, others, paths, readCsv, readWorkbook, workbooksIn, writeCsv } from './lib.mjs';

export async function prep(dir, log = console.log) {
  const p = paths(dir);
  const files = workbooksIn(p.real);
  if (!files.length) throw new Error(`${p.real} 里没有 .xlsx 文件`);
  const skipped = others(p.real);
  if (skipped.length) log(`这些文件不是 .xlsx，不会用（要用的话在 Excel 里另存为 .xlsx）：${skipped.join('、')}`);
  const old = fs.existsSync(p.labels) ? new Map(readCsv(p.labels).map((r) => [keyOf(r['工作簿'], r['表'], r['单元格']), r])) : new Map();
  const rows = [];
  for (const f of files) {
    const book = await readWorkbook(fs.readFileSync(path.join(p.real, f)), f);
    const summaries = book.sheets.filter((s) => s.role === 'summary').map((s) => s.name);
    const listed = book.numbers.filter((n) => !n.blocked);
    const notes = [`汇总表：${summaries.length ? summaries.map((s) => `「${s}」`).join('') : '网站没有找到'}`, `数据表 ${book.tables.length} 张`, `要标注 ${listed.length} 个数`];
    if (book.numbers.length > listed.length) notes.push(`另有 ${book.numbers.length - listed.length} 个规则不核对（只计入覆盖率）`);
    if (listed.length > BOOK_CAP) notes.push(`超过 ${BOOK_CAP} 个：网站先核摘要挑出的重点数字，共核 ${BOOK_CAP} 个，哪几个要到运行时才知道，所以都要标注`);
    log(`${f}：${notes.join('；')}`);
    for (const n of listed) {
      const o = old.get(n.key);
      rows.push([f, n.sheet, n.address, n.literal, o?.['金标'] ?? '', o?.['备注'] ?? '']);
    }
  }
  const now = new Set(rows.map((r) => keyOf(r[0], r[1], r[2])));
  const dropped = [...old.entries()].filter(([k, r]) => !now.has(k) && r['金标']).length;
  if (dropped) log(`原来已标注的 ${dropped} 个数这次没有列出（工作簿换过或删掉了），它们的标注不再保留。`);
  writeCsv(p.labels, COLUMNS, rows);
  const filled = rows.filter((r) => r[4]).length;
  log(`标注模板：${p.labels}，共 ${rows.length} 行${filled ? `，其中 ${filled} 行已有金标` : ''}。`);
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[process.argv.indexOf('--dir') + 1];
  try {
    if (!process.argv.includes('--dir') || !dir) throw new Error('用法：prep.mjs --dir <数据目录>');
    await prep(dir);
    console.log('PREP_OK');
  } catch (e) {
    console.log(e.message);
    console.log('PREP_FAIL');
    process.exit(1);
  }
}
