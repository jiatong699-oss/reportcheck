/// <reference lib="webworker" />
// Runs the unmodified ReportCheck Python library inside Pyodide, in a dedicated worker. No network beyond same-origin files;
// Agent requests are built here and sent by the page with the visitor's own key.
type Msg = {
  id: number;
  op:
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
  csv?: Uint8Array;
  report?: Uint8Array;
  contract?: string;
  result?: string;
  claim?: string;
  answers?: string;
  resolutions?: string;
  question?: string;
  done?: string;
  mapping?: string;
  others?: string;
  ids?: string;
  tables?: string;
  spans?: string;
};

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let ready: Promise<any> | null = null;

async function boot(post: (stage: string, detail?: unknown) => void) {
  const root = new URL('/', ctx.location.href).href;
  post('loading', 'runtime');
  const mod = await import(/* @vite-ignore */ root + 'pyodide/pyodide.mjs');
  const py = await mod.loadPyodide({ indexURL: root + 'pyodide/', fullStdLib: false, stdout: () => {}, stderr: () => {} });
  post('loading', 'engine');
  const manifest = await (await fetch(root + 'engine/manifest.json')).json();
  py.FS.mkdirTree('/rc/reportcheck');
  for (const path of Object.keys(manifest.files)) {
    const buf = new Uint8Array(await (await fetch(root + 'engine/' + path)).arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== manifest.files[path]) throw new Error('engine_integrity_failed');
    py.FS.writeFile('/rc/' + path, buf);
  }
  py.runPython("import sys; sys.path.insert(0, '/rc'); import rcweb");
  return py;
}

ctx.onmessage = async (e: MessageEvent<Msg>) => {
  const { id, op } = e.data;
  const post = (stage: string, detail?: unknown) => ctx.postMessage({ id, progress: stage, detail });
  try {
    ready ??= boot(post);
    const py = await ready;
    const rcweb = py.pyimport('rcweb');
    let out: string;
    if (op === 'init') out = rcweb.info();
    else if (op === 'draft') out = rcweb.draft_contract(e.data.csv);
    else if (op === 'prepare') out = rcweb.prepare(e.data.csv, e.data.report, e.data.contract);
    else if (op === 'run') out = rcweb.check_report(e.data.csv, e.data.report, e.data.contract);
    else if (op === 'agent_plan') out = rcweb.agent_plan(e.data.csv, e.data.report, e.data.contract, e.data.ids ?? 'null');
    else if (op === 'agent_next') out = rcweb.agent_next(e.data.claim, e.data.answers, e.data.done ?? '{}');
    else if (op === 'agent_finish') out = rcweb.agent_finish(e.data.resolutions);
    else if (op === 'agent_labels') out = rcweb.agent_labels(e.data.claim);
    else if (op === 'ask_next')
      out = rcweb.ask_next(
        e.data.csv,
        e.data.report,
        e.data.contract,
        e.data.result,
        e.data.claim,
        e.data.question,
        e.data.answers,
        e.data.others ?? '[]',
        e.data.tables ?? '[]',
      );
    else if (op === 'summary_next')
      out = rcweb.summary_next(e.data.report, e.data.result, e.data.ids, e.data.answers, e.data.tables ?? '[]');
    else if (op === 'book_start') out = rcweb.book_start(e.data.report);
    else if (op === 'book_next')
      out = rcweb.book_next(e.data.report, e.data.result, e.data.tables, e.data.ids, e.data.spans, e.data.answers);
    else if (op === 'book_subtotals') out = rcweb.book_subtotals(e.data.tables);
    else out = rcweb.value_matches(e.data.csv, e.data.contract, e.data.result);
    ctx.postMessage({ id, result: JSON.parse(out) });
  } catch (err) {
    ready = null;
    ctx.postMessage({
      id,
      result: { error: String((err as Error)?.message ?? err).includes('integrity') ? 'engine_integrity_failed' : 'engine_failed' },
    });
  }
};
