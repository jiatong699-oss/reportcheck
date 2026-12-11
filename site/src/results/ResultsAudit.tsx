import type { CSSProperties, ReactNode } from 'react';
import { useT } from '../i18n';
import analysis from './noaa.json';

const isNumeric = (cell: ReactNode) => typeof cell === 'number' || (typeof cell === 'string' && /^[\d\s.,/%$≈+\-–()（）×:]+$/.test(cell));

function Cards({ title, rows, cols }: { title: string; rows: ReactNode[][]; cols: [number, number] }) {
  // Two-column prose (term + explanation) as a grid that fills the panel width.
  return (
    <dl className="results-cards" aria-label={title} style={{ '--cards': cols[0], '--cards-md': cols[1] } as CSSProperties}>
      {rows.map((row, i) => (
        <div key={i}>
          <dt>{row[0]}</dt>
          <dd>{row[1]}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Grid({ title, columns, rows }: { title: string; columns: string[]; rows: ReactNode[][] }) {
  // Numbers align right; any column holding prose stays left-aligned and wraps.
  // Prose columns come right after the row label, so numbers sit at the table's right edge.
  const text = columns.map((_, j) => j === 0 || rows.some((row) => !isNumeric(row[j])));
  const order = [0, ...columns.map((_, j) => j).filter((j) => j > 0 && text[j]), ...columns.map((_, j) => j).filter((j) => !text[j])];
  const cls = (j: number) => (text[j] ? 'text-col' : undefined);
  return (
    <div className="table-scroll" role="region" tabIndex={0} aria-label={title}>
      <table className="results-table">
        <thead>
          <tr>
            {order.map((j) => (
              <th scope="col" key={columns[j]} className={cls(j)}>
                {columns[j]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {order.map((j) =>
                j === 0 ? (
                  <th scope="row" key={j}>
                    {row[j]}
                  </th>
                ) : (
                  <td key={j} className={cls(j)}>
                    {row[j]}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResultsAudit() {
  const t = useT();
  const methods = [
    ['rules', t('Rules only', '纯规则')],
    ['rules_model', t('Rules + model', '规则加模型')],
    ['direct_model', t('Ask the model', '直接问模型')],
  ] as const;
  const labels = [
    ['match', t('Match', '一致')],
    ['mismatch', t('Mismatch', '不一致')],
    ['unresolved', t('Unresolved', '待确认')],
  ] as const;
  const definitions = [
    [
      t('End-to-end accuracy', '端到端正确率'),
      t(
        'Valid output, correct label and full mapping / all 102 targets. A correct unresolved output must have a null mapping.',
        '输出有效，标签和完整对应都正确 / 全部 102 项；正确待确认还要求空对应。',
      ),
    ],
    [
      t('Verdict accuracy', '判定准确率'),
      t('Correct label / 102, without requiring the mapping to be correct.', '标签正确 / 102，不要求对应正确。'),
    ],
    [t('Share given a verdict', '给出结论的比例'), t('Valid match or mismatch outputs / 102.', '有效的一致或不一致输出 / 102。')],
    [
      t('Selective accuracy', '选择性准确率'),
      t('Correct end-to-end decisions / outputs given a verdict.', '给出结论且端到端正确 / 给出结论数。'),
    ],
    [
      t('Mapping accuracy', '对应准确率'),
      t(
        'Correct full mappings / 84. Abstentions, invalid and missing mappings count as failures.',
        '完整对应正确 / 84；弃答、无效、未给对应均算对应失败。',
      ),
    ],
    [
      t('False alarms', '误报'),
      t(
        'Mismatch decisions on claims the human did not mark as mismatches, including human-unresolved claims.',
        '对人工未标为不一致的说法判不一致的次数，包含人工待确认的说法。',
      ),
    ],
  ];
  return (
    <>
      <section className="panel results-panel">
        <h2>{t('What the metrics mean', '指标定义')}</h2>
        <Cards title={t('Metric definitions', '指标定义表')} rows={definitions} cols={[3, 2]} />
        <p>
          {t(
            'Of the 84 claims with a human mapping, 48 are differences, 33 are values and 3 are percentage changes.',
            '84 个有人工对应的说法中，差值 48、取值 33、变化率 3。',
          )}
        </p>
        <Grid
          title={t('Additional single-claim metrics', '单说法补充指标')}
          columns={[
            t('Method', '方法'),
            t('Verdict correct', '标签正确'),
            t('Given a verdict', '给出结论'),
            t('Mapping correct', '对应正确'),
          ]}
          rows={methods.map(([key, name]) => {
            const s = analysis.single[key].metrics;
            return [name, `${s.verdict_accuracy.numerator}/102`, `${s.coverage.numerator}/102`, `${s.mapping_accuracy.numerator}/84`];
          })}
        />
      </section>
      <section className="panel results-panel">
        <h2>{t('Confusion matrix: single claims', '单说法混淆矩阵')}</h2>
        <Grid
          title={t('Human labels versus outputs', '人工标签与方法输出')}
          columns={[
            t('Method', '方法'),
            t('Human label', '人工标签'),
            t('Output: match', '判为一致'),
            t('Output: mismatch', '判为不一致'),
            t('Output: unresolved', '判为待确认'),
            t('Invalid output', '无效输出'),
          ]}
          rows={methods.flatMap(([key, name]) =>
            labels.map(([label, human]) => {
              const c = analysis.single[key].confusion[label];
              return [name, human, c.match, c.mismatch, c.unresolved, c.invalid];
            }),
          )}
        />
        <p>
          {t(
            'There are 84 human-match, 18 human-unresolved and zero human-mismatch targets. Asking the model produced zero mismatch decisions; rules + model produced eight.',
            '人工一致 84、待确认 18、不一致 0。直接问模型判不一致 0 次，规则加模型 8 次。',
          )}
        </p>
        <h3>{t('A verdict was given, but it was wrong', '给出结论但错误')}</h3>
        <Grid
          title={t('Incorrect decisions', '有结论错误表')}
          columns={[t('Method', '方法'), t('Count', '次数'), t('Explanation', '类别')]}
          rows={[
            [t('Rules only', '纯规则'), 1, t('Match label, wrong mapping.', '判一致，但对应错。')],
            [
              t('Rules + model', '规则加模型'),
              10,
              t('8 false alarms; 2 match labels with wrong mappings.', '8 次误报；另 2 次判一致、对应错。'),
            ],
            [
              t('Ask the model', '直接问模型'),
              5,
              t('All were match decisions: 3 human-unresolved, 2 wrong mappings.', '全部判一致：3 个人工待确认、2 个对应错。'),
            ],
          ]}
        />
      </section>
    </>
  );
}
