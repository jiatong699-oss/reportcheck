// Main-thread client for the engine worker.
type Pending = { resolve: (v: any) => void; onProgress?: (stage: string, detail?: unknown) => void };

let worker: Worker | null = null;
let seq = 0;
/** Whether the engine has answered a step: after that, a worker that dies failed on a step, it did not fail to start. */
let started = false;
const pending = new Map<number, Pending>();

function get(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if (e.data.progress) p.onProgress?.(e.data.progress, e.data.detail);
      else {
        pending.delete(e.data.id);
        if (!['engine_failed', 'engine_integrity_failed'].includes(e.data.result?.error)) started = true;
        p.resolve(e.data.result);
      }
    };
    worker.onerror = (e) => {
      console.error('ReportCheck engine stopped', e.message);
      for (const [id, p] of pending) {
        p.resolve({ error: started ? 'engine_error' : 'engine_failed' });
        pending.delete(id);
      }
      worker = null;
    };
  }
  return worker;
}

export type EngineOp =
  | 'init'
  | 'draft'
  | 'prepare'
  | 'run'
  | 'matches'
  | 'agent_plan'
  | 'agent_next'
  | 'agent_finish'
  | 'agent_labels'
  | 'ask_next'
  | 'summary_next'
  | 'book_start'
  | 'book_next'
  | 'book_subtotals';

export function callEngine<T = any>(op: EngineOp, payload: Record<string, unknown> = {}, onProgress?: Pending['onProgress']): Promise<T> {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, { resolve, onProgress });
    get().postMessage({ id, op, ...payload });
  });
}

export function warmEngine() {
  void callEngine('init');
}
