// Browser-engine parity: runs every case through Pyodide + the web bridge and compares with native CPython byte-for-byte.
import { loadPyodide } from 'pyodide';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const native = JSON.parse(
  execFileSync('python3', ['-I', path.join(root, 'scripts', 'parity_native.py')], { env: process.env, maxBuffer: 64 << 20 }),
);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public', 'engine', 'manifest.json'), 'utf8'));
const py = await loadPyodide();
py.FS.mkdirTree('/rc/reportcheck');
for (const f of Object.keys(manifest.files)) py.FS.writeFile('/rc/' + f, fs.readFileSync(path.join(root, 'public', 'engine', f)));
py.runPython("import sys; sys.path.insert(0, '/rc')");
const rcweb = py.pyimport('rcweb');
let fail = 0;
for (const [name, c] of Object.entries(native)) {
  const out = rcweb.run(new Uint8Array(fs.readFileSync(c.csv)), new Uint8Array(fs.readFileSync(c.report)), JSON.stringify(c.contract));
  const sha = crypto.createHash('sha256').update(Buffer.from(out, 'utf8')).digest('hex');
  const ok = sha === c.sha256;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${sha.slice(0, 12)}`);
}
console.log(
  `${Object.keys(native).length - fail}/${Object.keys(native).length} identical (Pyodide ${manifest.pyodide}, ${py.runPython('import sys; sys.version.split()[0]')} vs native ${execFileSync('python3', ['-c', 'import sys;print(sys.version.split()[0])']).toString().trim()})`,
);
process.exit(fail ? 1 : 0);
