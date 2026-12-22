import { BookEvidence } from '../BookViews';
import { Readings } from '../Recheck';
import { useAgent } from '../agent';
import { useLang, useT } from '../i18n';
import { canonicalJson } from '../lib/canonical';
import { claudeError } from '../lib/claude';
import { type Item, type Model } from '../lib/model';
import { bucketOf } from '../lib/review';
import { Provenance } from './Provenance';
import { SourceRows } from './SourceTable';
import { download, labelOf, type Props, type WithModel } from './shared';
import { shownOf } from './outside';

export function Evidence(p: WithModel & { item: Item; onAsk?: () => void }) {
  const t = useT();
  const { item, model } = p;
  const agent = useAgent();
  if (model.check.book)
    return (
      <div className="ev-body">
        <div className="ev-tags">
          <span className={`tag ${shownOf(item)}`}>{labelOf(t, shownOf(item))}</span>
        </div>
        <h2 className="ev-title">{item.short}</h2>
        <p className="ev-sentence">{item.claim.sentence}</p>
        <Compare item={item} />
        <BookEvidence
          item={item}
          running={agent.progress?.checkId === model.check.id}
          open={(locate) => p.go('source', { claim: item.id, locate })}
        />
        <div className="evidence-actions">
          <button className="text-button export-evidence" onClick={() => exportEvidence(model, item)}>
            {t('Export this check', '导出当前证据')} ↓
          </button>
          {p.onAsk && (
            <button className="text-button ws-ask-link" onClick={p.onAsk}>
              <span className="ws-spark" aria-hidden="true">
                ✦
              </span>{' '}
              {t('Ask about this evidence', '询问这项证据')}
            </button>
          )}
        </div>
      </div>
    );
  return (
    <div className="ev-body">
      <div className="ev-tags">
        <span className={`tag ${shownOf(item)}`}>{labelOf(t, shownOf(item))}</span>
      </div>
      <h2 className="ev-title">{item.short}</h2>
      <p className="ev-sentence" lang="en">
        {item.claim.sentence}
      </p>
      <Compare item={item} />
      <AgentBox model={model} item={item} go={p.go} />
      <div className="calculation">
        <div className="label">{t('Calculation', '计算过程')}</div>
        <div className="formula">{item.formulaText ?? t('Not calculated.', '未计算。')}</div>
        <p className="calc-note">{item.note}</p>
      </div>
      <div className="source-head">
        <span>
          {t('Source data', '源数据')}
          {item.metricName ? ' · ' + item.metricName : ''}
        </span>
        <button onClick={() => p.go('source')} data-focus="source-open">
          {model.check.csvName} ↗
        </button>
      </div>
      <SourceRows model={model} item={item} openCell={p.openCell} caption={t('Source rows for this check', '本项使用的源数据')} />
      <Provenance {...p} item={item} />
      <div className="evidence-actions">
        <button className="text-button full-detail-button" data-focus="detail-open" onClick={() => p.go('detail')}>
          {t('View evidence details', '查看证据详情')} →
        </button>
        <button className="text-button export-evidence" onClick={() => exportEvidence(model, item)}>
          {t('Export this check', '导出当前证据')} ↓
        </button>
        {p.onAsk && (
          <button className="text-button ws-ask-link" onClick={p.onAsk}>
            <span className="ws-spark" aria-hidden="true">
              ✦
            </span>{' '}
            {t('Ask about this evidence', '询问这项证据')}
          </button>
        )}
      </div>
    </div>
  );
}

export function Compare({ item }: { item: Item }) {
  const t = useT();
  return (
    <div className="compare">
      <div>
        <span>{t('Reported value', '报告值')}</span>
        <b>{item.reported}</b>
      </div>
      <div>
        <span>{t('Calculated value', '按数据计算')}</span>
        <b className={`calc-${shownOf(item)}`}>{item.computed ?? labelOf(t, shownOf(item))}</b>
        {item.computedNote && <span>{item.computedNote}</span>}
      </div>
    </div>
  );
}

function exportEvidence(model: Model, item: Item) {
  const rows = item.rowsAreCandidates
    ? []
    : item.rows.map((r) => Object.fromEntries(model.table.headers.map((h, i) => [h, model.table.rows[r][i]])));
  download(
    `reportcheck-${item.id}.json`,
    canonicalJson({
      schema_version: 'web-evidence-v1',
      engine_version: model.check.result.engine_version,
      synthetic_example: model.check.kind === 'sample',
      model_calls: 0,
      report: model.check.reportName,
      data: model.check.csvName,
      claim: item.claim,
      finding: item.finding,
      source_cells: item.cellRefs,
      source_rows: rows,
    }),
    'application/json',
  );
}

function needsAgent(item: Item) {
  return item.finding.reason_code === 'mapping_ambiguous';
}

function AgentBox({ model, item }: { model: Model; item: Item; go: Props['go'] }) {
  const t = useT();
  const { lang } = useLang();
  const agent = useAgent();
  const ep = agent.episodes(model.check)[item.id];
  const running = agent.progress?.checkId === model.check.id && agent.progress.active.includes(item.id);
  const failed = agent.failed(model.check)[item.id];
  if (running)
    return (
      <div className="agent-box">
        <div className="agent-box-head">
          <span className="ws-pulse" aria-hidden="true" />
          <b>{t('Re-checking…', '正在重新核验……')}</b>
        </div>
      </div>
    );
  if (ep) {
    const bucket = bucketOf(item, ep, lang);
    const head =
      ep.end === 'submitted'
        ? t('Matching data row found', '已找到对应的数据行')
        : bucket === 'notfound'
          ? t('This number is not in the data, so it was not checked.', '数据里没找到这个数字对应的行或列，所以没有核验。')
          : t('The report does not say which data row it means', '报告没有写清楚指的是哪一行数据');
    return (
      <div className="agent-box">
        <div className="agent-box-head">
          <b>{head}</b>
        </div>
        {bucket === 'unclear' && <Readings ep={ep} />}
      </div>
    );
  }
  if (failed)
    return (
      <div className="agent-box">
        <div className="agent-box-head">
          <b>
            {t('This number could not be checked this time. ', '这个数字这次没能核验：')}
            {claudeError(failed, lang)}
          </b>
        </div>
        <p className="calc-note">{t('It is tried again when the page is reloaded.', '刷新页面后会自动再试。')}</p>
      </div>
    );
  if (!needsAgent(item)) return null;
  return (
    <div className="agent-box idle">
      <div className="agent-box-head">
        <b>
          {t(
            'Not sure yet which data row this number refers to. It is re-checked automatically.',
            '还不能确定这个数字对应哪一行数据，会自动复核。',
          )}
        </b>
      </div>
    </div>
  );
}
