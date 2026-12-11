import { useT } from '../i18n';
import { Grid } from './ResultsAudit';
import data from './injected-and-cso.json';
import agentResults from './agent-v3.json';
import v5Results from './agent-v5.json';
import v6Results from './agent-v6.json';

type Pair = number[];
const f = (p: Pair) => `${p[0]}/${p[1]}`;
const METHODS = [
  ['rules', 'Rules only', '纯规则'],
  ['rules_model', 'Rules + model', '规则加模型'],
  ['direct_model', 'Ask the model', '直接问模型'],
] as const;
const REPORTS = ['ch4-01', 'ch4-02', 'n2o-01', 'n2o-02'] as const;
const TYPES = [
  ['transcription', 'Transcription', '抄写错'],
  ['digit_transposition', 'Digit transposition', '数位颠倒'],
  ['decimal_shift', 'Decimal shift', '小数点移位'],
  ['unit_scale', 'Unit or scale', '单位或倍数'],
  ['adjacent_period', 'Adjacent period', '相邻期间'],
  ['arithmetic_10_30', 'Arithmetic (10–30%)', '算术错（10–30%）'],
  ['rounding_outside', 'Rounding outside tolerance', '舍入超出容差'],
] as const;

type Scores = (typeof data.injection.methods)['rules'];

export function FollowupResults() {
  const t = useT();
  const agent = agentResults.injection.rules_agent;
  const v5 = v5Results.injection.rules_agent_v5;
  const v6 = v6Results.injection.rules_agent_v6;
  const inj = data.injection.methods;
  const all: [Scores | typeof agent | typeof v5 | typeof v6, string, string][] = [
    ...METHODS.map(([k, en, zh]) => [inj[k], en, zh] as [Scores, string, string]),
    [agent, 'Rules + agent (v3)', '规则加 Agent（第三版）'],
    [v5, 'Rules + agent (v5)', '规则加 Agent（v5）'],
    [v6, 'Rules + agent (v6)', '规则加 Agent（v6）'],
  ];
  return (
    <section className="panel results-panel">
      <h2>{t('Reports with injected errors', '注入错误的报告')}</h2>
      <p>
        {t(
          '60 numeric errors were injected into the four NOAA reports (20 rewritten versions, three changed numbers each). 60 unchanged numbers the human marked as matching and 20 the human left unresolved serve as controls: 140 claims in all.',
          '在 4 份 NOAA 报告中注入 60 个数值错误（20 个改写版本，每份改 3 个数字），另取 60 个人工标为一致且未改动的数字、20 个人工待确认的数字作对照，共 140 个说法。',
        )}
      </p>
      <Grid
        title={t('Detection of injected errors', '注入错误的查错结果')}
        columns={[
          t('Method', '方法'),
          t('Error caught, mapping correct', '抓到错误且对应正确'),
          t('Error caught (verdict only)', '抓到错误（只看判定）'),
          t('False alarms on matching controls', '一致对照上的误报'),
          t('Alarm precision', '报警精确率'),
          t('Correct end to end', '端到端正确'),
          t('Left unresolved', '判为待确认'),
        ]}
        rows={all.map(([m, en, zh]) => [
          t(en, zh),
          f(m.joint_error_recall),
          f(m.verdict_only_error_recall),
          f(m.unmodified_false_positive_rate),
          f(m.error_precision),
          f(m.end_to_end_accuracy),
          f(m.unresolved_rate),
        ])}
      />
      <p>
        {t(
          '“Error caught, mapping correct” means the claim was judged a mismatch and mapped to the right data. A false alarm is a mismatch on one of the 60 unchanged matching numbers.',
          '“抓到错误且对应正确”要求判为不一致、且对应到正确的数据；“误报”指在 60 个未改动的一致数字上判为不一致。',
        )}
      </p>
      <p>
        {t(
          `Rules + agent (v5 and v6) can ask the program whether candidate readings agree with the reported number. Injected errors judged as matching: v5 ${f(v5.injected_judged_match)}, v6 ${f(v6.injected_judged_match)}.`,
          `规则加 Agent（v5、v6）可以请程序验证候选读法是否与报告数字吻合。把注入错误判为一致的：v5 ${f(v5.injected_judged_match)}，v6 ${f(v6.injected_judged_match)}。`,
        )}
      </p>
      <h3>
        {t(
          'By source report (verdict only; 15 errors and 15 matching controls each)',
          '按来源报告（只看判定；每份 15 个错误、15 个一致对照）',
        )}
      </h3>
      <Grid
        title={t('Detection by source report', '按来源报告的查错结果')}
        columns={[
          t('Report', '报告'),
          ...all.flatMap(([, en, zh]) => [t(`${en}: caught`, `${zh}：抓到`), t(`${en}: false alarms`, `${zh}：误报`)]),
        ]}
        rows={REPORTS.map((r) => [r, ...all.flatMap(([m]) => [f(m.by_report[r].verdict), f(m.by_report[r].fp)])])}
      />
      <h3>{t('By error type (caught with the correct mapping)', '按错误类型（抓到错误且对应正确）')}</h3>
      <Grid
        title={t('Detection by error type', '按错误类型的查错结果')}
        columns={[t('Error type', '错误类型'), ...all.map(([, en, zh]) => t(en, zh))]}
        rows={TYPES.map(([k, en, zh]) => [t(en, zh), ...all.map(([m]) => f(m.by_type[k].joint))])}
      />
    </section>
  );
}
