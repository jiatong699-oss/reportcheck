// Holdout step 4 (docs/holdout.md): every workbook — the public ones (A), their injected copies (B) and the synthetic
// ones (C) — checked once by a real model the way a full review on the site checks it: the summary first, its key
// numbers, then the rest in report order up to BOOK_CAP, ten to a request; then scored against the gold labels.
// Refuses before any request unless the code is the frozen version, every number has a gold label, and the
// evaluation has not run before. Prints only the aggregate tables; the per-number results stay in <dir>/runs.
//   RC_SENDER='["python","sender.py"]' node --experimental-strip-types --no-warnings site/scripts/holdout/run.mjs --dir <dir> [--cap 5]
//   node ... run.mjs --rehearse   made-up workbooks and scripted replies in a temporary folder: no key, no cost
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { evaluate } from './evaluate.mjs';

/** Replies from a sender process (one JSON line per request in and out), as the other paid scripts use. */
function senderReply(command) {
  const [cmd, ...args] = JSON.parse(command);
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let seq = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const r = JSON.parse(line);
    waiting.get(r.id)?.(r);
    waiting.delete(r.id);
  });
  const reply = (body) =>
    new Promise((ok) => {
      const id = ++seq;
      waiting.set(id, ok);
      child.stdin.write(JSON.stringify({ id, body }) + '\n');
    });
  return { reply, close: () => child.stdin.end() };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  if (process.argv.includes('--rehearse')) {
    const { rehearse } = await import('./rehearse.mjs');
    const ok = await rehearse();
    console.log(ok ? 'HOLDOUT_OK' : 'HOLDOUT_FAIL');
    process.exit(ok ? 0 : 1);
  }
  let close = () => {};
  try {
    if (!arg('--dir') || !process.env.RC_SENDER) throw new Error('用法：RC_SENDER=<发送程序> run.mjs --dir <数据目录> [--cap 5]');
    const sender = senderReply(process.env.RC_SENDER);
    close = sender.close;
    const out = await evaluate(arg('--dir'), sender.reply, { cap: Number(arg('--cap') ?? 5) });
    close();
    console.log(out.ok ? 'HOLDOUT_OK' : 'HOLDOUT_FAIL');
    process.exit(out.ok ? 0 : 1);
  } catch (e) {
    close();
    console.log(e.stack ?? e.message);
    console.log('HOLDOUT_FAIL');
    process.exit(1);
  }
}
