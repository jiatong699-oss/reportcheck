"""Builds the bundled examples with the native ReportCheck library (CPython)."""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(os.environ.get('REPORTCHECK_SRC', ROOT.parent))
sys.path.insert(0, str(SRC))
from reportcheck import __version__  # noqa: E402
from reportcheck.common import canonical  # noqa: E402
from reportcheck.parser import dataset, report  # noqa: E402
from reportcheck.contracts import draft, confirm  # noqa: E402
from reportcheck.engine import check  # noqa: E402

sys.path.insert(0, str(ROOT / 'engine-py'))
from reportcheck.provenance import value_matches_for  # noqa: E402


def build(folder):
    meta = json.loads((folder / 'meta.json').read_text('utf-8'))
    csv_bytes = (folder / 'data.csv').read_bytes()
    report_bytes = (folder / 'report.md').read_bytes()
    data = dataset(csv_bytes)
    text = report(report_bytes)
    contract = draft(data)
    for col in contract['columns']:
        col.update(meta['columns'].get(col['name'], {}))
        if col['role'] == 'metric':
            for k, v in dict(
                value_basis='stored_value',
                rounding_convention='midpoint_compatible',
                approx_trailing_zero_policy='unresolved',
                rate_change_interpretation='require_confirmation',
                missing_values=[''],
            ).items():
                col.setdefault(k, v)
    contract = confirm(contract, data)
    result = check(data, text, contract)
    return {
        **meta,
        'csv': csv_bytes.decode('utf-8'),
        'report': text,
        'contract': contract,
        'result': result,
        'valueMatches': value_matches_for(data, contract, result),
    }


samples = sorted((build(p) for p in (ROOT / 'samples-src').iterdir() if (p / 'meta.json').exists()), key=lambda s: s['order'])
out = {'engine_version': __version__, 'samples': samples}
(ROOT / 'src' / 'samples' / 'samples.json').write_bytes(canonical(out))
for s in samples:
    print(s['id'], s['result']['summary'])
