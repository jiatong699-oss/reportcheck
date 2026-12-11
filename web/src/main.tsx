import React, { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { reportSegments, sentenceExcerpt } from './report-segments';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';

type Column = {
  column_id: string;
  name: string;
  role: string;
  unit?: string | null;
  input_scale?: string | null;
  semantic_type?: string;
  aliases?: string[];
  approx_trailing_zero_policy?: string;
  rounding_convention?: string;
  [k: string]: unknown;
};
type Contract = { columns: Column[]; [k: string]: unknown };
type Exact = { numerator: string; denominator: string };
type Claim = { claim_id: string; literal: string; sentence: string; location: { start: number; end: number }; [k: string]: unknown };
type Resolution = {
  operation: string;
  metric: string | null;
  filters: { column: string; equals: string }[];
  base?: { column: string; equals: string };
  end?: { column: string; equals: string };
  source?: string;
};
type Finding = {
  claim_id: string;
  verdict: string;
  reason_code: string;
  warnings: string[];
  resolution: Resolution;
  steps: {
    op: string;
    raw?: string;
    cell?: string;
    row_id?: string;
    column_id?: string;
    source_lines?: number[];
    exact: Exact;
    unit?: string;
  }[];
  expected?: { exact: Exact; unit: string; quantity_kind: string };
  precision?: { effective_quantum: Exact; quantum_origin: string; predicate: string; accepted_values: Exact[] };
  review_actions?: { kind: string }[];
  missing_slots?: string[];
};
type Result = {
  summary: { match: number; mismatch: number; unresolved: number; claims: number; uncovered: number; overall: string };
  claims: Claim[];
  findings: Finding[];
  candidates: { literal: string; disposition: string; reason?: string }[];
  uncovered_statements: { text: string; family: string; reason: string }[];
  actions: Action[];
  disclosure: { model_calls: number; source: string };
  [k: string]: unknown;
};
type Data = { headers: string[]; rows: { row_id: string; source_lines: number[]; values: Record<string, string> }[] };
type Saved = {
  id: string;
  session_id: string;
  report: string;
  dataset: Data;
  contract: Contract;
  result: Result;
  run: { run_id: string; created_at: string; parent_run?: string };
};
type Action = { action_id: string; kind: string; claim_ids?: string[]; [k: string]: unknown };
const verdicts: Record<string, string> = { match: '一致', mismatch: '不一致', unresolved: '待确认' };
const reasons: Record<string, string> = {
  value_differs: '报告数字与重算结果不同',
  consistent: '与指定数据一致',
  mapping_ambiguous: '对象、指标或期间尚不能唯一对应',
  ambiguous_precision: '近似整数的精度需要确认',
  pp_or_relative_ambiguous: '请确认相对增幅或百分点',
  unit_scale_unknown: '单位或缩放尚未确认',
  unit_incompatible: '单位不一致',
  direction_differs: '变化方向不一致',
  unsupported_qualifier: '暂不支持这个限定词',
  non_unique_selection: '选中了多条记录，需要缩小范围',
  empty_selection: '未找到对应记录',
  zero_base: '基期为零，无法计算相对增幅',
  negative_base: '起始值为负数，增长率有歧义',
  unsupported_numeric_scale: '暂不支持这个量级表达',
  missing_value: '所需源数据缺失',
};
const sampleCSV = 'region,quarter,revenue,cost\nNorth,Q1,100,60\nNorth,Q2,120,70\nSouth,Q1,80,45\nSouth,Q2,110,55\n';
const sampleReport =
  '# Quarterly review\n\nNorth revenue grew 12% from Q1 to Q2.\nNorth revenue in Q2 was $120.\nNorth cost increased by $10 from Q1 to Q2.\nSouth revenue grew 37.5% from Q1 to Q2.\nThe northern area revenue in Q2 was $120.\nNorth revenue doubled from Q1 to Q2.\n';
const tokenParam = new URLSearchParams(location.hash.slice(1)).get('token');
if (tokenParam) {
  sessionStorage.setItem('reportcheck-access', tokenParam);
  history.replaceState(null, '', location.pathname);
}
const access = sessionStorage.getItem('reportcheck-access') || '';
async function api(path: string, body?: unknown, method?: string) {
  const response = await fetch('/api/' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      Authorization: 'Bearer ' + access,
      ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'request_failed');
  return json;
}
function encode(raw: Uint8Array) {
  let result = '';
  for (let i = 0; i < raw.length; i += 8192) result += String.fromCharCode(...raw.subarray(i, i + 8192));
  return btoa(result);
}
function exact(x?: Exact) {
  return x ? (x.denominator === '1' ? x.numerator : `${x.numerator} / ${x.denominator}`) : '—';
}
function display(x?: Exact, unit = '') {
  if (!x) return '—';
  let n = BigInt(x.numerator),
    d = BigInt(x.denominator);
  if (unit === 'ratio') n *= 100n;
  const neg = n < 0n;
  n = neg ? -n : n;
  const integer = n / d,
    rest = ((n % d) * 10000n) / d;
  return `${neg ? '-' : ''}${integer.toLocaleString()}${rest ? '.' + rest.toString().padStart(4, '0').replace(/0+$/, '') : ''}${unit === 'ratio' ? '%' : unit ? ' ' + unit : ''}`;
}
function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Logo() {
  return (
    <span className="brand">
      <svg width="25" height="25" viewBox="0 0 25 25" aria-hidden="true">
        <path d="M5 4h11v5M5 4v17h15V11M9 12l4 4 9-11" fill="none" stroke="currentColor" strokeWidth="1.8" />
      </svg>
      ReportCheck
    </span>
  );
}
function App() {
  const [detailOpen, setDetailOpen] = useState(false),
    [fullOpen, setFullOpen] = useState(false);
  const fullDialog = useRef<HTMLDialogElement>(null),
    mobileDialog = useRef<HTMLDialogElement>(null);
  const returnPoint = useRef<{ element: HTMLElement | null; y: number }>({ element: null, y: 0 });
  function selectClaim(id: string, element?: HTMLElement) {
    returnPoint.current = { element: element || (document.activeElement as HTMLElement), y: window.scrollY };
    setSelected(id);
    if (window.matchMedia('(max-width: 700px)').matches) setDetailOpen(true);
  }
  function returnToReader() {
    setDetailOpen(false);
    setFullOpen(false);
    requestAnimationFrame(() => {
      returnPoint.current.element?.focus({ preventScroll: true });
      window.scrollTo(0, returnPoint.current.y);
    });
  }
  useEffect(() => {
    const d = mobileDialog.current;
    if (!d) return;
    if (detailOpen && !d.open) d.showModal();
    if (!detailOpen && d.open) d.close();
  }, [detailOpen]);
  useEffect(() => {
    const d = fullDialog.current;
    if (!d) return;
    if (fullOpen && !d.open) d.showModal();
    if (!fullOpen && d.open) d.close();
  }, [fullOpen]);
  const [page, setPage] = useState('review'),
    [info, setInfo] = useState<{ workdir?: string }>({});
  const [csv, setCSV] = useState<File | null>(null),
    [reportFile, setReportFile] = useState<File | null>(null),
    [reportText, setReportText] = useState('');
  const [inspection, setInspection] = useState<{ session_id: string; dataset: Data; report: string; contract: Contract } | null>(null),
    [contract, setContract] = useState<Contract | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null),
    [history, setHistory] = useState<Saved[]>([]),
    [selected, setSelected] = useState(''),
    [filter, setFilter] = useState('attention');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [menu, setMenu] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false),
    [confirmed, setConfirmed] = useState(false);
  async function task(message: string, work: () => Promise<void>) {
    setBusy(message);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'request_failed');
    } finally {
      setBusy('');
    }
  }
  useEffect(() => {
    {
      api('info')
        .then(setInfo)
        .catch((e) => setError(e.message));
    }
  }, []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(false);
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,button')) return;
      if ((event.key === 'j' || event.key === 'k') && saved) {
        const values = visible(saved.result);
        const i = values.findIndex((f) => f.claim_id === selected);
        const next = values[Math.max(0, Math.min(values.length - 1, i + (event.key === 'j' ? 1 : -1)))];
        if (next) selectClaim(next.claim_id);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [saved, selected, filter]);
  function accept(next: Saved) {
    setSaved(next);
    setHistory((old) => [next, ...old]);
    setSelected(next.result.findings.find((f) => f.verdict !== 'match')?.claim_id || next.result.claims[0]?.claim_id || '');
    setFilter('attention');
    setPage('review');
    window.scrollTo(0, 0);
  }
  function visible(r: Result) {
    return r.findings.filter(
      (f) => filter === 'all' || filter === f.verdict || (filter === 'attention' && (f.verdict !== 'match' || f.warnings.length > 0)),
    );
  }
  async function inspect(sample = false) {
    await task('正在本机解析文件…', async () => {
      if (!sample && !csv) throw new Error('请选择 CSV 文件');
      const raw = sample ? new TextEncoder().encode(sampleCSV) : new Uint8Array(await csv!.arrayBuffer());
      const text = sample ? sampleReport : reportFile ? await reportFile.text() : reportText;
      if (!text.trim()) throw new Error('请选择或粘贴英文报告');
      const next = await api('inspect', { csv_base64: encode(raw), report: text });
      if (sample) {
        for (const col of next.contract.columns) {
          if (col.role === 'metric') {
            col.unit = 'USD';
            col.input_scale = '1';
            col.semantic_type = 'amount';
          }
        }
      }
      setInspection(next);
      setContract(next.contract);
      setConfirmed(false);
      setSaved(null);
      setPage('contract');
    });
  }
  async function check() {
    if (!inspection || !contract || !confirmed) return;
    await task('正在核验并保存证据…', async () =>
      accept(await api('check', { session_id: inspection.session_id, contract, explicit_confirm: true })),
    );
  }
  function changeColumn(index: number, key: string, value: unknown) {
    setContract((old) =>
      old
        ? {
            ...old,
            columns: old.columns.map((c, i) =>
              i === index
                ? {
                    ...c,
                    ...(key === 'role' && value === 'metric'
                      ? {
                          semantic_type: c.semantic_type || 'count',
                          value_basis: 'stored_value',
                          unit: c.unit ?? null,
                          input_scale: c.input_scale ?? null,
                        }
                      : {}),
                    [key]: value,
                  }
                : c,
            ),
          }
        : null,
    );
    setConfirmed(false);
  }
  async function action(actions: Action[]) {
    if (!saved) return;
    await task('正在创建复查版本…', async () => accept(await api('actions', { run_id: saved.id, actions })));
  }
  async function exportResult(kind: string) {
    if (!saved) return;

    await task('正在生成导出…', async () => {
      const response = await fetch(`/api/runs/${saved.id}/${kind}`, { headers: { Authorization: 'Bearer ' + access } });
      if (!response.ok) throw new Error('export_failed');
      download(kind === 'csv' ? 'findings.csv' : kind === 'html' ? 'evidence.html' : 'result.json', await response.blob());
    });
  }
  const findings = saved ? visible(saved.result) : [];
  const finding = saved?.result.findings.find((f) => f.claim_id === selected),
    claim = saved?.result.claims.find((c) => c.claim_id === selected);
  const evidenceBody =
    saved && finding && claim ? (
      <>
        <div className="section-top">
          <h2>
            证据链 <span className="mono muted">{claim.claim_id}</span>
          </h2>
          <span className={'status ' + finding.verdict}>{verdicts[finding.verdict]}</span>
        </div>
        <EvidenceExcerpt text={saved.report} claim={claim} />
        <div className="comparison">
          <div>
            <span>报告值</span>
            <strong className="mono">{claim.literal}</strong>
          </div>
          <div>
            <span>程序重算</span>
            <strong className="mono">{display(finding.expected?.exact, finding.expected?.unit)}</strong>
          </div>
        </div>
        <p>{reasons[finding.reason_code] || finding.reason_code}</p>
        <div className="formula-line">
          <span>运算</span>
          <code>{finding.resolution?.operation || '待确认'}</code>
        </div>
        {finding.steps.map((step, i) => (
          <div className="step" key={i}>
            <div>
              <span className="mono">{step.cell || step.op}</span>
              <small>{step.source_lines ? 'CSV 物理行 ' + step.source_lines.join('–') : '精确计算；不做中间舍入'}</small>
            </div>
            <strong className="mono">{exact(step.exact)}</strong>
          </div>
        ))}
        {finding.expected && (
          <p className="small muted">
            精确期望：<code>{exact(finding.expected.exact)}</code> {finding.expected.unit} · {finding.expected.quantity_kind}
          </p>
        )}
        {finding.precision && (
          <details className="precision" open={fullOpen || undefined}>
            <summary>精度与舍入依据</summary>
            <p>
              步长 q = {exact(finding.precision.effective_quantum)}；来源：{finding.precision.quantum_origin}；谓词：
              {finding.precision.predicate}
            </p>
            <p>可接受的量化值：{finding.precision.accepted_values.map(exact).join(' / ')}</p>
          </details>
        )}
        {finding.verdict === 'mismatch' && (
          <details className="precision" open={fullOpen || undefined}>
            <summary>可能的原因</summary>
            <p>只换一个对象、期间或运算时，能对上的读法：</p>
            <pre className="small">{JSON.stringify((finding as Finding & { attribution?: unknown }).attribution, null, 2)}</pre>
          </details>
        )}
        {finding.warnings.map((w) => (
          <p className="notice small" key={w}>
            {w === 'midpoint_rounding_convention'
              ? '精确中点：兼容中点取偶与中点远离零。'
              : w === 'inferred_significant_figures'
                ? '按你确认的有效数字惯例量化。'
                : w}
          </p>
        ))}
        {<Clarifier key={claim.claim_id + saved.id} finding={finding} saved={saved} busy={!!busy} onAction={action} />}
        <details className="source-table" open={fullOpen || undefined}>
          <summary>源表记录（{saved.dataset.rows.length} 条）</summary>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="源数据表格，可横向滚动">
            <table>
              <thead>
                <tr>
                  {saved.dataset.headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {saved.dataset.rows.slice(0, 100).map((row) => (
                  <tr key={row.row_id} className={finding.steps.some((s) => s.row_id === row.row_id) ? 'source-selected' : ''}>
                    {saved.dataset.headers.map((h) => (
                      <td className={saved.contract.columns.find((c) => c.name === h)?.role === 'metric' ? 'num' : ''} key={h}>
                        {row.values[h]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {saved.dataset.rows.length > 100 && <p>仅预览前 100 条，完整数据保存在本机。</p>}
        </details>
      </>
    ) : (
      <div className="empty">从左侧选择一条说法，查看原句、取数与计算证据。</div>
    );
  return (
    <div className={'app-frame'}>
      <a className="skip" href="#main">
        跳到核验内容
      </a>
      <aside className={menu ? 'sidebar open' : 'sidebar'}>
        <Logo />
        <div className="workspace">个人工作区 · 本机</div>
        <nav aria-label="工作区">
          <button
            className={page === 'review' ? 'active' : ''}
            onClick={() => {
              setPage('review');
              setMenu(false);
            }}
          >
            核验工作台
          </button>
          {
            <button
              onClick={() => {
                setSaved(null);
                setInspection(null);
                setPage('review');
                setMenu(false);
              }}
            >
              新建核验
            </button>
          }
          <button
            className={page === 'scope' ? 'active' : ''}
            onClick={() => {
              setPage('scope');
              setMenu(false);
            }}
          >
            支持范围与隐私
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="offline-dot" /> 规则离线模式
          <p>文件只在这台电脑上处理。</p>
          <span className="mono">规则核验</span>
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <button className="mobile-menu" aria-label="打开导航" onClick={() => setMenu(!menu)}>
            菜单
          </button>
          <span>
            工作区 <span className="crumb">/ {page === 'contract' ? '数据口径' : page === 'scope' ? '范围与隐私' : '数字核验'}</span>
          </span>
          <span className="top-mode">127.0.0.1 · 无外发</span>
        </header>
        <main id="main" className="sheet" tabIndex={-1}>
          <div className="title-row">
            <div>
              <h1>{page === 'contract' ? '确认数据口径' : page === 'scope' ? '支持范围与隐私' : saved ? '报告核验' : '核验工作台'}</h1>
              {page === 'review' && (
                <p className="project-description">
                  把 AI 报告里的每个数字对回数据重新计算：模型只负责找对应，取数、计算和判定由确定性程序完成，并给出可追溯的证据。
                </p>
              )}
              <p>
                {page === 'contract'
                  ? '确认单位、缩放与对应名称后，再核对报告数字。'
                  : saved
                    ? `${saved.result.summary.mismatch} 条不一致，${saved.result.summary.unresolved} 条待确认。`
                    : '从报告里的数字，追溯到数据里的证据。'}
              </p>
            </div>
            {saved && page === 'review' && <button onClick={() => exportResult('json')}>导出 JSON</button>}
          </div>
          {busy && (
            <div className="busy" role="status">
              {busy}
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              操作未完成：{reasons[error] || error}
              {error === 'not_found' && '。请使用终端显示的完整本机链接重新打开。'}
              <button onClick={() => setError('')}>关闭</button>
            </div>
          )}
          {page === 'scope' ? (
            <div className="scope">
              <h2>文件在哪里处理</h2>
              <p>解析、取数、计算和导出都在这台电脑上完成，不联网。</p>
              <p>
                临时目录：<code>{info.workdir || '本机服务未连接'}</code>。删除会话或退出服务后会清理，你选择的原文件不受影响。
              </p>
              <h2>可以核验</h2>
              <p>一张 UTF-8 CSV（最多 5,000 行、50 列），和一份文本或 Markdown 报告（最多 20,000 词）。</p>
              <p>报告里的原值、差值和百分比变化，与 CSV 逐一核对。</p>
              <h2>什么时候是待确认</h2>
              <p>看不出指的是哪个对象、期间或指标，单位还没有确认，或者用到了合计、倍数、排名等运算。</p>
              <h2>结论的含义</h2>
              <p>一致：按报告写出的精度，与数据算出的值相同。不一致：按这个精度，与数据算出的值不同。</p>
            </div>
          ) : page === 'contract' && inspection && contract ? (
            <>
              <div className="notice">
                已读取 {inspection.dataset.rows.length} 条记录、{inspection.dataset.headers.length}{' '}
                列。以下是建议口径，仍需你确认。空单位或缩放会使相关说法待确认。
              </div>
              <div className="contract-grid">
                {contract.columns.map((column, index) => (
                  <section className="column-editor" key={column.column_id}>
                    <div>
                      <h2>{column.name}</h2>
                      <code>{column.column_id}</code>
                      <p>
                        样例：
                        {inspection.dataset.rows
                          .slice(0, 3)
                          .map((r) => r.values[column.name])
                          .join(' · ')}
                      </p>
                    </div>
                    <div className="fields">
                      <label>
                        列角色
                        <select value={column.role} onChange={(e) => changeColumn(index, 'role', e.target.value)}>
                          <option value="entity">实体</option>
                          <option value="time">期间</option>
                          <option value="metric">指标</option>
                          <option value="ignore">忽略</option>
                        </select>
                      </label>
                      <label>
                        报告中的指标名称
                        <input
                          value={column.aliases?.join(', ') || column.name}
                          onChange={(e) =>
                            changeColumn(
                              index,
                              'aliases',
                              e.target.value
                                .split(',')
                                .map((x) => x.trim())
                                .filter(Boolean),
                            )
                          }
                        />
                      </label>
                      {column.role === 'metric' && (
                        <>
                          <label>
                            指标类型
                            <select
                              value={column.semantic_type || 'count'}
                              onChange={(e) => changeColumn(index, 'semantic_type', e.target.value)}
                            >
                              <option value="amount">金额</option>
                              <option value="count">数量</option>
                              <option value="rate">率</option>
                              <option value="score">分数</option>
                            </select>
                          </label>
                          <label>
                            规范单位
                            <input
                              placeholder="如 USD、users、ratio"
                              value={column.unit || ''}
                              onChange={(e) => changeColumn(index, 'unit', e.target.value || null)}
                            />
                          </label>
                          <label>
                            源值到规范单位的缩放
                            <input
                              placeholder="如 1 或 0.01"
                              value={column.input_scale || ''}
                              onChange={(e) => changeColumn(index, 'input_scale', e.target.value || null)}
                            />
                          </label>
                          <label>
                            近似整数尾零
                            <select
                              value={column.approx_trailing_zero_policy || 'unresolved'}
                              onChange={(e) => changeColumn(index, 'approx_trailing_zero_policy', e.target.value)}
                            >
                              <option value="unresolved">逐条待确认（默认）</option>
                              <option value="significant_figures">按有效数字量化（显式惯例）</option>
                            </select>
                          </label>
                          <label>
                            舍入惯例
                            <select
                              value={column.rounding_convention || 'midpoint_compatible'}
                              onChange={(e) => changeColumn(index, 'rounding_convention', e.target.value)}
                            >
                              <option value="midpoint_compatible">仅精确中点兼容两种惯例</option>
                              <option value="half_up">中点远离零</option>
                              <option value="half_even">中点取偶</option>
                            </select>
                          </label>
                        </>
                      )}
                    </div>
                  </section>
                ))}
              </div>
              <div className="confirm-bar">
                <label className="checkbox">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  我已检查以上声明，确认以 CSV 保存值为准
                </label>
                <button className="primary" disabled={!confirmed || !!busy} onClick={check}>
                  确认契约并核验
                </button>
              </div>
            </>
          ) : !saved ? (
            <div className="setup-layout">
              <section className="setup-panel">
                <h2>选择本机文件</h2>
                <p className="boundary">文件只在这台电脑上处理。</p>
                {
                  <>
                    <label className="file-field">
                      数据表（CSV）
                      <input type="file" accept=".csv,text/csv" onChange={(e) => setCSV(e.target.files?.[0] || null)} />
                    </label>
                    <label className="file-field">
                      报告（TXT / Markdown）
                      <input
                        type="file"
                        accept=".txt,.md,text/plain,text/markdown"
                        onChange={(e) => setReportFile(e.target.files?.[0] || null)}
                      />
                    </label>
                    <label>
                      或粘贴英文报告
                      <textarea
                        rows={7}
                        value={reportText}
                        disabled={!!reportFile}
                        onChange={(e) => setReportText(e.target.value)}
                        placeholder="North revenue grew 12% from Q1 to Q2."
                      />
                    </label>
                    <button className="primary" disabled={!csv || !!busy || (!reportFile && !reportText.trim())} onClick={() => inspect()}>
                      解析并确认口径
                    </button>
                  </>
                }
              </section>
              <section className="setup-aside">
                <h2>先看一条数字如何被核验</h2>
                <div className="sample-quote">
                  “North revenue grew <mark>12%</mark> from Q1 to Q2.”
                </div>
                <dl className="sample-values">
                  <div>
                    <dt>源表 · Q1</dt>
                    <dd>$100</dd>
                  </div>
                  <div>
                    <dt>源表 · Q2</dt>
                    <dd>$120</dd>
                  </div>
                </dl>
                <p className="formula mono">(120 − 100) / 100 = 20%</p>
                <p>报告写 12%，重算得到 20%。你可以看到选行、公式与精确分数，也可以修正对象或期间后复查。</p>
                {
                  <button disabled={!!busy} onClick={() => inspect(true)}>
                    载入作者编写的示例
                  </button>
                }
                <p className="muted small">示例数据为虚构。</p>
                <div className="scope-note">
                  <h2>能核验什么</h2>
                  <p>原值、差值和百分比变化。对不上唯一一行数据的说法，会标为待确认。</p>
                </div>
              </section>
            </div>
          ) : (
            <>
              <div className="run-bar">
                <span className="mono">{saved.run.run_id.slice(0, 8)}</span>
                <span>本机规则 · 模型调用 0 次</span>
                <button onClick={() => setHistoryOpen(!historyOpen)}>版本历史（{history.length}）</button>
                {
                  <button
                    onClick={() =>
                      task('正在删除应用副本…', async () => {
                        await api('sessions/' + saved.session_id, undefined, 'DELETE');
                        setSaved(null);
                        setInspection(null);
                        setContract(null);
                        setHistory((old) => old.filter((x) => x.session_id !== saved.session_id));
                        setSelected('');
                      })
                    }
                  >
                    删除会话
                  </button>
                }
              </div>
              {historyOpen && (
                <div className="history">
                  {history.map((run, i) => (
                    <button
                      key={run.id || i}
                      onClick={() => {
                        setSaved(run);
                        setHistoryOpen(false);
                        setSelected(run.result.claims[0]?.claim_id || '');
                      }}
                    >
                      {run.run.run_id.slice(0, 8)} · {run.result.summary.mismatch} 条不一致 · {run.result.summary.unresolved} 条待确认
                    </button>
                  ))}
                </div>
              )}

              <div className="summary-strip">
                {(['mismatch', 'unresolved', 'match'] as const).map((k) => (
                  <button className={filter === k ? 'selected' : ''} key={k} onClick={() => setFilter(k)}>
                    <span>{verdicts[k]}</span>
                    <strong className={k === 'mismatch' && saved.result.summary[k] ? 'negative' : ''}>{saved.result.summary[k]}</strong>
                  </button>
                ))}
                <div>
                  <span>未覆盖说法</span>
                  <strong>{saved.result.summary.uncovered}</strong>
                </div>
              </div>
              <div className="reader-workspace">
                <div className="reader-column">
                  <section className="report-reader" aria-labelledby="reader-title">
                    <div className="reader-masthead">
                      <span>REPORT / SOURCE TEXT</span>
                      <span>英文报告 · 本机文件</span>
                    </div>
                    <h2 id="reader-title">从原文读起</h2>
                    <p className="reader-hint">选择下划线数字，查看数据与计算证据。</p>
                    <ReportText
                      text={saved.report}
                      claims={saved.result.claims}
                      findings={saved.result.findings}
                      selected={selected}
                      onSelect={selectClaim}
                    />
                  </section>
                  <section className="queue">
                    <div className="section-top">
                      <h2>需要回查的数字</h2>
                      <label className="sr-only" htmlFor="filter">
                        筛选说法
                      </label>
                      <select id="filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
                        <option value="attention">不一致、待确认与警告</option>
                        <option value="all">全部说法</option>
                        <option value="mismatch">不一致</option>
                        <option value="unresolved">待确认</option>
                        <option value="match">一致</option>
                      </select>
                    </div>
                    <div className="finding-list">
                      {findings.map((f) => {
                        const c = saved.result.claims.find((c) => c.claim_id === f.claim_id)!;
                        return (
                          <button
                            key={f.claim_id}
                            className={'finding-row ' + (selected === f.claim_id ? 'current' : '')}
                            data-claim-id={f.claim_id}
                            aria-pressed={selected === f.claim_id}
                            onClick={(e) => selectClaim(f.claim_id, e.currentTarget)}
                          >
                            <span className={'status ' + f.verdict}>{verdicts[f.verdict]}</span>
                            <span className="finding-sentence">
                              {c.sentence}
                              <small>
                                {reasons[f.reason_code] || f.reason_code}
                                {f.warnings.length > 0 ? ' · 含精度警告' : ''}
                              </small>
                            </span>
                            <span className="mono literal">{c.literal}</span>
                          </button>
                        );
                      })}
                      {!findings.length && <div className="empty">当前筛选没有说法。可切换到“全部说法”查看已核验项。</div>}
                    </div>
                    <p className="queue-count">
                      显示 {findings.length} / {saved.result.summary.claims} 条原子说法 · J / K 选择，Esc 返回
                    </p>
                    {<ApproxGroups saved={saved} onAction={action} busy={!!busy} />}
                    <details className="coverage">
                      <summary>抽取与覆盖记录</summary>
                      <p>
                        {saved.result.candidates.length} 个数字候选；{saved.result.summary.claims} 条说法。
                      </p>
                      {saved.result.candidates
                        .filter((c) => c.disposition === 'excluded')
                        .map((c, i) => (
                          <p key={i} className="small">
                            {c.literal} · 已排除：{c.reason}
                          </p>
                        ))}
                      {saved.result.candidates
                        .filter((c) => c.disposition === 'unparsed')
                        .map((c, i) => (
                          <p key={'unparsed-' + i} className="small">
                            {c.literal} · 未解析：{c.reason}
                          </p>
                        ))}
                      {saved.result.uncovered_statements.map((u, i) => (
                        <div key={i}>
                          <p>{u.text}</p>
                          <small>
                            {u.family} · {u.reason}
                          </small>
                        </div>
                      ))}
                    </details>
                  </section>
                </div>
                <aside className="evidence-column" aria-label="当前说法证据">
                  <section className="evidence shown" data-selected-claim={selected}>
                    {evidenceBody}
                    {finding && (
                      <button className="full-evidence-button" onClick={() => setFullOpen(true)}>
                        展开完整证据
                      </button>
                    )}
                  </section>
                </aside>
              </div>
              <dialog
                ref={mobileDialog}
                className="mobile-evidence"
                aria-label="当前说法证据"
                onCancel={(e) => {
                  e.preventDefault();
                  returnToReader();
                }}
              >
                <button className="reader-return" onClick={returnToReader}>
                  ← 返回原文位置
                </button>
                <section className="evidence shown" data-selected-claim={selected}>
                  {evidenceBody}
                  {finding && (
                    <button className="full-evidence-button" onClick={() => setFullOpen(true)}>
                      展开完整证据
                    </button>
                  )}
                </section>
              </dialog>
              <dialog ref={fullDialog} className="full-evidence" aria-label="完整证据" onCancel={() => setFullOpen(false)}>
                <div className="full-evidence-heading">
                  <h2>完整证据</h2>
                  <button onClick={() => setFullOpen(false)}>关闭完整证据</button>
                </div>
                <section className="evidence shown" data-selected-claim={selected}>
                  {evidenceBody}
                </section>
              </dialog>

              <footer className="result-footer">
                <span>{saved.result.summary.overall === 'incomplete' ? '本次核验仍有未完成或未覆盖项。' : '全部核验完成。'}</span>
                {
                  <div>
                    <button onClick={() => exportResult('csv')}>安全 CSV</button>
                    <button onClick={() => exportResult('html')}>离线 HTML</button>
                  </div>
                }
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
function EvidenceExcerpt({ text, claim }: { text: string; claim: Claim }) {
  try {
    const part = sentenceExcerpt(text, claim);
    return (
      <p className="evidence-report" lang="en">
        {part.before}
        <mark>{part.target}</mark>
        {part.after}
      </p>
    );
  } catch {
    return <p role="alert">原文位置校验失败，请重新载入。</p>;
  }
}
function ReportText({
  text,
  claims,
  findings,
  selected,
  onSelect,
}: {
  text: string;
  claims: Claim[];
  findings: Finding[];
  selected: string;
  onSelect: (id: string, element: HTMLElement) => void;
}) {
  let segments;
  try {
    segments = reportSegments(text, claims);
  } catch {
    return (
      <>
        <p role="alert">原文位置校验失败，请重新载入。</p>
        <div className="report-prose">{text}</div>
      </>
    );
  }
  return (
    <article className="report-prose" lang="en" aria-label="报告原文">
      {segments.map((segment, i) =>
        segment.claims.length === 1 ? (
          <button
            type="button"
            key={i}
            data-claim-id={segment.claims[0].claim_id}
            data-span-start={segment.claims[0].location.start}
            className={
              'claim-highlight ' +
              (findings.find((f) => f.claim_id === segment.claims[0].claim_id)?.verdict || 'unresolved') +
              (selected === segment.claims[0].claim_id ? ' current' : '')
            }
            aria-pressed={selected === segment.claims[0].claim_id}
            aria-label={'查看证据 ' + segment.claims[0].claim_id + ' ' + segment.text}
            onClick={(e) => onSelect(segment.claims[0].claim_id, e.currentTarget)}
          >
            {segment.text}
          </button>
        ) : segment.claims.length > 1 ? (
          <span className="overlapping-claims" key={i}>
            {segment.text}
            <span className="claim-choices">
              {segment.claims.map((c) => (
                <button
                  key={c.claim_id}
                  data-claim-id={c.claim_id}
                  aria-label={'查看证据 ' + c.claim_id}
                  onClick={(e) => onSelect(c.claim_id, e.currentTarget)}
                >
                  {c.claim_id}
                </button>
              ))}
            </span>
          </span>
        ) : (
          <React.Fragment key={i}>{segment.text}</React.Fragment>
        ),
      )}
    </article>
  );
}
function Clarifier({
  finding,
  saved,
  busy,
  onAction,
}: {
  finding: Finding;
  saved: Saved;
  busy: boolean;
  onAction: (actions: Action[]) => Promise<void>;
}) {
  const [search, setSearch] = useState<Record<string, string>>({});
  const [op, setOp] = useState(finding.resolution.operation || 'value'),
    [metric, setMetric] = useState(finding.resolution.metric || ''),
    [selection, setSelection] = useState<Record<string, string>>({}),
    [base, setBase] = useState(finding.resolution.base?.equals.slice(4) || ''),
    [end, setEnd] = useState(finding.resolution.end?.equals.slice(4) || ''),
    [q, setQ] = useState(''),
    [expanded, setExpanded] = useState(finding.verdict === 'unresolved');
  const columns = saved.contract.columns,
    selectors = columns.filter((c) => c.role === 'entity' || (c.role === 'time' && op === 'value')),
    time = columns.find((c) => c.role === 'time');
  function values(c: Column) {
    return [...new Set(saved.dataset.rows.map((r) => r.values[c.name]))];
  }
  async function resolve() {
    const filters = selectors.map((c) => ({
      column: c.column_id,
      equals: 'val:' + (selection[c.column_id] ?? finding.resolution.filters.find((f) => f.column === c.column_id)?.equals.slice(4) ?? ''),
    }));
    const resolution: Resolution = { operation: op, metric, filters };
    if (op !== 'value' && time) {
      resolution.base = { column: time.column_id, equals: 'val:' + base };
      resolution.end = { column: time.column_id, equals: 'val:' + end };
    }
    await onAction([
      { action_id: crypto.randomUUID(), kind: 'resolve', claim_ids: [finding.claim_id], resolution, reason: 'explicit_local_selection' },
    ]);
  }
  return (
    <div className="clarifier">
      <button className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        修正对应关系并复查 {expanded ? '−' : '+'}
      </button>
      {expanded && (
        <div className="fields">
          <p className="small span-all">按报告的意思选择；不确定的可以留空。</p>
          <label>
            运算
            <select value={op} onChange={(e) => setOp(e.target.value)}>
              <option value="value">原值</option>
              <option value="diff">差值：终期 − 基期</option>
              <option value="pct_change">相对变化：(终期 − 基期) / 基期</option>
            </select>
          </label>
          <label>
            指标
            <select value={metric} onChange={(e) => setMetric(e.target.value)}>
              <option value="">仍无法确定</option>
              {columns
                .filter((c) => c.role === 'metric')
                .map((c) => (
                  <option value={c.column_id} key={c.column_id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          {selectors.map((c) => (
            <label key={c.column_id}>
              {c.name}
              {values(c).length > 3 && (
                <input
                  aria-label={'搜索 ' + c.name}
                  value={search[c.column_id] || ''}
                  placeholder="搜索，将候选缩小到至多三项"
                  onChange={(e) => setSearch({ ...search, [c.column_id]: e.target.value })}
                />
              )}
              <select
                aria-label={c.name}
                value={selection[c.column_id] ?? finding.resolution.filters.find((f) => f.column === c.column_id)?.equals.slice(4) ?? ''}
                onChange={(e) => setSelection({ ...selection, [c.column_id]: e.target.value })}
              >
                <option value="">仍无法确定</option>
                {(values(c).filter((v) => v.toLowerCase().includes((search[c.column_id] || '').toLowerCase())).length <= 3
                  ? values(c).filter((v) => v.toLowerCase().includes((search[c.column_id] || '').toLowerCase()))
                  : []
                ).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
                {values(c).filter((v) => v.toLowerCase().includes((search[c.column_id] || '').toLowerCase())).length > 3 && (
                  <option disabled>候选超过三项，请先搜索缩小范围</option>
                )}
              </select>
            </label>
          ))}
          {op !== 'value' && time && (
            <>
              <label>
                基期
                <select value={base} onChange={(e) => setBase(e.target.value)}>
                  <option value="">仍无法确定</option>
                  {values(time).map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                终期
                <select value={end} onChange={(e) => setEnd(e.target.value)}>
                  <option value="">仍无法确定</option>
                  {values(time).map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button
            className="span-all"
            disabled={
              busy ||
              !metric ||
              selectors.some(
                (c) => !(selection[c.column_id] ?? finding.resolution.filters.find((f) => f.column === c.column_id)?.equals.slice(4)),
              ) ||
              (op !== 'value' && (!base || !end))
            }
            onClick={resolve}
          >
            仅修正当前说法，创建新版本
          </button>
        </div>
      )}
      {finding.reason_code === 'ambiguous_precision' && (
        <div className="approx-action">
          <label>
            当前说法的 q（规范单位）
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="例如 100" />
          </label>
          <button
            disabled={busy || !q}
            onClick={() =>
              onAction([
                { action_id: crypto.randomUUID(), kind: 'approximate', claim_ids: [finding.claim_id], quantum: q, predicate: 'abs_le_q' },
              ])
            }
          >
            确认当前精度
          </button>
        </div>
      )}
      <div className="review-actions">
        <button
          disabled={busy}
          onClick={() => onAction([{ action_id: crypto.randomUUID(), kind: 'confirm', claim_ids: [finding.claim_id] }])}
        >
          标记已复核
        </button>
        <button
          disabled={busy}
          onClick={() => onAction([{ action_id: crypto.randomUUID(), kind: 'ignore', claim_ids: [finding.claim_id] }])}
        >
          标记忽略
        </button>
        <span className="small muted">标记不改变程序结论</span>
      </div>
      {(finding.review_actions || []).length > 0 && (
        <p className="small">人工标记：{finding.review_actions!.map((a) => (a.kind === 'ignore' ? '忽略' : '已复核')).join('、')}</p>
      )}
      {saved.result.actions
        .filter((a) => a.kind !== 'undo' && a.claim_ids?.includes(finding.claim_id))
        .map((a) => (
          <button
            className="text-button small"
            key={a.action_id}
            onClick={() => onAction([{ action_id: crypto.randomUUID(), kind: 'undo', target: a.action_id }])}
          >
            撤销动作 {a.kind} · {a.action_id.slice(0, 6)}
          </button>
        ))}
    </div>
  );
}
function ApproxGroups({ saved, onAction, busy }: { saved: Saved; onAction: (actions: Action[]) => Promise<void>; busy: boolean }) {
  type Group = {
    group_id: string;
    metric: string;
    unit: string;
    claims: { claim_id: string; literal: string; quantum: string; predicate: string }[];
  };
  const [groups, setGroups] = useState<Group[]>([]),
    [selected, setSelected] = useState<string[]>([]),
    [open, setOpen] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    setGroups([]);
    setSelected([]);
    setOpen(false);
  }, [saved.id]);
  if (!saved.result.findings.some((f) => f.reason_code === 'ambiguous_precision')) return null;
  return (
    <div className="bulk-approx">
      <button
        onClick={async () => {
          try {
            const response = await api('runs/' + saved.id + '/clarifications');
            setGroups(response.groups);
            setOpen(!open);
          } catch (e) {
            setError(String(e));
          }
        }}
      >
        预览并分组确认近似精度
      </button>
      {error && <p role="alert">{error}</p>}
      {open && (
        <>
          <p className="small">下面按报告、指标、单位与量级分组。</p>
          {groups.map((g) => (
            <section key={g.group_id}>
              <h2>
                {g.metric} · {g.unit}
              </h2>
              {g.claims.map((c) => (
                <label className="checkbox" key={c.claim_id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(c.claim_id)}
                    onChange={(e) => setSelected((old) => (e.target.checked ? [...old, c.claim_id] : old.filter((x) => x !== c.claim_id)))}
                  />
                  <span>
                    {c.literal} → q={c.quantum} {g.unit}，量化比较
                  </span>
                </label>
              ))}
            </section>
          ))}
          <button
            disabled={busy || !selected.length}
            onClick={() =>
              onAction(
                groups.flatMap((g) =>
                  g.claims
                    .filter((c) => selected.includes(c.claim_id))
                    .map((c) => ({
                      action_id: crypto.randomUUID(),
                      kind: 'approximate',
                      claim_ids: [c.claim_id],
                      quantum: c.quantum,
                      predicate: 'quantized_eq',
                      reason: 'confirmed_significant_figures',
                    })),
                ),
              )
            }
          >
            确认所选 {selected.length} 条，分别保存精度动作
          </button>
        </>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
