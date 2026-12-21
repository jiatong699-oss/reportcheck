// Asking about a report. Common questions are answered from the check evidence without a model; with the
// visitor's own key, Claude answers through tools over this check. Every answer lists what was looked at and
// links the numbers it mentions. Conversations are kept per check for the life of the page.
import { Fragment, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLang, useT } from './i18n';
import type { Route, View } from './App';
import type { Item, Model } from './lib/model';
import { colLetter, csvLine } from './lib/model';
import { callEngine } from './engine/client';
import { callWithTools, claudeError, costOf, relayAvailable } from './lib/claude';
import { TIMEOUT } from './lib/attempt';
import type { Check } from './types';
import { useAgent } from './agent';
import { noiseIds } from './lib/noise';
import { stepText } from './lib/steps';

export type Turn = {
  q: string;
  about?: string;
  mode: 'local' | 'model';
  status: 'running' | 'done' | 'error';
  trail: string[];
  body: ReactNode;
  refs: Item[];
  meta?: string;
  /** The data rows the answer relied on, shown under it. */
  cited?: string;
};
type Intent = 'mismatch' | 'review' | 'recheck' | 'source' | 'calc' | 'why' | 'related';
type T = (en: string, zh: string) => string;
const enc = (s: string) => new TextEncoder().encode(s);

// ---- conversation store (per check, memory only) ----
type Store = { get: (id: string) => Turn[]; set: (id: string, f: (l: Turn[]) => Turn[]) => void };
const AskContext = createContext<Store | null>(null);
export function AskProvider({ children }: { children: ReactNode }) {
  const [all, setAll] = useState<Record<string, Turn[]>>({});
  const store: Store = { get: (id) => all[id] ?? [], set: (id, f) => setAll((m) => ({ ...m, [id]: f(m[id] ?? []) })) };
  return <AskContext.Provider value={store}>{children}</AskContext.Provider>;
}

function intentOf(q: string): Intent | null {
  if (/再查|重新|重查|复核|对不上|帮我查|recheck|check again|try again|re-?verify/i.test(q)) return 'recheck';
  if (/出处|出自|来源|來源|哪里|哪裡|哪来|追溯|where|source|come from|trace/i.test(q)) return 'source';
  if (/怎么算|怎麼算|计算|計算|公式|算出|how.*(calculat|comput)|formula/i.test(q)) return 'calc';
  if (/为什么|為什麼|原因|解释|why|reason|explain/i.test(q)) return 'why';
  if (/还有|還有|其他|同一|相关|相關|other|same|related/i.test(q)) return 'related';
  if (/不一致|不对|不對|错|錯|有问题|有哪些问题|汇总|wrong|mismatch|incorrect|error|problem|summar/i.test(q)) return 'mismatch';
  if (/待确认|待確認|没核|查不了|unresolved|review/i.test(q)) return 'review';
  return null;
}

function mentioned(model: Model, q: string): Item | undefined {
  const norm = (s: string) => s.replace(/[\s,$€£¥()（）]/g, '').toLowerCase();
  const nq = norm(q);
  return [...model.items]
    .sort((a, b) => norm(b.reported).length - norm(a.reported).length)
    .find((i) => norm(i.reported).length > 0 && nq.includes(norm(i.reported)));
}

export const verdictText = (t: T, v: string) =>
  v === 'match' ? t('match', '一致') : v === 'mismatch' ? t('mismatch', '不一致') : t('needs review', '待确认');

/** Numbers the mapping step may look at again: the rules found more than one possible row. */
export const recheckable = (i: Item) => i.verdict === 'unresolved' && i.finding.reason_code === 'mapping_ambiguous';

/** A plain explanation of one number, from the evidence alone. */
export function explainLocal(item: Item): string {
  return [item.headline, item.detail, item.formulaText].filter(Boolean).join(' ');
}


/** Rows a reply relied on, by table: 「Orders」 rows 3, 5 · 「Orders」第 3、5 行 */
const rowsText = (rows: { table: string; row: number }[], zh: boolean) =>
  [...new Set(rows.map((r) => r.table))]
    .map((name) => {
      const numbers = rows.filter((r) => r.table === name).map((r) => r.row);
      return zh ? `「${name}」第 ${numbers.join('、')} 行` : `“${name}” rows ${numbers.join(', ')}`;
    })
    .join(zh ? '；' : '; ');

/** Ask about one check. `onRecheck` starts the recheck task for the given numbers. */
/** What another report on this device found, for questions across reports. */
function summaryOf(c: Check) {
  const noise = noiseIds(c.report, c.result);
  const findings = (c.result?.findings ?? []).filter((f) => !noise.has(f.claim_id));
  const claims = c.result?.claims ?? [];
  const pick = (v: string) =>
    findings
      .filter((f) => f.verdict === v)
      .slice(0, 10)
      .map((f) => {
        const claim = claims.find((x) => x.claim_id === f.claim_id);
        return { reported: claim?.literal, sentence: (claim?.sentence ?? '').slice(0, 160) };
      });
  const n = (v: string) => findings.filter((f) => f.verdict === v).length;
  return {
    title: c.title,
    report: c.reportName,
    data: c.csvName,
    claims: findings.length,
    match: n('match'),
    mismatch: n('mismatch'),
    unresolved: n('unresolved'),
    mismatches: pick('mismatch'),
    needs_review: pick('unresolved'),
  };
}

export function useAsk(
  model: Model,
  current: Item | undefined,
  go: (v: View, p?: Partial<Route>) => void,
  onRecheck: (ids: string[]) => void,
  others: Check[] = [],
) {
  const t = useT();
  const { lang } = useLang();
  const agent = useAgent();
  const store = useContext(AskContext)!;
  const id = model.check.id;
  const turns = store.get(id);
  const [busy, setBusy] = useState(false);
  const hasKey = !!agent.apiKey.trim();
  // Without a key of their own, visitors ask through the site's relay when it is on.
  const [relayOn, setRelayOn] = useState(false);
  useEffect(() => {
    let live = true;
    void relayAvailable().then((on) => {
      if (live) setRelayOn(on);
    });
    return () => {
      live = false;
    };
  }, []);
  const eps = agent.episodes(model.check);
  const waiting = model.items.filter((i) => recheckable(i) && !eps[i.id]);
  const mismatches = model.items.filter((i) => i.verdict === 'mismatch');
  const push = (turn: Turn) => store.set(id, (l) => [...l, turn]);
  const goCell = (i: Item, row: number, col: number) => go('source', { claim: i.id, locate: colLetter(col) + csvLine(row) });
  const localTurn = (q: string, body: ReactNode, refs: Item[] = []): Turn => ({ q, mode: 'local', status: 'done', trail: [], body, refs });

  const local = (q: string, intent: Intent | null, item: Item | undefined): Turn | null => {
    if (intent === 'mismatch')
      return localTurn(
        q,
        mismatches.length
          ? t(
              `${mismatches.length} number(s) disagree with the data. Open one to see the calculation and the source rows.`,
              `有 ${mismatches.length} 个数字和数据不一致。点开可以看计算过程和源数据行。`,
            )
          : t('No number disagrees with the data.', '没有和数据不一致的数字。'),
        mismatches,
      );
    if (intent === 'review') {
      const r = model.items.filter((i) => i.verdict === 'unresolved');
      return localTurn(
        q,
        r.length
          ? t(`${r.length} number(s) need review.`, `有 ${r.length} 个数字待确认。`)
          : t('Nothing needs review.', '没有待确认的数字。'),
        r,
      );
    }
    if (!item) return null;
    if (intent === 'source' && item.finding.book?.add) {
      const names = [...new Set([...item.finding.book.add, ...(item.finding.book.divide_by ?? [])].map((x) => x.table))];
      return localTurn(
        q,
        t(
          `${item.reported} is calculated from ${names.join(', ')}. ${item.formulaText ?? ''}`,
          `${item.reported} 由「${names.join('」「')}」算出。${item.formulaText ?? ''}`,
        ),
        [item],
      );
    }
    if (intent === 'source' && model.check.book) return localTurn(q, [item.headline, item.detail].filter(Boolean).join(' '), [item]);
    if (intent === 'source') {
      const cells = item.rowsAreCandidates ? [] : item.cells;
      const cellLinks = (list: { row: number; col: number }[]) =>
        list.map((c, k) => (
          <Fragment key={c.row + ':' + c.col}>
            {k ? t(', ', '、') : ''}
            <button className="link-button" onClick={() => goCell(item, c.row, c.col)}>
              {colLetter(c.col)}
              {csvLine(c.row)}
            </button>
          </Fragment>
        ));
      if (cells.length)
        return localTurn(
          q,
          <>
            {t(`${item.reported} comes from `, `${item.reported} 来自 `)}
            {cellLinks(cells)}
            {t(` in ${model.check.csvName}.`, `（${model.check.csvName}）。`)}
          </>,
          [item],
        );
      // Not mapped yet: cells holding the same value are candidates, not a source.
      const same = (model.check.valueMatches?.[item.id] ?? [])
        .map((m) => ({ row: m.row, col: model.table.headers.indexOf(m.column) }))
        .filter((m) => m.col >= 0);
      return localTurn(
        q,
        same.length ? (
          <>
            {t(
              `${item.reported} is not matched to the data yet (${item.headline}). Cells with the same value: `,
              `${item.reported} 还没有对应到数据（${item.headline}）。数值相同的单元格：`,
            )}
            {cellLinks(same)}
            {t('. The same value does not prove the same meaning.', '。数值相同不代表含义相同。')}
          </>
        ) : (
          t(
            `${item.reported} is not matched to the data, and no cell holds this value: ${item.headline}`,
            `${item.reported} 还没有对应到数据，表格里也没有这个数值：${item.headline}`,
          )
        ),
        [item],
      );
    }
    if (intent === 'calc')
      return localTurn(
        q,
        item.formulaText ? (
          <>
            {item.formulaText}
            <br />
            <small>{item.note}</small>
          </>
        ) : (
          t(`${item.reported} was not calculated: ${item.headline}`, `${item.reported} 没有计算：${item.headline}`)
        ),
        [item],
      );
    if (intent === 'related') {
      const keys = new Set(item.cells.map((c) => c.row + ':' + c.col));
      const others = model.items.filter(
        (o) => o.id !== item.id && !o.rowsAreCandidates && o.cells.some((c) => keys.has(c.row + ':' + c.col)),
      );
      return localTurn(
        q,
        others.length
          ? t('These numbers use the same cells:', '这些数字用到了相同的单元格：')
          : t('No other number uses these cells.', '没有其他数字用到这些单元格。'),
        others,
      );
    }
    return localTurn(q, explainLocal(item), [item]);
  };

  const askModel = async (q: string, about?: Item) => {
    const c = model.check;
    setBusy(true);
    const idx = turns.length;
    push({ q, about: about?.reported, mode: 'model', status: 'running', trail: [], body: null, refs: [] });
    const put = (patch: Partial<Turn>) => store.set(id, (l) => l.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
    const num = (id: string) => model.items.find((i) => i.id === id)?.reported ?? id;
    const trailOf = (h: { call: any; result: any }[]) => h.map((s) => stepText(t, num, model.items.length, s.call, s.result));
    const answers: unknown[] = [];
    let cost = 0;
    try {
      for (;;) {
        const r = await callEngine('ask_next', {
          csv: enc(c.csv),
          report: enc(c.report),
          contract: JSON.stringify(c.contract),
          result: JSON.stringify(c.result),
          claim: about?.id ?? '',
          question: q,
          answers: JSON.stringify(answers),
          others: JSON.stringify(
            others
              .filter((o) => o.id !== c.id)
              .slice(0, 20)
              .map(summaryOf),
          ),
          tables: JSON.stringify(c.book ?? []),
        });
        if (r.error) {
          put({ status: 'error', body: claudeError(r.error, lang) });
          break;
        }
        if (r.ok.done) {
          const a = r.ok.answer;
          const trail = trailOf(r.ok.history ?? []);
          const meta =
            t(`Claude · ${r.ok.calls} call(s) · about $${cost.toFixed(3)}`, `Claude · ${r.ok.calls} 次调用 · 约 $${cost.toFixed(3)}`) +
            (a?.lines?.length ? t(` · CSV lines ${a.lines.join(', ')}`, ` · 依据 CSV 第 ${a.lines.join('、')} 行`) : '') +
            (a?.rows?.length ? ' · ' + rowsText(a.rows, lang === 'zh') : '');
          if (!a) {
            put({
              status: 'error',
              trail,
              body: t('No answer this time. Try asking another way.', '这次没有得到回答，换个问法再试试。'),
              meta,
            });
            break;
          }
          put({
            status: 'done',
            trail,
            // An answer that found the tables disagree with a verdict is shown as it is, and those numbers are checked again.
            body: a.kind === 'recheck' && c.book ? a.text + t(' These numbers are being checked again.', '这几个数字正在重新核对。') : a.text,
            refs: model.items.filter((i) => a.claims.includes(i.id)),
            meta,
            cited: a.rows?.length
              ? t('Rows used: ', '依据：') + rowsText(a.rows, lang === 'zh')
              : a.lines?.length
                ? t(`CSV lines used: ${a.lines.join(', ')}`, `依据：CSV 第 ${a.lines.join('、')} 行`)
                : undefined,
          });
          if (a.kind === 'recheck') onRecheck(a.claims);
          break;
        }
        put({ trail: trailOf(r.ok.history) });
        const reply = await callWithTools(r.ok.request, agent.apiKey.trim(), TIMEOUT.step);
        cost += costOf(reply.usage);
        if (reply.error) {
          put({ status: 'error', body: claudeError(reply.error, lang) });
          break;
        }
        answers.push(reply.answer);
      }
    } finally {
      setBusy(false);
    }
  };

  /** typed: free text from the box (goes to the model when a key is set); about: the number in focus. */
  const ask = (q: string, typed: boolean, about?: Item) => {
    q = q.trim();
    if (!q || busy) return;
    const intent = intentOf(q);
    if (intent === 'recheck') {
      if (waiting.length) {
        onRecheck(waiting.map((i) => i.id));
        return;
      }
      push(
        localTurn(
          q,
          t('Every number that needed it has been re-checked.', '需要复核的数字都已经复核过了。'),
          model.items.filter((i) => eps[i.id]),
        ),
      );
      return;
    }
    const item = mentioned(model, q) ?? about ?? current;
    if (typed && (hasKey || relayOn)) {
      void askModel(q, item);
      return;
    }
    push(
      local(q, intent, item) ?? {
        q,
        mode: 'local',
        status: 'done',
        trail: [],
        refs: [],
        body: (
          <>
            {t('Answering this needs an API key. ', '回答这个问题需要先设置 API 密钥。')}
            <button className="link-button" onClick={() => agent.askKey()}>
              {t('Set it up', '去设置')}
            </button>
          </>
        ),
      },
    );
  };

  const suggestions = (about?: Item): string[] => {
    const out: string[] = [];
    if (about && model.check.book) {
      out.push(t(`What is ${about.reported} made up of?`, `${about.reported} 由哪几部分组成？`));
      out.push(t(`What does ${about.reported} mean?`, `${about.reported} 是什么意思？`));
    } else if (about) {
      out.push(t(`Why is ${about.reported} ${verdictText(t, about.verdict)}?`, `为什么 ${about.reported} 是这个结论？`));
      out.push(t(`Where does ${about.reported} come from?`, `${about.reported} 出自哪里？`));
      out.push(t(`How was ${about.reported} calculated?`, `${about.reported} 怎么算的？`));
    }
    if (mismatches.length) out.push(t('Which numbers are wrong?', '哪些数字不对？'));
    if (!about && model.check.book) out.push(t('What is in this table?', '这张表里有什么？'));
    if (!about && model.check.alone) out.push(t('What does each column mean?', '每一列是什么意思？'), t('How many rows are there?', '一共有多少行？'));
    return out.slice(0, 4);
  };

  return { turns, ask, busy, suggestions, clear: () => store.set(id, () => []) };
}

export function Composer({
  placeholder,
  onSubmit,
  busy,
  left,
  autoFocus,
  big,
}: {
  placeholder: string;
  onSubmit: (q: string) => void;
  busy?: boolean;
  left?: ReactNode;
  autoFocus?: boolean;
  big?: boolean;
}) {
  const t = useT();
  const [text, setText] = useState('');
  return (
    <form
      className={'ws-composer' + (big ? ' big' : '')}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !busy) {
          onSubmit(text);
          setText('');
        }
      }}
    >
      <div className="ws-composer-input">
        <span className="ws-spark" aria-hidden="true">
          ✦
        </span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={300}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={autoFocus}
        />
      </div>
      <div className="ws-composer-bar">
        {left}
        <button className="ws-send" type="submit" disabled={busy || !text.trim()} aria-label={t('Send', '发送')}>
          ↑
        </button>
      </div>
    </form>
  );
}

export function Answer({ turn, select, compact }: { turn: Turn; select: (id: string) => void; compact?: boolean }) {
  const t = useT();
  return (
    <article className={'ws-ans' + (compact ? ' compact' : '')} aria-busy={turn.status === 'running'}>
      <header className="ws-ans-q">
        <span>{turn.q}</span>
      </header>
      {(turn.trail.length > 0 || turn.status === 'running') && (
        <ul className="ws-trail">
          {turn.trail.map((s, i) => (
            <li key={i}>
              <span aria-hidden="true">✓</span>
              {s}
            </li>
          ))}
          {turn.status === 'running' && (
            <li className="live">
              <span className="ws-pulse" aria-hidden="true" />
              {t('Looking through the evidence…', '正在查证据……')}
            </li>
          )}
        </ul>
      )}
      {turn.body != null && <div className={'ws-ans-body' + (turn.status === 'error' ? ' err' : '')}>{turn.body}</div>}
      {turn.cited && <p className="ws-ans-cited">{turn.cited}</p>}
      {turn.refs.length > 0 && (
        <div className="ws-refs">
          {turn.refs.map((i) => (
            <button key={i.id} className={'ws-ref ' + i.verdict} onClick={() => select(i.id)}>
              <b>{i.reported}</b>
              <span>{i.short}</span>
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
