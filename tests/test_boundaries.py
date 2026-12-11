import copy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from reportcheck.common import CheckError, canonical
from reportcheck.engine import check, verify
from reportcheck.review import approximate_groups
from reportcheck.sanitizer import sanitize
from reportcheck.live import refresh
from reportcheck.writer import generate
from reportcheck.gateway import validate_provider
from test_engine import fixture


class Boundaries(unittest.TestCase):
    def test_four_digit_count_is_not_silently_year(self):
        d, c = fixture('region,quarter,revenue\nNorth,Q1,2000\nNorth,Q2,3000\n')
        r = check(d, 'North revenue in Q1 was 2000.', c)
        self.assertEqual(len(r['claims']), 1)
        self.assertEqual(r['findings'][0]['verdict'], 'match')

    def test_unknown_scale_and_unicode_numeric_syntax(self):
        d, c = fixture()
        for phrase in ['1m', '1.2b', '1e3k', '1.2 million million', '1/2']:
            r = check(d, f'North revenue in Q2 was {phrase}.', c)
            self.assertFalse(any(f['verdict'] == 'match' for f in r['findings']))

    def test_model_may_not_resolve_rate_convention(self):
        d, c = fixture('region,quarter,revenue\nNorth,Q1,60\nNorth,Q2,70\n', True)
        r = check(d, 'North revenue grew 10% from Q1 to Q2.', c)
        f = r['findings'][0]
        res = {**f['resolution'], 'source': 'model'}
        f = verify(r['claims'][0], res, d, c)
        self.assertEqual(f['reason_code'], 'pp_or_relative_ambiguous')

    def test_group_preview_q_is_per_claim(self):
        d, c = fixture('region,quarter,revenue\nNorth,Q1,1040\nNorth,Q2,41000\n')
        r = check(d, 'North revenue in Q1 was about 1,000.\nNorth revenue in Q2 was about 40,000.', c)
        groups = approximate_groups(r, c)
        self.assertEqual(len(groups), 1)
        self.assertEqual([x['quantum'] for x in groups[0]['claims']], ['1000', '10000'])
        self.assertNotIn('approx_quantum', c['columns'][-1])

    def test_magnitude_is_masked_as_whole_phrase(self):
        d, c = fixture()
        r = check(d, 'North revenue in Q2 was 1.2 million.', c)
        payload, _ = sanitize(r['claims'][0], d, c, 'standard')
        self.assertNotIn('million', payload['sentence'])
        self.assertNotIn('1.2', payload['sentence'])

    def test_public_live_is_fail_closed_before_network(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'manifest.json'
            path.write_bytes(canonical({'execution_enabled': False, 'namespace': 'public'}))
            with patch('urllib.request.OpenerDirector.open', side_effect=AssertionError('paid_request')):
                with self.assertRaises(CheckError):
                    refresh(path, Path(tmp) / 'run', 'standard')
                with self.assertRaises(CheckError):
                    generate(path, Path(tmp) / 'writer')
            self.assertFalse((Path(tmp) / 'run').exists())
            self.assertFalse((Path(tmp) / 'writer').exists())

    def test_provider_soft_alert_is_rejected(self):
        base = {
            'provider': 'openai',
            'model': 'example',
            'endpoint': 'https://api.openai.com/v1/chat/completions',
            'status': 'approved_public_only',
            'api_key_env': 'OPENAI_API_KEY',
            'reviewed_at': '2026-10-24',
            'terms_url': 'https://example.invalid/terms',
            'retention': 'declared',
            'training': 'declared',
            'reasoning_cost_bounded': True,
            'input_per_million_usd': '1',
            'output_per_million_usd': '5',
            'second_control': {
                'kind': 'soft_alert',
                'verified_at': '2026-10-24',
                'evidence': 'reviewed',
                'automatic_topup': False,
                'limit_usd': '10',
            },
        }
        with self.assertRaisesRegex(CheckError, 'provider_hard_control_missing'):
            validate_provider(base)
        base['second_control']['kind'] = 'finite_balance'
        self.assertEqual(validate_provider(base), base)

    def test_explicit_units_and_diagnostic_hints(self):
        d, c = fixture()
        r = check(d, 'North revenue in Q2 was EUR 120.', c)
        self.assertEqual(r['findings'][0]['reason_code'], 'unit_incompatible')
        r = check(d, 'North revenue in Q2 was 110.', c)
        self.assertEqual(r['findings'][0]['verdict'], 'mismatch')
        self.assertTrue(any(h['kind'] == 'other_entity' for h in r['findings'][0]['attribution']))
