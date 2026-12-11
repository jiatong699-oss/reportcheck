// Drives the agent over the numbers of one report. Numbers run side by side, except that a number waits for the
// earlier ones it can look at (same sentence or the one next to it), so every request is the same as when they run
// one after another. One number failing leaves the others alone. Plain module: site/scripts/fault-test.mjs.
import { errorCode } from './apierror.ts';
import { FATAL, TRANSIENT, type Reply, type Usage } from './attempt.ts';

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

export const WORKERS = 4;
/** Requests one report may use, retries included. */
export const REQUEST_LIMIT = 80;
/** Numbers in a row that fail for a passing reason before the rest is left for later. */
export const GIVE_UP = 3;

type ClaimLike = { claim_id: string; context: string; neighbor_sentence?: string; source?: string };
/** The same rule the agent uses for what it may look at (neighbours_for in tools/agent_v4.py). Numbers the rules
 *  skipped (source set by tools/agent_v6.py) neither look at others nor are looked at. */
const near = (a: ClaimLike, b: ClaimLike) =>
  !a.source && !b.source && (a.context === b.context || a.context === b.neighbor_sentence || b.context === a.neighbor_sentence);

/** For each queued number, the earlier queued numbers it has to wait for. */
export function waitsFor(claims: ClaimLike[], queue: string[]): Map<string, string[]> {
  const byId = new Map(claims.map((c) => [c.claim_id, c]));
  return new Map(queue.map((id, i) => [id, queue.slice(0, i).filter((other) => near(byId.get(other)!, byId.get(id)!))]));
}

type Next = { error?: string; ok?: any };
export type Engine = {
  labels: (id: string) => Promise<Record<string, string>>;
  next: (id: string, answers: unknown[], done: Record<string, unknown>) => Promise<Next>;
};

/** Answers by request body: an identical request is sent once, also when two numbers ask at the same time. */
export class Answers {
  private kept = new Map<string, Promise<Reply>>();
  private max = 500;
  async ask(body: string, send: () => Promise<Reply>): Promise<Reply & { fresh: boolean }> {
    const known = this.kept.get(body);
    if (known) {
      const reply = await known;
      if (!reply.error) return { ...reply, usage: undefined, fresh: false };
    }
    const sent = send();
    if (this.kept.size >= this.max) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(body, sent);
    const reply = await sent;
    if (reply.error) this.forget(body);
    return { ...reply, fresh: true };
  }
  forget(body: string) {
    this.kept.delete(body);
  }
}

export type Outcome = { value?: any; error?: string; steps: AgentStep[] };

/** Engine step, request, engine step … until the engine is done. A reply the engine cannot read is asked for once more. */
export async function converse(
  step: (answers: unknown[]) => Promise<Next>,
  send: (body: string) => Promise<Reply>,
  answers: Answers,
  onUsage: (u?: Usage) => void = () => {},
): Promise<Outcome> {
  const given: unknown[] = [];
  let steps: AgentStep[] = [];
  let last = '';
  let reasked = false;
  for (;;) {
    const r = await step(given);
    if (r.error) {
      if (r.error !== 'invalid_model_response_schema' || reasked || !given.length) return { error: r.error, steps };
      reasked = true;
      given.pop();
      answers.forget(last);
      continue;
    }
    if (r.ok.done) return { value: r.ok, steps: given.map((a, k) => ({ action: a, result: steps[k]?.result })) };
    steps = ((r.ok.history ?? []) as { call: unknown; result: unknown }[]).map((h) => ({ action: h.call, result: h.result }));
    last = r.ok.request;
    const reply = await answers.ask(last, () => send(last));
    onUsage(reply.usage);
    if (reply.error) return { error: reply.error, steps };
    given.push(reply.answer);
  }
}

export type Run = {
  episodes: Record<string, Episode>;
  failed: Record<string, string>;
  requests: number;
  cost: number;
  stopped: string | null;
};

export async function recheck(o: {
  claims: ClaimLike[];
  queue: string[];
  episodes?: Record<string, Episode>;
  engine: Engine;
  send: (body: string) => Promise<Reply & { tries?: number }>;
  costOf: (u?: Usage) => number;
  answers?: Answers;
  workers?: number;
  giveUp?: number;
  limit?: number;
  onProgress?: (active: string[], run: Run) => void;
}): Promise<Run> {
  const { claims, queue, engine, workers = WORKERS, giveUp = GIVE_UP, limit = REQUEST_LIMIT, answers = new Answers() } = o;
  const run: Run = { episodes: { ...o.episodes }, failed: {}, requests: 0, cost: 0, stopped: null };
  const waits = waitsFor(claims, queue);
  const left = new Set(queue);
  const active = new Set<string>();
  let inARow = 0;
  const report = () => o.onProgress?.([...active], run);

  const one = async (id: string) => {
    let calls = 0;
    let cost = 0;
    const send = async (body: string): Promise<Reply> => {
      if (run.stopped) return { error: run.stopped };
      if (run.requests >= limit) return { error: 'request_limit' };
      const reply = await o.send(body);
      run.requests += reply.tries ?? 1;
      calls++;
      return reply;
    };
    const labels = await engine.labels(id);
    const done = () => Object.fromEntries(Object.entries(run.episodes).flatMap(([k, e]) => (e.resolution ? [[k, e.resolution]] : [])));
    const out = await converse(
      (given) => engine.next(id, given, done()),
      send,
      answers,
      (u) => {
        cost += o.costOf(u);
        run.cost += o.costOf(u);
      },
    );
    if (out.value) {
      inARow = 0;
      const { outcome, resolution } = out.value;
      run.episodes[id] = { steps: out.steps, end: outcome.end, calls, cost, labels, ...(resolution ? { resolution } : {}) };
      return;
    }
    const code = errorCode(out.error!);
    run.failed[id] = out.error!;
    if (FATAL.has(code) || code === 'request_limit') run.stopped ??= out.error!;
    else if (TRANSIENT.has(code) && ++inARow >= giveUp) run.stopped ??= out.error!;
  };

  await new Promise<void>((finished) => {
    const fill = () => {
      if (run.stopped) for (const id of left) ((run.failed[id] = run.stopped), left.delete(id));
      for (const id of left) {
        if (active.size >= workers) break;
        if (waits.get(id)!.some((w) => left.has(w) || active.has(w))) continue;
        left.delete(id);
        active.add(id);
        void one(id)
          .catch((e) => void (run.failed[id] = (e as Error)?.message || 'engine_failed'))
          .then(() => {
            active.delete(id);
            report();
            fill();
          });
      }
      report();
      if (!left.size && !active.size) finished();
    };
    fill();
  });
  return run;
}
