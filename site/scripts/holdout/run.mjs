// Holdout step 5 (docs/holdout.md): every workbook — the public ones (A), their injected copies (B) and the synthetic
// ones (C) — checked once by a real model the way a full review on the site checks it, ten numbers to a request, then
// scored against the gold labels. A and B check the numbers on the list the pick step fixed (picked.json); C, whose
// numbers all fit in BOOK_CAP, asks for the summary first as the page does.
// Refuses before any request unless the code is the frozen version, every number has a gold label, and the
// evaluation has not run before. Prints only the aggregate tables; the per-number results stay in <dir>/runs.
//   RC_SENDER='["python","sender.py"]' node --experimental-strip-types --no-warnings site/scripts/holdout/run.mjs --dir <dir> [--cap 5]
//   node ... run.mjs --rehearse   made-up workbooks and scripted replies in a temporary folder: no key, no cost
import { pathToFileURL } from 'node:url';
import { evaluate, senderReply } from './evaluate.mjs';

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
