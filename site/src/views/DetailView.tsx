import { useT } from '../i18n';
import { humanColumn } from '../lib/explain';
import { unitLabel } from '../lib/model';
import { Compare } from './Evidence';
import { SourceRows } from './SourceTable';
import { labelOf, type WithModel } from './shared';
import { shownOf } from './outside';

export function DetailView(p: WithModel) {
  const t = useT();
  const { model, route } = p;
  const item = model.items.find((i) => i.id === route.claim) ?? model.items[0];
  if (!item)
    return (
      <section id="detail" className="view">
        <div className="detail-heading">
          <h1>{t('Evidence details', '证据详情')}</h1>
        </div>
      </section>
    );
  const next = model.items[(item.index + 1) % model.items.length];
  const metric = model.columns.find((c) => c.column_id === item.finding.resolution?.metric);
  return (
    <section id="detail" className="view">
      <div className="detail-heading">
        <div>
          <div className="eyebrow">
            {t('Report / check', '报告 / 核验项')} {item.index + 1} / {model.items.length}
          </div>
          <h1>{t('Evidence details', '证据详情')}</h1>
        </div>
        <button className="text-button" onClick={() => p.go('source')} data-focus="source-open">
          {t('Open source file', '查看源文件')} →
        </button>
      </div>
      <div className="detail-grid">
        <section className="panel detail-card">
          <span className={`tag ${shownOf(item)}`}>{labelOf(t, shownOf(item))}</span>
          <h2>{t('Original sentence', '报告原句')}</h2>
          <p className="detail-quote" lang="en">
            {item.claim.sentence}
          </p>
          <Compare item={item} />
          <h2>{t('Calculation', '计算过程')}</h2>
          <p className="formula">{item.formulaText ?? t('Not calculated.', '未计算。')}</p>
          <p className="calc-note">{item.headline}</p>
          <p className="calc-note">{item.note !== item.headline ? item.note : ''}</p>
          <h2>{t('Location', '定位信息')}</h2>
          <p className="calc-note">
            {model.check.reportName} · {t(`line ${item.line}`, `第 ${item.line} 行`)}
          </p>
          {model.items.length > 1 && (
            <button className="text-button" onClick={() => p.replace({ claim: next.id })}>
              {t('Next check', '下一项')} →
            </button>
          )}
        </section>
        <section className="panel detail-card">
          <h2>{t('Rows used in the calculation', '用于计算的数据行')}</h2>
          <SourceRows model={model} item={item} openCell={p.openCell} caption="" />
          <h2>{t('Units and periods', '单位与期间')}</h2>
          <p className="calc-note">
            {metric
              ? [humanColumn(metric.name), unitLabel(metric.name, metric.unit), `${t('scale', '缩放')} ×${metric.input_scale}`]
                  .filter(Boolean)
                  .join(' · ')
              : t('Column not determined', '未确定对应列')}
            <br />
            {model.periodOrder ? t(`Period order: ${model.periodOrder}`, `期间顺序：${model.periodOrder}`) : ''}
            <br />
            {item.cellRefs.length
              ? t(`Source cells: ${item.cellRefs.join(', ')}`, `源单元格：${item.cellRefs.join('、')}`)
              : t('Source cells have not been confirmed', '尚未确认源单元格')}
          </p>
          <button className="text-button" onClick={() => p.go('source')} data-focus="source-open-2">
            {t('Open the complete CSV', '打开完整 CSV 数据')} →
          </button>
          <p className="calc-note">{t('Select a cell to see related checks.', '点击单元格，查看关联核验项。')}</p>
        </section>
      </div>
    </section>
  );
}
