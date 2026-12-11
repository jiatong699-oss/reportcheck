// Sending one request with a time limit and a few retries, and deciding which failures end the whole run. Plain
// module: site/scripts/fault-test.mjs runs it with injected faults and a virtual clock.
import { errorCode } from './apierror.ts';

export type Usage = { input_tokens: number; output_tokens: number };
export type Reply = { answer?: unknown; usage?: Usage; error?: string; /** Seconds the server asked to wait. */ wait?: number };

/** Nothing about the request is wrong; the same one may work in a moment. */
export const TRANSIENT = new Set(['network', 'timeout', 'overloaded', 'rate_limited', 'bad_response', 'invalid_json']);
/** Every later request would fail the same way: stop at once. */
export const FATAL = new Set([
  'invalid_key',
  'key_no_access',
  'region_blocked',
  'usage_limit',
  'no_credit',
  'relay_limit',
  'relay_unavailable',
  'engine_failed',
  'cancelled',
]);

/** Time limits by kind of request: one step for one number, or a whole report or workbook in one go. */
export const TIMEOUT = { step: 60_000, whole: 150_000 };
export const RETRIES = 2;
const DELAY = [2_000, 8_000];
const LONGEST_WAIT = 30_000;

export type Clock = { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
export const realClock: Clock = {
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const id = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => (clearTimeout(id), resolve()), { once: true });
    }),
};

/** One request: transient failures are retried after a growing pause. A request that timed out may have been
 *  charged, so it is retried only once. */
export async function attempt(
  send: (signal: AbortSignal) => Promise<Reply>,
  { timeout, retries = RETRIES, clock = realClock, signal }: { timeout: number; retries?: number; clock?: Clock; signal?: AbortSignal },
): Promise<Reply & { tries: number }> {
  let usage: Usage | undefined;
  let timeouts = 0;
  for (let n = 0; ; n++) {
    const limit = new AbortController();
    const stop = () => limit.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const over = new AbortController();
    const late = new Promise<Reply>((resolve) => {
      void clock.sleep(timeout, over.signal).then(() => over.signal.aborted || resolve({ error: 'timeout' }));
    });
    const reply = await Promise.race([send(limit.signal), late]);
    over.abort();
    if (reply.error === 'timeout') limit.abort();
    signal?.removeEventListener('abort', stop);
    if (reply.usage) {
      usage = {
        input_tokens: (usage?.input_tokens ?? 0) + reply.usage.input_tokens,
        output_tokens: (usage?.output_tokens ?? 0) + reply.usage.output_tokens,
      };
    }
    const code = signal?.aborted ? 'cancelled' : reply.error && errorCode(reply.error);
    if (code === 'timeout') timeouts++;
    if (!code || !TRANSIENT.has(code) || n >= retries || timeouts > 1)
      return { ...reply, ...(code === 'cancelled' ? { error: code } : {}), usage, tries: n + 1 };
    const asked = (reply.wait ?? 0) * 1000;
    if (asked > LONGEST_WAIT) return { ...reply, usage, tries: n + 1 };
    await clock.sleep(Math.max(asked, DELAY[Math.min(n, DELAY.length - 1)]), signal);
    if (signal?.aborted) return { error: 'cancelled', usage, tries: n + 1 };
  }
}
