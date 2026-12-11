import { useT } from '../i18n';
import { colLetter, csvLine, type Item, type Model } from '../lib/model';
import { splitBlocks } from './Paper';
import { type WithModel } from './shared';

function cellLabel(model: Model, row: number, col: number) {
  const keys = model.columns
    .filter((c) => c.role === 'entity' || c.role === 'time')
    .map((c) => model.table.rows[row]?.[model.table.headers.indexOf(c.name)])
    .filter(Boolean);
  return `${colLetter(col)}${csvLine(row)}${keys.length ? ' · ' + keys.join(' · ') : ''}`;
}

function paragraphOf(model: Model, item: Item): number {
  const text = model.check.report;
  const blocks = splitBlocks(text).filter((b) => b.kind === 'p');
  const i = blocks.findIndex((b) => item.claim.location.start >= b.start && item.claim.location.end <= b.end);
  return i + 1;
}

function candidatesOf(model: Model, item: Item) {
  const raw = model.check.valueMatches?.[item.id] ?? [];
  return raw.map((m) => ({ row: m.row, col: model.table.headers.indexOf(m.column) })).filter((m) => m.col >= 0);
}

export function Provenance(p: WithModel & { item: Item }) {
  const t = useT();
  const { model, item } = p;
  const confirmed = item.rowsAreCandidates ? [] : item.cells;
  const candidates = confirmed.length ? [] : candidatesOf(model, item);
  const para = paragraphOf(model, item);
  const goCell = (row: number, col: number) => p.go('source', { claim: item.id, locate: colLetter(col) + csvLine(row) });
  return (
    <div className="provenance">
      <div className="label">{t('Where it comes from', '出处')}</div>
      <p className="calc-note">
        {t(
          `Report: ${model.check.reportName} · paragraph ${para} · line ${item.line}`,
          `报告：${model.check.reportName} · 第 ${para} 段 · 第 ${item.line} 行`,
        )}{' '}
        <button
          className="link-button"
          data-focus="locate-report"
          onClick={() => p.go('review', { claim: item.id, locate: 'claim:' + item.id, list: false })}
        >
          {t('Locate in report', '在报告中定位')}
        </button>
      </p>
      {confirmed.length > 0 && (
        <p className="calc-note">
          {t(`Data: ${model.check.csvName}`, `数据：${model.check.csvName}`)}{' '}
          {confirmed.map((c) => (
            <button key={c.row + ':' + c.col} className="link-button" onClick={() => goCell(c.row, c.col)}>
              {cellLabel(model, c.row, c.col)}
            </button>
          ))}
        </p>
      )}
      {candidates.length > 0 && (
        <p className="calc-note">
          {t('Cells with the same value:', '数值相同的单元格：')}{' '}
          {candidates.map((c) => (
            <button key={c.row + ':' + c.col} className="link-button cand" onClick={() => goCell(c.row, c.col)}>
              {cellLabel(model, c.row, c.col)}
            </button>
          ))}
        </p>
      )}
      {!confirmed.length && !candidates.length && (
        <p className="calc-note">{t('No cell in the data has this value.', '数据中没有数值相同的单元格。')}</p>
      )}
    </div>
  );
}
