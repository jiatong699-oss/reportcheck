"""Thirty hand-authored acceptance cases, separate from generated P0 material."""

import json
import unittest
from fractions import Fraction
from pathlib import Path
from reportcheck.engine import check, exit_code
from test_engine import fixture


class MVPAcceptance(unittest.TestCase):
    def test_thirty_hand_authored_cases(self):
        cases = json.loads((Path(__file__).parent / 'fixtures/mvp_core.json').read_text())
        self.assertEqual(len(cases), 30)
        self.assertEqual(len({c['id'] for c in cases}), 30)
        for case in cases:
            with self.subTest(case=case['id']):
                data, contract = fixture(case.get('data'), case.get('rate', False))
                contract['profile'] = 'mvp-v0.1'
                contract['columns'][-1]['approx_trailing_zero_policy'] = 'last_digit'
                if case.get('rounding'):
                    contract['columns'][-1]['rounding_convention'] = case['rounding']
                if case.get('unit_unknown'):
                    contract['columns'][-1]['unit'] = None
                result = check(data, case['report'], contract)
                self.assertEqual([f['verdict'] for f in result['findings']], case['verdicts'])
                if 'reason' in case:
                    self.assertEqual(result['findings'][0]['reason_code'], case['reason'])
                if 'warning' in case:
                    self.assertIn(case['warning'], result['findings'][0]['warnings'])
                if 'exact' in case:
                    value = result['findings'][0]['expected']['exact']
                    self.assertEqual(Fraction(int(value['numerator']), int(value['denominator'])), Fraction(case['exact']))
                if 'utf16' in case:
                    loc = result['claims'][0]['location']
                    self.assertEqual([loc['start'], loc['end']], case['utf16'])
                if 'uncovered' in case:
                    self.assertEqual(result['summary']['uncovered'], case['uncovered'])
                if 'exit' in case:
                    self.assertEqual(exit_code(result), case['exit'])
