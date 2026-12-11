// Agent inside the review flow: when a report opens, summarises it and picks its key numbers, then re-checks those
// numbers on its own and shows who mapped each one.
// The agent itself is tools/agent_mapping.py running in the engine worker; this file only drives it.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Check, Result, Summary } from './types';
import { callEngine } from './engine/client';
import { callClaude, claudeError, costOf, relayAvailable } from './lib/claude';
import { FATAL, errorCode } from './lib/apierror';
import { saveCheck } from './lib/store';
import { noiseIds, spansOf } from './lib/noise';
import records from './sample-agent-records.json';
import { useLang } from './i18n';

/** Raise this when the workbook check gets better: numbers an older version left open are checked again on opening. */
const BOOK_VERSION = 2;
const BOOK_OPEN = ['book_missing', 'book_failed', 'book_unclear'];

export type AgentStep = { action: any; result?: any };
/** end: submitted, unresolved or call_limit from the agent. */
export type Episode = {
  steps: AgentStep[];
  end: string;
  calls: number;
  cost: number;
  resolution?: unknown;
  recorded?: string;
  labels?: Record<string, string>;
};
export type Progress = {
  checkId: string;
  queue: string[];
  index: number;
  claim: string;
  steps: AgentStep[];
  calls: number;
  cost: number;
  labels?: Record<string, string>;
};
type Overlay = { result?: Result; valueMatches?: Check['valueMatches']; episodes: Record<string, Episode> };

const enc = (s: string) => new TextEncoder().encode(s);
const RECORDS = records as unknown as Record<string, Record<string, Episode>>;

// Answers already received for an identical request body: the same masked context and tool results give the same
// question, so asking again would cost a call for the same answer (the evaluated runs cached them the same way).
const answered = new Map<string, unknown>();
const ANSWERED_MAX = 500;

// An example's summary stays in this browser, so looking at an example again does not ask the model again.
const SUMMARY_KEY = (id: string) => 'rc-summary-v1:' + id;
function storedSummary(id: string): Summary | null {
  try {
    const v = localStorage.getItem(SUMMARY_KEY(id));
    return v ? (JSON.parse(v) as Summary) : null;
  } catch {
    return null;
  }
}
function keepSummary(id: string, s: Summary) {
  try {
    localStorage.setItem(SUMMARY_KEY(id), JSON.stringify(s));
  } catch {
    /* the summary still shows on this page */
  }
}

export type AgentApi = {
  apiKey: string;
  setApiKey: (k: string) => void;
  episodes: (check: Check) => Record<string, Episode>;
  apply: (check: Check) => Check;
  run: (check: Check, claimIds: string[]) => void;
  progress: Progress | null;
  error: string | null;
  clearError: () => void;
  stop: () => void;
  askKey: () => void;
  /** Summarise the report, then re-check, without asking, the key numbers the rules could not map (own key or the
   *  site's relay). Without a summary, every number the rules could not map. */
  auto: (check: Check) => void;
  /** The report's summary: the summary, 'running', 'failed', or null when none was made. */
  summary: (check: Check) => Summary | 'running' | 'failed' | null;
  /** Apply recorded runs (examples) that have no result yet. */
  ensure: (check: Check) => void;
};

export const AgentContext = createContext<AgentApi | null>(null);
export const useAgent = () => useContext(AgentContext)!;

export function useAgentRunner(onSaved: (c: Check) => void) {
  const [apiKey, setApiKey] = useState('');
  const [overlays, setOverlays] = useState<Record<string, Overlay>>({});
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ check: Check | null; claimIds: string[] } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const tried = useRef<Set<string>>(new Set());
  const busy = useRef(false);
  const [sums, setSums] = useState<Record<string, Summary | 'running' | 'failed'>>({});

  const episodes = useCallback(
    (check: Check): Record<string, Episode> => overlays[check.id]?.episodes ?? check.agentEpisodes ?? RECORDS[check.id] ?? {},
    [overlays],
  );

  const apply = useCallback(
    (check: Check): Check => {
      const o = overlays[check.id];
      return o?.result ? { ...check, result: o.result, valueMatches: o.valueMatches } : check;
    },
    [overlays],
  );

  const finish = async (check: Check, eps: Record<string, Episode>) => {
    const resolutions = Object.fromEntries(
      Object.entries(eps)
        .filter(([, e]) => e.resolution)
        .map(([k, e]) => [k, e.resolution]),
    );
    const result = await callEngine('agent_finish', { resolutions: JSON.stringify(resolutions) });
    if (result.error) throw new Error(result.error);
    const vm = await callEngine('matches', {
      csv: enc(check.csv),
      contract: JSON.stringify(check.contract),
      result: JSON.stringify(result),
    });
    setOverlays((m) => ({ ...m, [check.id]: { result, valueMatches: vm.ok ?? {}, episodes: eps } }));
    if (check.kind === 'local') {
      const saved: Check = { ...check, result, valueMatches: vm.ok ?? {}, agentEpisodes: eps };
      await saveCheck(saved);
      onSaved(saved);
    }
  };

  const plan = async (check: Check) => {
    const r = await callEngine('agent_plan', { csv: enc(check.csv), report: enc(check.report), contract: JSON.stringify(check.contract) });
    if (r.error) throw new Error(r.error);
    return r.ok.claims as { claim_id: string; blocked?: string }[];
  };

  const execute = async (check: Check, claimIds: string[], key: string) => {
    // One run at a time: saving a key starts a run and also lets the automatic re-check start one.
    if (busy.current) return;
    busy.current = true;
    setError(null);
    const ctl = new AbortController();
    abort.current = ctl;
    const eps: Record<string, Episode> = { ...episodes(check) };
    let calls = 0;
    let cost = 0;
    // A request refused for one number leaves that number for review and moves on; account, key and
    // connection problems stop the run, since every later request would fail the same way.
    let skipped: string | null = null;
    try {
      const claims = await plan(check);
      const queue = claimIds.filter((id) => claims.some((c) => c.claim_id === id && !c.blocked));
      numbers: for (let i = 0; i < queue.length; i++) {
        const id = queue[i];
        const answers: unknown[] = [];
        let steps: AgentStep[] = [];
        let ownCalls = 0;
        let ownCost = 0;
        const named = await callEngine('agent_labels', { claim: id });
        const labels: Record<string, string> = named.ok ?? {};
        setProgress({ checkId: check.id, queue, index: i, claim: id, steps, calls, cost, labels });
        for (;;) {
          const done = Object.fromEntries(
            Object.entries(eps)
              .filter(([, e]) => e.resolution)
              .map(([k, e]) => [k, e.resolution]),
          );
          const r = await callEngine('agent_next', { claim: id, answers: JSON.stringify(answers), done: JSON.stringify(done) });
          if (r.error) throw new Error(r.error);
          if (r.ok.done) {
            steps = answers.map((a, k) => ({ action: a, result: steps[k]?.result }));
            eps[id] = {
              steps,
              end: r.ok.outcome.end,
              calls: ownCalls,
              cost: ownCost,
              labels,
              ...(r.ok.resolution ? { resolution: r.ok.resolution } : {}),
            };
            break;
          }
          steps = (r.ok.history as { call: unknown; result: unknown }[]).map((h) => ({ action: h.call, result: h.result }));
          setProgress({ checkId: check.id, queue, index: i, claim: id, steps, calls, cost, labels });
          if (answered.has(r.ok.request)) {
            answers.push(answered.get(r.ok.request));
            continue;
          }
          const reply = await callClaude(r.ok.request, key, ctl.signal);
          calls++;
          ownCalls++;
          const c = costOf(reply.usage);
          cost += c;
          ownCost += c;
          if (reply.error) {
            if (FATAL.has(errorCode(reply.error))) throw new Error(reply.error);
            skipped ??= reply.error;
            continue numbers;
          }
          if (answered.size >= ANSWERED_MAX) answered.delete(answered.keys().next().value!);
          answered.set(r.ok.request, reply.answer);
          answers.push(reply.answer);
        }
      }
      await finish(check, eps);
      if (skipped) setError('some_failed\n' + skipped);
    } catch (e) {
      setError((e as Error).message);
      if (Object.keys(eps).length) {
        try {
          await finish(check, eps);
        } catch {
          /* keep the earlier result */
        }
      }
    } finally {
      setProgress(null);
      abort.current = null;
      busy.current = false;
    }
  };

  const summary = useCallback(
    (check: Check): Summary | 'running' | 'failed' | null =>
      sums[check.id] ?? check.summary ?? (check.kind === 'sample' ? storedSummary(check.id) : null),
    [sums],
  );

  /** One summary for the report through the engine's summary steps; saved with a local report, kept in this browser
   *  for an example. */
  const summarize = async (check: Check, key: string): Promise<Summary | null> => {
    setSums((m) => ({ ...m, [check.id]: 'running' }));
    try {
      const noise = noiseIds(check.report, check.result);
      const ids = check.result.claims.map((c) => c.claim_id).filter((id) => !noise.has(id));
      const answers: unknown[] = [];
      for (;;) {
        const r = await callEngine('summary_next', {
          report: enc(check.report),
          result: JSON.stringify(check.result),
          ids: JSON.stringify(ids),
          answers: JSON.stringify(answers),
        });
        if (r.error) throw new Error(r.error);
        if (r.ok.done) {
          const s = r.ok.summary as Summary;
          setSums((m) => ({ ...m, [check.id]: s }));
          if (check.kind === 'local') {
            const saved = { ...check, summary: s };
            await saveCheck(saved);
            onSaved(saved);
          } else keepSummary(check.id, s);
          return s;
        }
        let answer = answered.get(r.ok.request);
        if (answer === undefined) {
          const reply = await callClaude(r.ok.request, key);
          if (reply.error) throw new Error(reply.error);
          answer = reply.answer;
          answered.set(r.ok.request, answer);
        }
        answers.push(answer);
      }
    } catch (e) {
      setSums((m) => ({ ...m, [check.id]: 'failed' }));
      // Without its key numbers a workbook check has nothing else to show.
      if (check.book) setError((e as Error).message);
      return null;
    }
  };

  /** The key numbers against every table of the workbook, in one go; the result is saved with the report. */
  const checkBook = async (check: Check, key: string) => {
    const outdated = check.bookVersion !== BOOK_VERSION;
    const unsettled = (code: string) => code === 'book_pending' || (outdated && BOOK_OPEN.includes(code));
    const open = new Set(check.result.findings.filter((f) => unsettled(f.reason_code)).map((f) => f.claim_id));
    const ids = (check.summary?.key ?? []).map((k) => k.id).filter((id) => open.has(id));
    if (!ids.length || busy.current) return;
    busy.current = true;
    setError(null);
    const ctl = new AbortController();
    abort.current = ctl;
    const spans = JSON.stringify(spansOf(check.report).map(({ start, end }) => ({ start, end })));
    const answers: unknown[] = [];
    let calls = 0;
    let cost = 0;
    try {
      for (;;) {
        setProgress({ checkId: check.id, queue: ids, index: 0, claim: ids[0], steps: [], calls, cost });
        const r = await callEngine('book_next', {
          report: enc(check.report),
          result: JSON.stringify(check.result),
          tables: JSON.stringify(check.book),
          ids: JSON.stringify(ids),
          spans,
          answers: JSON.stringify(answers),
        });
        if (r.error) throw new Error(r.error);
        if (r.ok.done) {
          const saved: Check = { ...check, result: r.ok.result as Result, bookVersion: BOOK_VERSION };
          await saveCheck(saved);
          onSaved(saved);
          return;
        }
        let answer = answered.get(r.ok.request);
        if (answer === undefined) {
          const reply = await callClaude(r.ok.request, key, ctl.signal);
          calls++;
          cost += costOf(reply.usage);
          if (reply.error) throw new Error(reply.error);
          answer = reply.answer;
          answered.set(r.ok.request, answer);
        }
        answers.push(answer);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
      abort.current = null;
      busy.current = false;
    }
  };

  const run = (check: Check, claimIds: string[]) => {
    if (progress || check.book) return;
    if (apiKey.trim()) {
      void execute(check, claimIds, apiKey.trim());
      return;
    }
    void relayAvailable().then((on) => (on ? execute(check, claimIds, '') : setPending({ check, claimIds })));
  };

  const auto = (check: Check) => {
    const mark = check.id + ':' + (apiKey.trim() ? 'key' : 'relay');
    if (progress || tried.current.has(mark)) return;
    void (async () => {
      if (!apiKey.trim() && !(await relayAvailable())) return;
      if (tried.current.has(mark)) return;
      tried.current.add(mark);
      // Summary first: it says which numbers matter, and only those are re-checked.
      const known = summary(check);
      const sum = known === null || known === 'failed' ? await summarize(check, apiKey.trim()) : known;
      const withSummary = sum && sum !== 'running' ? { ...check, summary: sum } : check;
      if (check.book) {
        await checkBook(withSummary, apiKey.trim());
        return;
      }
      const keyIds = withSummary.summary ? new Set(withSummary.summary.key.map((k) => k.id)) : null;
      const claims = await plan(withSummary).catch(() => []);
      const done = episodes(withSummary);
      const noise = noiseIds(check.report, check.result);
      const ids = claims
        .filter((c) => !c.blocked && !done[c.claim_id] && !noise.has(c.claim_id) && (!keyIds || keyIds.has(c.claim_id)))
        .map((c) => c.claim_id);
      if (ids.length) await execute(withSummary, ids, apiKey.trim());
    })();
  };

  const ensure = (check: Check) => {
    const recorded = RECORDS[check.id];
    if (!recorded || overlays[check.id] || tried.current.has('rec:' + check.id)) return;
    tried.current.add('rec:' + check.id);
    void (async () => {
      try {
        await plan(check);
        await finish(check, recorded);
      } catch {
        /* the rules result stays */
      }
    })();
  };

  const api: AgentApi = {
    apiKey,
    setApiKey,
    episodes,
    apply,
    run,
    progress,
    error,
    clearError: () => setError(null),
    stop: () => abort.current?.abort(),
    askKey: () => setPending({ check: null, claimIds: [] }),
    auto,
    ensure,
    summary,
  };
  const keyDialog = pending ? (
    <KeyDialog
      count={pending.claimIds.length}
      onCancel={() => setPending(null)}
      onStart={(k) => {
        setApiKey(k);
        const p = pending;
        setPending(null);
        if (p.check && p.claimIds.length) void execute(p.check, p.claimIds, k);
      }}
    />
  ) : null;
  return { api, keyDialog };
}

function KeyDialog({ count, onCancel, onStart }: { count: number; onCancel: () => void; onStart: (k: string) => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState('');
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="agent-key-dialog"
      aria-labelledby="agentKeyTitle"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <div className="cell-dialog-head">
        <h2 id="agentKeyTitle">{t('Set up an API key', '设置 API 密钥')}</h2>
        <button onClick={onCancel}>{t('Cancel', '取消')}</button>
      </div>
      <p className="agent-key-lead">
        {count
          ? t('Re-checking uses your Anthropic API key.', '重新核验需要使用你的 Anthropic API 密钥。')
          : t('Asking questions uses your Anthropic API key.', '提问需要使用你的 Anthropic API 密钥。')}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim()) onStart(key.trim());
        }}
      >
        <label className="agent-key-field">
          <span>{t('Anthropic API key', 'Anthropic API 密钥')}</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="sk-ant-…"
            autoFocus
          />
        </label>
        <div className="agent-key-actions">
          <button className="primary" type="submit" disabled={!key.trim()}>
            {count ? t('Save and re-check', '保存并开始') : t('Save', '保存')}
          </button>
          <span className="agent-key-note">{t('Kept only on this page.', '只保存在当前页面。')}</span>
        </div>
      </form>
    </dialog>
  );
}

// Small local i18n helper so this file does not depend on views.tsx.
function useI18n() {
  const { lang } = useLang();
  return { lang, t: (en: string, zh: string) => (lang === 'zh' ? zh : en) };
}

export function agentErrorText(code: string, lang: 'en' | 'zh') {
  return claudeError(code, lang);
}
