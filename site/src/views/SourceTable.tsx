import { useT } from '../i18n';
import { humanColumn } from '../lib/explain';
import { colLetter, csvLine, type Item, type Model, unitLabel } from '../lib/model';
import { formatRaw } from '../lib/num';
import { type WithModel } from './shared';

export function SourceRows({
  model,
  item,
  openCell,
  caption,
}: {
  model: Model;
  item: Item;
  openCell: WithModel['openCell'];
  caption: string;
}) {
  const t = useT();
  if (!item.rows.length || item.rowsAreCandidates) {
    return (
      <div className="no-source">
        <b>{t('Source not confirmed', '未找到可确认的来源')}</b>
        <p>
          {item.verdict === 'unresolved' ? item.headline : t('No row in the data matches this description.', '数据中没有符合描述的行。')}
        </p>
        {item.rowsAreCandidates && (
          <p>
            {t(
              `Possible rows: ${item.rows.map((r) => 'line ' + csvLine(r)).join(', ')}.`,
              `可能相关的行：${item.rows.map((r) => '第 ' + csvLine(r) + ' 行').join('、')}。`,
            )}
          </p>
        )}
      </div>
    );
  }
  return (
    <DataTable model={model} rows={item.rows} cols={item.tableCols} highlight={new Set(item.rows)} openCell={openCell} caption={caption} />
  );
}

export function DataTable({
  model,
  rows,
  cols,
  highlight,
  openCell,
  caption,
}: {
  model: Model;
  rows: number[];
  cols: number[];
  highlight: Set<number>;
  openCell: WithModel['openCell'];
  caption: string;
}) {
  const t = useT();
  const { table, columns } = model;
  const colInfo = (c: number) => columns.find((x) => x.name === table.headers[c]);
  return (
    <table className="source-table">
      {caption && <caption className="label">{caption}</caption>}
      <thead>
        <tr>
          {cols.map((c, k) => {
            const info = colInfo(c);
            const u = info?.role === 'metric' ? unitLabel(info.name, info.unit) : '';
            const unit = u ? ' / ' + u : '';
            return (
              <th scope="col" key={c} className={info?.role === 'metric' ? 'num' : undefined}>
                {humanColumn(table.headers[c])}
                {k === 0 ? ' / ' + t('line', '行') : unit}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r} className={highlight.has(r) ? 'source-row' : ''}>
            {cols.map((c, k) => {
              const raw = table.rows[r]?.[c] ?? '';
              const info = colInfo(c);
              if (info?.role === 'metric') {
                const ref = colLetter(c) + csvLine(r);
                return (
                  <td key={c} className="num">
                    <button
                      className="cell-button"
                      data-cell={ref}
                      onClick={(e) => openCell(r, c, e.currentTarget)}
                      aria-label={t(`Inspect source cell ${ref}: ${raw}`, `查看源单元格 ${ref}：${raw}`)}
                    >
                      {formatRaw(raw)} <small>{ref}</small>
                    </button>
                  </td>
                );
              }
              return (
                <td key={c}>
                  {formatRaw(raw)}
                  {k === 0 && <span className="row-source"> · {csvLine(r)}</span>}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
