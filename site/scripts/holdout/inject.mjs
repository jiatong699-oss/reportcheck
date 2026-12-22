// Holdout step 3 (docs/holdout.md): injected copies of the public workbooks. With the seed the person types, picks 2 or
// 3 numbers per workbook, among those on the list (picked.json) whose label is 一致, on different rows where it can, and writes a wrong value into each: sign
// reversed, a small amount too much, two digits swapped, the decimal point moved; in a workbook in two currencies, one
// converted number is replaced by the number it was converted from (漏乘汇率). The copies are not saved as files: the
// record <dir>/injected.json says which cells to change, and the evaluation applies it to the cells as it reads the
// workbook. Nothing about the injected cells is printed. The labels must be complete first.
//   RC_SEED=<seed> node --experimental-strip-types --no-warnings site/scripts/holdout/inject.mjs --dir <dir>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { convertedPairs, mutate, onList, parseNumber, paths, pick, readCsv, readPicked, readWorkbook, seeded, shuffle, workbooksIn, keyOf } from './lib.mjs';

const PLAIN_TYPES = ['符号反转', '多写小额', '数位颠倒', '小数点移位'];

/** Gold labels by key, and how many of the listed numbers have none. */
export async function labelsOf(dir) {
  const p = paths(dir);
  if (!fs.existsSync(p.labels)) throw new Error(`没有标注文件 ${p.labels}，先运行准备脚本`);
  return new Map(readCsv(p.labels).map((r) => [keyOf(r['工作簿'], r['表'], r['单元格']), r['金标']]));
}

export const ranAlready = (dir) => fs.existsSync(paths(dir).runs) && fs.readdirSync(paths(dir).runs).some((f) => f.startsWith('results-'));

export async function injectAll(dir, seed, log = console.log) {
  const p = paths(dir);
  if (!seed) throw new Error('没有输入种子');
  if (ranAlready(dir)) throw new Error('评测已经运行过，不能再注入');
  const gold = await labelsOf(dir);
  const files = workbooksIn(p.real);
  const { picked, problems } = readPicked(dir, files);
  if (problems.length) throw new Error(problems.join('；'));
  const records = [];
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(p.real, f));
    const book = await readWorkbook(bytes, f);
    const list = onList(book, picked.get(f));
    if (!list) throw new Error(`${f}：名单里有的数在工作簿里找不到了，请重新定名单`);
    const listed = list.filter((n) => !n.blocked);
    const missing = listed.filter((n) => !['一致', '不一致', '待确认'].includes(gold.get(n.key) ?? '')).length;
    if (missing) throw new Error(`${f} 还有 ${missing} 个数没有金标（或写的不是 一致 / 不一致 / 待确认），先填完再注入`);
    const ok = listed.filter((n) => gold.get(n.key) === '一致' && n.cell === n.literal && parseNumber(n.literal));
    const rng = seeded(`${seed}|${f}`);
    const count = rng() < 0.5 ? 2 : 3;
    const chosen = [];
    const rows = new Set();
    /** An injection kept only when the changed workbook still lists the cell, with the new value, as a number to check. */
    const tryOne = async (n, type, from = null) => {
      const to = mutate(n.literal, type, rng, from);
      if (!to) return false;
      const x = { workbook: f, sheet: n.sheet, address: n.address, type, from: n.literal, to };
      const again = await readWorkbook(bytes, f, [...chosen, x]);
      if (!again.numbers.some((m) => m.key === n.key && m.literal === to && !m.blocked)) return false;
      chosen.push(x);
      rows.add(`${n.sheet}|${n.row}`);
      return true;
    };
    const pairs = convertedPairs(book).filter(([b]) => ok.includes(b));
    if (pairs.length) {
      const [b, a] = pick(rng, pairs);
      await tryOne(b, '漏乘汇率', a.literal);
    }
    for (const sameRow of [false, true])
      for (const n of shuffle(rng, ok)) {
        if (chosen.length >= count) break;
        if (chosen.some((x) => x.address === n.address && x.sheet === n.sheet) || (!sameRow && rows.has(`${n.sheet}|${n.row}`))) continue;
        for (const type of shuffle(rng, PLAIN_TYPES)) if (await tryOne(n, type)) break;
      }
    if (chosen.length < 2) log(`${f}：标为一致、可以注入的数不到 2 个，只注入了 ${chosen.length} 处。`);
    records.push(...chosen);
  }
  fs.writeFileSync(p.injected, JSON.stringify({ seed, made: new Date().toISOString(), injections: records }, null, 1));
  log(`为 ${files.length} 个工作簿注入了 ${records.length} 处错误，记录在 ${p.injected}（不在屏幕上显示）。`);
  return records;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[process.argv.indexOf('--dir') + 1];
  try {
    if (!process.argv.includes('--dir') || !dir) throw new Error('用法：RC_SEED=<种子> inject.mjs --dir <数据目录>');
    await injectAll(dir, process.env.RC_SEED ?? '');
    console.log('INJECT_OK');
  } catch (e) {
    console.log(e.message);
    console.log('INJECT_FAIL');
    process.exit(1);
  }
}
