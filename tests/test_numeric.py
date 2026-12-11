import random
import unittest
from decimal import Decimal, localcontext, ROUND_HALF_UP, ROUND_HALF_EVEN
from fractions import Fraction as F
from reportcheck.numeric import decimal, parse_literal, source_value, quantize, compare, guard
from reportcheck.common import CheckError

COL = {'unit': 'USD', 'input_scale': '1', 'rounding_convention': 'midpoint_compatible', 'approx_trailing_zero_policy': 'unresolved'}


class NumericTests(unittest.TestCase):
    def test_saved_value_and_exact_midpoints(self):
        for expected, literal, passed in [
            ('8.4', '12.00', False),
            ('8.4', '8.400', True),
            ('8.4', '8.43', False),
            ('1.25', '1.2', True),
            ('1.25', '1.3', True),
            ('-1.25', '-1.2', True),
            ('-1.25', '-1.3', True),
            ('12.5', '12', True),
            ('12.5', '13', True),
            ('0.125', '0.12', True),
            ('0.125', '0.13', True),
            ('1.35', '1.3', False),
            ('1.35', '1.4', True),
            ('1.251', '1.2', False),
            ('1.24999999999999999', '1.3', False),
        ]:
            with self.subTest(expected=expected, literal=literal):
                self.assertEqual(compare(F(expected), parse_literal(literal), COL)[0], passed)
        self.assertEqual(F('1e50') + 1 - F('1e50'), 1)

    def test_explicit_rounding_wins(self):
        self.assertFalse(compare(F('1.25'), parse_literal('1.2'), {**COL, 'rounding_convention': 'half_up'})[0])
        self.assertFalse(compare(F('1.25'), parse_literal('1.3'), {**COL, 'rounding_convention': 'half_even'})[0])
        self.assertEqual(compare(F('1.35'), parse_literal('1.4'), COL)[1], [])

    def test_quantizer_independent_decimal_oracle(self):
        randomizer = random.Random(8142)
        with localcontext() as ctx:
            ctx.prec = 100
            for _ in range(2500):
                literal = str(randomizer.randint(-1000000, 1000000) / 1000)
                places = randomizer.randrange(0, 4)
                q = F(1, 10**places)
                for convention, rounding in [('half_up', ROUND_HALF_UP), ('half_even', ROUND_HALF_EVEN)]:
                    expected = F(Decimal(literal).quantize(Decimal(1).scaleb(-places), rounding=rounding))
                    self.assertEqual(quantize(F(literal), q, convention), expected)

    def test_approx_per_claim_and_action(self):
        with self.assertRaisesRegex(CheckError, 'ambiguous_precision'):
            compare(F(1040), parse_literal('1,000'), COL, approximation='approx')
        col = {**COL, 'approx_trailing_zero_policy': 'significant_figures'}
        a = compare(F(1040), parse_literal('1,000'), col, approximation='approx')
        b = compare(F(41000), parse_literal('40,000'), col, approximation='approx')
        self.assertTrue(a[0] and b[0])
        self.assertEqual(a[2]['effective_quantum']['numerator'], '1000')
        self.assertEqual(b[2]['effective_quantum']['numerator'], '10000')
        self.assertFalse(compare(F(1600), parse_literal('1,000'), col, approximation='approx')[0])
        self.assertTrue(compare(F('100.08'), parse_literal('100.0'), COL, approximation='approx')[0])
        self.assertFalse(compare(F('100.11'), parse_literal('100.0'), COL, approximation='approx')[0])
        self.assertTrue(compare(F(1040), parse_literal('1,000'), COL, approximation='approx', override={'quantum': '100'})[0])

    def test_inequalities_no_rounding(self):
        self.assertFalse(compare(F(10), parse_literal('10'), COL, 'gt')[0])
        self.assertTrue(compare(F(10), parse_literal('10'), COL, 'gte')[0])
        self.assertTrue(compare(F('10.0001'), parse_literal('10'), COL, 'gt')[0])

    def test_magnitude_and_quantum(self):
        for literal, value, q in [
            ('1.2 million', 1200000, 100000),
            ('3.4k', 3400, 100),
            ('2.1bn', 2100000000, 100000000),
            ('1.23e5', 123000, 1000),
        ]:
            parsed = parse_literal(literal)
            self.assertEqual(parsed['value'], value)
            self.assertEqual(parsed['q'], q)
        self.assertTrue(compare(F(1249999), parse_literal('1.2 million'), COL)[0])
        self.assertTrue(compare(F(1250000), parse_literal('1.3 million'), COL)[0])
        for bad in ['1.2b', '1m', '1万万', '万', '1.2 million million', '1e3k']:
            with self.assertRaises(CheckError):
                parse_literal(bad)

    def test_domain_and_complexity(self):
        for bad in ['NaN', 'Inf', '1e101', '1e99999999999', '1' * 35, '1,00', '1' * 129]:
            with self.assertRaises(CheckError):
                decimal(bad)
        self.assertEqual(guard(F(2**40)), 2**40)
        with self.assertRaisesRegex(CheckError, 'numeric_complexity_exceeded'):
            guard(F(2**40), 32)
        with self.assertRaisesRegex(CheckError, 'numeric_domain_exceeded'):
            source_value('1e100', {**COL, 'input_scale': '100'})

    def test_percent_scale_once(self):
        col = {**COL, 'unit': 'ratio', 'input_scale': '0.01'}
        self.assertEqual(source_value('84.21%', col), F('0.8421'))
        self.assertEqual(source_value('84.21', col), F('0.8421'))
        with self.assertRaises(CheckError):
            source_value('84.21%', {**col, 'input_scale': '1'})
        self.assertEqual(source_value('($1,200)', COL), -1200)
