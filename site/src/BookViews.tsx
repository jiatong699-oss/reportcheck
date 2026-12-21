// A report checked against a whole workbook: the calculation behind a number, and the tables it came from.
import { useEffect, useState } from 'react';
import { useLang, useT } from './i18n';
import type { BookTerm, BookWork, Exact, SubtotalCheck } from './types';
import type { Item, Model } from './lib/model';
import { bookFormula, gapText, show, subtotalText, termText } from './lib/booktext';
import { formatRaw } from './lib/num';
import { tableDoc } from './lib/exports';
import { ExportMenu } from './views/ExportMenu';

const ROWS_SHOWN = 200;
/** A term of a number, in a link: part and position. */
const termKey = (part: 'add' | 'divide_by', i: number) => `term:${part}:${i}`;

function Terms({ work, open }: { work: BookWork; open?: (locate: string) => void }) {
  const t = useT();
  const { lang } = useLang();
  const list = (['add', 'divide_by'] as const).flatMap((part) => (work[part] ?? []).map((term, i) => ({ term, part, i })));
  return (
    <ul className="book-terms">
      {list.map(({ term, part, i }) => (
        <li key={part + i}>
          <b>
            {part === 'divide_by' ? '÷ ' : term.sign === 'minus' ? '− ' : ''}
            {term.sign === 'minus' && term.value.numerator.startsWith('-') ? `(${show(term.value)})` : show(term.value)}
          </b>
          <span>{termText(term, lang)}</span>
          {open ? (
            <button className="link-button" onClick={() => open(termKey(part, i))}>
              {t(`${term.table} · ${term.rows.length} rows`, `${term.table} · ${term.rows.length.toLocaleString('en-US')} 行`)} ↗
            </button>
          ) : (
            <small>{term.table}</small>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Below the reported and calculated value: what was added up, from which tables, and which rows. */
export function BookEvidence({ item, running, open }: { item: Item; running: boolean; open: (locate: string) => void }) {
  const t = useT();
  const { lang } = useLang();
  const work = item.finding.book;
  if (item.finding.reason_code === 'book_pending' || (running && item.verdict === 'unresolved')) {
    return (
      <div className="agent-box">
        <div className="agent-box-head">
          {running && <span className="ws-pulse" aria-hidden="true" />}
          <b>{running ? t('Checking against the workbook…', '正在和工作簿核对……') : item.headline}</b>
        </div>
      </div>
    );
  }
  return (
    <>
      {item.verdict === 'unresolved' && (
        <div className="agent-box">
          <div className="agent-box-head">
            <b>{item.headline}</b>
          </div>
          {item.detail && <p className="calc-note">{item.detail}</p>}
        </div>
      )}
      {work?.add && (
        <div className="calculation">
          <div className="label">{t('Calculation', '计算过程')}</div>
          {work.reading && (
            <p className="book-reading">
              {work.other && t('One reading: ', '一种算法：')}
              {work.reading}
            </p>
          )}
          {item.formulaText && (work.add.length + (work.divide_by?.length ?? 0) > 1 || work.convert) && (
            <div className="formula">{item.formulaText}</div>
          )}
          <Terms work={work} open={open} />
          {work.gap && item.finding.reason_code !== 'book_rate_close' && <p className="calc-note book-gap">{gapText(work.gap, lang)}</p>}
          {work.other && (
            <>
              <p className="book-reading">
                {t('The other reading: ', '另一种算法：')}
                {work.other.reading}
              </p>
              <div className="formula">
                {bookFormula(work.other, work.other.value as Exact, item.finding.expected?.unit === 'ratio', lang, item.claim.literal)}
              </div>
              <Terms work={work.other} />
              {work.other.gap && <p className="calc-note book-gap">{gapText(work.other.gap, lang)}</p>}
            </>
          )}
          {item.verdict !== 'unresolved' && <p className="calc-note">{item.note}</p>}
        </div>
      )}
    </>
  );
}

/** The tables of the workbook; with a term in focus, the rows it used. */
export function BookSource({
  model,
  item,
  locate,
  back,
  toReport,
}: {
  model: Model;
  item?: Item;
  locate?: string | null;
  back: () => void;
  toReport: () => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const tables = model.check.book!;
  const [, part, i] = /^term:(add|divide_by):(\d+)$/.exec(locate ?? '') ?? [];
  const term: BookTerm | undefined = part ? item?.finding.book?.[part as 'add' | 'divide_by']?.[Number(i)] : undefined;
  const [name, setName] = useState(term?.table ?? model.check.bookTable ?? tables[0].name);
  useEffect(() => {
    if (term) setName(term.table);
  }, [term]);
  const table = tables.find((x) => x.name === name) ?? tables[0];
  const focus = term && term.table === table.name ? term : undefined;
  const rows = focus ? focus.rows : table.rows.map((_, k) => k);
  const used = focus && focus.function !== 'count' ? table.headers.indexOf(focus.column) : -1;
  const numeric = table.headers.map((_, c) =>
    table.rows.slice(0, 50).every((r) => r[c].trim() === '' || /^-?[\d,]*\.?\d+%?$/.test(r[c].trim())),
  );
  return (
    <section id="source" className="view ws-page">
      <div className="ws-crumb">
        <span>
          <button className="ws-link back-link" data-focus="back" onClick={back}>
            ‹ {t('Back', '返回')}
          </button>
          <span>
            {t('Data sources', '数据源')} / {model.check.csvName}
          </span>
        </span>
        <label className="ws-pick">
          <span className="sr-only">{t('Table', '工作表')}</span>
          <select value={table.name} onChange={(e) => setName(e.target.value)}>
            {tables.map((x) => (
              <option key={x.name} value={x.name}>
                {x.name} · {t(`${x.rows.length} rows`, `${x.rows.length} 行`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="ws-title-row">
        <div>
          <h1>{table.name}</h1>
          <p className="ws-sub">
            {focus && item
              ? t(
                  `The ${rows.length} rows used for ${item.reported}: ${termText(focus, lang)} = ${show(focus.value)}`,
                  `${item.reported} 用到的 ${rows.length.toLocaleString('en-US')} 行：${termText(focus, lang)} = ${show(focus.value)}`,
                )
              : t(
                  `${table.rows.length} rows, without title and total rows.`,
                  `${table.rows.length.toLocaleString('en-US')} 行，不含标题行和合计行。`,
                )}
          </p>
        </div>
        <div className="ws-title-actions">
          <ExportMenu
            label={focus ? t('Export these rows', '导出这些行') : undefined}
            doc={() =>
              tableDoc(
                focus && item ? `${table.name} - ${item.reported}` : table.name,
                table.headers,
                table.rows,
                rows,
                lang,
                focus && item
                  ? t(
                      `The ${rows.length} rows used for ${item.reported}: ${termText(focus, lang)} = ${show(focus.value)}`,
                      `${item.reported} 用到的 ${rows.length} 行：${termText(focus, lang)} = ${show(focus.value)}`,
                    )
                  : undefined,
              )
            }
          />
          {item && (
            <button className="ws-btn" onClick={toReport}>
              {t('Back to the number in the report', '回到报告中的数字')} →
            </button>
          )}
        </div>
      </div>
      <div className="panel source-panel book-source">
        <div id="sourceTable">
          <table className="source-table">
            <thead>
              <tr>
                <th scope="col" className="num row-no">
                  {t('Row', '行')}
                </th>
                {table.headers.map((h, c) => (
                  <th key={h} scope="col" className={[numeric[c] ? 'num' : '', c === used ? 'used' : ''].join(' ').trim() || undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, ROWS_SHOWN).map((r) => (
                <tr key={r}>
                  <td className="num row-no">{r + 1}</td>
                  {table.rows[r].map((v, c) => (
                    <td key={c} className={[numeric[c] ? 'num' : '', c === used ? 'used' : ''].join(' ').trim() || undefined}>
                      {numeric[c] ? formatRaw(v) : v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > ROWS_SHOWN && (
          <div className="source-note">
            {t(`First ${ROWS_SHOWN} of ${rows.length} rows.`, `显示前 ${ROWS_SHOWN} 行，共 ${rows.length.toLocaleString('en-US')} 行。`)}
          </div>
        )}
      </div>
    </section>
  );
}

/** The tables' own total and subtotal rows against the rows they close, checked by the program alone. */
export function Subtotals({ checks }: { checks: SubtotalCheck[] }) {
  const t = useT();
  const { lang } = useLang();
  const wrong = checks.filter((c) => c.verdict === 'mismatch');
  return (
    <details className="ws-subtotals" open={wrong.length > 0}>
      <summary>
        {t(
          `Total rows inside the tables: ${checks.length}, ${wrong.length} do not add up`,
          `表内合计行：${checks.length} 个，${wrong.length} 个和上面各行之和不一致`,
        )}
      </summary>
      <ul>
        {[...wrong, ...checks.filter((c) => c.verdict === 'match')].map((c, i) => (
          <li key={i} className={c.verdict}>
            {subtotalText(c, lang)}
          </li>
        ))}
      </ul>
    </details>
  );
}
