import { AggregateResults } from '../results/AggregateResults';
import { FollowupResults } from '../results/FollowupResults';
import { ReportBreakdown } from '../results/ReportBreakdown';
import { ResultsAudit } from '../results/ResultsAudit';
import { ScorecardResults } from '../results/ScorecardResults';
import { useRef } from 'react';
import { useLang, useT } from '../i18n';
import { pageDoc } from '../lib/exports';
import { ExportMenu } from './ExportMenu';

// Totals for the NOAA reports; see docs/evaluation.md.
const RESULT_METHODS = [
  { en: 'Rules only', zh: '纯规则', e2e: 18, decided: 0, abstained: 18, falseAlarms: 0 },
  { en: 'Rules + model', zh: '规则加模型', e2e: 75, decided: 57, abstained: 18, falseAlarms: 8 },
  { en: 'Ask the model', zh: '直接问模型', e2e: 87, decided: 72, abstained: 15, falseAlarms: 0 },
] as const;

const FULL_REPORT = [
  { e2e: 0, located: 85, falseAlarms: 0 },
  { e2e: 11, located: 85, falseAlarms: 11 },
  { e2e: 71, located: 72, falseAlarms: 0 },
] as const;

export function ResultsView() {
  const t = useT();
  const { lang } = useLang();
  const pct = (n: number, d: number) => `${n}/${d}${lang === 'zh' ? '（' : ' ('}${Math.round((100 * n) / d)}%${lang === 'zh' ? '）' : ')'}`;
  const name = (m: (typeof RESULT_METHODS)[number]) => (lang === 'zh' ? m.zh : m.en);
  const page = useRef<HTMLElement>(null);
  return (
    <section id="results" className="view" ref={page}>
      <div className="title-row">
        <div>
          <div className="eyebrow">{t('Evaluation · 15–16 Nov 2026', '评测 · 2026-11-15 / 16')}</div>
          <h1>{t('Evaluation results', '评测结果')}</h1>
          <p className="subtitle">
            {t(
              'Three methods checked six reports: four AI-written NOAA reports (102 claims) and two official releases from the Central Statistics Office, Ireland (20 claims). A further 140 claims with injected numeric errors test error detection. Rules + agent, which replaces the one-shot model mapping with an agent that uses deterministic tools, checked the two CSO reports and the 140 injected claims.',
              '三种方法核验了 6 份报告：4 份 AI 写的 NOAA 报告（102 个说法）和 2 份爱尔兰中央统计局官方报告（20 个说法）；另用 140 个注入了数值错误的说法检验查错。规则加 Agent 把规则加模型里一次性的模型对应换成使用确定性工具的 Agent，核验了 2 份 CSO 报告和 140 个注入说法。',
            )}
          </p>
        </div>
        <ExportMenu
          label={t('Export tables', '导出表格')}
          doc={() => (page.current ? pageDoc(page.current, t('ReportCheck evaluation results', 'ReportCheck 评测结果')) : null)}
        />
      </div>
      <div className="results-grid">
        <ReportBreakdown />
        <section className="panel results-panel">
          <h2>{t('NOAA reports: all 102 claims', 'NOAA 报告汇总：102 个说法')}</h2>
          <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Main result table', '主结果表')}>
            <table className="results-table">
              <thead>
                <tr>
                  <th scope="col">{t('Method', '方法')}</th>
                  <th scope="col">{t('Correct end to end', '端到端正确')}</th>
                  <th scope="col">{t('Verdict given and correct', '给出结论且正确')}</th>
                  <th scope="col">{t('Correctly left unresolved', '正确判为待确认')}</th>
                  <th scope="col">{t('False alarms', '误报')}</th>
                </tr>
              </thead>
              <tbody>
                {RESULT_METHODS.map((m) => (
                  <tr key={m.en}>
                    <th scope="row">{name(m)}</th>
                    <td>
                      <b>{pct(m.e2e, 102)}</b>
                    </td>
                    <td>{m.decided}</td>
                    <td>{m.abstained}</td>
                    <td>{m.falseAlarms}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {t(
              '“Correct end to end” means the verdict and the full mapping (operation, metric, filters and periods) both agree with the human record; “correctly left unresolved” also requires the human to have left the claim unresolved. A false alarm is a mismatch on a claim the human did not mark as a numeric error.',
              '“端到端正确”要求结论和完整对应（运算、指标、筛选条件、期间）都与人工一致；“正确判为待确认”还要求人工也判为待确认。“误报”指判为不一致、但人工没有标为数值错误的说法。',
            )}
          </p>
        </section>
        <section className="panel results-panel">
          <h2>{t('Full report: find the claims yourself', '全文核验：自己从整篇报告里找说法')}</h2>
          <p>
            {t(
              'Each method gets the whole report with no hint about where the claims are, and must find and check the numbers on its own. Positions are scored strictly against the character offsets the method reports.',
              '不告诉方法说法在哪里，让它自己从整篇报告里找出数字并核验；位置按方法给出的字符坐标严格计分。',
            )}
          </p>
          <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Full-report results', '全文实验结果')}>
            <table className="results-table results-narrow">
              <thead>
                <tr>
                  <th scope="col">{t('Method', '方法')}</th>
                  <th scope="col">{t('Correct end to end', '端到端正确')}</th>
                  <th scope="col">{t('Positions found', '自己找到的位置')}</th>
                  <th scope="col">{t('False alarms', '误报')}</th>
                </tr>
              </thead>
              <tbody>
                {RESULT_METHODS.map((m, i) => (
                  <tr key={m.en}>
                    <th scope="row">{name(m)}</th>
                    <td>
                      <b>{pct(FULL_REPORT[i].e2e, 102)}</b>
                    </td>
                    <td>{FULL_REPORT[i].located}/102</td>
                    <td>{FULL_REPORT[i].falseAlarms}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {t(
              'On ch4-02, every position asking the model reported from the third claim onward was off by five characters, so it got 1 of 26 right on that report.',
              '直接问模型在 ch4-02 报出的字符位置从第 3 条起整体偏了 5 个字符，这份报告只对 1/26。',
            )}
          </p>
        </section>
        <ResultsAudit />
        <FollowupResults />
        <AggregateResults />
        <ScorecardResults />
      </div>
    </section>
  );
}
