import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from reportcheck.contracts import draft, confirm
from reportcheck.engine import check
from reportcheck.parser import dataset
from reportcheck.sanitizer import sanitize, restore
from reportcheck.common import CheckError, canonical
from test_engine import fixture


class MVPProfile(unittest.TestCase):
    def setup_profile(self, raw=None):
        data, contract = fixture(raw)
        contract['profile'] = 'mvp-v0.1'
        contract['columns'][-1]['approx_trailing_zero_policy'] = 'last_digit'
        return data, contract

    def test_scale_alias_is_explicit_and_applied_once(self):
        data = dataset(b'region,quarter,rate\nNorth,Q1,60%\nNorth,Q2,70%\n')
        contract = draft(data, 'mvp-v0.1')
        column = contract['columns'][-1]
        self.assertIn('scale', column)
        column.update(scale='0.01', unit='ratio', semantic_type='rate')
        confirmed = confirm(contract, data)
        self.assertNotIn('scale', confirmed['columns'][-1])
        self.assertEqual(confirmed['columns'][-1]['input_scale'], '0.01')
        self.assertEqual(check(data, 'North rate in Q2 was 70%.', confirmed)['findings'][0]['verdict'], 'match')
        column['input_scale'] = '1'
        with self.assertRaisesRegex(CheckError, 'conflicting_scale_fields'):
            confirm(contract, data)

    def test_mvp_approximate_tolerance_and_legacy_isolation(self):
        d, c = self.setup_profile('region,quarter,revenue\nNorth,Q1,1001\nNorth,Q2,1040\n')
        for phrase in ['about', 'around', 'roughly', 'approximately']:
            self.assertEqual(check(d, f'North revenue in Q1 was {phrase} 1,000.', c)['findings'][0]['verdict'], 'match')
        self.assertEqual(check(d, 'North revenue in Q2 was about 1,000.', c)['findings'][0]['verdict'], 'mismatch')
        c['columns'][-1]['approx_trailing_zero_policy'] = 'unresolved'
        c.pop('profile')
        self.assertEqual(check(d, 'North revenue in Q2 was about 1,000.', c)['findings'][0]['reason_code'], 'ambiguous_precision')

    def test_code_and_tables_are_uncovered_with_original_offsets(self):
        d, c = self.setup_profile()
        text = '| region | revenue Q2 |\n|---|---|\n| North | 120 |\n```\nNorth revenue in Q2 was 900.\n```\nNorth revenue in Q2 was 120.'
        result = check(d, text, c)
        self.assertEqual([f['verdict'] for f in result['findings']], ['match'])
        self.assertEqual({u['family'] for u in result['uncovered_statements']}, {'markdown_table', 'code_block'})
        self.assertEqual(result['claims'][0]['location']['start'], text.rindex('120'))
        self.assertEqual(result['summary']['overall'], 'incomplete')

    def test_unsupported_operation_is_one_unresolved_claim(self):
        d, c = self.setup_profile()
        for text in ['North revenue doubled from Q1 to Q2.', 'North revenue was 2x the Q1 value in Q2.']:
            result = check(d, text, c)
            self.assertEqual([f['verdict'] for f in result['findings']], ['unresolved'])
        self.assertEqual(check(d, 'North revenue in Q2 was over 100.', c)['findings'][0]['reason_code'], 'unsupported_qualifier')

    def test_cli_short_command_uses_confirmed_adjacent_contract(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            data, c = self.setup_profile()
            (root / 'data.csv').write_bytes(b'region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,120\nSouth,Q1,80\nSouth,Q2,110\n')
            (root / 'contract.json').write_bytes(canonical(c))
            (root / 'report.md').write_text('North revenue grew 12% from Q1 to Q2.')
            env = {**os.environ, 'PYTHONPATH': str(Path(__file__).resolve().parents[1])}
            process = subprocess.run(
                [sys.executable, '-m', 'reportcheck', 'check', 'data.csv', 'report.md'], cwd=root, env=env, capture_output=True
            )
            self.assertEqual(process.returncode, 1, process.stderr)
            self.assertEqual(json.loads(process.stdout)['mismatch'], 1)
            output = Path(json.loads(process.stderr)['output_directory'])
            self.assertTrue((output / 'result.json').is_file())

    def test_pydantic_wire_protocol_and_candidate_references(self):
        d, c = self.setup_profile()
        claim = check(d, 'North revenue grew 20% from Q1 to Q2.', c)['claims'][0]
        _, book = sanitize(claim, d, c, 'standard')

        def find(value):
            return next(k for k, v in book.items() if v == value)

        wire = {
            'operation': 'pct_change',
            'metric': find({'column': 'col:revenue'}),
            'entity': [find({'column': 'col:region', 'equals': 'val:North'})],
            'period_a': find({'column': 'col:quarter', 'equals': 'val:Q1'}),
            'period_b': find({'column': 'col:quarter', 'equals': 'val:Q2'}),
        }
        self.assertEqual(restore(wire, book)['operation'], 'pct_change')
        for bad in [
            {**wire, 'verdict': 'match'},
            {**wire, 'entity': 'North'},
            {**wire, 'period_b': wire['period_a']},
            {**wire, 'metric': 'M_ZZZ'},
            {'unresolved': 1, 'reason': 'ambiguous'},
        ]:
            with self.subTest(response=bad), self.assertRaises(CheckError):
                restore(bad, book)
