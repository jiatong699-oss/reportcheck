"""A report checked against every table of a workbook (site/engine-py/rcbook.py). The workbook is made up, the model is
scripted, and nothing goes over the network: figures are hidden from the model, planted errors are found, and a wrong
reading alone never makes a number a mismatch."""

import json
import re
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcbook  # noqa: E402
import rcweb  # noqa: E402

# 120 repairs: 80 paid, 25 under warranty, 15 refused. 30 returns: 21 resold, 9 scrapped.
REPAIRS = [
    [
        f'R-{1000 + i}',
        f'2026-0{1 + i % 3}-{1 + i % 28:02d}',
        ['North', 'South'][i % 2],
        'paid' if i < 80 else 'warranty' if i < 105 else 'refused',
        '2' if i < 10 else '1',
        '45.50' if i < 80 else '0',
        f'customer note {i}',
    ]
    for i in range(120)
]
RETURNS = [[f'B-{i}', 'resold' if i < 21 else 'scrapped', '1'] for i in range(30)]
TABLES = [
    {'name': 'Repairs', 'headers': ['Order', 'Date', 'Shop', 'Outcome', 'Parts', 'Fee', 'Note'], 'rows': REPAIRS},
    {'name': 'Returns', 'headers': ['Box', 'Fate', 'Units'], 'rows': RETURNS},
]
REPORT = (
    'Workshop year 2026\n\nThe workshop handled 120 repairs and used 130 parts. Paid repairs brought in $3,640.00.\n\n'
    'Returns reached 30 boxes, and 70% of them were resold. In total 24 items left the books, refused repairs and scrapped returns.\n'
)


def term(table, function, column='', sign='plus', **filters):
    return {
        'sign': sign,
        'table': table,
        'function': function,
        'column': column,
        'filters': [{'column': c, 'values': v if isinstance(v, list) else [v]} for c, v in filters.items()],
    }


RIGHT = {
    '120': ([term('Repairs', 'count')], []),
    '130': ([term('Repairs', 'sum', 'Parts')], []),
    '$3,640.00': ([term('Repairs', 'sum', 'Fee', Outcome='paid')], []),
    '70%': ([term('Returns', 'count', Fate='resold')], [term('Returns', 'count')]),
    '24': ([term('Repairs', 'count', Outcome='refused'), term('Returns', 'sum', 'Units', Fate='scrapped')], []),
}


class BookTests(TestCase):
    def start(self, report=REPORT):
        self.report = report
        self.result = rcweb.book_start(report.encode())
        self.ids = {c['literal']: c['claim_id'] for c in json.loads(self.result)['claims']}

    def step(self, literals, answers, spans=(), tables=TABLES):
        out = json.loads(
            rcweb.book_next(
                self.report.encode(),
                self.result,
                json.dumps(tables),
                json.dumps([self.ids[x] for x in literals]),
                json.dumps(list(spans)),
                json.dumps(answers),
            )
        )
        self.assertIn('ok', out, out)
        return out['ok']

    def reply(self, mapping, kind='amount'):
        return {
            'numbers': [
                {'id': self.ids[lit], 'reading': f'what {lit} is', 'kind': kind, 'add': add, 'divide_by': by, 'convert': None}
                for lit, (add, by) in mapping.items()
            ]
        }

    def verdict(self, done, literal):
        f = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids[literal])
        return f['verdict'], f['reason_code']

    def test_no_number_is_judged_before_the_check(self):
        self.start()
        result = json.loads(self.result)
        self.assertEqual({(f['verdict'], f['reason_code']) for f in result['findings']}, {('unresolved', 'book_pending')})
        self.assertEqual(result['summary']['unresolved'], len(result['claims']))
        self.assertLessEqual(set(RIGHT), set(self.ids))

    def test_right_readings_match_in_one_call(self):
        self.start()
        done = self.step(RIGHT, [self.reply(RIGHT)])
        self.assertTrue(done['done'])
        self.assertEqual(done['calls'], 1)
        for literal in RIGHT:
            self.assertEqual(self.verdict(done, literal), ('match', 'consistent'), literal)
        self.assertEqual(done['result']['summary']['match'], 5)
        work = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['24'])['book']
        self.assertEqual(
            [(t['table'], t['value']['numerator'], len(t['rows'])) for t in work['add']], [('Repairs', '15', 15), ('Returns', '9', 9)]
        )

    def test_every_planted_error_is_found_after_a_second_reading(self):
        for literal, wrong in {'120': '121', '130': '113', '$3,640.00': '$3,460.00', '70%': '71%', '24': '42'}.items():
            with self.subTest(literal=literal):
                self.start(REPORT.replace(literal, wrong, 1))
                reply = self.reply({wrong: RIGHT[literal]})
                second = self.step([wrong], [reply])
                self.assertIn('request', second)
                done = self.step([wrong], [reply, reply])
                self.assertEqual((done['calls'], self.verdict(done, wrong)), (2, ('mismatch', 'value_differs')))

    def test_a_number_converted_at_a_rate_the_report_states_is_not_a_mismatch(self):
        # 3,640.00 of paid fees, written in another currency at the rate the report gives.
        paid = {'640.00': RIGHT['$3,640.00']}
        self.start('Paid repairs brought in 640.00 at the rate of 5.6875.\n')
        done = self.step(['640.00'], [self.reply(paid)])
        self.assertEqual((done['calls'], self.verdict(done, '640.00')), (1, ('unresolved', 'book_scale')))
        finding = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['640.00'])
        self.assertEqual(finding['book']['scale'], {'factor': '5.6875', 'times': 'times'})
        self.assertEqual(finding['expected']['exact']['numerator'], '3640')
        # Converted the other way, and a real error next to a rate that does not explain it.
        self.assertEqual(rcbook.scale_factor('rate 5.6875', 640, 3640)['times'], 'divided')
        self.assertEqual(rcbook.scale_factor('按汇率 7.12 元/美元。', 712.5, 100), {'factor': '7.12', 'times': 'times'})
        self.start('Paid repairs brought in 3,460.00 at the rate of 5.6875.\n')
        wrong = self.reply({'3,460.00': RIGHT['$3,640.00']})
        done = self.step(['3,460.00'], [wrong, wrong])
        self.assertEqual(self.verdict(done, '3,460.00'), ('mismatch', 'value_differs'))
        # Whole numbers and percentages in the text are not rates.
        self.assertIsNone(rcbook.scale_factor('2 shops, 5% more', 200, 100))
        self.assertIsNone(rcbook.scale_factor('2.0 shops', -200, 100))

    def converted(self, literal, by='divide', figure='f1'):
        """A reply that takes the paid fees and converts them with a figure of the report."""
        reply = self.reply({literal: RIGHT['$3,640.00']})
        reply['numbers'][0]['convert'] = {'figure': figure, 'by': by}
        return reply

    def test_a_reading_can_convert_with_a_rate_the_report_states(self):
        self.start('Paid repairs brought in 640.00 at the rate of 5.6875.\n')
        sent = json.loads(json.loads(self.step(['640.00'], [])['request'])['messages'][0]['content'])
        self.assertIn('⟦f1⟧', sent['report'])
        self.assertNotIn('5.6875', sent['report'])
        done = self.step(['640.00'], [self.converted('640.00')])
        self.assertEqual((done['calls'], self.verdict(done, '640.00')), (1, ('match', 'consistent')))
        finding = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['640.00'])
        self.assertEqual(finding['book']['convert'], {'figure': '5.6875', 'by': 'divide'})
        # A wrong converted number is found like any other, after a second reading.
        self.start('Paid repairs brought in 650.00 at the rate of 5.6875.\n')
        done = self.step(['650.00'], [self.converted('650.00')] * 2)
        self.assertEqual(self.verdict(done, '650.00'), ('mismatch', 'value_differs'))
        # A figure that is not in the report is sent back.
        retry = self.step(['650.00'], [self.converted('650.00', figure='f9')])
        self.assertIn('unknown_figure:f9', retry['request'])

    def test_a_rate_written_to_fewer_places_allows_the_difference_it_causes(self):
        # 3,640 ÷ 5.69 = 639.72; the rate could be anything from 5.685 to 5.695, so 640.00 is within reach.
        self.start('Paid repairs brought in 640.00 at the rate of 5.69.\n')
        done = self.step(['640.00'], [self.converted('640.00')])
        finding = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['640.00'])
        self.assertEqual((finding['verdict'], finding['warnings']), ('match', ['rate_rounding']))
        # 0.30 off with a rate written to four places is beyond rounding but within 0.1%: no verdict, and why.
        self.start('Paid repairs brought in 640.30 at the rate of 5.6875.\n')
        done = self.step(['640.30'], [self.converted('640.30')])
        self.assertEqual((done['calls'], self.verdict(done, '640.30')), (1, ('unresolved', 'book_rate_close')))

    INCOME = [
        {
            'name': 'Income',
            'headers': ['Kind', 'Amount'],
            'rows': [['order', '100.00'], ['order', '250.00'], ['small', '7.25'], ['small', '3.10'], ['refund', '-40.00']],
        }
    ]
    ORDERS = ([term('Income', 'sum', 'Amount', Kind='order')], [])
    WITH_SMALL = ([term('Income', 'sum', 'Amount', Kind=['order', 'small'])], [])

    def gap_of(self, literal, readings):
        self.start(f'Order income was {literal}.\n')
        done = self.step([literal], [self.reply({literal: r}) for r in readings], tables=self.INCOME)
        finding = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids[literal])
        return finding['verdict'], finding['book']

    def test_a_difference_is_traced_to_the_rows_that_make_it_up(self):
        # 357.25 against 350.00: the 7.25 row was left out. Two readings agree, so it stays a mismatch.
        verdict, book = self.gap_of('357.25', [self.ORDERS, self.ORDERS])
        self.assertEqual(verdict, 'mismatch')
        self.assertEqual(book['gap']['difference'], {'numerator': '29', 'denominator': '4'})
        self.assertEqual(
            book['gap']['found'],
            [
                {
                    'side': 'missing',
                    'rows': [{'table': 'Income', 'row': 2, 'column': 'Amount', 'value': {'numerator': '29', 'denominator': '4'}}],
                }
            ],
        )
        # Two rows together, rows counted that should not be, and a sign written the other way.
        _, book = self.gap_of('360.35', [self.ORDERS, self.ORDERS])
        self.assertEqual([[r['row'] for r in f['rows']] for f in book['gap']['found']], [[2, 3]])
        _, book = self.gap_of('250.00', [self.ORDERS, self.ORDERS])
        self.assertEqual([(f['side'], [r['row'] for r in f['rows']]) for f in book['gap']['found']], [('extra', [0])])
        _, book = self.gap_of('-357.25', [self.ORDERS, self.ORDERS])
        self.assertEqual((book['gap']['opposite_sign'], [r['row'] for r in book['gap']['found'][0]['rows']]), (True, [2]))

    def test_two_readings_that_differ_each_say_how_far_they_are(self):
        # 353.10: the orders alone leave out the 3.10 row; orders and small items count the 7.25 row too many.
        verdict, book = self.gap_of('353.10', [self.ORDERS, self.WITH_SMALL])
        self.assertEqual(verdict, 'unresolved')
        self.assertEqual([(f['side'], [r['row'] for r in f['rows']]) for f in book['gap']['found']], [('missing', [3])])
        self.assertEqual(book['other']['gap']['difference'], {'numerator': '-29', 'denominator': '4'})
        self.assertEqual([(f['side'], [r['row'] for r in f['rows']]) for f in book['other']['gap']['found']], [('extra', [2])])
        # Rows that happen to make up the difference never turn a number into a match.
        self.assertNotEqual(verdict, 'match')

    # Refunds and fees stored as negative amounts, as platform statements keep them.
    LEDGER = [
        {
            'name': 'Ledger',
            'headers': ['Kind', 'Amount', 'Storage', 'Rent'],
            'rows': [['order', '120.00', '0', '0'], ['refund', '-17.50', '0', '0'], ['order', '80.00', '-6.40', '-30.00']],
        }
    ]
    REFUND = term('Ledger', 'sum', 'Amount', Kind='refund')
    FEES = [term('Ledger', 'sum', 'Storage'), term('Ledger', 'sum', 'Rent')]

    def ledger(self, report, literal, readings):
        self.start(report)
        return self.step([literal], [self.reply({literal: r}) for r in readings], tables=self.LEDGER)

    def test_the_model_is_told_which_columns_hold_negative_amounts(self):
        self.start('Refunds were -17.50.\n')
        sent = json.loads(json.loads(self.step(['-17.50'], [], tables=self.LEDGER)['request'])['messages'][0]['content'])
        signs = {c['name']: c.get('sign') for c in sent['tables'][0]['columns']}
        self.assertEqual(signs, {'Kind': None, 'Amount': 'mixed', 'Storage': 'negative', 'Rent': 'negative'})
        self.assertIn('-⟦', sent['report'])

    def test_negative_amounts_written_as_negative_agree(self):
        done = self.ledger('Refunds were -17.50. Fees were -36.40.\n', '-17.50', [([self.REFUND], [])])
        self.assertEqual(self.verdict(done, '-17.50'), ('match', 'consistent'))
        done = self.ledger('Fees were -36.40.\n', '-36.40', [(self.FEES, [])])
        self.assertEqual(self.verdict(done, '-36.40'), ('match', 'consistent'))

    def test_taking_away_a_negative_amount_is_sent_back(self):
        # "Fees" read as minus storage minus rent: minus terms alone are the same calculation with plus, so -36.40
        # agrees at once, never +36.40.
        doubled = ([{**t, 'sign': 'minus'} for t in self.FEES], [])
        done = self.ledger('Fees were -36.40.\n', '-36.40', [doubled])
        self.assertEqual((done['calls'], self.verdict(done, '-36.40')), (1, ('match', 'consistent')))
        # Taking a negative column away from another amount would count it twice: sent back.
        net = ([{**self.FEES[0], 'sign': 'plus'}, {**self.FEES[1], 'sign': 'minus'}], [])
        retry = self.ledger('Fees were -36.40.\n', '-36.40', [net])
        self.assertIn('subtracts_a_negative_amount:Rent', retry['request'])
        # A change may take away a negative start: from -17.50 to 0 is a rise of 17.50.
        self.start('Refunds rose by 17.50.\n')
        rise = ([term('Ledger', 'sum', 'Rent', Kind='refund'), {**self.REFUND, 'sign': 'minus'}], [])
        done = self.step(['17.50'], [self.reply({'17.50': rise}, kind='change')], tables=self.LEDGER)
        self.assertEqual((done['calls'], self.verdict(done, '17.50')), (1, ('match', 'consistent')))

    def test_a_number_written_with_the_wrong_sign_is_a_sign_mismatch(self):
        # The data holds -17.50; a report that writes 17.50 is still wrong, and the page says it is the sign.
        done = self.ledger('Refunds were 17.50.\n', '17.50', [([self.REFUND], [])] * 2)
        self.assertEqual(self.verdict(done, '17.50'), ('mismatch', 'sign_differs'))
        done = self.ledger('Refunds were 19.50.\n', '19.50', [([self.REFUND], [])] * 2)
        self.assertEqual(self.verdict(done, '19.50'), ('mismatch', 'value_differs'))

    def test_one_wrong_reading_does_not_make_a_mismatch(self):
        self.start()
        wrong = self.reply({'24': ([term('Repairs', 'count', Outcome='refused')], [])})
        # The second reading, blind to the report's figures, gives 24: the number agrees with the tables.
        done = self.step(['24'], [wrong, self.reply({'24': RIGHT['24']})])
        self.assertEqual(self.verdict(done, '24'), ('match', 'consistent'))
        work = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['24'])['book']
        self.assertEqual(work['add'][1]['filters'], [{'column': 'Fate', 'values': ['scrapped']}])
        # Two readings that differ, neither giving 24: uncertain, with the other reading shown.
        other = self.reply({'24': ([term('Returns', 'sum', 'Units', Fate='scrapped')], [])})
        done = self.step(['24'], [wrong, other])
        self.assertEqual(self.verdict(done, '24'), ('unresolved', 'book_unclear'))
        work = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['24'])['book']
        self.assertEqual(work['other']['value'], {'numerator': '9', 'denominator': '1'})
        gone = self.step(
            ['24'],
            [
                wrong,
                {'numbers': [{'id': self.ids['24'], 'reading': 'items written off', 'missing': 'not in the tables', 'outside': False}]},
            ],
        )
        self.assertEqual(self.verdict(gone, '24'), ('unresolved', 'book_unclear'))

    def test_the_second_request_does_not_mention_the_first(self):
        self.start(REPORT.replace('120', '121', 1))
        first = json.loads(self.step(['121'], [])['request'])
        second = json.loads(self.step(['121'], [self.reply({'121': RIGHT['120']})])['request'])
        a, b = (json.loads(x['messages'][0]['content']) for x in (first, second))
        self.assertEqual(b['history'], [])
        self.assertEqual(set(a), set(b))
        self.assertNotEqual(first, second)

    def test_no_figure_of_the_report_reaches_the_model(self):
        self.start()
        spans = [{'start': REPORT.index('2026'), 'end': REPORT.index('2026') + 4}]
        body = json.loads(self.step(RIGHT, [], spans)['request'])
        payload = json.loads(body['messages'][0]['content'])
        self.assertEqual(body['system'], rcbook.BOOK_SYSTEM)
        shown = re.sub('⟦[^⟧]*⟧', '', payload['report'])
        self.assertEqual(re.findall(r'\d+', shown), ['2026'])
        self.assertIn(f"handled ⟦{self.ids['120']}⟧ repairs", payload['report'])
        self.assertIn(f"⟦{self.ids['70%']}⟧%", payload['report'])
        self.assertIn('reached ⟦#⟧ boxes', payload['report'])

    def test_the_answer_starts_with_what_the_number_measures(self):
        self.start()
        body = json.loads(self.step(RIGHT, [])['request'])
        branches = body['output_config']['format']['schema']['properties']['numbers']['items']['anyOf']
        self.assertEqual(
            [list(b['properties']) for b in branches],
            [['id', 'reading', 'kind', 'add', 'divide_by', 'convert'], ['id', 'reading', 'missing', 'outside']],
        )

    def test_rows_and_free_text_stay_on_the_page(self):
        self.start()
        request = self.step(RIGHT, [])['request']
        for private in ('R-1000', 'customer note', 'B-3', '45.50'):
            self.assertNotIn(private, request)
        tables = json.loads(json.loads(request)['messages'][0]['content'])['tables']
        columns = {c['name']: c for c in tables[0]['columns']}
        self.assertEqual(columns['Outcome']['values'], ['paid', 'warranty', 'refused'])
        self.assertEqual((columns['Date']['type'], columns['Date']['from']), ('date', '2026-01-01'))
        self.assertEqual(columns['Note'], {'name': 'Note', 'type': 'text', 'other_values': True})

    def test_names_with_digits_stay_readable_and_money_does_not(self):
        text = 'Model kb7tr and SKU-10293 in Q2: USD512.40 for 45 units.'
        hidden = rcbook.hide_figures(
            text, [{'claim_id': 'c1', 'location': {'start': text.index('45'), 'end': text.index('45') + 2}}], ['c1'], []
        )
        self.assertEqual(hidden, 'Model kb7tr and SKU-10293 in Q2: USD⟦#⟧ for ⟦c1⟧ units.')

    def test_an_impossible_calculation_is_sent_back_once(self):
        self.start()
        cases = [
            (term('Sales', 'count'), 'unknown_table:Sales'),
            (term('Repairs', 'sum', 'Cost'), 'unknown_column:Cost'),
            (term('Repairs', 'count', Outcome='lost'), 'unknown_value:lost'),
            (term('Repairs', 'sum', 'Shop'), 'not_a_number_column:Shop'),
        ]
        for bad, error in cases:
            with self.subTest(error=error):
                first = self.reply({'120': ([bad], []), '130': RIGHT['130']})
                retry = self.step(['120', '130'], [first])
                payload = json.loads(json.loads(retry['request'])['messages'][0]['content'])
                self.assertEqual(payload['numbers'], [self.ids['120']])
                self.assertEqual(payload['history'][0]['result']['errors'], [{'id': self.ids['120'], 'error': error}])
                done = self.step(['120', '130'], [first, self.reply({'120': RIGHT['120']})])
                self.assertEqual(
                    (done['calls'], self.verdict(done, '120'), self.verdict(done, '130')),
                    (2, ('match', 'consistent'), ('match', 'consistent')),
                )
                still = self.step(['120', '130'], [first, first])
                self.assertEqual(
                    (self.verdict(still, '120'), self.verdict(still, '130')), (('unresolved', 'book_failed'), ('match', 'consistent'))
                )

    def test_a_percentage_needs_something_to_divide_by(self):
        self.start()
        retry = self.step(['70%'], [self.reply({'70%': ([term('Returns', 'count', Fate='resold')], [])})])
        self.assertIn('a_percentage_needs_divide_by', retry['request'])

    def test_a_number_the_tables_do_not_hold_stays_open_with_the_reason(self):
        self.start()
        gave_up = {
            'numbers': [
                {'id': self.ids['24'], 'reading': 'items written off', 'missing': 'No table lists ⟦c9⟧ write-offs.', 'outside': False}
            ]
        }
        again = json.loads(json.loads(self.step(['24'], [gave_up])['request'])['messages'][0]['content'])
        self.assertEqual(again['history'][0]['result']['errors'], [{'id': self.ids['24'], 'error': 'reconsider'}])
        found = self.step(['24'], [gave_up, self.reply({'24': RIGHT['24']})])
        self.assertEqual((found['calls'], self.verdict(found, '24')), (2, ('match', 'consistent')))
        done = self.step(['24'], [gave_up, gave_up])
        finding = next(f for f in done['result']['findings'] if f['claim_id'] == self.ids['24'])
        self.assertEqual(
            (finding['verdict'], finding['reason_code'], finding['book']),
            ('unresolved', 'book_missing', {'missing': 'No table lists write-offs.', 'places': []}),
        )

    def test_totals_shares_and_averages_are_included(self):
        self.start('In total 24 items left. The average fee was about $30.33, twice as high. Nearly 50 boxes in total.\n')
        claims = {c['literal']: c for c in json.loads(self.result)['claims']}
        self.assertEqual(set(claims), {'24', '$30.33'})
        self.assertEqual((claims['$30.33']['approximation'], claims['24']['approximation']), ('approx', 'none'))
        self.start('本年退货处理情况说明，数量单位为件。\n\n退货合计\t30\t其中可以重新销售的 21件\n')
        self.assertEqual(list(self.ids), ['30', '21'])
        average = ([term('Repairs', 'sum', 'Fee')], [term('Repairs', 'count')])
        self.start('The average fee was $30.33.')
        self.assertEqual(self.verdict(self.step(['$30.33'], [self.reply({'$30.33': average})]), '$30.33'), ('match', 'consistent'))

    def test_a_number_in_a_range_is_not_asked_about(self):
        self.start('Between 20 to 30 repairs a week.')
        blocked = [c for c in json.loads(self.result)['claims'] if c['parse_reason']]
        self.assertTrue(blocked)
        done = self.step([blocked[0]['literal']], [])
        self.assertEqual(
            (done['done'], done['calls'], self.verdict(done, blocked[0]['literal'])), (True, 0, ('unresolved', blocked[0]['parse_reason']))
        )

    def test_a_decrease_written_without_its_sign(self):
        self.start('Repairs fell by 40 from January to February. ')
        change = ([term('Repairs', 'count', Outcome='warranty'), term('Repairs', 'count', sign='minus', Outcome='paid')], [])
        tables = [{**TABLES[0], 'rows': REPAIRS[:105]}]
        literal = next(iter(self.ids))
        done = self.step([literal], [self.reply({literal: change}, kind='change')] * 2, tables=tables)
        finding = done['result']['findings'][0]
        self.assertEqual((literal, finding['expected']['exact']['numerator'], finding['verdict']), ('40', '-55', 'mismatch'))
        self.start('Repairs fell by 55 from January to February. ')
        done = self.step(['55'], [self.reply({'55': change}, kind='change')], tables=tables)
        self.assertEqual(self.verdict(done, '55'), ('match', 'consistent'))

    def test_date_ranges(self):
        env = self.env()
        count = {**term('Repairs', 'count'), 'filters': [{'column': 'Date', 'from': '2026-01-01', 'to': '2026-01-31'}]}
        self.assertEqual(rcbook.take(env.tables, count)[1], sum(r[1].startswith('2026-01') for r in REPAIRS))

    def env(self, tables=TABLES, report=REPORT):
        self.start(report)
        return rcbook.BookEnv(report, json.loads(self.result), tables, list(self.ids.values()))

    def test_a_large_workbook_fits_the_relay(self):
        wide = [
            {
                'name': f'Table {k}',
                'headers': [f'Column number {i} of table {k}' for i in range(20)],
                'rows': [[f'category {(i + r) % 12} of column {i} in table {k}' for i in range(20)] for r in range(60)],
            }
            for k in range(8)
        ]
        report = REPORT + '\n\n' + 'Another sentence about the workshop and its customers, without any figure.\n' * 1500
        env = self.env(wide, report)
        body = rcbook.book_body(env.payload(env.ids, [], 3))
        self.assertLessEqual(len(body) + rcbook.RETRY_ROOM, rcbook.BODY_CHARS)
        self.assertTrue(all(f'⟦{i}⟧' in env.text for i in env.ids))

    def test_questions_see_the_calculation(self):
        self.start()
        done = self.step(['24'], [self.reply({'24': RIGHT['24']})])
        import rcqa

        env = rcqa.ReportEnv({'rows': []}, {'columns': []}, done['result'], self.ids['24'], 'Where does 24 come from?', REPORT)
        evidence = env.evidence(self.ids['24'])
        self.assertEqual([(t['table'], t['rows']) for t in evidence['added']], [('Repairs', 15), ('Returns', 9)])
        self.assertEqual(evidence['verdict'], 'match')
