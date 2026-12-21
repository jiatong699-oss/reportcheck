import { useRelayOn } from '../Recheck';
import { useAgent } from '../agent';
import { recheckable } from '../ask';
import { useLang, useT } from '../i18n';
import { claudeError } from '../lib/claude';
import { type Item, type Model } from '../lib/model';
import { type Summary } from '../types';
import { labelOf } from './shared';

/** What the report is about and the numbers that matter, each with where it stands against the data. */
export function ReportSummary({
  model,
  sum,
  select,
}: {
  model: Model;
  sum: Summary | 'running' | 'failed' | null;
  select: (id: string) => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const agent = useAgent();
  const relayOn = useRelayOn();
  // A workbook check has nothing to show without its key numbers, so say why they are missing.
  if (model.check.book && (!sum || sum === 'failed')) {
    const text = agent.error
      ? claudeError(agent.error, lang)
      : !agent.apiKey.trim() && relayOn === false
        ? t(
            'Checking without a key is unavailable right now; it starts on its own once a key is added in Settings.',
            '免密钥核对暂时不可用；在“设置”里填入自己的密钥后会自动开始。',
          )
        : null;
    return text ? (
      <section className="ws-card ws-summary">
        <p className="agent-error" role="alert">
          {text}
        </p>
      </section>
    ) : null;
  }
  if (sum === 'running')
    return (
      <section className="ws-card ws-summary" aria-busy="true">
        <p className="ws-summary-wait">
          <span className="ws-pulse" aria-hidden="true" />
          {model.check.alone ? t('Reading the data…', '正在读这份数据……') : t('Reading the report…', '正在读这份报告……')}
        </p>
      </section>
    );
  if (!sum || sum === 'failed') return null;
  const eps = agent.episodes(model.check);
  const failed = agent.failed(model.check);
  const running = agent.progress?.checkId === model.check.id ? agent.progress : null;
  const keys = sum.key.map((k) => ({ ...k, item: model.items.find((i) => i.id === k.id) })).filter((k) => k.item);
  const status = (i: Item) => {
    if (i.verdict !== 'unresolved') return <span className={'tag ' + i.verdict}>{labelOf(t, i.verdict)}</span>;
    if (running?.queue.includes(i.id) || (!eps[i.id] && recheckable(i) && running))
      return <span className="tag">{t('Checking…', '核对中…')}</span>;
    // The same word as the count above the list; why it has no verdict is the line under the number.
    return <span className="tag unresolved">{labelOf(t, 'unresolved')}</span>;
  };
  return (
    <section className="ws-card ws-summary">
      {sum.headline && <p className="ws-summary-head">{sum.headline}</p>}
      {agent.error && (
        <p className="agent-error" role="alert">
          {claudeError(agent.error, lang)}{' '}
          <button className="link-button" onClick={agent.clearError}>
            {t('Dismiss', '关闭')}
          </button>
        </p>
      )}
      {sum.points.length > 0 && (
        <ul className="ws-summary-points">
          {sum.points.map((x, k) => (
            <li key={k}>{x}</li>
          ))}
        </ul>
      )}
      {!!sum.columns?.length && (
        <>
          <h2>{t('What the columns mean', '各列的意思')}</h2>
          <dl className="ws-summary-columns">
            {sum.columns.map((c) => (
              <div key={c.name}>
                <dt>{c.name}</dt>
                <dd>{c.meaning}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {keys.length > 0 && (
        <>
          <h2>{t('Key numbers', '重点数字')}</h2>
          <div className="ws-keys">
            {keys.map(({ id, why, item }) => (
              <button key={id} className="ws-key" onClick={() => select(id)}>
                <span className="ws-key-top">
                  <b>{item!.reported}</b>
                  {status(item!)}
                </span>
                {why && <small>{why}</small>}
                {item!.verdict === 'unresolved' && !running?.queue.includes(id) && (eps[id] || model.check.book || item!.claim.parse_reason) && (
                  <small className="ws-key-why">{item!.short}</small>
                )}
                {failed[id] && <small className="ws-key-why">{claudeError(failed[id], lang)}</small>}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
