// Copies the self-hosted Pyodide runtime and the unmodified ReportCheck Python sources into public/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.env.REPORTCHECK_SRC || path.resolve(root, '..');
const modules = [
  '__init__',
  'common',
  'parser',
  'contracts',
  'engine',
  'extractor',
  'extractor_zh',
  'provenance',
  'numeric',
  'resolver',
  // The agent and the modules it imports.
  'sanitizer',
  'protocol',
  'model_adapter',
  'structured_output',
];
const pyodideFiles = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];

if (!fs.existsSync(path.join(src, 'reportcheck', 'engine.py'))) {
  console.error(`ReportCheck sources not found under ${src}. Set REPORTCHECK_SRC.`);
  process.exit(1);
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const pyDir = path.join(root, 'public', 'pyodide');
const engDir = path.join(root, 'public', 'engine');
fs.rmSync(pyDir, { recursive: true, force: true });
fs.rmSync(engDir, { recursive: true, force: true });
fs.mkdirSync(pyDir, { recursive: true });
fs.mkdirSync(path.join(engDir, 'reportcheck'), { recursive: true });
for (const f of pyodideFiles) fs.copyFileSync(path.join(root, 'node_modules', 'pyodide', f), path.join(pyDir, f));
const files = {};
for (const m of modules) {
  const b = fs.readFileSync(path.join(src, 'reportcheck', `${m}.py`));
  fs.writeFileSync(path.join(engDir, 'reportcheck', `${m}.py`), b);
  files[`reportcheck/${m}.py`] = sha(b);
}
for (const [from, name] of [
  [path.join(root, 'engine-py', 'rcweb.py'), 'rcweb.py'],
  [path.join(root, 'engine-py', 'rcqa.py'), 'rcqa.py'],
  [path.join(root, 'engine-py', 'rcsum.py'), 'rcsum.py'],
  [path.join(root, 'engine-py', 'rcbook.py'), 'rcbook.py'],
  [path.join(src, 'tools', 'agent_mapping.py'), 'agent_mapping.py'],
  [path.join(src, 'tools', 'agent_v4.py'), 'agent_v4.py'],
  [path.join(src, 'tools', 'agent_v5.py'), 'agent_v5.py'],
  [path.join(src, 'tools', 'agent_v6.py'), 'agent_v6.py'],
  [path.join(src, 'tools', 'agent_ops.py'), 'agent_ops.py'],
  [path.join(src, 'tools', 'agent_report.py'), 'agent_report.py'],
]) {
  const b = fs.readFileSync(from);
  fs.writeFileSync(path.join(engDir, name), b);
  files[name] = sha(b);
}
const pyodideVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'pyodide', 'package.json'), 'utf8')).version;
fs.writeFileSync(path.join(engDir, 'manifest.json'), JSON.stringify({ pyodide: pyodideVersion, files }, null, 2) + '\n');
console.log(`engine: ${Object.keys(files).length} python files, pyodide ${pyodideVersion}`);

// pdf.js character maps: PDFs with Chinese, Japanese or Korean fonts need them to turn glyphs into text.
const cmapDir = path.join(root, 'public', 'pdfjs', 'cmaps');
fs.rmSync(path.join(root, 'public', 'pdfjs'), { recursive: true, force: true });
fs.cpSync(path.join(root, 'node_modules', 'pdfjs-dist', 'cmaps'), cmapDir, { recursive: true });
console.log(`pdf.js cmaps: ${fs.readdirSync(cmapDir).length} files`);
