// Rehearsal of the whole holdout evaluation in a temporary folder, with no key and no cost: three made-up "public"
// workbooks (one with more numbers than BOOK_CAP) get their list fixed, are prepared and labelled the way the person
// would, errors are injected and synthetic workbooks made with fixed seeds, and the run gets scripted replies that read
// every number correctly. Checks that the list takes the key numbers first and stops at BOOK_CAP, that only listed
// numbers are labelled and checked, that the run refuses without complete labels, with a workbook changed since the
// list, and a second time, that every injected cell is scored, and that the tables add up.
//   node --experimental-strip-types --no-warnings site/scripts/holdout/run.mjs --rehearse
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SITE, BOOK_CAP, COLUMNS, convertedPairs, decodeCsv, keyOf, paths, readCsv, readWorkbook, workbooksIn, writeCsv } from './lib.mjs';
import { prep } from './prep.mjs';
import { pickAll } from './pick.mjs';
import { injectAll } from './inject.mjs';
import { synthAll } from './synth.mjs';
import { evaluate, report, requester } from './evaluate.mjs';

const { workbook } = await import(pathToFileURL(path.join(SITE, 'src/lib/xlsxwrite.ts')).href);

// ---- two made-up public workbooks
const regions = { 华东: [[612.5, 3150.2], [488.1, 2604.75], [371.4, 1980.3], [255.9, 1402.65]], 华南: [[530.2, 2890.4], [402.6, 2015.15], [298.75, 1611.2]], 华北: [[701.3, 3320.85], [356.2, 1704.6], [244.35, 1188.9], [190.4, 905.45]] };
const r2 = (x) => Math.round(x * 100) / 100;
const total = (rows, k) => r2(rows.reduce((a, r) => a + r[k], 0));
const everyRow = Object.values(regions).flat();
const stats = workbook([
  {
    name: '汇总',
    rows: [
      ['各地区人口与产值（编造数据）'],
      ['地区', '人口（万人）', '产值（亿元）'],
      ...Object.entries(regions).map(([name, rows]) => [name, total(rows, 0).toFixed(2), total(rows, 1).toFixed(2)]),
      ['全部地区', total(everyRow, 0).toFixed(2), total(everyRow, 1).toFixed(2)],
    ],
  },
  { name: '分地区明细', rows: [['地区', '城市', '人口', '产值'], ...Object.entries(regions).flatMap(([name, rows]) => rows.map((r, i) => [name, `${name}市${'甲乙丙丁'[i]}`, r[0].toFixed(2), r[1].toFixed(2)]))] },
]);
const income = [['2026-01-05', '客户甲', '18200.00'], ['2026-02-11', '客户乙', '25640.50'], ['2026-03-20', '客户丙', '9870.25'], ['2026-03-28', '客户甲', '14205.75']];
const costs = [['2026-01-09', '供应商甲', '11020.40'], ['2026-02-17', '供应商乙', '15388.10'], ['2026-03-22', '供应商甲', '8240.60']];
const sumOf = (rows) => r2(rows.reduce((a, r) => a + Number(r[2]), 0));
const profit = workbook([
  {
    name: '利润汇总',
    rows: [['第一季度利润（编造数据）'], ['项目', '金额'], ['营业收入', sumOf(income).toFixed(2)], ['营业成本', sumOf(costs).toFixed(2)], ['毛利', (sumOf(income) - sumOf(costs) + 1).toFixed(2)]],
  },
  { name: '收入明细', rows: [['日期', '客户', '金额'], ...income] },
  { name: '成本明细', rows: [['日期', '供应商', '金额'], ...costs] },
]);
// A summary with more numbers than BOOK_CAP: the sales of 45 shops, each the sum of its two months in the detail.
// No total ends in 0, so a small amount added to one is never within its rounding.
const SHOPS = Array.from({ length: 45 }, (_, i) => `${'甲乙丙丁戊己庚辛壬癸'[i % 10]}${'东西南北中'[Math.floor(i / 10)]}店`);
const shopRows = SHOPS.flatMap((name, i) => [[name, '十月', String(1003 + 37 * i)], [name, '十一月', String(501 + 23 * i)]]);
const shops = workbook([
  { name: '门店汇总', rows: [['各门店销售额（编造数据）'], ['门店', '销售额'], ...SHOPS.map((name, i) => [name, String(1504 + 60 * i)])] },
  { name: '门店明细', rows: [['门店', '月份', '销售额'], ...shopRows] },
]);
// The person's labels: every number agrees with the data except the gross profit, written 1.00 too high.
const goldOf = (row) => (row[0] === '利润表.xlsx' && row[1] === '利润汇总' && row[2] === 'B5' ? '不一致' : '一致');

// ---- the scripted model: reads every number the way the made-up workbooks are made
function scripted(body) {
  const request = JSON.parse(body);
  const sent = JSON.parse(request.messages[0].content);
  const ok = (answer) => ({ status: 200, data: { stop_reason: 'end_turn', usage: { input_tokens: 3000, output_tokens: 300 }, content: [{ type: 'text', text: JSON.stringify(answer) }] } });
  // The last three numbers as key numbers: in a workbook with more than BOOK_CAP numbers they must still be checked.
  if (sent.task.startsWith('Summarise')) return ok({ headline: '一份编造的汇总表。', points: ['各项金额来自明细表。'], columns: [], key: sent.numbers.slice(-3).map((n) => ({ id: n.id, why: '主要金额' })) });
  const lines = sent.report.split('\n');
  const rate = [...(lines.find((l) => l.includes('汇率')) ?? '').matchAll(/⟦(f\d+)⟧/g)].pop()?.[1];
  const column = (table, test) => sent.tables.find((t) => t.name === table)?.columns.find((c) => test(c.name))?.name;
  const term = (table, name, sign = 'plus', filters = []) => ({ sign, table, function: 'sum', column: name, filters });
  const numbers = sent.numbers.map((id) => {
    const line = lines.find((l) => l.includes(`⟦${id}⟧`)) ?? '';
    const cells = line.split('\t');
    const label = cells[0].replace(/⟦[^⟧]*⟧/g, '').trim();
    const at = cells.findIndex((c) => c.includes(`⟦${id}⟧`));
    let add;
    let convert = null;
    if (sent.tables.some((t) => t.name === '明细')) {
      const of = (word) => term('明细', column('明细', (n) => n.startsWith(word)));
      add = label === '净额' ? [of('销售'), of('费用'), of('退款')] : [of(['销售', '费用', '退款'].find((w) => label.includes(w)))];
      if (at === 2) convert = { figure: rate, by: 'multiply' };
    } else if (sent.tables.some((t) => t.name === '门店明细')) {
      add = [term('门店明细', '销售额', 'plus', [{ column: '门店', values: [label] }])];
    } else if (sent.tables.some((t) => t.name === '分地区明细')) {
      const name = at === 1 ? '人口' : '产值';
      add = [term('分地区明细', name, 'plus', label === '全部地区' ? [] : [{ column: '地区', values: [label] }])];
    } else {
      const income = term('收入明细', '金额');
      const cost = term('成本明细', '金额');
      add = label === '营业收入' ? [income] : label === '营业成本' ? [cost] : [income, { ...cost, sign: 'minus' }];
    }
    return { id, reading: label, kind: 'amount', add, divide_by: [], convert };
  });
  return ok({ numbers });
}

export async function rehearse() {
  const problems = [];
  const expect = (ok, what) => ok || problems.push(what);
  const quiet = () => {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-holdout-rehearse-'));
  const p = paths(dir);
  try {
    fs.mkdirSync(p.real);
    fs.writeFileSync(path.join(p.real, '地区统计.xlsx'), stats);
    fs.writeFileSync(path.join(p.real, '利润表.xlsx'), profit);
    fs.writeFileSync(path.join(p.real, '门店月报.xlsx'), shops);
    fs.writeFileSync(path.join(p.real, '说明.txt'), '不是工作簿');
    let calls = 0;
    let summaries = 0;
    const counted = (body) => (calls++, JSON.parse(JSON.parse(body).messages[0].content).task.startsWith('Summarise') && summaries++, scripted(body));

    // 1. no list yet: no template
    expect(await prep(dir, quiet).then(() => false, (e) => e.message.includes('定名单')), '没有名单时准备脚本没有拒绝');
    expect(!fs.existsSync(p.labels), '没有名单时生成了标注模板');

    // 2. the list: one summary request per workbook, the key numbers first, at most BOOK_CAP; fixed once
    const picked = await pickAll(dir, counted, { strict: false, log: quiet });
    expect(picked.ok && calls === 3 && summaries === 3, `定名单应有 3 次摘要请求，实际 ${calls}`);
    const shopBook = await readWorkbook(shops, '门店月报.xlsx');
    const shopList = picked.list?.workbooks.find((w) => w.workbook === '门店月报.xlsx')?.numbers.map((x) => keyOf('门店月报.xlsx', x.sheet, x.address)) ?? [];
    const shopKeys = shopBook.numbers.map((n) => n.key);
    expect(
      shopList.length === BOOK_CAP && JSON.stringify(shopList) === JSON.stringify([...shopKeys.slice(-3), ...shopKeys.slice(0, BOOK_CAP - 3)]),
      '名单没有先放重点数字、再按报告顺序取到 BOOK_CAP',
    );
    expect(picked.list?.model === 'claude-opus-5-5' && picked.list.workbooks.every((w) => w.summary?.input_tokens > 0), '名单没有记下摘要请求的模型和 tokens');
    expect(await pickAll(dir, counted, { strict: false, log: quiet }).then((x) => !x.ok && x.refused.some((r) => r.includes('已经定过'))), '名单可以重新定');

    // 3. the template: the listed numbers only, the rate-free tables give no blocked numbers
    const rows = await prep(dir, quiet);
    expect(rows.length === 8 + 3 + BOOK_CAP, `模板应有 ${11 + BOOK_CAP} 行，实际 ${rows.length}`);
    expect(rows.every((r) => r[2] && !r[2].startsWith('第')), '模板里有单元格没有 Excel 地址');

    // 4. no labels yet: the run and the injection both refuse, and no request is made
    calls = 0;
    const early = await evaluate(dir, counted, { strict: false, log: quiet });
    expect(!early.ok && early.refused.some((x) => x.includes('没有金标')) && calls === 0, '金标没填时运行没有拒绝，或者发了请求');
    expect(await injectAll(dir, 'x', quiet).then(() => false, (e) => e.message.includes('没有金标')), '金标没填时注入没有拒绝');

    // 3. the person fills in the labels, saving as plain CSV from Excel (GBK is read too)
    writeCsv(p.labels, COLUMNS, rows.map((r) => [...r.slice(0, 4), goldOf(r), '']));
    expect(decodeCsv(Uint8Array.from([0xd2, 0xbb, 0xd6, 0xc2])) === '一致', 'GBK 的标注文件读不出来');
    const relabelled = readCsv(p.labels);
    expect(relabelled.length === 11 + BOOK_CAP && relabelled.filter((r) => r['金标'] === '不一致').length === 1, '填好的标注读回来不对');

    // 4. errors and synthetic workbooks from fixed seeds; the same seed gives the same injection
    const injected = await injectAll(dir, 'rehearsal-seed', quiet);
    const again = JSON.stringify((await injectAll(dir, 'rehearsal-seed', quiet)).map((x) => [x.address, x.to]));
    expect(again === JSON.stringify(injected.map((x) => [x.address, x.to])), '同一个种子两次注入的结果不同');
    expect(['地区统计.xlsx', '门店月报.xlsx'].every((w) => injected.filter((x) => x.workbook === w).length >= 2) && injected.filter((x) => x.workbook === '利润表.xlsx').length === 2, `注入处数量不对：${injected.length}`);
    expect(injected.every((x) => x.workbook !== '门店月报.xlsx' || shopList.includes(keyOf(x.workbook, x.sheet, x.address))), '注入到了名单以外的数');
    expect(!injected.some((x) => goldOf([x.workbook, x.sheet, x.address]) !== '一致'), '注入到了金标不是一致的数');
    const synth = await synthAll(dir, 'rehearsal-seed', 4, quiet);
    expect(synth.length === 32, `合成工作簿应有 32 个要核的数，实际 ${synth.length}`);
    const planted = synth.filter((r) => r[5]);
    expect(planted.filter((r) => r[5] === '漏乘汇率').length === 4 && planted.filter((r) => r[5] === '符号反转').length === 4, '合成工作簿的错误类型不对');
    // A public workbook in two currencies gets a 漏乘汇率: the pairs of a converted number and its source are found.
    // Each of the four rows gives one pair, except the rows with a planted error.
    for (const name of workbooksIn(p.synth)) {
      const pairs = convertedPairs(await readWorkbook(fs.readFileSync(path.join(p.synth, name)), name));
      const broken = new Set(planted.filter((r) => r[0] === name).map((r) => r[2].slice(1))).size;
      expect(pairs.length === 4 - broken && pairs.every(([b, a]) => b.row === a.row && a.col < b.col), `${name}：换算前后的两个数没有找对（${pairs.length} 对）`);
    }

    // 5. a workbook changed after the list: the run refuses, with no request
    const real = path.join(p.real, '利润表.xlsx');
    fs.writeFileSync(real, stats);
    calls = 0;
    const changed = await evaluate(dir, counted, { strict: false, log: quiet });
    expect(!changed.ok && calls === 0 && changed.refused.some((x) => x.includes('定名单之后改过')), '工作簿换过之后运行没有拒绝');
    fs.writeFileSync(real, profit);

    // 6. the run: A and B check the listed numbers with no summary request; C asks for its summary
    calls = 0;
    summaries = 0;
    const out = await evaluate(dir, counted, { strict: false, log: quiet });
    expect(summaries === 4, `运行时只有合成工作簿要摘要，应为 4 次，实际 ${summaries}`);
    expect(out.ok, '运行没有完成：' + (out.refused ?? []).join('；'));
    if (out.ok) {
      const scored = out.reviews.flatMap((r) => r.scored.map((s) => ({ ...s, source: r.source })));
      expect(scored.length === 2 * (11 + BOOK_CAP) + 32, `计分的数应为 ${2 * (11 + BOOK_CAP) + 32}，实际 ${scored.length}`);
      expect(out.reviews.filter((r) => r.source !== 'synth').every((r) => r.scored.map((x) => x.key).join() === (r.name === '门店月报.xlsx' ? shopList : r.scored.map((x) => x.key)).join()), '核对的数和名单不一样');
      expect(scored.every((s) => s.gold && s.said !== '失败'), '有数字没有金标或核对失败');
      expect(out.reviews.every((r) => r.found && !r.failures.length && !r.blocked && r.overCap === (r.name === '门店月报.xlsx' ? 45 - BOOK_CAP : 0)), '有工作簿没找到汇总表、核对失败，或超过上限没核的数不对');
      expect(injected.every((x) => scored.some((s) => s.key === keyOf(x.workbook, x.sheet, x.address) && s.source === 'injected' && s.type === x.type)), '有注入处没有计分');
      // With correct readings, the injected plain errors are found and nothing that agrees is called wrong.
      const missed = scored.filter((s) => s.source === 'injected' && s.type && s.said !== '不一致');
      expect(!missed.length, '演练里注入的错误没有全部判不一致：' + missed.map((s) => `${s.type} ${s.said} ${s.reason}`).join('；'));
      expect(!scored.some((s) => s.gold === '一致' && s.said === '不一致'), '演练里有金标一致的数被判不一致');
      expect(!scored.some((s) => s.type && s.said === '一致'), '演练里有注入的错误被判为一致');
      expect(![...out.use.problems.keys()].some((k) => k.startsWith('中转')), '有请求中转会拒绝');
      expect(calls === out.use.requests && calls > 0, '请求次数对不上');
      expect(fs.readdirSync(p.runs).some((f) => f.startsWith('results-')), '没有保存逐个数字的结果');
      console.log(out.text);
      console.log('');
    }

    // 7. a failed request leaves its numbers wrong and in the count; the dollar cap stops requests before they are sent
    const failed = report(
      [{ source: 'real', found: true, listed: 2, blocked: 0, overCap: 0, seconds: 1, failures: ['核对：overloaded'], scored: [{ gold: '一致', said: '失败' }, { gold: '不一致', said: '不一致', type: '符号反转' }] }],
      { requests: 1, input: 0, output: 0, dollars: 0, problems: new Map() },
      { base: 'x', head: 'x', version: 6 },
      1,
    ).text;
    expect(failed.includes('| 公开真实 | 2 | 1 | 50.0% | 0 | 1 |') && failed.includes('技术问题：核对：overloaded'), '技术失败没有算错、没有留在分母里');
    calls = 0;
    const capped = await requester(counted, 0.001).send(JSON.stringify({ max_tokens: 1000, messages: [] }));
    expect(capped.error === 'cap_reached' && calls === 0, '费用上限没有拦住请求');

    // 8. only once
    calls = 0;
    const second = await evaluate(dir, counted, { strict: false, log: quiet });
    expect(!second.ok && calls === 0 && second.refused.some((x) => x.includes('运行过')), '第二次运行没有拒绝');
    expect(await injectAll(dir, 'y', quiet).then(() => false, (e) => e.message.includes('运行过')), '运行之后还能重新注入');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const x of problems) console.log('问题：' + x);
  return !problems.length;
}
