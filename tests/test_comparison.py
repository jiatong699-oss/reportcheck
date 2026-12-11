import json
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from reportcheck.comparison import run, baseline_result, prepare
from reportcheck.sanitizer import sanitize, restore
from reportcheck.common import CheckError, canonical
from test_engine import fixture

ROOT = Path(__file__).resolve().parents[1]


class ComparisonTests(unittest.TestCase):
    def test_offline_has_no_fabricated_model_scores(self):
        with TemporaryDirectory() as tmp, patch('urllib.request.OpenerDirector.open', side_effect=AssertionError('network')):
            run(ROOT / 'bench/mvp/manifest.json', Path(tmp) / 'result', split='test', models=False)
            result = json.loads((Path(tmp) / 'result/comparison.json').read_text())
            self.assertEqual(result['items'], 20)
            self.assertFalse(result['human_gold_complete'])
            self.assertEqual(result['rows'][0]['metrics']['recall']['denominator'], 8)
            for row in result['rows'][1:]:
                self.assertEqual(row['status'], 'not_run')
                self.assertIsNone(row['metrics'])
                self.assertIsNone(row['known_attributed_cost_usd'])

    def test_live_requires_separate_full_data_approval(self):
        with TemporaryDirectory() as tmp, patch('urllib.request.OpenerDirector.open', side_effect=AssertionError('network')):
            with self.assertRaisesRegex(CheckError, 'public_comparison_material_not_approved'):
                run(ROOT / 'bench/mvp/manifest.json', Path(tmp) / 'out', live=True)
            self.assertFalse((Path(tmp) / 'out').exists())

    def test_baseline_verdict_is_not_corrected_by_our_calculator(self):
        d, c = fixture()
        res = {
            'operation': 'value',
            'metric': 'col:revenue',
            'filters': [{'column': 'col:region', 'equals': 'val:North'}, {'column': 'col:quarter', 'equals': 'val:Q2'}],
        }
        self.assertEqual(baseline_result({'verdict': 'mismatch', 'resolution': res}, d, c)['verdict'], 'mismatch')
        for response in [
            [],
            {'verdict': [], 'resolution': res},
            {'verdict': 'match', 'resolution': {**res, 'metric': []}},
            {'verdict': 'match', 'resolution': {**res, 'filters': [{'column': [], 'equals': 'val:North'}]}},
            {'verdict': 'unresolved', 'resolution': res},
        ]:
            with self.subTest(response=response), self.assertRaises(CheckError):
                baseline_result(response, d, c)

    def test_resolver_invalid_json_shapes_fail_closed(self):
        _, _, _, planned = prepare(ROOT / 'bench/mvp/manifest.json')
        _, _, data, contract, claim, _ = planned[6]
        _, book = sanitize(claim, data, contract, 'standard')
        for response in [
            [],
            {'operation': []},
            {'operation': 'value', 'metric': [], 'filters': []},
            {'operation': 'value', 'metric': 'M_C', 'filters': [{}]},
        ]:
            with self.subTest(response=response), self.assertRaises(CheckError):
                restore(response, book)

    def test_three_arms_use_offline_fake_cache_without_quality_claims(self):
        with TemporaryDirectory() as tmp, patch('urllib.request.OpenerDirector.open', side_effect=AssertionError('network')):
            run(ROOT / 'bench/mvp/manifest.json', Path(tmp) / 'result', split='test')
            result = json.loads((Path(tmp) / 'result/comparison.json').read_text())
            self.assertEqual([len(row['predictions']) for row in result['rows']], [20, 20, 20])
            self.assertEqual(result['rows'][2]['cache_hits'], 20)
            for row in result['rows'][1:]:
                self.assertEqual(row['status'], 'fake_replay_not_quality_evidence')
                self.assertIsNone(row['metrics'])
                self.assertEqual(row['new_request_attempts'], 0)
                self.assertEqual(row['model_id'], 'authored-fixture-v1')
                self.assertTrue(row['response_dates'])
