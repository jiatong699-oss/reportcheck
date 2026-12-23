import { useEffect, useMemo, useRef, useState } from 'react';
import { callEngine } from '../engine/client';
import { useLang, useT } from '../i18n';
import { byRoles, defaultRoles, oneWorkbook, reviewPlan, sameFile, skippedText, BOOK_CAP } from '../lib/book';
import { noiseIds } from '../lib/noise';
import { keepRows, plainSummary, tablesText } from '../lib/corpus';
import { comparedIds, ownStart, reportTables, tableIds } from '../lib/owntables';
import { decodeAs, type Encoding, encodingLabel, ENCODINGS } from '../lib/decode';
import { errorText } from '../lib/errors';
import { aloneTables, csvFrom, dataTables, enc, type Materials, ownFiles, readDropped, sampleMaterials, tableText, WHOLE } from '../lib/materials';
import { fetchPage, fillNote, pageFile } from '../lib/printed';
import { keptFile } from '../lib/reread';
import { newId, SAMPLES, saveCheck } from '../lib/store';
import { type Check } from '../types';
import { sheetTables } from '../startdata';
import { download, type Props } from './shared';

export function StartView(p: Props) {
  const t = useT();
  const { lang } = useLang();
  const mat = p.materials ?? sampleMaterials(SAMPLES.find((s) => s.id === p.route.check)?.id ?? SAMPLES[0].id);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sample = SAMPLES.find((s) => s.id === mat.sampleId);
  const hasReport = mat.reportText.trim() !== '';
  const whole = mat.csvSource?.kind === 'xlsx' && mat.csvSource.sheet === WHOLE ? mat.csvSource : null;
  // A workbook that is both the report and the data shows as one card.
  const one = whole && oneWorkbook(mat) ? whole : null;
  // Sheets of the workbook that give no data table, with the reason, so none goes missing without a word.
  // Worked out once per file: a large workbook takes a while to read into tables.
  const roles = useMemo(() => (whole ? (mat.roles ?? defaultRoles(whole.sheets, mat.reportSheet)) : []), [whole, mat.roles, mat.reportSheet]);
  const skipped = useMemo(() => (whole ? byRoles(whole.sheets, roles).skipped : []), [whole, roles]);
  // The files chosen and what the program took each for, in words. The visitor assigns nothing.
  const files: { name: string; role: string }[] = [];
  if (one) {
    const names = roles.flatMap((r, i) => (r === 'summary' ? [one.sheets[i].name] : []));
    const data = (mat.tables ?? []).length;
    files.push({
      name: one.fileName,
      role: t(
        `${one.fileName}: a workbook. Its summary (${names.join(', ')}) is checked against its ${data} data tables.`,
        `${one.fileName}：工作簿。汇总表（${names.join('、')}）会和其中的 ${data} 张数据表核对。`,
      ),
    });
  } else {
    const dataName = mat.csvText.trim() || mat.tables?.length ? mat.csvName : '';
    if (mat.reportText.trim())
      files.push({
        name: mat.reportName,
        role: !mat.reportBook
          ? t(`${mat.reportName}: the report.`, `${mat.reportName}：报告。`) + (mat.reportFill ? ' ' + fillNote(mat.reportFill, lang) : '')
          : dataName
            ? t(`${mat.reportName}: a table to check against the data.`, `${mat.reportName}：要核对的表格，和数据核对。`)
            : t(`${mat.reportName}: a table, looked at on its own.`, `${mat.reportName}：表格，单独查看。`),
      });
    if (dataName) files.push({ name: dataName, role: t(`${dataName}: the data.`, `${dataName}：数据。`) });
  }
  // A report and data are always checked against the data's tables, with no column settings: a whole workbook, one
  // worksheet or a CSV, and a report written as text or as a table file. Read once per file: a large table takes a
  // while to read into tables.
  const reportBook = mat.reportBook;
  const tables = useMemo(() => (whole || mat.reportBook ? dataTables(mat) : sheetTables(mat)), [mat, whole]);
  const hasData = tables.length > 0;
  // A data file in which no table was found (no row of column names, or no number): said, not taken for no data.
  const noTable = !hasData && mat.csvText.trim() !== '' && !whole;
  // What a full review will check and roughly cost: the numbers the engine finds that the review would check.
  // A report with no data (not a table file): checked against itself, its own tables as its data.
  const ownMode = hasReport && !hasData && !noTable && !mat.reportBook && !one;
  const own = useMemo(() => (ownMode ? reportTables(mat.reportText) : null), [ownMode, mat.reportText]);
  const [count, setCount] = useState<number | null>(null);
  // Of a report on its own: how many numbers compare with last year (they need outside data and are not asked about).
  const [compared, setCompared] = useState(0);
  useEffect(() => {
    setCount(null);
    if (!(one || ownMode) || !hasReport) return;
    let live = true;
    void callEngine('book_start', { report: enc(mat.reportText) }).then((r) => {
      if (!live || r.error) return;
      const noise = noiseIds(mat.reportText, r);
      const data = own ? tableIds(r.claims, own.spans) : new Set<string>();
      const last = own ? comparedIds(mat.reportText, r.claims.filter((c: { claim_id: string }) => !noise.has(c.claim_id))) : new Set<string>();
      type C = { parse_reason?: string | null; claim_id: string };
      const open = r.claims.filter((c: C) => !c.parse_reason && !noise.has(c.claim_id) && !data.has(c.claim_id));
      setCount(open.filter((c: C) => !last.has(c.claim_id)).length);
      setCompared(open.filter((c: C) => last.has(c.claim_id)).length);
    });
    return () => {
      live = false;
    };
  }, [one, ownMode, own, hasReport, mat.reportText]);
  const plan = (one || ownMode) && hasReport && count !== null ? reviewPlan(count, own ? own.tables : tables) : null;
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
  const input = useRef<HTMLInputElement>(null);
  /** Files added: with the files already chosen, each is read for what it is (a report, data or a whole workbook). */
  const addFiles = async (picked: File[]) => {
    if (!picked.length) return;
    setErr(null);
    setReading(true);
    try {
      const have = mat.sampleId ? [] : [mat.reportFile, mat.dataFile].filter((f): f is File => !!f);
      const all = [...have, ...picked].filter((f, i, a) => a.findIndex((g) => sameFile(f, g)) === i);
      p.setMaterials({ ...(await readDropped(all)), ...fresh });
    } catch (e) {
      setErr(errorText((e as Error).message, lang));
    } finally {
      setReading(false);
    }
  };
  /** A web page by its address, read through the site as a report file of its own (kept with the check like a file). */
  const [address, setAddress] = useState('');
  const addAddress = async () => {
    const typed = address.trim();
    if (!typed) return;
    setErr(null);
    setReading(true);
    try {
      const page = await fetchPage(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : 'https://' + typed);
      const have = mat.sampleId ? [] : [mat.dataFile].filter((f): f is File => !!f);
      p.setMaterials({ ...(await readDropped([...have, pageFile(page)])), ...fresh });
      setAddress('');
    } catch (e) {
      setErr(errorText((e as Error).message, lang));
    } finally {
      setReading(false);
    }
  };
  const clear = () => {
    setErr(null);
    p.setMaterials({ ...sampleMaterials(SAMPLES[0].id), sampleId: undefined, reportName: '', reportText: '', csvName: '', csvText: '', csvBytes: new Uint8Array(), base: undefined });
  };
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
      reportFile: await keptFile(mat),
      reportFill: mat.reportFill,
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

  /** A report with no data: its summary and key numbers, checked against its own numbers and the tables in it. */
  const runOwn = async () => {
    if (!own) return;
    setBusy(true);
    const result = await callEngine('book_start', { report: enc(mat.reportText) });
    if (result.error) {
      setBusy(false);
      return setErr(errorText(result.error, lang));
    }
    const sub = await callEngine('book_subtotals', { tables: JSON.stringify(own.tables) });
    setBusy(false);
    // Numbers compared with last year need last year's value: said so now, never asked about.
    const start = ownStart(mat.reportText, result as Check['result'], own.spans);
    const c: Check = {
      id: newId(),
      kind: 'local',
      createdAt: Date.now(),
      title: /^#\s+(.+)$/m.exec(mat.reportText)?.[1]?.trim() ?? mat.reportName.replace(/\.[a-z0-9]{1,8}$/i, ''),
      csvName: '',
      csvSize: 0,
      reportName: mat.reportName,
      report: mat.reportText,
      reportFile: await keptFile(mat),
      reportFill: mat.reportFill,
      csv: '',
      contract: { columns: [], status: 'confirmed' },
      result: start.result,
      valueMatches: {},
      book: [...own.tables, start.table],
      subtotals: sub.ok ?? [],
      own: { spans: own.spans },
    };
    await saveCheck(c);
    p.addCheck(c);
    p.go('review', { check: c.id, claim: null, filter: 'all', list: false });
  };

  const next = async () => {
    setErr(null);
    if (aloneMode && !(hasReport && hasData)) return runAlone();
    if (ownMode) return runOwn();
    if (hasReport && hasData) return runBook();
  };

  return (
    <section id="start" className="view">
      <div className="title-row">
        <div>
          <div className="eyebrow">{t('Local check / materials', '本机核验 / 材料')}</div>
          <h1>{t('Prepare your materials', '准备核验材料')}</h1>
          <p className="subtitle">
            {t(
              'Add one file or several: reports and tables alike. The program works out what each is.',
              '放入一个或几个文件，报告、表格都可以，程序会判断各是什么。',
            )}
          </p>
        </div>
      </div>
      <div className="steps">
        <span className="current">{t('1 Materials', '1 选择材料')}</span>
        <span>{t('2 Evidence', '2 阅读证据')}</span>
      </div>
      <section className="panel input-panel">
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept=".docx,.docm,.doc,.wps,.rtf,.odt,.pdf,.pptx,.htm,.html,.txt,.md,.markdown,.xlsx,.xlsm,.xls,.et,.ods,.csv,.tsv,text/*,application/pdf"
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <div
          className="input-file"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void addFiles([...e.dataTransfer.files]);
          }}
        >
          <span className="file-kind">{files.length ? (one || (hasData && !hasReport) ? csvKind : files.length > 1 ? '2+' : (/\.([a-z0-9]{1,5})$/i.exec(mat.reportName)?.[1] ?? 'TXT').toUpperCase()) : '+'}</span>
          <div>
            <h2>{files.length ? files.map((f) => f.name).join(' + ') : t('No file yet', '还没有选择文件')}</h2>
            {files.length ? (
              <ul className="file-roles">
                {files.map((f) => (
                  <li key={f.role}>{f.role}</li>
                ))}
              </ul>
            ) : (
              <p>
                {t(
                  'Reports (Word, PDF, PowerPoint, web page or text) and tables (Excel, OpenDocument or CSV); drop them here.',
                  '报告（Word、PDF、PPT、网页或文本）和表格（Excel、OpenDocument 表格或 CSV），也可以直接拖到这里。',
                )}
              </p>
            )}
            {whole && skipped.length > 0 && <p>{skippedText(skipped, lang)}</p>}
            {mat.reportSource && mat.reportSource.encoding !== 'utf-8' && encodingPicker('report', mat.reportSource.encoding)}
            <form
              className="file-address"
              onSubmit={(e) => {
                e.preventDefault();
                void addAddress();
              }}
            >
              <input
                type="text"
                inputMode="url"
                value={address}
                disabled={reading}
                placeholder={t('or enter a web page’s address', '或输入网址')}
                aria-label={t('Web page address', '网页网址')}
                onChange={(e) => setAddress(e.target.value)}
              />
              <button className="text-button" type="submit" disabled={reading || !address.trim()}>
                {t('Read', '读取')}
              </button>
            </form>
            {mat.csvSource?.kind === 'text' && mat.csvSource.encoding !== 'utf-8' && encodingPicker('csv', mat.csvSource.encoding)}
          </div>
          <div className="file-actions">
            <button className="text-button" disabled={reading} onClick={() => input.current?.click()}>
              {files.length ? t('Add a file…', '再添加文件…') : t('Choose files…', '选择文件…')}
            </button>
            {files.length > 0 && !sample && (
              <button className="text-button" disabled={reading} onClick={clear}>
                {t('Start over', '重新选择')}
              </button>
            )}
            {sample && (
              <button className="text-button" onClick={() => download(sample.reportName, sample.report, 'text/markdown;charset=utf-8')}>
                {t('Download example ↓', '下载示例报告 ↓')}
              </button>
            )}
          </div>
        </div>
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
              ? t('Add a report, a table, or both.', '放入报告、表格，或者两样都放。')
              : ownMode
                ? plan
                  ? plan.checked
                    ? t(
                        `${compared > plan.numbers ? 'Most numbers of this report compare with last year. ' : ''}Of its ${compared + plan.numbers} numbers, ${compared} compare with last year and need last year's data, so they are not checked; the other ${plan.numbers} can be checked from the report itself, and ${plan.checked} are checked now${plan.numbers > plan.checked ? ' (the key numbers first)' : ''}. There is no data file, so the report is checked against itself: parts against totals, shares, the same number written twice${own?.tables.length ? `, and the ${own.tables.length} tables in it` : ''}. A number the report cannot work out says why. About ${plan.calls} model requests.`,
                        `${compared > plan.numbers ? '这份报告的数字大多是和上年的比较。' : ''}报告里共 ${compared + plan.numbers} 个数：${compared} 个是和上年的比较（增速、增减），需要上年数据，不核对；其余 ${plan.numbers} 个只用报告就能核对，本次核对其中 ${plan.checked} 个${plan.numbers > plan.checked ? '（重点数字优先）' : ''}。没有数据表，先检查报告内部是否自洽：分项和总数、占比、前后同一个数${own?.tables.length ? `，以及报告自带的 ${own.tables.length} 张表` : ''}；算不出的数会写明原因。预计约 ${plan.calls} 次模型请求。`,
                      )
                    : t('The report has no numbers to check; it is summarised and can be asked about.', '报告里没有要核对的数字；会写出摘要，也可以就它提问。')
                  : t('Counting the numbers of the report…', '正在数报告里要核对的数字……')
              : noTable
                ? t(
                    `No table was found in ${mat.csvName}: it needs a row of column names and rows with numbers.`,
                    `没在 ${mat.csvName} 里找到表格：需要一行列名，以及带数字的数据行。`,
                  )
              : !hasData
                ? t('Add a report, a table, or both.', '放入报告、表格，或者两样都放。')
                : reportBook
                  ? t(
                      'The key numbers of the table are checked against the data; ask about any other number after the check.',
                      '表格里的重点数字会和原始数据核对；其他数字可以在核对后提问。',
                    )
                  : whole
                    ? t('The key numbers in the report are checked against every table.', '报告里的重点数字会和全部数据表核对。')
                    : t(
                        'The key numbers in the report are checked against the table: single rows, totals over any rows, shares, averages and changes.',
                        '报告里的重点数字会和这张表核对：单行的值、任意几行的合计、占比、平均和变化都能算。',
                      )}
          </p>
          <div className="sample-pick">
            {t('Examples:', '示例：')}{' '}
            {SAMPLES.map((s) => (
              <button key={s.id} className="text-button" aria-pressed={mat.sampleId === s.id} onClick={() => useSample(s.id)}>
                {lang === 'zh' ? s.title_zh : s.title}
              </button>
            ))}
          </div>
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
          <button className="primary" onClick={next} disabled={busy || reading || (!(hasReport && hasData) && !aloneMode && !ownMode)}>
            {busy || reading
              ? reading
                ? t('Reading the file…', '正在读取文件…')
                : t('Starting…', '正在开始…')
              : aloneMode && !(hasReport && hasData)
                ? t('Open the data →', '查看这份数据 →')
                : t('Run the check →', '开始核验 →')}
          </button>
        </div>
      </section>
    </section>
  );
}
