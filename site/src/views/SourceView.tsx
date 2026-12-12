import { useEffect, useRef } from 'react';
import { useLang, useT } from '../i18n';
import { humanColumn } from '../lib/explain';
import { claimsUsingCell, colLetter, csvLine, type Model, unitLabel } from '../lib/model';
import { formatRaw } from '../lib/num';
import { SAMPLES } from '../lib/store';
import { DataTable } from './SourceTable';
import { tableDoc } from '../lib/exports';
import { ExportMenu } from './ExportMenu';
import { type WithModel } from './shared';

export function SourceView(p: WithModel) {
  const t = useT();
  const { lang } = useLang();
  const { model, route } = p;
  const item = model.items.find((i) => i.id === route.claim);
  const all = model.table.rows.map((_, i) => i);
  const cols = model.table.headers.map((_, i) => i);
  const hl = new Set(item && !item.rowsAreCandidates ? item.rows : []);
  useEffect(() => {
    if (!route.locate) return;
    const el = document.querySelector<HTMLElement>(`#sourceTable [data-cell="${route.locate}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    el.focus({ preventScroll: true });
    const id = setTimeout(() => el.classList.remove('flash'), 2400);
    return () => clearTimeout(id);
  }, [route.locate]);
  const roleName = (r: string) =>
    r === 'entity'
      ? t('Entity', '实体')
      : r === 'time'
        ? t('Period', '期间')
        : r === 'metric'
          ? t('Metric', '指标')
          : t('Not used', '不使用');
  const usedBy = (name: string) =>
    model.items.filter((i) => !i.rowsAreCandidates && i.cells.some((c) => model.table.headers[c.col] === name)).length;
  const others = [
    ...SAMPLES.map((s) => ({ id: s.id, name: s.csvName, label: lang === 'zh' ? s.title_zh : s.title })),
    ...p.locals.map((c) => ({ id: c.id, name: c.csvName, label: c.title.replace(/ · (Agent|re-check)$/, '') })),
  ];
  return (
    <section id="source" className="view ws-page">
      <div className="ws-crumb">
        <span>
          <button className="ws-link back-link" data-focus="back" onClick={p.back}>
            ‹ {t('Back', '返回')}
          </button>
          <span>
            {t('Data sources', '数据源')} / {model.check.csvName}
          </span>
        </span>
        <label className="ws-pick">
          <span className="sr-only">{t('Data source', '数据源')}</span>
          <select value={model.check.id} onChange={(e) => p.replace({ check: e.target.value, claim: null, locate: null })}>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} · {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="ws-title-row">
        <div>
          <h1>{model.check.csvName}</h1>
          <p className="ws-sub">
            {item
              ? t(
                  `Highlighted rows are used by check ${item.index + 1} (${item.reported}).`,
                  `高亮行是第 ${item.index + 1} 项（${item.reported}）使用的源数据。`,
                )
              : t('Select a cell to see related checks.', '点击单元格，查看关联核验项。')}
          </p>
        </div>
        <div className="ws-title-actions">
          <ExportMenu
            doc={() =>
              tableDoc(
                model.check.csvName.replace(/\.[a-z0-9]{1,5}$/i, ''),
                model.table.headers,
                model.table.rows,
                model.table.rows.map((_, k) => k),
                lang,
              )
            }
          />
          {item && (
            <button
              className="ws-btn"
              onClick={() => p.go('review', { claim: item.id, locate: 'claim:' + item.id, list: false })}
              data-focus="return-evidence"
            >
              {t('Back to the number in the report', '回到报告中的数字')} →
            </button>
          )}
        </div>
      </div>
      <dl className="ws-facts">
        <div>
          <dt>{t('Rows', '数据行')}</dt>
          <dd>{model.table.rows.length}</dd>
        </div>
        <div>
          <dt>{t('Columns', '列')}</dt>
          <dd>{model.table.headers.length}</dd>
        </div>
        <div>
          <dt>{t('Period order', '期间顺序')}</dt>
          <dd>{model.periodOrder ?? '—'}</dd>
        </div>
        <div>
          <dt>{t('Used by checks', '被核验项使用')}</dt>
          <dd>
            {model.items.filter((i) => !i.rowsAreCandidates && i.cells.length).length} / {model.items.length}
          </dd>
        </div>
      </dl>
      <section className="ws-section">
        <h2>{t('Columns and how they are read', '字段与读取方式')}</h2>
        <div className="ws-fields">
          {model.columns.map((c) => (
            <div key={c.column_id} className="ws-field">
              <b>{humanColumn(c.name)}</b>
              <span className={'ws-role r-' + c.role}>{roleName(c.role)}</span>
              <small>
                {[
                  c.role === 'metric' ? unitLabel(c.name, c.unit) || c.unit : '',
                  c.role === 'metric' ? `${t('scale', '缩放')} ×${c.input_scale}` : '',
                  c.role === 'metric' ? t(`${usedBy(c.name)} check(s)`, `${usedBy(c.name)} 个核验项使用`) : '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </small>
            </div>
          ))}
        </div>
      </section>
      <div className="panel source-panel">
        <div className="panel-head">
          <b>{t('Preview', '数据预览')}</b>
          <span>{model.unitSummary}</span>
        </div>
        <div id="sourceTable">
          <DataTable model={model} rows={all} cols={cols} highlight={hl} openCell={p.openCell} caption="" />
        </div>
        <div className="source-note">
          {t(
            'Row 1 is the header; line numbers follow the original CSV. Select a value to see which checks use it.',
            '第 1 行为表头，行号按 CSV 原始行号显示。点击数值查看哪些核验项用到它。',
          )}
        </div>
      </div>
    </section>
  );
}

export function CellDialog({
  model,
  row,
  col,
  onClose,
  onPick,
  closeLabel,
}: {
  model: Model;
  row: number;
  col: number;
  onClose: () => void;
  onPick: (id: string) => void;
  closeLabel: string;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector<HTMLElement>('.cell-dialog-head button')?.focus();
  }, []);
  const raw = model.table.rows[row]?.[col] ?? '';
  const info = model.columns.find((c) => c.name === model.table.headers[col]);
  const keys = model.columns
    .filter((c) => c.role === 'entity' || c.role === 'time')
    .map((c) => model.table.rows[row]?.[model.table.headers.indexOf(c.name)])
    .filter(Boolean);
  const users = claimsUsingCell(model, row, col);
  return (
    <dialog
      ref={ref}
      aria-labelledby="cellTitle"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="cell-dialog-head">
        <h2 id="cellTitle">
          {colLetter(col)}
          {csvLine(row)} · {formatRaw(raw)} {info ? unitLabel(info.name, info.unit).replace('%', '') : ''}
        </h2>
        <button onClick={onClose}>{closeLabel}</button>
      </div>
      <div id="cellInfo">
        <p>
          {model.check.csvName} · {keys.join(' · ')} · {humanColumn(model.table.headers[col])}
        </p>
        <p className="calc-note">
          {users.length
            ? t('Checks that use this cell:', '使用该单元格的核验项：')
            : t('No check uses this cell.', '没有核验项使用这个单元格。')}
        </p>
        {users.map((u) => (
          <button key={u.id} className="cell-claim" onClick={() => onPick(u.id)}>
            <b>{u.reported}</b>
            <span>{u.short}</span>
            <span aria-hidden="true">→</span>
          </button>
        ))}
      </div>
    </dialog>
  );
}
