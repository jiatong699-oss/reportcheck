// Agent inside the review flow: when a report opens, summarises it and picks its key numbers, then re-checks those
// numbers on its own and shows who mapped each one.
// The agent itself is tools/agent_v6.py running in the engine worker; this file only drives it.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Check, Result, Summary } from './types';
import { callEngine } from './engine/client';
import { callClaude, claudeError, costOf, relayAvailable } from './lib/claude';
import { FATAL, TIMEOUT } from './lib/attempt';
import { errorCode } from './lib/apierror';
import { crashes, markFailed, markStopped } from './lib/enginelog';
import { Answers, converse, recheck, type Episode } from './lib/recheck';
import { saveCheck } from './lib/store';
import { readableSpans } from './lib/noise';
import { ownStart, quietIds, related, reportTables } from './lib/owntables';
import { BOOK_BATCH, BOOK_CAP } from './lib/book';
import { withoutNoise } from './lib/xlsx';
import records from './sample-agent-records.json';
import { useLang } from './i18n';

/** Raise this when the workbook check gets better: a check saved by another version is done again as a whole on
 *  opening, mismatches and matches included, so a fix reaches results already in the browser without a new upload. */
const BOOK_VERSION = 11;

export type { Episode } from './lib/recheck';
/** A run in progress: the numbers it covers and the ones being worked on now. */
export type Progress = { checkId: string; queue: string[]; active: string[] };
type Overlay = { result?: Result; valueMatches?: Check['valueMatches']; episodes: Record<string, Episode> };

const enc = (s: string) => new TextEncoder().encode(s);
const RECORDS = records as unknown as Record<string, Record<string, Episode>>;

// Answers already received for an identical request body: the same masked context and tool results give the same
// question, so asking again would cost a call for the same answer (the evaluated runs cached them the same way).
const answers = new Answers();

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
  /** Numbers the last run could not finish, each with the reason. Kept for this page only, so a reload tries again. */
  failed: (check: Check) => Record<string, string>;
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
  const [failures, setFailures] = useState<Record<string, Record<string, string>>>({});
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
    const r = await callEngine('agent_plan', {
      csv: enc(check.csv),
      report: enc(check.report),
      contract: JSON.stringify(check.contract),
      ids: JSON.stringify(check.result.claims.map((c) => c.claim_id)),
    });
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
    setFailures((m) => ({ ...m, [check.id]: {} }));
    try {
      const claims = await plan(check);
      const queue = claimIds.filter((id) => claims.some((c) => c.claim_id === id && !c.blocked));
      const run = await recheck({
        claims: check.result.claims,
        queue,
        episodes: episodes(check),
        answers,
        costOf,
        engine: {
          labels: async (id) => (await callEngine('agent_labels', { claim: id })).ok ?? {},
          next: (id, given, done) => callEngine('agent_next', { claim: id, answers: JSON.stringify(given), done: JSON.stringify(done) }),
        },
        send: (body) => callClaude(body, key, TIMEOUT.step, ctl.signal),
        onProgress: (active) => setProgress({ checkId: check.id, queue, active }),
      });
      if (Object.keys(run.episodes).length) await finish(check, run.episodes);
      const open = Object.values(run.failed);
      setFailures((m) => ({ ...m, [check.id]: run.failed }));
      if (open.length) setError('some_failed\n' + (run.stopped ?? open[0]));
    } catch (e) {
      setError((e as Error).message);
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
      const noise = quietIds(check);
      // A number that needs outside data is never a key number of a report checked against itself.
      const outside = new Set(check.result.findings.filter((f) => f.reason_code === 'book_external').map((f) => f.claim_id));
      const ids = check.result.claims.map((c) => c.claim_id).filter((id) => !noise.has(id) && !outside.has(id));
      const out = await converse(
        (given) =>
          callEngine('summary_next', {
            report: enc(check.report),
            result: JSON.stringify(check.result),
            ids: JSON.stringify(ids),
            answers: JSON.stringify(given),
            tables: JSON.stringify((check.book ?? []).map((x) => ({ name: x.name, columns: x.headers }))),
          }),
        (body) => callClaude(body, key, TIMEOUT.whole),
        answers,
      );
      if (out.error) throw new Error(out.error);
      const s = out.value.summary as Summary;
      setSums((m) => ({ ...m, [check.id]: s }));
      if (check.kind === 'local') {
        const saved = { ...check, summary: s };
        await saveCheck(saved);
        onSaved(saved);
      } else keepSummary(check.id, s);
      return s;
    } catch (e) {
      setSums((m) => ({ ...m, [check.id]: 'failed' }));
      // Without its key numbers a workbook check has nothing else to show.
      if (check.book) setError((e as Error).message);
      return null;
    }
  };

  /** Every number of the summary sheets against every table of the workbook: the key numbers first, then the rest in
   *  the order of the report, up to BOOK_CAP, ten to a request. The result is saved after each request. A request
   *  that fails is tried once more; then the review goes on with the next ten. */
  const checkBook = async (check: Check, key: string, only?: string[]) => {
    // Waiting, or not reached last time because requests could not be sent.
    const open = new Set(
      check.result.findings.filter((f) => f.reason_code === 'book_pending' || f.reason_code === 'book_quota').map((f) => f.claim_id),
    );
    // Dates, codes and the like are not checked; nor, in a report checked against itself, the numbers of its tables,
    // nor those the program already said compare with last year: they take none of the BOOK_CAP places.
    const noise = quietIds(check);
    for (const f of check.result.findings) if (f.reason_code === 'book_external' && f.book?.missing === 'compared_with_last_year') noise.add(f.claim_id);
    const keyIds = (check.summary?.key ?? []).map((k) => k.id);
    let order = [...new Set([...keyIds, ...check.result.claims.filter((c) => !c.parse_reason).map((c) => c.claim_id)])].filter((id) => !noise.has(id));
    // A report checked against itself: numbers with another number in their paragraph first, so the places go to
    // numbers the report can settle.
    if (check.own) order = related(check.report, check.result.claims, order, noise);
    const chosen = order.slice(0, BOOK_CAP);
    const ids = (only ?? chosen).filter((id) => open.has(id));
    if (!ids.length || busy.current) return;
    busy.current = true;
    setError(null);
    const ctl = new AbortController();
    abort.current = ctl;
    // Dates, codes and list numbers stay readable for the model; a stated rate or a note is hidden like any figure.
    const spans = readableSpans(check.report);
    let current: Check = { ...check, bookIds: [...new Set([...chosen, ...(only ?? [])])] };
    let failed: string | null = null;
    try {
      for (let at = 0; at < ids.length; at += BOOK_BATCH) {
        const batch = ids.slice(at, at + BOOK_BATCH);
        setProgress({ checkId: check.id, queue: ids.slice(at), active: batch });
        const step = () =>
          converse(
            (given) =>
              callEngine('book_next', {
                report: enc(current.report),
                result: JSON.stringify(current.result),
                tables: JSON.stringify(current.book),
                ids: JSON.stringify(batch),
                spans,
                answers: JSON.stringify(given),
              }),
            (body) => callClaude(body, key, TIMEOUT.whole, ctl.signal),
            answers,
          );
        let out = await step();
        if (out.error && !FATAL.has(errorCode(out.error))) out = await step();
        if (out.error && FATAL.has(errorCode(out.error))) {
          // Requests cannot be sent (the free allowance, the key's account): the numbers left say so.
          const code = errorCode(out.error);
          if (['relay_limit', 'usage_limit', 'no_credit'].includes(code)) {
            current = { ...current, result: markStopped(current.result, ids.slice(at), code) };
            await saveCheck(current);
            onSaved(current);
          }
          throw new Error(out.error);
        }
        if (out.error) {
          // The engine failing on these numbers would fail again: they get no verdict, with the reason. A failed
          // request to the model leaves them waiting, and the next visit tries them again.
          if (errorCode(out.error) === 'engine_error') current = { ...current, result: markFailed(current.result, batch) };
          else {
            // Said on each number, with the reason, and tried again the next time the page opens.
            failed ??= out.error;
            current = { ...current, result: markStopped(current.result, batch, errorCode(out.error)) };
          }
        } else {
          current = { ...current, result: out.value.result as Result };
          const lost = crashes(current.result.findings.filter((f) => batch.includes(f.claim_id)));
          if (lost.length) console.error('ReportCheck: numbers the program failed on', lost);
        }
        if (at + BOOK_BATCH >= ids.length) current = { ...current, bookVersion: BOOK_VERSION };
        await saveCheck(current);
        onSaved(current);
      }
      if (failed) setError('some_failed\n' + failed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
      abort.current = null;
      busy.current = false;
    }
  };

  /** A saved workbook check made new for this version: numbers in its text and tables read again without the noise
   *  of binary arithmetic, every number back to not yet checked, and the tables' total rows checked again. The summary
   *  is kept when the text did not change. */
  const renewed = async (check: Check): Promise<Check> => {
    const clean = withoutNoise;
    const report = clean(check.report);
    const book = (check.book ?? []).map((t) => ({
      ...t,
      rows: t.rows.map((r) => r.map(clean)),
      ...(t.totals ? { totals: t.totals.map((x) => ({ ...x, cells: x.cells.map(clean) })) } : {}),
    }));
    const started = (await callEngine('book_start', { report: enc(report) })) as Result & { error?: string };
    if (started.error) return check;
    // A report checked against itself is set up again the same way it was made: its tables, its own numbers, and its
    // numbers compared with last year marked.
    const own = check.own ? reportTables(report) : null;
    const begun = own ? ownStart(report, started, own.spans) : null;
    const result = begun ? begun.result : started;
    if (own && begun) book.splice(0, book.length, ...own.tables, begun.table);
    const sub = await callEngine('book_subtotals', { tables: JSON.stringify(own ? own.tables : book) });
    const fresh: Check = {
      ...check,
      report,
      book,
      result,
      ...(own ? { own: { spans: own.spans } } : {}),
      subtotals: sub.ok ?? check.subtotals,
      summary: report === check.report ? check.summary : undefined,
      bookVersion: undefined,
      bookIds: undefined,
    };
    await saveCheck(fresh);
    onSaved(fresh);
    return fresh;
  };

  /** Numbers of a workbook check done again, from a fresh reading: when an answer found the tables disagree with them. */
  const recheckBook = async (check: Check, ids: string[]) => {
    if (!apiKey.trim() && !(await relayAvailable())) return;
    const again = new Set(ids);
    const findings = check.result.findings.map((f) =>
      again.has(f.claim_id)
        ? { ...f, verdict: 'unresolved' as const, reason_code: 'book_pending', steps: [], warnings: [], book: undefined, expected: undefined }
        : f,
    );
    await checkBook({ ...check, result: { ...check.result, findings } }, apiKey.trim(), ids);
  };

  const run = (check: Check, claimIds: string[]) => {
    if (progress) return;
    if (check.book) {
      void recheckBook(check, claimIds);
      return;
    }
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
      // A workbook check saved by another version is done again as a whole.
      if (check.book && check.bookVersion !== undefined && check.bookVersion !== BOOK_VERSION) check = await renewed(check);
      // Summary first: it says which numbers matter, and only those are re-checked.
      const known = summary(check);
      const sum = known === null || known === 'failed' ? await summarize(check, apiKey.trim()) : known;
      const withSummary = sum && sum !== 'running' ? { ...check, summary: sum } : check;
      if (check.book) {
        await checkBook(withSummary, apiKey.trim());
        return;
      }
      const keyIds = withSummary.summary ? new Set(withSummary.summary.key.map((k) => k.id)) : null;
      const done = episodes(withSummary);
      // Shown while the engine is still loading.
      if (keyIds) setProgress({ checkId: check.id, queue: [...keyIds].filter((id) => !done[id]), active: [] });
      const claims = await plan(withSummary).catch(() => []);
      const noise = quietIds(check);
      const ids = claims
        .filter((c) => !c.blocked && !done[c.claim_id] && !noise.has(c.claim_id) && (!keyIds || keyIds.has(c.claim_id)))
        .map((c) => c.claim_id);
      if (ids.length) await execute(withSummary, ids, apiKey.trim());
      else setProgress(null);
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
    failed: (check) => failures[check.id] ?? {},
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
