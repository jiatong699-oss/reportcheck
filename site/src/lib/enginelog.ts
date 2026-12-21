// What the page logs when the engine fails on a step: the type of the Python error and the places in the code it went
// through (file, line, function), never the error's own message, which may quote a cell or a figure. Plain module:
// site/scripts/regression-test.mjs imports it directly.

/** The last places a Python traceback names, as "rcbook.py:712 by_row", oldest first. */
export function tracebackPlaces(traceback: string, keep = 4): string[] {
  return [...traceback.matchAll(/File "([^"]+)", line (\d+), in ([^\n]+)/g)]
    .map((m) => `${m[1].split('/').pop()}:${m[2]} ${m[3].trim()}`)
    .slice(-keep);
}

type Crash = { type: string; at: string[] };
type FindingLike = { claim_id: string; verdict: string; reason_code: string; book?: unknown };
type CrashLike = { claim_id: string; reason_code?: string | null; book?: { crash?: Crash } };

/** The numbers of a workbook check the program failed on, in the shape the console gets: no figures, no labels. */
export function crashes(findings: CrashLike[]): { id: string; type: string; at: string[] }[] {
  return findings.flatMap((f) => (f.reason_code === 'book_crashed' && f.book?.crash ? [{ id: f.claim_id, ...f.book.crash }] : []));
}

/** Numbers a workbook check did not reach because requests could not be sent (the free daily allowance was used up,
 *  or the key's account): no verdict, with the reason, and tried again on the next visit. */
export function markStopped<R extends { findings: FindingLike[] }>(result: R, ids: string[], code: string): R {
  const stopped = new Set(ids);
  return {
    ...result,
    findings: result.findings.map((f) =>
      stopped.has(f.claim_id) && f.reason_code === 'book_pending'
        ? { ...f, verdict: 'unresolved', reason_code: 'book_quota', steps: [], warnings: [], book: { stopped: code } }
        : f,
    ),
  };
}

/** A request of a workbook check the engine failed on twice: its numbers still waiting get no verdict, with the reason,
 *  so the review goes on and they are not tried again on every visit. "Check again" on a number tries it again. */
export function markFailed<R extends { findings: FindingLike[] }>(result: R, ids: string[]): R {
  const failed = new Set(ids);
  const crash: Crash = { type: 'engine_error', at: [] };
  return {
    ...result,
    findings: result.findings.map((f) =>
      failed.has(f.claim_id) && f.reason_code === 'book_pending'
        ? { ...f, verdict: 'unresolved', reason_code: 'book_crashed', steps: [], warnings: [], book: { crash } }
        : f,
    ),
  };
}
