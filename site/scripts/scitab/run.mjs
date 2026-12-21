// SciTab evaluation (docs/scitab.md), step 2: the 200 test items checked once, the way the site checks a report
// against one table, and scored. Refuses before any request unless the code is the frozen version and the evaluation
// has not run before. Prints only the aggregate tables; the per-item results stay in <dir>/runs.
//   RC_SENDER='["python","sender.py"]' node --experimental-strip-types --no-warnings --import ./site/scripts/scitab/register.mjs \
//     site/scripts/scitab/run.mjs --dir <dir> [--cap 15]
//   node ... run.mjs --rehearse   made-up items and scripted replies in a temporary folder: no key, no cost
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
    console.log(ok ? 'SCITAB_OK' : 'SCITAB_FAIL');
    process.exit(ok ? 0 : 1);
  }
  let close = () => {};
  try {
    if (!arg('--dir') || !process.env.RC_SENDER) throw new Error('用法：RC_SENDER=<发送程序> run.mjs --dir <数据目录> [--cap 15]');
    const sender = senderReply(process.env.RC_SENDER);
    close = sender.close;
    const out = await evaluate(arg('--dir'), sender.reply, { cap: Number(arg('--cap') ?? 15) });
    close();
    console.log(out.ok ? 'SCITAB_OK' : 'SCITAB_FAIL');
    process.exit(out.ok ? 0 : 1);
  } catch (e) {
    close();
    console.log(e.stack ?? e.message);
    console.log('SCITAB_FAIL');
    process.exit(1);
  }
}
