import { useT } from '../i18n';
import { Grid } from './ResultsAudit';
import v5Results from './agent-v5.json';
import v6Results from './agent-v6.json';

const R = v5Results.aggregate.rules_agent_v5;
type Part = (typeof R)['all'];

export function AggregateResults() {
  const t = useT();
  const parts: [Part, string, string][] = [
    [R.sum, 'Totals', '合计'],
    [R.share, 'Shares', '占比'],
    [R.all, 'All', '全部'],
  ];
  const run = v5Results.run;
  const cost = Number(run.cost_usd).toFixed(2);
  const p50 = Number(run.seconds_per_call_p50).toFixed(1);
  const p95 = Number(run.seconds_per_call_p95).toFixed(1);
  const n = v5Results.aggregate.targets;
  const r6 = v6Results.run;
  return (
    <section className="panel results-panel">
      <h2>{t('Totals and shares', '合计和占比')}</h2>
      <p>
        {t(
          `${n} claims generated from two official excerpts (DEFRA regional agriculture, Statistics Canada Labour Force Survey): totals such as “North East and North West together had …” and shares such as “… accounted for …% of …”. Half are written from the data, half carry an error of +5% or −7%; the correct verdict and mapping follow from how each claim was built. These claims were run with rules + agent (v5); v6 carries these results.`,
          `从两份官方摘录（DEFRA 英格兰各地区农业、加拿大统计局劳动力调查）生成 ${n} 个说法：合计（如“North East and North West together had …”）和占比（如“… accounted for …% of …”）。一半按数据写对，另一半带 +5% 或 −7% 的误差；正确的结论和对应由构造决定。这批说法用规则加 Agent（v5）运行，v6 沿用这批结果。`,
        )}
      </p>
      <Grid
        title={t('Rules + agent (v5) on totals and shares', '规则加 Agent（v5）的合计和占比结果')}
        columns={[
          t('Claims', '说法'),
          t('Correct end to end', '对应和判定都正确'),
          t('Mapping correct', '对应正确'),
          t('Verdict correct', '判定正确'),
          t('Errors judged as matching', '误差判为一致'),
          t('False alarms on correct numbers', '写对的数字上误报'),
          t('Left unresolved', '判为待确认'),
        ]}
        rows={parts.map(([p, en, zh]) => [
          t(en, zh),
          `${p.end_to_end}/${p.n}`,
          `${p.mapping_correct}/${p.n}`,
          `${p.verdict_correct}/${p.n}`,
          `${p.injected_judged_match}/${p.injected}`,
          `${p.false_alarm}/${p.exact}`,
          `${p.unresolved}/${p.n}`,
        ])}
      />
      <p>
        {t(
          `The formal run of rules + agent (v5): ${run.jobs} claims, ${run.agent_episodes} handed to the agent, ${run.calls} model calls, $${cost}; median ${p50} s per call, 95th percentile ${p95} s. The formal run of rules + agent (v6): the ${r6.new_jobs} claims the rules did not extract went to the agent (the other ${r6.carried_jobs} carry the v5 results), ${r6.calls} model calls, $${Number(r6.cost_usd).toFixed(2)}.`,
          `规则加 Agent（v5）的正式运行：${run.jobs} 个说法，${run.agent_episodes} 个交给 Agent，${run.calls} 次模型调用，$${cost}；每次调用耗时中位数 ${p50} 秒，95 分位 ${p95} 秒。规则加 Agent（v6）的正式运行：规则没抽到的 ${r6.new_jobs} 个说法交给 Agent（其余 ${r6.carried_jobs} 个沿用 v5），${r6.calls} 次模型调用，$${Number(r6.cost_usd).toFixed(2)}。`,
        )}
      </p>
    </section>
  );
}
