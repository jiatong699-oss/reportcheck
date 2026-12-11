import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError
from reportcheck.parser import dataset
from reportcheck.sanitizer import sanitize

ROOT = Path(__file__).resolve().parents[1]


class CandidateFailureTests(TestCase):
    def test_public_bls_periods_reject_before_any_resolver_call(self):
        data = dataset((ROOT / 'bench/natural/bls-labor.csv').read_bytes())
        contract = json.loads((ROOT / 'bench/natural/bls-labor.contract.json').read_text())
        time = next(c for c in contract['columns'] if c['role'] == 'time')
        self.assertEqual(len({r['values'][time['name']] for r in data['rows']}), 24)
        with self.assertRaisesRegex(CheckError, 'candidate_limit_requires_clarification'):
            sanitize({'context': 'Neutral structural probe.', 'neighbor_sentence': ''}, data, contract, 'standard')

    def test_single_claim_preflight_failure_keeps_all_targets_and_direct_arm(self):
        from reportcheck.comparison import run

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch('reportcheck.comparison.sanitize', side_effect=CheckError('candidate_limit_requires_clarification')):
                run(ROOT / 'bench/mvp/manifest.json', root / 'out', cache_dir=root / 'empty-cache')
            result = json.loads((root / 'out/comparison.json').read_text())
            records = json.loads((root / 'out/responses.json').read_text())
            self.assertEqual(result['items'], 50)
            self.assertEqual(result['rows'][1]['preflight_failures'], 17)
            self.assertEqual(len(result['rows'][1]['predictions']), 50)
            self.assertEqual(sum(r['method'] == 'direct_model' for r in records), 50)
            self.assertTrue(all(r['new_request_attempts'] == 0 for r in records))

    def test_full_report_preflight_failure_keeps_claim_ids_and_denominators(self):
        from reportcheck.report_eval import run

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch('reportcheck.model_resolver.sanitize', side_effect=CheckError('candidate_limit_requires_clarification')):
                run(ROOT / 'bench/mvp-reports/manifest.json', root / 'out', models=True, cache_dir=root / 'empty-cache')
            result = json.loads((root / 'out/report-evaluation.json').read_text())
            records = json.loads((root / 'out/responses.json').read_text())
            self.assertEqual(result['gold_targets'], 50)
            self.assertEqual(result['rules_model']['preflight_failures'], 17)
            self.assertEqual(result['rules_model']['diagnostics']['extraction_recall']['denominator'], 50)
            self.assertEqual(sum(r['method'] == 'direct_model' for r in records), 10)
            blocked = [r for r in records if r.get('failure_stage') == 'before_transport']
            self.assertTrue(all(r.get('claim_id') and r['new_request_attempts'] == 0 for r in blocked))
