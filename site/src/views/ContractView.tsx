import { useState } from 'react';
import { callEngine } from '../engine/client';
import { useLang, useT } from '../i18n';
import { buildContract, type ColRow, initialRows, type Kind, type Role, rowInvalid } from '../lib/contract';
import { parseCsv } from '../lib/csv';
import { errorText } from '../lib/errors';
import { humanColumn } from '../lib/explain';
import { enc, sampleMaterials } from '../lib/materials';
import { formatRaw } from '../lib/num';
import { newId, SAMPLES, saveCheck } from '../lib/store';
import { type Check } from '../types';
import { type Props } from './shared';

export function ContractView(p: Props) {
  const t = useT();
  const { lang } = useLang();
  const fallback = sampleMaterials(SAMPLES.find((s) => s.id === p.route.check)?.id ?? SAMPLES[0].id);
  const mat = p.materials?.base ? p.materials : { ...fallback, rows: initialRows(fallback.base!, fallback.csvText) };
  const rows = mat.rows ?? initialRows(mat.base!, mat.csvText);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const table = parseCsv(mat.csvText);
  const update = (i: number, patch: Partial<ColRow>) => {
    setConfirmed(false);
    p.setMaterials({ ...mat, rows: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  };
  const invalid = rows.some(rowInvalid) || !rows.some((r) => r.role === 'metric');
  const roleName = (r: Role) =>
    r === 'entity'
      ? t('Group column', '分组列')
      : r === 'time'
        ? t('Period column', '期间列')
        : r === 'metric'
          ? t('Metric column', '指标列')
          : t('Ignored', '忽略');

  const run = async () => {
    setErr(null);
    const contract = buildContract(mat.base!, rows);
    const report = enc(mat.reportText);
    setStatus(t('Starting the engine…', '正在启动核验引擎…'));
    const prep = await callEngine('prepare', { csv: mat.csvBytes, report, contract: JSON.stringify(contract) }, (s, d) => {
      if (s === 'loading')
        setStatus(
          d === 'runtime'
            ? t('Loading the verification engine (first time only, about 10 MB)…', '正在加载核验引擎（仅首次，约 10 MB）…')
            : t('Loading engine files…', '正在加载引擎文件…'),
        );
    });
    if (prep.error) {
      setStatus(null);
      return setErr(errorText(prep.error, lang));
    }
    setStatus(t(`Found ${prep.ok.claims.length} numbers. Checking…`, `找到 ${prep.ok.claims.length} 个数字，正在核验…`));
    const result = await callEngine('run', { csv: mat.csvBytes, report, contract: JSON.stringify(prep.ok.contract) });
    if (result.error) {
      setStatus(null);
      return setErr(errorText(result.error, lang));
    }
    const vm = await callEngine('matches', {
      csv: mat.csvBytes,
      contract: JSON.stringify(prep.ok.contract),
      result: JSON.stringify(result),
    });
    const id = newId();
    const title = /^#\s+(.+)$/m.exec(mat.reportText)?.[1]?.trim() ?? mat.reportName.replace(/\.(md|txt|docx|markdown|pdf)$/i, '');
    const c: Check = {
      id,
      kind: 'local',
      createdAt: Date.now(),
      title,
      csvName: mat.csvName,
      csvSize: mat.csvBytes.length,
      reportName: mat.reportName,
      csv: mat.csvText,
      report: mat.reportText,
      contract: prep.ok.contract,
      result,
      valueMatches: vm.ok ?? {},
    };
    await saveCheck(c);
    p.addCheck(c);
    setStatus(null);
    p.go('review', { check: id, claim: null, filter: 'all', list: false });
  };

  return (
    <section id="contract" className="view">
      <div className="title-row">
        <div>
          <div className="eyebrow">
            {mat.csvName} / {t('column meanings', '确认列含义')}
          </div>
          <h1>{t('Confirm column meanings', '确认列含义')}</h1>
          <p className="subtitle">
            {t('Confirm the units, scale and period order before checking.', '确认单位、缩放和期间顺序，再开始核验。')}
          </p>
        </div>
      </div>
      <div className="steps">
        <span>{t('1 Materials', '1 选择材料')}</span>
        <span className="current">{t('2 Column meanings', '2 确认字段')}</span>
        <span>{t('3 Evidence', '3 阅读证据')}</span>
      </div>
      <section className="panel contract-panel">
        <div className="panel-head">
          <b>{mat.csvName}</b>
          <span>{t('Column settings', '列设置')}</span>
        </div>
        <div className="contract-fields">
          {rows.map((r, i) => (
            <div key={r.name} className="col-card">
              <span>{roleName(r.role)}</span>
              <b>{r.name}</b>
              <small>{r.role === 'time' ? r.order.slice(0, 6).join(' → ') : r.samples.join('、')}</small>
              <label className="mini">
                <span>{t('Role', '角色')}</span>
                <select value={r.role} onChange={(e) => update(i, { role: e.target.value as Role })}>
                  <option value="entity">{t('Group', '分组')}</option>
                  <option value="time">{t('Period', '期间')}</option>
                  <option value="metric">{t('Metric', '指标')}</option>
                  <option value="ignore">{t('Ignore', '忽略')}</option>
                </select>
              </label>
              {r.role === 'metric' && (
                <>
                  <label className="mini">
                    <span>{t('Kind', '类型')}</span>
                    <select
                      value={r.kind}
                      onChange={(e) => {
                        const kind = e.target.value as Kind;
                        update(
                          i,
                          kind === 'rate'
                            ? { kind, unit: 'ratio', scale: r.scale === '1' || r.scale === '0.01' ? r.scale : '0.01' }
                            : { kind, unit: r.unit === 'ratio' ? humanColumn(r.name) : r.unit, scale: r.kind === 'rate' ? '1' : r.scale },
                        );
                      }}
                    >
                      <option value="amount">{t('Amount', '金额')}</option>
                      <option value="count">{t('Count', '计数')}</option>
                      <option value="rate">{t('Rate / %', '比率 / 百分比')}</option>
                      <option value="score">{t('Score', '分数')}</option>
                    </select>
                  </label>
                  {r.kind === 'rate' ? (
                    <label className="mini">
                      <span>{t('Stored as', '存储方式')}</span>
                      <select value={r.scale} onChange={(e) => update(i, { scale: e.target.value })}>
                        <option value="0.01">{t('82.5 = 82.5%', '82.5 表示 82.5%')}</option>
                        <option value="1">{t('0.825 = 82.5%', '0.825 表示 82.5%')}</option>
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="mini">
                        <span>{t('Unit', '单位')}</span>
                        <input
                          value={r.unit}
                          maxLength={40}
                          aria-invalid={!r.unit.trim()}
                          list="units"
                          onChange={(e) => update(i, { unit: e.target.value })}
                        />
                      </label>
                      <label className="mini">
                        <span>{t('Scale', '缩放')}</span>
                        <select value={r.scale} onChange={(e) => update(i, { scale: e.target.value })}>
                          <option value="1">×1</option>
                          <option value="1000">×1,000</option>
                          <option value="1000000">×1,000,000</option>
                          <option value="1000000000">×1,000,000,000</option>
                        </select>
                      </label>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        <datalist id="units">
          {['USD', 'AUD', 'EUR', 'GBP', 'CAD', 'NZD', 'count', 'people', 'items'].map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
        <div className="contract-sample">
          <table className="source-table">
            <caption className="label">{t('First rows · line 1 is the header', '前几行数据 · 第 1 行为表头')}</caption>
            <thead>
              <tr>
                {table.headers.map((h) => (
                  <th key={h} scope="col" className={rows.find((x) => x.name === h)?.role === 'metric' ? 'num' : undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.slice(0, 6).map((r, k) => (
                <tr key={k}>
                  {r.map((v, j) => (
                    <td key={j} className={rows.find((x) => x.name === table.headers[j])?.role === 'metric' ? 'num' : undefined}>
                      {formatRaw(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="confirmation">
          <label>
            <input type="checkbox" checked={confirmed} disabled={invalid || !!status} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
            {t('I have checked the units, scale and period order', '我已核对单位、缩放和期间顺序')}
          </label>
          <p aria-live="polite">
            {status ??
              (invalid
                ? t('Mark at least one metric column and give every metric a unit.', '请至少设置一个指标列，并为每个指标填写单位。')
                : t(
                    'Your confirmation is recorded with the result, as in the command-line tool.',
                    '你的确认会和结果一起记录，与命令行版一致。',
                  ))}
          </p>
          {err && (
            <p className="form-error" role="alert">
              {err}
            </p>
          )}
          <button className="primary" disabled={!confirmed || invalid || !!status} onClick={run}>
            {status ? t('Checking…', '正在核验…') : t('Run the check →', '开始核验 →')}
          </button>
        </div>
      </section>
    </section>
  );
}
