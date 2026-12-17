// The line shown for each lookup Claude made while answering a question. Plain module: site/scripts/review-test.mjs
// imports it directly.

type T = (en: string, zh: string) => string;

/** A call and its result as the engine returned them. `num` gives the number as the report writes it for a claim id; `count` is how many checks there are. */
export function stepText(t: T, num: (id: string) => string, count: number, call: any, result: any): string {
  // A lookup that did not work found nothing: say what was tried, never a count it does not have.
  const tried: Record<string, [string, string]> = {
    overview: ['Tried to read the checks', '尝试查看核验项'],
    evidence: [`Tried to open the evidence for ${num(call.claim_id)}`, `尝试查看 ${num(call.claim_id)} 的证据`],
    related: [`Tried to look at numbers related to ${num(call.claim_id)}`, `尝试查看和 ${num(call.claim_id)} 相关的数字`],
    find_value: [`Tried to look for cells equal to ${call.number}`, `尝试查找等于 ${call.number} 的单元格`],
    search_report: [`Tried to search the report for “${call.text}”`, `尝试在报告中搜索“${call.text}”`],
    tables: ['Tried to list the data tables', '尝试查看数据表'],
    other_checks: ['Tried to look at other reports on this device', '尝试查看本机的其他报告'],
  };
  if (result?.ok === false && tried[call.action]) return t(...tried[call.action]);
  if (call.action === 'rows' && call.table)
    return result?.ok
      ? t(`Read ${result.rows?.length ?? 0} row(s) of ${call.table}`, `读取了「${call.table}」的 ${result.rows?.length ?? 0} 行`)
      : t(`Looked up rows of ${call.table}`, `查找了「${call.table}」的数据行`);
  if (call.action === 'overview') return t(`Read all ${result?.count ?? count} checks`, `查看了全部 ${result?.count ?? count} 个核验项`);
  if (call.action === 'evidence') return t(`Opened the evidence for ${num(call.claim_id)}`, `查看了 ${num(call.claim_id)} 的证据`);
  if (call.action === 'related')
    return t(`Looked at numbers related to ${num(call.claim_id)}`, `查看了和 ${num(call.claim_id)} 相关的数字`);
  if (call.action === 'rows')
    return result?.ok
      ? t(`Read ${result.rows?.length ?? 0} data row(s)`, `读取了 ${result.rows?.length ?? 0} 行数据`)
      : t('Looked up data rows', '查找了数据行');
  if (call.action === 'find_value')
    return t(`Looked for cells equal to ${call.number}: ${result?.count ?? 0} found`, `查找了等于 ${call.number} 的单元格：${result?.count ?? 0} 个`);
  if (call.action === 'search_report') return t(`Searched the report for “${call.text}”`, `在报告中搜索了“${call.text}”`);
  if (call.action === 'aggregate')
    return result?.ok
      ? t(
          `Computed the ${call.operation} of ${call.column}: ${result.value}`,
          `计算了 ${call.column} 的${({ sum: '合计', mean: '平均值', min: '最小值', max: '最大值', count: '行数' } as Record<string, string>)[call.operation] ?? call.operation}：${result.value}`,
        )
      : t(`Tried to compute over ${call.column}`, `尝试对 ${call.column} 计算`);
  if (call.action === 'tables') return t(`Listed the ${result?.tables?.length ?? 0} data tables`, `查看了 ${result?.tables?.length ?? 0} 张数据表`);
  if (call.action === 'calculate')
    return result?.ok ? t(`Calculated from the tables: ${result.result}`, `用数据表算出：${result.result}`) : t('Tried a calculation', '尝试了一次计算');
  // A bare fraction is only a value turned into a decimal: the decimal is what a reader needs.
  if (call.action === 'calc')
    return result?.ok
      ? /^\s*-?\d+\s*\/\s*\d+\s*$/.test(call.expression)
        ? t(`Worked out ${result.value}`, `算出 ${result.value}`)
        : `${call.expression} = ${result.value}`
      : t('Tried a calculation', '尝试了一次计算');
  if (call.action === 'other_checks')
    return t(`Looked at ${result?.count ?? 0} other report(s) on this device`, `查看了本机的其他 ${result?.count ?? 0} 份报告`);
  // A final reply the program sent back (it cited rows no lookup had shown): rewritten, not checked.
  if (result?.ok === false && (call.action === 'answer' || call.action === 'recheck')) return t('Rewrote its answer', '重写了回答');
  return t('Checked its answer', '核对了回答');
}
