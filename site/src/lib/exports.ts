// What the export buttons save, as Excel, Word or PDF: a check (summary, what the columns mean, and every number with
// its calculation and source), a data table, and the tables of the evaluation page. Display text only: every value
// comes from the engine result.
import type { Lang } from '../i18n';
import type { Summary } from '../types';
import { gapText, show, termText } from './booktext';
import { type Block, type Doc, printDoc, wordFile } from './docwrite';
import type { Model } from './model';
import { type Cell, type OutSheet, saveFile, workbook } from './xlsxwrite';

export type Format = 'xlsx' | 'docx' | 'pdf';

const L = (lang: Lang, en: string, zh: string) => (lang === 'zh' ? zh : en);
const verdict = (v: string, lang: Lang) =>
  v === 'match' ? L(lang, 'Match', '一致') : v === 'mismatch' ? L(lang, 'Mismatch', '不一致') : L(lang, 'Needs review', '待确认');

/** Excel: each table on a sheet named after the heading above it; text before the first table on a sheet of its own. */
function sheetsOf(doc: Doc, lang: Lang): OutSheet[] {
  const sheets: OutSheet[] = [];
  const notes: Cell[][] = [];
  let heading = '';
  for (const b of doc.blocks) {
    if ('heading' in b) heading = b.heading;
    else if ('text' in b) (sheets.length ? sheets[sheets.length - 1].rows : notes).push([b.text]);
    else sheets.push({ name: heading || doc.title, rows: b.table });
  }
  return notes.length ? [{ name: L(lang, 'Summary', '摘要'), rows: [[doc.title], ...notes] }, ...sheets] : sheets;
}

export function save(doc: Doc, format: Format, lang: Lang) {
  if (format === 'pdf') return printDoc(doc);
  if (format === 'docx')
    return saveFile(doc.title + '.docx', wordFile(doc), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  saveFile(doc.title + '.xlsx', workbook(sheetsOf(doc, lang)), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

/** Where a number's value comes from: table, column and rows for a workbook, cells for a CSV. */
function source(model: Model, i: Model['items'][number], lang: Lang): string {
  const book = i.finding.book;
  if (book?.add) {
    const terms = [...book.add, ...(book.divide_by ?? [])];
    return terms
      .map((t) => `${t.table}：${termText(t, lang)}，${L(lang, `${t.rows.length} rows`, `${t.rows.length} 行`)}`)
      .join(L(lang, '; ', '；'));
  }
  return i.cellRefs.length ? `${model.check.csvName} ${i.cellRefs.join(', ')}` : '';
}

export function checkDoc(model: Model, summary: Summary | null, lang: Lang): Doc {
  const c = model.check;
  const blocks: Block[] = [{ text: `${L(lang, 'Report', '报告')}：${c.reportName}　${L(lang, 'Data', '数据')}：${c.csvName}` }];
  if (summary) {
    blocks.push({ heading: L(lang, 'Summary', '摘要') }, { text: summary.headline });
    for (const p of summary.points) blocks.push({ text: '· ' + p });
    if (summary.columns?.length)
      blocks.push(
        { heading: L(lang, 'What the columns mean', '各列的意思') },
        {
          table: [[L(lang, 'Column', '列'), L(lang, 'Meaning', '意思')], ...summary.columns.map((x) => [x.name, x.meaning])],
        },
      );
  }
  const counts = (v: string) => model.items.filter((i) => i.verdict === v).length;
  blocks.push(
    { heading: L(lang, 'Numbers checked', '核验结果') },
    {
      text: L(
        lang,
        `${model.items.length} numbers: ${counts('mismatch')} mismatch, ${counts('unresolved')} need review, ${counts('match')} match.`,
        `共 ${model.items.length} 个数字：不一致 ${counts('mismatch')}，待确认 ${counts('unresolved')}，一致 ${counts('match')}。`,
      ),
    },
    {
      table: [
        [
          L(lang, 'No.', '序号'),
          L(lang, 'Number in the report', '报告中的数字'),
          L(lang, 'Verdict', '结论'),
          L(lang, 'From the data', '按数据计算'),
          L(lang, 'Calculation', '计算过程'),
          L(lang, 'Source', '来源'),
          L(lang, 'Explanation', '说明'),
          L(lang, 'Where in the report', '报告原文'),
        ],
        ...model.items.map((i, n) => [
          n + 1,
          i.reported,
          verdict(i.verdict, lang),
          i.computed ?? '',
          i.formulaText ?? '',
          source(model, i, lang),
          [
            i.finding.book?.reading,
            i.verdict === 'unresolved' ? (i.detail ?? i.headline) : i.headline,
            i.finding.book?.gap && i.finding.reason_code !== 'book_rate_close' ? gapText(i.finding.book.gap, lang) : '',
          ]
            .filter(Boolean)
            .join(' '),
          // A row of a table report is its cells joined by tabs.
          (i.claim.sentence ?? '').replace(/\t+/g, ' | '),
        ]),
      ],
    },
  );
  if (c.subtotals?.length)
    blocks.push(
      { heading: L(lang, 'Total rows inside the tables', '表内合计行') },
      {
        table: [
          [L(lang, 'Table', '表'), L(lang, 'Row', '合计行'), L(lang, 'Rows it closes', '覆盖的行'), L(lang, 'Column', '列'), L(lang, 'Written', '表里写的'), L(lang, 'Rows add up to', '各行之和'), L(lang, 'Verdict', '结论')],
          ...c.subtotals.map((s) => [s.table, s.label, `${s.from + 1}–${s.to}`, s.column, s.reported, show(s.computed), verdict(s.verdict, lang)]),
        ],
      },
    );
  return { title: `${c.title} - ${L(lang, 'check', '核验结果')}`, blocks };
}

/** One table, or the rows of it a calculation used, with the row numbers the page shows. */
export function tableDoc(title: string, headers: string[], rows: string[][], indexes: number[], lang: Lang, note?: string): Doc {
  return {
    title,
    blocks: [
      ...(note ? [{ text: note }] : []),
      { heading: title },
      { table: [[L(lang, 'Row', '行'), ...headers], ...indexes.map((k) => [k + 1, ...rows[k]])] },
    ],
  };
}

/** The closest heading above an element: the last heading before it in the nearest container that has one. */
function headingOf(el: Element, root: Element): string {
  for (let box = el.parentElement; box && box !== root.parentElement; box = box.parentElement) {
    const before = [...box.querySelectorAll('h2, h3, h4')].filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (before.length) return (before[before.length - 1] as HTMLElement).innerText.replace(/\s+/g, ' ').trim();
  }
  return '';
}

/** Every table inside an element, each under the heading above it. */
export function pageDoc(root: HTMLElement, title: string): Doc {
  const blocks: Block[] = [];
  root.querySelectorAll('table').forEach((table, n) => {
    const rows = [...table.querySelectorAll('tr')].map((tr) =>
      [...tr.querySelectorAll('th, td')].map((c) => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
    );
    if (rows.length) blocks.push({ heading: headingOf(table, root) || `Table ${n + 1}` }, { table: rows });
  });
  return { title, blocks };
}
