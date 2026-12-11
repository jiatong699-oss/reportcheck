import { useT } from '../i18n';
import { Grid } from './ResultsAudit';
import card from './scorecard.json';

type Pair = number[];
type Pop = {
  claims: number;
  end_to_end: Pair;
  end_to_end_wilson95: number[] | null;
  funnel: Record<string, Pair>;
  root_causes: Record<string, number>;
};
const f = (p: Pair) => (p[1] ? `${p[0]}/${p[1]}` : 'N/A');
const ci = (w: number[] | null) => (w ? `${Math.round(w[0] * 100)}–${Math.round(w[1] * 100)}%` : 'N/A');

const POPS = [
  ['injection', 'Injected errors', '注入错误'],
  ['confirmation', 'CSO reports', 'CSO 报告'],
  ['aggregate', 'Totals and shares', '合计和占比'],
] as const;
const VERSIONS = [
  ['v3', 'v3', '第三版'],
  ['v5', 'v5', 'v5'],
  ['v6', 'v6', 'v6'],
] as const;
const CAUSES: [string, string, string, string, string][] = [
  ['extraction', 'Number not found by the rules', '规则没有抽到这个数字', 'Rules: number extraction', '规则的数字抽取'],
  [
    'rules_not_covered',
    'Rules left it unresolved (operation or phrasing not covered)',
    '规则判待确认（运算或写法不支持）',
    'Rules: supported operations and phrasing',
    '规则支持的运算和写法',
  ],
  ['rules_mapping', 'Rules mapped it to the wrong data', '规则对应错了数据', 'Rules: mapping', '规则的对应'],
  ['agent_abstained', 'Agent left it unresolved', 'Agent 判待确认', 'Agent: prompt and tool descriptions', 'Agent 提示词和工具说明'],
  [
    'agent_mapping',
    'Agent mapped it to the wrong data',
    'Agent 对应错了数据',
    'Agent: prompt and tool descriptions',
    'Agent 提示词和工具说明',
  ],
  [
    'mapped_unresolved_claim',
    'Mapped a claim the answer key leaves unresolved',
    '对应了标准答案判待确认的说法',
    'Rules or agent: when to abstain',
    '规则或 Agent：何时判待确认',
  ],
  [
    'program_unresolved',
    'Mapping found, value missing or unreadable',
    '找到了对应，但数值缺失或无法读取',
    'Data: missing or unreadable values',
    '数据缺值或无法解析',
  ],
  ['verdict', 'Right mapping, wrong verdict', '对应正确但结论错', 'Program: precision and tolerance', '程序的精度和容差规则'],
  ['technical', 'Technical failure', '技术失败', 'Runtime and provider', '运行环境和接口'],
];

export function ScorecardResults() {
  const t = useT();
  const runs = card.runs as unknown as Record<string, Record<string, Pop>>;
  const cols = VERSIONS.flatMap(([v, en, zh]) =>
    POPS.filter(([p]) => p in runs[v] && !(v === 'v6' && p === 'aggregate')).map(
      ([p, pen, pzh]) => [v, p, `${t(en, zh)} · ${t(pen, pzh)}`] as const,
    ),
  );
  const pi = card.paired.injection;
  const pc = card.paired.confirmation;
  const qi = card.paired_v6.injection;
  const qc = card.paired_v6.confirmation;
  return (
    <section className="panel results-panel">
      <h2>{t('Where the claims were lost', '失败出在哪一层')}</h2>
      <p>
        {t(
          'Each claim is followed along the chain: did the rules find the number, did the rules map it or hand it to the agent, did the agent submit a mapping, was the mapping right, and with the right mapping was the verdict right. Each layer counts only the claims that passed the layer above, and every wrong claim is counted once, at the first layer that went wrong. For v6, “number found” includes the claims it rebuilt.',
          '每个说法沿执行链路逐层检查：规则有没有抽到这个数字；规则自己对应，还是交给 Agent；Agent 有没有提交对应；对应对不对；对应正确时结论对不对。每一层只统计通过了上一层的说法，每个错误只记在第一个出错的层上。v6 的“抽到数字”包括它补出的说法。',
        )}
      </p>
      <Grid
        title={t('Layer by layer', '逐层通过情况')}
        columns={[
          t('Run and claims', '运行与说法'),
          t('Number found', '抽到数字'),
          t('Handed to the agent', '交给 Agent'),
          t('Agent submitted', 'Agent 提交'),
          t('Agent mapping right', 'Agent 对应正确'),
          t('Verdict right given mapping', '对应正确时结论正确'),
          t('Correct end to end', '端到端正确'),
          t('95% interval', '95% 区间'),
        ]}
        rows={cols.map(([v, p, label]) => {
          const s = runs[v][p];
          return [
            label,
            f(s.funnel.extracted),
            f(s.funnel.to_agent),
            f(s.funnel.agent_submitted),
            f(s.funnel.agent_mapping_correct),
            f(s.funnel.agent_verdict_correct),
            f(s.end_to_end),
            ci(s.end_to_end_wilson95),
          ];
        })}
      />
      <h3>{t('Root cause of each wrong claim, and what to change', '每个错误的根因与修复对象')}</h3>
      <Grid
        title={t('Root causes', '错误根因')}
        columns={[t('Root cause', '根因'), t('What to change', '修复对象'), ...cols.map(([, , label]) => label)]}
        rows={CAUSES.map(([k, en, zh, fen, fzh]) => [t(en, zh), t(fen, fzh), ...cols.map(([v, p]) => runs[v][p].root_causes[k] ?? 0)])}
      />
      <p>
        {t(
          `Same claims, v3 against v5 — injected errors: both right ${pi.both_correct}, only v5 right ${pi.only_v5_correct}, only v3 right ${pi.only_v3_correct}, neither ${pi.neither} (of ${pi.claims}); CSO reports: both right ${pc.both_correct}, only v5 right ${pc.only_v5_correct}, only v3 right ${pc.only_v3_correct}, neither ${pc.neither} (of ${pc.claims}). v5 against v6 — injected errors: both right ${qi.both_correct}, only v6 right ${qi.only_v6_correct}, only v5 right ${qi.only_v5_correct}, neither ${qi.neither}; CSO reports: both right ${qc.both_correct}, only v6 right ${qc.only_v6_correct}, only v5 right ${qc.only_v5_correct}, neither ${qc.neither}. The 95% intervals are Wilson intervals.`,
          `同一批说法上第三版与 v5 的对比——注入错误：都对 ${pi.both_correct}、只有 v5 对 ${pi.only_v5_correct}、只有第三版对 ${pi.only_v3_correct}、都不对 ${pi.neither}（共 ${pi.claims}）；CSO 报告：都对 ${pc.both_correct}、只有 v5 对 ${pc.only_v5_correct}、只有第三版对 ${pc.only_v3_correct}、都不对 ${pc.neither}（共 ${pc.claims}）。v5 与 v6 的对比——注入错误：都对 ${qi.both_correct}、只有 v6 对 ${qi.only_v6_correct}、只有 v5 对 ${qi.only_v5_correct}、都不对 ${qi.neither}；CSO 报告：都对 ${qc.both_correct}、只有 v6 对 ${qc.only_v6_correct}、只有 v5 对 ${qc.only_v5_correct}、都不对 ${qc.neither}。95% 区间为 Wilson 区间。`,
        )}
      </p>
    </section>
  );
}
