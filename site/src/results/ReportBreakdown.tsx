import { useT } from '../i18n';
import { Grid } from './ResultsAudit';
import data from './by-report.json';
import agentResults from './agent-v3.json';
import v5Results from './agent-v5.json';
import v6Results from './agent-v6.json';

const AGENT = agentResults.confirmation.rules_agent;
const V5 = v5Results.confirmation.rules_agent_v5;
const V6 = v6Results.confirmation.rules_agent_v6;
type Verdicts = { match: number; mismatch: number; unresolved: number; invalid: number };

const METHODS = [
  ['rules', 'Rules only', '纯规则'],
  ['rules_model', 'Rules + model', '规则加模型'],
  ['direct_model', 'Ask the model', '直接问模型'],
] as const;

export function ReportBreakdown() {
  const t = useT();
  const human = (h: { match: number; mismatch: number; unresolved: number }) =>
    [
      h.match ? t(`${h.match} match`, `一致 ${h.match}`) : '',
      h.mismatch ? t(`${h.mismatch} mismatch`, `不一致 ${h.mismatch}`) : '',
      h.unresolved ? t(`${h.unresolved} unresolved`, `待确认 ${h.unresolved}`) : '',
    ]
      .filter(Boolean)
      .join(t(', ', '，'));
  return (
    <section className="panel results-panel">
      <h2>{t('Report by report', '逐份报告')}</h2>
      <p>
        {t(
          'To measure accuracy, each report has an answer key: a person labelled every numeric claim before any method ran. The tables show how each method judged the claims; “correct” means both the verdict and the full mapping agree with the answer key. The two CSO reports also have results for three versions of rules + agent.',
          '为了衡量准确率，每份报告都有一份标准答案：在任何方法运行前，由人工逐条标注好每个数字说法。表中是各方法的判定分布，以及结论和对应都与标准答案一致的条数。CSO 两份报告另有三版规则加 Agent 的结果。',
        )}
      </p>
      <div className="report-cards">
        {data.reports.map((r) => (
          <div className="report-card" key={r.id}>
            <h3>
              {r.id}
              <span>{t(r.name_en, r.name_zh)}</span>
            </h3>
            <p className="report-meta">
              {t(
                `${r.targets} claims · written by ${r.set === 'noaa' ? 'AI' : 'a statistician'} · answer key: ${human(r.human)}`,
                `${r.targets} 个说法 · ${r.set === 'noaa' ? 'AI 撰写' : '统计师撰写'} · 标准答案：${human(r.human)}`,
              )}
            </p>
            <Grid
              title={t(`Results for ${r.id}`, `${r.id} 的核验结果`)}
              columns={[
                t('Method', '方法'),
                t('Correct', '端到端正确'),
                t('Match', '判一致'),
                t('Mismatch', '判不一致'),
                t('Unresolved', '判待确认'),
                t('Invalid', '无效'),
              ]}
              rows={[
                ...METHODS.map(([k, en, zh]) => {
                  const m = r.methods[k];
                  return [t(en, zh), `${m.e2e}/${r.targets}`, m.match, m.mismatch, m.unresolved, m.invalid];
                }),
                ...(
                  [
                    [AGENT, 'Rules + agent (v3)', '规则加 Agent（第三版）'],
                    [V5, 'Rules + agent (v5)', '规则加 Agent（v5）'],
                    [V6, 'Rules + agent (v6)', '规则加 Agent（v6）'],
                  ] as const
                )
                  .filter(([a]) => r.id in a.verdicts_by_report)
                  .map(([a, en, zh]) => {
                    const v = (a.verdicts_by_report as Record<string, Verdicts>)[r.id];
                    const e2e = (a.by_report as Record<string, number[]>)[r.id];
                    return [t(en, zh), `${e2e[0]}/${e2e[1]}`, v.match, v.mismatch, v.unresolved, v.invalid];
                  }),
              ]}
            />
            {r.human.mismatch > 0 && (
              <p className="report-note">
                {t(
                  `The ${r.human.mismatch} mismatches: numbers in the report text that differ from the table compiled from the same release.`,
                  `标准答案中的 ${r.human.mismatch} 处不一致：报告文字中的数字与从同一发布整理出的表格数值不同。`,
                )}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
