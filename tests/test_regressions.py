"""Every way a real user's workbook was wrongly called a mismatch, kept as a case that must keep passing. Each case
replays the reading the model really gave, with made-up figures. The deploy script runs these with the rest of the
tests; site/scripts/regression-test.mjs holds the cases that live in the browser code.

Round 2: an amount converted at the rate the summary states; a difference that sits in a sheet of bare numbers.
Round 3: refunds and fees stored as negative numbers, read as minus a negative column; a cost written with the wrong
sign. Since: a unit of thousands, rounding row by row, and total rows inside a table, checked by the program alone."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcbook  # noqa: E402
import rcweb  # noqa: E402


def term(table, column, sign='plus', **filters):
    return {
        'sign': sign,
        'table': table,
        'function': 'sum',
        'column': column,
        'filters': [{'column': c, 'values': v if isinstance(v, list) else [v]} for c, v in filters.items()],
    }


LEDGER = {
    'name': 'Ledger',
    'headers': ['Kind', 'Amount', 'Storage', 'Rent'],
    'rows': [['order', '640.00', '0', '0'], ['order', '3000.00', '0', '0'], ['refund', '-17.50', '-6.40', '-30.00']],
}
EXTRA = {'name': 'Extra', 'headers': ['#1', '#2'], 'rows': [['fix', '7.25'], ['', '3.10']]}


class Regressions(TestCase):
    def check(self, report, literal, readings, tables=(LEDGER, EXTRA), kind='amount'):
        result = rcweb.book_start(report.encode())
        cid = next(c['claim_id'] for c in json.loads(result)['claims'] if c['literal'] == literal)
        replies = [
            {'numbers': [{'id': cid, 'reading': 'it', 'kind': kind, 'add': add, 'divide_by': [], 'convert': convert}]}
            for add, convert in readings
        ]
        out = json.loads(rcweb.book_next(report.encode(), result, json.dumps(list(tables)), json.dumps([cid]), '[]', json.dumps(replies)))
        self.assertIn('ok', out, out)
        if 'request' in out['ok']:
            return out['ok']
        return next(f for f in out['ok']['result']['findings'] if f['claim_id'] == cid)

    # ---- round 2

    def test_r2_amount_in_another_currency_at_the_stated_rate(self):
        orders = [term('Ledger', 'Amount', Kind='order')]
        # The reading the model gave at first: the sum in the data's currency, not converted. Not a mismatch.
        f = self.check('Orders were 711.98 at a rate of 5.1125.\n', '711.98', [(orders, None)] * 2)
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_scale'))
        # Converted with the figure the report states: it agrees.
        f = self.check('Orders were 711.98 at a rate of 5.1125.\n', '711.98', [(orders, {'figure': 'f1', 'by': 'divide'})])
        self.assertEqual((f['verdict'], f['reason_code']), ('match', 'consistent'))

    def test_r2_difference_found_in_a_sheet_of_bare_numbers(self):
        f = self.check('Orders came to 3647.25.\n', '3647.25', [([term('Ledger', 'Amount', Kind='order')], None)] * 2)
        self.assertEqual(f['verdict'], 'mismatch')
        self.assertIn(
            {'table': 'Extra', 'row': 0, 'column': '#2', 'value': {'numerator': '29', 'denominator': '4'}},
            f['book']['gap']['found'][0]['rows'],
        )

    # ---- round 3

    def test_r3_negative_columns_are_not_taken_away_again(self):
        fees = [term('Ledger', 'Storage'), term('Ledger', 'Rent')]
        doubled = [{**t, 'sign': 'minus'} for t in fees]
        # The reading the model gave: minus storage minus rent. It is sent back, never judged.
        retry = self.check('Expenses were -36.40.\n', '-36.40', [(doubled, None)])
        self.assertIn('subtracts_a_negative_amount', retry['request'])
        f = self.check('Expenses were -36.40.\n', '-36.40', [(doubled, None), (fees, None)])
        self.assertEqual((f['verdict'], f['reason_code']), ('match', 'consistent'))
        f = self.check('Refunds this month (negative) -17.50.\n', '-17.50', [([term('Ledger', 'Amount', Kind='refund')], None)])
        self.assertEqual((f['verdict'], f['reason_code']), ('match', 'consistent'))

    def test_r3_a_wrong_sign_is_still_caught_and_named(self):
        f = self.check('Refunds were 17.50.\n', '17.50', [([term('Ledger', 'Amount', Kind='refund')], None)] * 2)
        self.assertEqual((f['verdict'], f['reason_code']), ('mismatch', 'sign_differs'))

    def test_r3_the_model_sees_which_columns_are_negative(self):
        result = rcweb.book_start(b'Expenses were -36.40.\n')
        cid = json.loads(result)['claims'][0]['claim_id']
        body = json.loads(rcweb.book_next(b'Expenses were -36.40.\n', result, json.dumps([LEDGER]), json.dumps([cid]), '[]', '[]'))
        sent = json.loads(json.loads(body['ok']['request'])['messages'][0]['content'])
        self.assertEqual({c['name']: c.get('sign') for c in sent['tables'][0]['columns']}['Rent'], 'negative')

    # ---- other conventions: named, never a plain mismatch

    def test_a_unit_of_thousands(self):
        f = self.check('Orders (in thousands of dollars) were 3.64.\n', '3.64', [([term('Ledger', 'Amount', Kind='order')], None)])
        self.assertEqual(
            (f['verdict'], f['reason_code'], f['book']['unit']), ('unresolved', 'book_unit', {'factor': 1000, 'times': 'divided'})
        )

    def test_rounding_row_by_row(self):
        rows = {'name': 'Fees', 'headers': ['Kind', 'Fee'], 'rows': [['a', '1.004'], ['a', '1.004'], ['a', '1.004']]}
        f = self.check('Fees were 3.00.\n', '3.00', [([term('Fees', 'Fee')], None)], tables=(rows,))
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_rounding'))
        f = self.check('Fees were 3.20.\n', '3.20', [([term('Fees', 'Fee')], None)] * 2, tables=(rows,))
        self.assertEqual((f['verdict'], f['reason_code']), ('mismatch', 'value_differs'))

    def test_total_rows_inside_a_table(self):
        table = {
            'name': 'Sales',
            'headers': ['Item', 'Amount'],
            'rows': [['a', '10.00'], ['b', '5.50'], ['c', '4.00'], ['d', '-1.00']],
            'totals': [
                {'label': 'Subtotal', 'cells': ['Subtotal', '15.50'], 'from': 0, 'to': 2},
                {'label': 'Subtotal', 'cells': ['Subtotal', '3.00'], 'from': 2, 'to': 4},
                {'label': 'Total', 'cells': ['Total', '18.50'], 'from': 4, 'to': 4},
                {'label': 'Wrong', 'cells': ['Wrong', '2.50'], 'from': 2, 'to': 4},
            ],
        }
        out = rcbook.subtotal_checks([table])
        self.assertEqual(
            [(c['label'], c['verdict'], c['reason_code'], c['from'], c['to']) for c in out],
            [
                ('Subtotal', 'match', 'consistent', 0, 2),
                ('Subtotal', 'match', 'consistent', 2, 4),
                ('Total', 'match', 'consistent', 0, 4),
                ('Wrong', 'mismatch', 'value_differs', 2, 4),
            ],
        )
        # A total typed as a whole number is compared at the places its rows carry: 165 is not 164.50.
        typed = {
            **table,
            'rows': [['a', '120.00'], ['b', '62.00'], ['c', '-17.50']],
            'totals': [{'label': 'Total', 'cells': ['Total', '165'], 'from': 0, 'to': 3}],
        }
        self.assertEqual([c['verdict'] for c in rcbook.subtotal_checks([typed])], ['mismatch'])
        # A grand total after subtotals that agrees with nothing is shown against the whole table.
        after = {
            **typed,
            'totals': [
                {'label': 'Subtotal', 'cells': ['Subtotal', '182.00'], 'from': 0, 'to': 2},
                {'label': 'Total', 'cells': ['Total', '165.00'], 'from': 2, 'to': 3},
            ],
        }
        self.assertEqual(
            [(c['verdict'], c['from'], c['to']) for c in rcbook.subtotal_checks([after])], [('match', 0, 2), ('mismatch', 0, 3)]
        )
