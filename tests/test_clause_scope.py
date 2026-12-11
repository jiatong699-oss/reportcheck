"""Author-written compound regressions; one documented limitation is retained."""

import unittest
from fractions import Fraction
from reportcheck.parser import dataset
from reportcheck.contracts import draft, confirm
from reportcheck.engine import check
from reportcheck.numeric import compare, parse_literal
from reportcheck.common import CheckError

CSV = b'service,year,visits,budget_aud\nLibrary,2024,1184000,6200000\nLibrary,2025,1282000,6450000\nPools,2024,412000,3900000\nPools,2025,398000,4100000\nParks,2024,2650000,8800000\nParks,2025,2915000,9050000\n'
CASES = [
    ('Library visits rose 8.3% from 2024 to 2025, reaching 1,282,000.', ['match', 'match']),
    ('Parks recorded 2,915,000 visits in 2025, an increase of 10% on 2024.', ['match', 'match']),
    ('Pools visits fell to 398,000 in 2025, down 14,000 from 2024.', ['match', 'match']),
    ('Library visits were 1,282,000 in 2025, up from 1,184,000 in 2024.', ['match', 'match']),
    ('Parks visits increased by 10% from 2024 to 2025.', ['match']),
    ('Library visits rose 9% from 2024 to 2025, reaching 1,300,000.', ['mismatch', 'unresolved']),
    ('The Parks budget grew 2.8% from 2024 to 2025, to AUD 9,050,000.', ['match', 'match']),
    ('Pools visits fell 14,000 from 2024 to 2025, while Library visits rose 98,000.', ['match', 'match']),
]


class ClauseScopeTests(unittest.TestCase):
    def setUp(self):
        self.data = dataset(CSV)
        c = draft(self.data)
        for col in c['columns']:
            if col['role'] == 'metric':
                col.update(input_scale='1', unit='AUD' if col['name'] == 'budget_aud' else 'visits')
        self.contract = confirm(c, self.data)

    def test_compound_cases_and_retained_limitation(self):
        observed = 0
        for index, (text, expected) in enumerate(CASES):
            r = check(self.data, text, self.contract)
            got = [f['verdict'] for f in r['findings']]
            observed += got == expected
            if index == 6:
                self.assertEqual(got, ['match', 'unresolved'])  # 'to AUD' endpoint grammar not supported
            else:
                self.assertEqual(got, expected)
            self.assertTrue(all('clause' in c for c in r['claims']))
        self.assertEqual(observed, 7)

    def test_unknown_period_cannot_borrow_sentence_period(self):
        for suffix in ['the previous month', 'a year ago', 'in August', 'in 2023', 'since 2023']:
            r = check(self.data, 'Library visits were 1,282,000 in 2025, versus 1,184,000 ' + suffix + '.', self.contract)
            self.assertEqual(r['findings'][-1]['verdict'], 'unresolved')

    def test_range_noise_and_endpoints(self):
        r = check(self.data, 'Library visits in 2025 had an interval of 2.6 to 3.1 percent (Figure 3) over 12 months.', self.contract)
        self.assertEqual([c['literal'] for c in r['claims']], ['2.6', '3.1 percent'])
        self.assertTrue(all(c['parse_reason'] == 'unsupported_range_scope' for c in r['claims']))
        r = check(self.data, 'Library visits in 2025, rose from 1,184,000 to 1,282,000.', self.contract)
        self.assertTrue(all(f['verdict'] == 'unresolved' for f in r['findings']))

    def test_integer_precision_is_not_an_automatic_match(self):
        col = {'unit': 'people', 'input_scale': '1'}
        with self.assertRaisesRegex(CheckError, 'ambiguous_precision'):
            compare(Fraction(14782670), parse_literal('14,782,700'), col)
        self.assertFalse(compare(Fraction(14600000), parse_literal('14,782,700'), col)[0])
        self.assertFalse(compare(Fraction(14782670), parse_literal('14,782,700'), {**col, 'approx_trailing_zero_policy': 'last_digit'})[0])
        # An explicit rounding convention must not be broadened by the ambiguity guard.
        self.assertFalse(compare(Fraction(1250), parse_literal('1200'), {**col, 'rounding_convention': 'half_up'})[0])
