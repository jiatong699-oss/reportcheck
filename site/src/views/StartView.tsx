import { useEffect, useMemo, useRef, useState } from 'react';
import { callEngine } from '../engine/client';
import { useLang, useT } from '../i18n';
import { byRoles, defaultRoles, oneWorkbook, readBook, reviewPlan, type Role, sameFile, skippedText, BOOK_CAP } from '../lib/book';
import { noiseIds } from '../lib/noise';
import { keepRows, plainSummary, tablesText } from '../lib/corpus';
import { initialRows } from '../lib/contract';
import { parseCsv } from '../lib/csv';
import { decodeAs, type Encoding, encodingLabel, ENCODINGS } from '../lib/decode';
import { errorText } from '../lib/errors';
import {
  aloneTables,
  bookReport,
  bothFromOne,
  csvFrom,
  dataTables,
  enc,
  type Materials,
  ownFiles,
  readDataFile,
  readReportFile,
  sampleMaterials,
  sheetMaterials,
  sheetReport,
  swapped,
  wholeBook,
  tableText,
  WHOLE,
  withData,
} from '../lib/materials';
import { newId, SAMPLES, saveCheck } from '../lib/store';
import { type Check, type Contract } from '../types';
import { download, type Props } from './shared';

export function StartView(p: Props) {
  const t = useT();
  const { lang } = useLang();
  const mat = p.materials ?? sampleMaterials(SAMPLES.find((s) => s.id === p.route.check)?.id ?? SAMPLES[0].id);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reportInput = useRef<HTMLInputElement>(null);
  const csvInput = useRef<HTMLInputElement>(null);
  const sample = SAMPLES.find((s) => s.id === mat.sampleId);
  const hasReport = mat.reportText.trim() !== '';
  const whole = mat.csvSource?.kind === 'xlsx' && mat.csvSource.sheet === WHOLE ? mat.csvSource : null;
  // A workbook that is both the report and the data shows as one card.
  const one = whole && oneWorkbook(mat) ? whole : null;
  // Sheets of the workbook that give no data table, with the reason, so none goes missing without a word.
  // Worked out once per file: a large workbook takes a while to read into tables.
  const roles = useMemo(() => (whole ? (mat.roles ?? defaultRoles(whole.sheets, mat.reportSheet)) : []), [whole, mat.roles, mat.reportSheet]);
  const skipped = useMemo(() => (whole ? byRoles(whole.sheets, roles).skipped : []), [whole, roles]);
  // Checked against tables, with no column settings: a whole workbook, or a table file checked against its data.
  const book = !!whole || !!mat.reportBook;
  const reportBook = mat.reportBook;
  const tables = dataTables(mat);
  const hasData = book ? tables.length > 0 : mat.csvText.trim() !== '';
  // Read once per file, not on every change of the page: a large table takes a while to parse.
  const { lines, cols } = useMemo(() => {
    if (!mat.csvText.trim() || whole) return { lines: 0, cols: [] as string[] };
    return { lines: mat.csvText.split(/\r?\n/).filter(Boolean).length - 1, cols: parseCsv(mat.csvText).headers };
  }, [mat.csvText, whole]);
  // What a full review will check and roughly cost: the numbers the engine finds that the review would check.
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    setCount(null);
    if (!one || !hasReport) return;
    let live = true;
    void callEngine('book_start', { report: enc(mat.reportText) }).then((r) => {
      if (!live || r.error) return;
      const noise = noiseIds(mat.reportText, r);
      setCount(r.claims.filter((c: { parse_reason?: string | null; claim_id: string }) => !c.parse_reason && !noise.has(c.claim_id)).length);
    });
    return () => {
      live = false;
    };
  }, [one, hasReport, mat.reportText]);
  const plan = one && hasReport && count !== null ? reviewPlan(count, tables) : null;
  // Data with no report (or a table file with no data): checked on its own, with no report to find.
  const alone = useMemo(() => (one ? null : keepRows(aloneTables(mat))), [one, mat]);
  const aloneMode = !!alone?.tables.length;
  const plain = useMemo(() => (alone?.tables.length ? plainSummary(alone.tables, alone.kept, lang) : null), [alone, lang]);
  const cutRows = alone?.kept.filter((k) => k.kept < k.rows) ?? [];
  const aloneTotals = alone?.tables.reduce((n, t) => n + (t.totals?.length ?? 0), 0) ?? 0;

  const [reading, setReading] = useState(false);
  const fresh = { sampleId: undefined, base: undefined, rows: undefined };
  const load = async (read: () => Promise<Partial<Materials>>) => {
    setErr(null);
    setReading(true);
    try {
      p.setMaterials({ ...ownFiles(mat), ...(await read()), ...fresh });
    } catch (e) {
      setErr(errorText((e as Error).message, lang));
    } finally {
      setReading(false);
    }
  };
  // The same workbook picked for both: one of its sheets is the report, its other tables the data.
  const pickReport = (f: File) =>
    load(async () =>
      sameFile(f, mat.dataFile) && mat.csvSource?.kind === 'xlsx'
        ? bothFromOne(f, mat.csvSource.fileName, mat.csvSource.sheets)
        : readReportFile(f),
    );
  const pickCsv = (f: File) =>
    load(async () =>
      sameFile(f, mat.reportFile) && mat.reportBook
        ? bothFromOne(f, mat.reportBook.fileName, mat.reportBook.sheets, mat.reportBook.sheet)
        : withData(ownFiles(mat), await readDataFile(f)),
    );
  /** Read the same file again in another encoding, or another worksheet of the same workbook. */
  const reencode = (which: 'report' | 'csv', encoding: Encoding) =>
    load(async () => {
      const src = which === 'report' ? mat.reportSource : mat.csvSource?.kind === 'text' ? mat.csvSource : undefined;
      const text = src ? decodeAs(src.bytes, encoding) : null;
      if (!src || text === null) throw new Error('wrong_encoding');
      return which === 'report'
        ? { reportText: text, reportSource: { bytes: src.bytes, encoding } }
        : { ...csvFrom(tableText(text)), csvSource: { kind: 'text' as const, bytes: src.bytes, encoding } };
    });
  const pickSheet = (sheet: number) =>
    load(async () => {
      const src = mat.csvSource;
      if (src?.kind !== 'xlsx') throw new Error('xlsx_unreadable');
      return sheetMaterials(src.fileName, src.sheets, sheet, mat.reportSheet);
    });
  const pickReportSheet = (sheet: number) =>
    load(async () => {
      const src = mat.csvSource;
      if (src?.kind !== 'xlsx') throw new Error('xlsx_unreadable');
      return whole
        ? wholeBook(mat.dataFile, src.fileName, src.sheets, defaultRoles(src.sheets, sheet))
        : { ...sheetReport(src.fileName, src.sheets, sheet), ...(whole ? { tables: readBook(src.sheets, sheet).tables } : {}) };
    });
  /** A sheet's role changed by the person: the report and the data are read again from the roles. */
  const pickRole = (sheet: number, role: Role) =>
    load(async () => {
      if (!whole) throw new Error('xlsx_unreadable');
      return wholeBook(mat.dataFile, whole.fileName, whole.sheets, roles.map((r, i) => (i === sheet ? role : r)));
    });
  const pickTableSheet = (sheet: number) => load(async () => (reportBook ? bookReport(reportBook.fileName, reportBook.sheets, sheet) : {}));
  const swap = () =>
    load(async () => {
      return swapped(mat);
    });
  const encodingPicker = (which: 'report' | 'csv', current: Encoding) => (
    <label className="file-option">
      {t('Text encoding', '文字编码')}
      <select value={current} disabled={reading} onChange={(e) => void reencode(which, e.target.value as Encoding)}>
        {ENCODINGS.map((x) => (
          <option key={x} value={x}>
            {encodingLabel(x)}
          </option>
        ))}
      </select>
    </label>
  );
  const reportKind = (/\.([a-z0-9]{1,5})$/i.exec(mat.reportName)?.[1] ?? 'TXT').toUpperCase();
  const csvKind =
    mat.csvSource?.kind === 'xlsx' ? (/\.([a-z0-9]{1,5})$/i.exec(mat.csvSource.fileName)?.[1] ?? 'XLSX').toUpperCase() : 'CSV';
  const useSample = (id: string) => {
    setErr(null);
    p.setMaterials(sampleMaterials(id));
  };

  /** The whole workbook: no column settings, straight to the result. */
  const runBook = async () => {
    setBusy(true);
    const result = await callEngine('book_start', { report: enc(mat.reportText) });
    if (result.error) {
      setBusy(false);
      return setErr(errorText(result.error, lang));
    }
    // The tables' own total rows, checked by the program with no model call.
    const sub = await callEngine('book_subtotals', { tables: JSON.stringify(tables) });
    setBusy(false);
    const id = newId();
    const title = reportBook
      ? reportBook.fileName.replace(/\.[a-z0-9]{1,8}$/i, '')
      : mat.reportSheet !== undefined
        ? mat.reportText.trim().split('\n')[0].split('\t')[0].slice(0, 60)
        : (/^#\s+(.+)$/m.exec(mat.reportText)?.[1]?.trim() ?? mat.reportName.replace(/\.[a-z0-9]{1,8}$/i, ''));
    const c: Check = {
      id,
      kind: 'local',
      createdAt: Date.now(),
      title,
      csvName: mat.csvName,
      csvSize: 0,
      reportName: mat.reportName,
      report: mat.reportText,
      csv: '',
      contract: { columns: [], status: 'confirmed' },
      result,
      valueMatches: {},
      book: tables,
      subtotals: sub.ok ?? [],
    };
    await saveCheck(c);
    p.addCheck(c);
    p.go('review', { check: id, claim: null, filter: 'all', list: false });
  };

  /** Data on its own: a summary of the tables, their total rows checked by the program, and questions. Tables with no
   *  statistics get the program's own summary, so opening them asks the model nothing. */
  const runAlone = async () => {
    if (!alone) return;
    setBusy(true);
    const text = tablesText(alone.tables, alone.kept);
    const start = await callEngine('book_start', { report: enc(text) });
    if (start.error) {
      setBusy(false);
      return setErr(errorText(start.error, lang));
    }
    const sub = await callEngine('book_subtotals', { tables: JSON.stringify(alone.tables) });
    setBusy(false);
    const name = mat.csvText.trim() || mat.tables?.length ? mat.csvName : mat.reportName;
    const c: Check = {
      id: newId(),
      kind: 'local',
      createdAt: Date.now(),
      title: name.replace(/\.[a-z0-9]{1,8}$/i, ''),
      csvName: name,
      csvSize: 0,
      reportName: '',
      report: text,
      csv: '',
      contract: { columns: [], status: 'confirmed' },
      // Nothing of the stand-in text is a number to check.
      result: { ...start, claims: [], findings: [], summary: { ...start.summary, match: 0, mismatch: 0, unresolved: 0 } },
      valueMatches: {},
      book: alone.tables,
      subtotals: sub.ok ?? [],
      alone: alone.kept,
      ...(plain ? { summary: plain } : {}),
    };
    await saveCheck(c);
    p.addCheck(c);
    p.go('review', { check: c.id, claim: null, filter: 'all', list: false });
  };

  const next = async () => {
    setErr(null);
    if (aloneMode && !(hasReport && hasData)) return runAlone();
    if (!hasReport || !hasData) return;
    if (book) return runBook();
    let base = mat.base;
    if (!base) {
      setBusy(true);
      const out = await callEngine('draft', { csv: mat.csvBytes });
      setBusy(false);
      if (out.error) return setErr(errorText(out.error, lang));
      base = out.ok.contract as Contract;
    }
    p.setMaterials({ ...mat, base, rows: mat.rows ?? initialRows(base, mat.csvText) });
    p.go('contract');
  };

  return (
    <section id="start" className="view">
      <div className="title-row">
        <div>
          <div className="eyebrow">{t('Local check / materials', '本机核验 / 材料')}</div>
          <h1>{t('Prepare your materials', '准备核验材料')}</h1>
          <p className="subtitle">
            {t('Choose a report and the data it cites, or use an example.', '选择报告和它引用的数据，或使用示例。')}
          </p>
        </div>
      </div>
      <div className="steps">
        <span className="current">{t('1 Materials', '1 选择材料')}</span>
        {book ? (
          <span>{t('2 Evidence', '2 阅读证据')}</span>
        ) : (
          <>
              <span>{t('2 Column meanings', '2 确认字段')}</span>
              <span>{t('3 Evidence', '3 阅读证据')}</span>
          </>
        )}
      </div>
      <section className="panel input-panel">
        <input
          ref={reportInput}
          type="file"
          hidden
          accept=".docx,.docm,.doc,.wps,.rtf,.odt,.pdf,.pptx,.htm,.html,.txt,.md,.markdown,.xlsx,.xlsm,.xls,.et,.ods,.csv,.tsv,text/*,application/pdf"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void pickReport(f);
            e.target.value = '';
          }}
        />
        <input
          ref={csvInput}
          type="file"
          hidden
          accept=".xlsx,.xlsm,.xls,.et,.ods,.csv,.tsv,.txt,.htm,.html,text/csv"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void pickCsv(f);
            e.target.value = '';
          }}
        />
        {one ? (
          <div className="input-file">
            <span className="file-kind">{csvKind}</span>
            <div>
              <h2>{one.fileName}</h2>
              <p>
                {t(
                  'The whole workbook is checked: every number of the summary sheets against the data sheets, and each table’s own total rows.',
                  '全面复盘：汇总表里的每个数字都和数据表核对，各数据表里的合计、小计行也会核对。',
                )}
              </p>
              <ul className="sheet-roles">
                {one.sheets.map((s, i) => (
                  <li key={i}>
                    <span>{s.name}</span>
                    <select value={roles[i]} disabled={reading || !s.rows.length} onChange={(e) => void pickRole(i, e.target.value as Role)}>
                      <option value="summary">{t('Summary: check its numbers', '汇总：核对它的数字')}</option>
                      <option value="data">{t('Data', '数据')}</option>
                      <option value="skip">{t('Not used', '不用')}</option>
                    </select>
                  </li>
                ))}
              </ul>
              {skipped.length > 0 && <p>{skippedText(skipped, lang)}</p>}
              {plan && (
                <p>
                  {plan.checked
                    ? t(
                        `Checks ${plan.checked} numbers${plan.numbers > plan.checked ? ` (of ${plan.numbers}; the first ${BOOK_CAP})` : ''} and ${plan.totals} total rows (by the program alone). About ${plan.calls} model requests.`,
                        `将核对 ${plan.checked} 个数字${plan.numbers > plan.checked ? `（共 ${plan.numbers} 个，核对前 ${BOOK_CAP} 个）` : ''}，以及 ${plan.totals} 个合计行（由程序直接计算）。预计约 ${plan.calls} 次模型请求。`,
                      )
                    : t(
                        `The summary sheets hold no number to check (dates, ids, web addresses and numbers inside text do not count). Only the ${plan.totals} total rows are checked, by the program alone.`,
                        `汇总表里没有要核对的数字（日期、编号、网址和长文本里的数字不算），只由程序核对 ${plan.totals} 个合计行。`,
                      )}
                </p>
              )}
            </div>
            <div className="file-actions">
              <button className="text-button" onClick={() => csvInput.current?.click()}>
                {t('Choose another workbook…', '换一个工作簿…')}
              </button>
              <button className="text-button" onClick={() => reportInput.current?.click()}>
                {t('Report in another file…', '报告在另一个文件里…')}
              </button>
            </div>
          </div>
        ) : (
          <>
        <div className="input-file">
          <span className="file-kind">{!hasReport ? '—' : mat.reportSheet !== undefined ? csvKind : reportKind}</span>
          <div>
            <h2>{hasReport ? mat.reportName : t('No report yet', '还没有选择报告')}</h2>
            <p>
              {reportBook
                ? t('A table to check against the data', '要核对的表格 · 和数据一栏的原始数据核对')
                : t(
                    'Report or table to check · Word, PDF, Excel, PowerPoint, web page or text',
                    '报告或要核对的表格 · Word、PDF、Excel、PPT、网页或文本',
                  )}
            </p>
            {reportBook && reportBook.sheets.length > 1 && (
              <label className="file-option">
                {t('Worksheet', '工作表')}
                <select value={reportBook.sheet} disabled={reading} onChange={(e) => void pickTableSheet(Number(e.target.value))}>
                  {reportBook.sheets.map((s, i) => (
                    <option key={i} value={i} disabled={!s.rows.length}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {mat.reportSource && mat.reportSource.encoding !== 'utf-8' && encodingPicker('report', mat.reportSource.encoding)}
            {whole && (mat.reportSheet !== undefined || !hasReport) && (
              <label className="file-option">
                {t('Report worksheet', '报告所在工作表')}
                <select value={mat.reportSheet ?? ''} disabled={reading} onChange={(e) => void pickReportSheet(Number(e.target.value))}>
                  {mat.reportSheet === undefined && (
                    <option value="" disabled>
                      {t('Choose…', '请选择')}
                    </option>
                  )}
                  {whole.sheets.map((s, i) => (
                    <option key={i} value={i} disabled={!s.rows.length}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="file-actions">
            <button className="text-button" onClick={() => reportInput.current?.click()}>
              {t('Choose file…', '选择文件…')}
            </button>
            {sample && (
              <button className="text-button" onClick={() => download(sample.reportName, sample.report, 'text/markdown;charset=utf-8')}>
                {t('Download example ↓', '下载示例报告 ↓')}
              </button>
            )}
          </div>
        </div>
        <div className="input-file">
          <span className="file-kind">{hasData ? csvKind : '—'}</span>
          <div>
            <h2>{hasData ? mat.csvName : t('No data yet', '还没有选择数据')}</h2>
            <p>
              {book && hasData
                ? t(
                    `${tables.length} tables · ${tables
                      .slice(0, 4)
                      .map((x) => x.name)
                      .join(' / ')}`,
                    `${tables.length} 张数据表 · ${tables
                      .slice(0, 4)
                      .map((x) => x.name)
                      .join(' / ')}${tables.length > 4 ? ' 等' : ''}`,
                  )
                : hasData
                  ? t(
                      `${lines} rows · ${cols.length} columns · ${cols.slice(0, 4).join(' / ')}`,
                      `${lines} 行数据 · ${cols.length} 列 · ${cols.slice(0, 4).join(' / ')}`,
                    )
                  : t(
                      'Data · the table the report cites: Excel, OpenDocument or CSV',
                      '数据 · 报告引用的表格：Excel、OpenDocument 表格或 CSV',
                    )}
            </p>
            {whole && skipped.length > 0 && <p>{skippedText(skipped, lang)}</p>}
            {mat.csvSource?.kind === 'text' && mat.csvSource.encoding !== 'utf-8' && encodingPicker('csv', mat.csvSource.encoding)}
            {mat.csvSource?.kind === 'xlsx' && mat.csvSource.sheets.length > 1 && (
              <label className="file-option">
                {t('Data', '数据范围')}
                <select value={mat.csvSource.sheet} disabled={reading} onChange={(e) => void pickSheet(Number(e.target.value))}>
                  <option value={WHOLE}>{t('All data tables', '全部数据表')}</option>
                  {mat.csvSource.sheets.map((s, i) => (
                    <option key={i} value={i} disabled={s.rows.length < 2}>
                      {t(`Only ${s.name}`, `只用「${s.name}」`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="file-actions">
            <button className="text-button" onClick={() => csvInput.current?.click()}>
              {t('Choose file…', '选择文件…')}
            </button>
            {sample && (
              <button className="text-button" onClick={() => download(sample.csvName, sample.csv, 'text/csv;charset=utf-8')}>
                {t('Download example CSV ↓', '下载示例 CSV ↓')}
              </button>
            )}
          </div>
        </div>
          </>
        )}
        <div className="input-note">
          <b>{sample ? t('Using an example', '当前为示例') : t('Using your files', '当前为你的文件')}</b>
          <p>
            {aloneMode && !(hasReport && hasData)
              ? plain
                ? `${plain.headline}${t(' Opening it asks the model nothing; questions about it can be asked after.', '打开后不会请求模型，可以看各列的意思，也可以就它提问。')}`
                : t(
                    `There is no report, so only the tables' own ${aloneTotals} total rows are checked, by the program. The data is summarised and can be asked about.`,
                    `没有报告，所以只核对表内的 ${aloneTotals} 个合计行和小计行（由程序直接计算），并说明这份数据；也可以就它提问。`,
                  )
              : !hasReport
              ? t('Choose the report to check.', '还差报告：选择要核验的报告。')
              : !hasData
                ? t(
                    'Choose the data the report cites; its numbers are checked against it.',
                    '还差数据：选择报告引用的表格，报告里的数字会和它核对。',
                  )
                : reportBook
                  ? t(
                      'The key numbers of the table are checked against the data; ask about any other number after the check.',
                      '表格里的重点数字会和原始数据核对；其他数字可以在核对后提问。',
                    )
                  : whole
                    ? t('The key numbers in the report are checked against every table.', '报告里的重点数字会和全部数据表核对。')
                    : t('Next, confirm what each column means.', '下一步确认每一列的含义。')}
          </p>
          <div className="sample-pick">
            {t('Examples:', '示例：')}{' '}
            {SAMPLES.map((s) => (
              <button key={s.id} className="text-button" aria-pressed={mat.sampleId === s.id} onClick={() => useSample(s.id)}>
                {lang === 'zh' ? s.title_zh : s.title}
              </button>
            ))}
          </div>
          {mat.reportFile && mat.dataFile && reportBook && (
            <p>
              <button className="text-button" disabled={reading} onClick={() => void swap()}>
                {t('Swap the table and the data', '表格和数据放反了？对调')}
              </button>
            </p>
          )}
          {aloneMode && !(hasReport && hasData) && cutRows.length > 0 && (
            <p>
              {cutRows
                .map((k) =>
                  t(
                    `"${k.name}" is large: only its first ${k.kept} of ${k.rows} rows are read.`,
                    `「${k.name}」很大，只读入前 ${k.kept} 行（共 ${k.rows} 行）。`,
                  ),
                )
                .join(' ')}
            </p>
          )}
          {err && (
            <p className="form-error" role="alert">
              {err}
            </p>
          )}
        </div>
        <div className="input-actions">
          {sample ? (
            <button className="text-button" onClick={() => p.go('review', { check: sample.id, claim: null })}>
              {t('Open the example directly', '直接阅读示例')}
            </button>
          ) : (
            <span />
          )}
          <button className="primary" onClick={next} disabled={busy || reading || ((!hasReport || !hasData) && !aloneMode)}>
            {busy || reading
              ? reading || !book
                ? t('Reading the file…', '正在读取文件…')
                : t('Starting…', '正在开始…')
              : aloneMode && !(hasReport && hasData)
                ? t('Open the data →', '查看这份数据 →')
                : book
                ? t('Run the check →', '开始核验 →')
                : t('Next: confirm columns →', '下一步：确认字段 →')}
          </button>
        </div>
      </section>
    </section>
  );
}
