"""Native (CPython) side of the browser-parity test: prints {case: sha256(canonical result)} as JSON."""

import hashlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(os.environ.get('REPORTCHECK_SRC', ROOT.parent))
sys.path.insert(0, str(SRC))
from reportcheck.common import canonical  # noqa: E402
from reportcheck.parser import dataset, report  # noqa: E402
from reportcheck.engine import check  # noqa: E402


def cases():
    out = []
    reports = SRC / 'bench' / 'mvp-reports'
    if reports.exists():
        for md in sorted(reports.glob('*-[0-9].md')):
            name = md.stem.rsplit('-', 1)[0]
            out.append(
                (f'bench/{md.stem}', reports / f'{name}.csv', md, json.loads((reports / f'{name}.contract.json').read_text('utf-8')))
            )
    for ex in ('sales', 'semantic'):
        d = SRC / 'examples' / ex
        if d.exists():
            out.append((f'examples/{ex}', d / 'data.csv', d / 'report.md', json.loads((d / 'contract.json').read_text('utf-8'))))
    samples = json.loads((ROOT / 'src' / 'samples' / 'samples.json').read_text('utf-8'))['samples']
    for s in samples:
        out.append(
            (f"sample/{s['id']}", ROOT / 'samples-src' / s['id'] / 'data.csv', ROOT / 'samples-src' / s['id'] / 'report.md', s['contract'])
        )
    realworld = SRC / 'bench' / 'realworld'
    if realworld.exists():
        from reportcheck.realworld import read_case

        manifest = json.loads((realworld / 'manifest.json').read_text('utf-8'))
        for entry in manifest['cases']:
            _, _, contract = read_case(realworld, entry['id'])
            folder = realworld / entry['id']
            out.append((f"realworld/{entry['id']}", folder / 'data.csv', folder / 'report.md', contract))
    return out


result = {}
for name, csv_path, md_path, contract in cases():
    data = dataset(csv_path.read_bytes())
    text = report(md_path.read_bytes())
    blob = canonical(check(data, text, contract))
    result[name] = {'csv': str(csv_path), 'report': str(md_path), 'contract': contract, 'sha256': hashlib.sha256(blob).hexdigest()}
print(json.dumps(result))
