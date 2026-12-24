"""Every way a real user's workbook was wrongly called a mismatch, kept as a case that must keep passing. Each case
replays the reading the model really gave, with made-up figures. The deploy script runs these with the rest of the
tests; site/scripts/regression-test.mjs holds the cases that live in the browser code.

Round 2: an amount converted at the rate the summary states; a difference that sits in a sheet of bare numbers.
Round 3: refunds and fees stored as negative numbers, read as minus a negative column; a cost written with the wrong
sign. Since: a unit of thousands, rounding row by row, and total rows inside a table, checked by the program alone.
Round 4: a summary in two currencies, whose cells "-142.83 -699.87" were read as a range and whose sales in yuan were
read from a converted column that holds the net amount; a difference equal to another line of the report; questions
whose honest answer disagreed with a wrong verdict.
Round 5: one failure of the program on one number stopped a whole review; it now stays with that number.
Round 6: one data file and no report: its total rows, a summary and questions, with no number of the stand-in text checked.
Round 7: a report and no data (a statistical bulletin): checked against its own numbers and the tables written in it.
Round 8: a written 0.00 that stopped a review; equal numbers of different items; percentage points read as three terms.
Round 9 (site only, site/scripts/regression-test.mjs): numbers the free daily allowance did not reach.
Round 10: a figure per head divided by the population at the end of the year; ratio readings of an official report.
Round 12 (after the workbook holdout): published tables whose row labels carry numbering and footnote marks, and
whose unit is written above the column names.
Round 13: a figure written with the wrong sign, read once with plus and once with minus alone; a table in per cent
by its unit line.
Round 14: a ledger of Chinese text with long English product names, read by the English rules, whose numbers with
thousands separators came out in pieces; a count whose first reading missed a filter and whose second reading
gave it exactly.
Round 15: a figure typed into a ledger whose section names a source outside the workbook (another system, a
person's confirmation), which no table holds: it needs outside data, not a calculation that fails.
Round 16: the same figure, said once to come from outside and then, asked again, given a calculation whose filter
value no column holds: the calculation that failed replaced the answer.
Round 17: a figure per head whose words were cut off a printed page ("…总值 49505 元"): divided by the population at
the year's end, though the report states its change and so the average.
Round 18: a growth rate next to the level and its change ("2400.0万个，比2018年末增加400.0万个，增长20.0%"), set
aside as needing last year's value, though it is the change divided by the level less the change."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcbook  # noqa: E402
import rcqa  # noqa: E402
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
        # The reading the model gave: minus storage minus rent. Minus terms alone are the same calculation with plus
        # (BOOK_VERSION 13): -36.40, never +36.40.
        f = self.check('Expenses were -36.40.\n', '-36.40', [(doubled, None)])
        self.assertEqual((f['verdict'], f['reason_code']), ('match', 'consistent'))
        # Taking a negative column away from another amount is still sent back, never judged.
        net = [term('Ledger', 'Amount', Kind='order'), {**term('Ledger', 'Storage'), 'sign': 'minus'}]
        retry = self.check('Net was 3633.60.\n', '3633.60', [(net, None)])
        self.assertIn('subtracts_a_negative_amount', retry['request'])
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


# ---- round 4: a summary sheet in two currencies, made up

SUMMARY4 = (
    '汇率：1 加元 = 4.9 人民币\n\n项目\tCAD\t人民币\n\n订单销售收入\t971.97\t4762.65\n\n'
    '平台费用\t-142.83\t-699.87\t费用记为负数\n\n退款\t60.16\t294.78\n\n发票收入\t282.85\t1385.97\t多写了 10 的备注\n'
)
DETAIL4 = {
    'name': '明细',
    'headers': ['类型', '销售CAD', '平台费CAD', '退款CAD', '折合人民币'],
    # 折合人民币 is (sales + fee) × 4.9: a net amount in yuan, not the sales.
    'rows': [['订单', '500.00', '-70.00', '0', '2107.000'], ['退款', '471.97', '-72.83', '-60.16', '1955.786']],
}
INVOICES4 = {'name': '发票收入', 'headers': ['发票号', '金额'], 'rows': [['P-01', '88.20'], ['P-02', '101.35'], ['P-03', '83.30']]}


class Round4(TestCase):
    def start(self):
        result = json.loads(rcweb.book_start(SUMMARY4.encode()))
        return result, {c['literal']: c['claim_id'] for c in result['claims']}

    def run_book(self, result, ids, replies):
        out = json.loads(
            rcweb.book_next(
                SUMMARY4.encode(), json.dumps(result), json.dumps([DETAIL4, INVOICES4]), json.dumps(ids), '[]', json.dumps(replies)
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return out['ok']['result'], {f['claim_id']: f for f in out['ok']['result']['findings']}

    @staticmethod
    def reading(cid, add, convert=None):
        return {'id': cid, 'reading': 'it', 'kind': 'amount', 'add': add, 'divide_by': [], 'convert': convert}

    def test_r4_cells_of_a_row_are_not_a_range(self):
        result, ids = self.start()
        self.assertIsNone(next(c for c in result['claims'] if c['literal'] == '-142.83')['parse_reason'])
        # A note in the next cell ("多写了") is not "more than" this number.
        rmb = next(c for c in result['claims'] if c['literal'] == '1385.97')
        self.assertEqual((rmb['parse_reason'], rmb['comparator']), (None, 'eq'))
        # A range or a qualifier inside one cell is still one.
        prose = json.loads(rcweb.book_start('收入为2.6%至3.1%。\t说明\n\n收入 120 多\t元\n'.encode()))
        self.assertEqual([c['parse_reason'] for c in prose['claims']], ['unsupported_range_scope'] * 2 + ['unsupported_qualifier'])

    def test_r4_yuan_read_from_a_converted_net_column(self):
        result, ids = self.start()
        cad, rmb = ids['971.97'], ids['4762.65']
        wrong = self.reading(rmb, [term('明细', '折合人民币')])
        # Asked alone, twice the same wrong reading: a mismatch, and the difference is the fees line of the report.
        _, found = self.run_book(result, [rmb], [{'numbers': [wrong]}, {'numbers': [wrong]}])
        f = found[rmb]
        self.assertEqual((f['verdict'], f['reason_code']), ('mismatch', 'value_differs'))
        self.assertEqual(
            f['book']['gap']['found'][0],
            {'side': 'report', 'rows': [], 'claim': {'id': ids['-699.87'], 'literal': '-699.87', 'label': '平台费用'}},
        )
        # Once the sales in dollars on the same row agree, the yuan are those times the stated rate: it agrees.
        later, found = self.run_book(json.loads(json.dumps(_)), [cad], [{'numbers': [self.reading(cad, [term('明细', '销售CAD')])]}])
        f = found[rmb]
        self.assertEqual(
            (f['verdict'], f['book']['from_row'], f['book']['convert']), ('match', '971.97', {'figure': '4.9', 'by': 'multiply'})
        )
        self.assertIn('row_converted', f['warnings'])
        # In one request the same: no second reading is asked for.
        _, found = self.run_book(result, [cad, rmb], [{'numbers': [self.reading(cad, [term('明细', '销售CAD')]), wrong]}])
        self.assertEqual(found[rmb]['verdict'], 'match')

    def test_r4_a_row_conversion_never_clears_a_real_error(self):
        result, ids = self.start()
        cad, rmb = ids['282.85'], ids['1385.97']
        invoices = [term('发票收入', '金额')]
        replies = [{'numbers': [self.reading(cad, invoices), self.reading(rmb, invoices, {'figure': 'f1', 'by': 'multiply'})]}] * 2
        _, found = self.run_book(result, [cad, rmb], replies)
        self.assertEqual([found[i]['verdict'] for i in (cad, rmb)], ['mismatch', 'mismatch'])
        # Neither the yuan of the same row nor the 10 of its note is offered as where the difference comes from.
        self.assertEqual([x for x in found[cad]['book']['gap']['found'] if x['side'] == 'report'], [])

    def test_r4_a_sign_error_within_rounding_lists_no_cells(self):
        result, ids = self.start()
        rmb = ids['294.78']
        refunds = self.reading(rmb, [term('明细', '退款CAD')], {'figure': 'f1', 'by': 'multiply'})
        _, found = self.run_book(result, [rmb], [{'numbers': [refunds]}] * 2)
        f = found[rmb]
        self.assertEqual((f['verdict'], f['reason_code']), ('mismatch', 'sign_differs'))
        self.assertEqual((f['book']['gap']['difference'], f['book']['gap']['found']), ({'numerator': '0', 'denominator': '1'}, []))

    def test_r4_questions_see_decimals_cite_used_rows_and_can_ask_for_a_recheck(self):
        long = {'name': 'Long', 'headers': ['Amount'], 'rows': [[f'{k}.25'] for k in range(1, 26)]}
        report = 'Total 335.25.\n'
        result = json.loads(rcweb.book_start(report.encode()))
        cid = result['claims'][0]['claim_id']
        reply = {
            'numbers': [{'id': cid, 'reading': 'all', 'kind': 'amount', 'add': [term('Long', 'Amount')], 'divide_by': [], 'convert': None}]
        }
        done = json.loads(
            rcweb.book_next(report.encode(), json.dumps(result), json.dumps([long]), json.dumps([cid]), '[]', json.dumps([reply] * 2))
        )
        result = done['ok']['result']
        env = rcqa.BookAsk(result, [long], None, 'why', report)
        evidence = env.evidence(cid)
        self.assertEqual(
            (evidence['computed'], evidence['add'][0]['value'], len(evidence['add'][0]['first_rows'])), ('331.25', '331.25', 20)
        )
        # Row 25 was used by the calculation, though not among the rows shown: it may be cited.
        reply, refused = env.final('answer', {'text': 'x', 'claims': [cid], 'rows': [{'table': 'Long', 'row': 25}]}, set(env.seen))
        self.assertIsNone(refused)
        # An answer that finds the verdict wrong is kept, and the number is checked again; a number not checked is not.
        reply, refused = env.final('recheck', {'text': 'The rows add up to 331.25.', 'claims': [cid]}, set(env.seen))
        self.assertEqual((reply['kind'], reply['claims']), ('recheck', [cid]))
        pending = rcqa.BookAsk(json.loads(rcweb.book_start(report.encode())), [long], None, 'why', report)
        self.assertEqual(pending.final('recheck', {'text': 'x', 'claims': [cid]}, set())[1]['error'], 'recheck_needs_checked_numbers')


class Round5(TestCase):
    """A workbook review stopped after its first ten numbers with engine_failed: one failure of the program ended the
    whole review. A failure on one number now stays with that number; the cause in the real file is not known, so the
    failures here are made on purpose."""

    def setUp(self):
        self.r4 = Round4()
        self.result, ids = self.r4.start()
        self.cad, self.fee, self.refund = ids['971.97'], ids['-142.83'], ids['60.16']
        reading = self.r4.reading
        self.replies = [
            {
                'numbers': [
                    reading(self.cad, [term('明细', '销售CAD')]),
                    reading(self.fee, [term('明细', '平台费CAD')]),
                    reading(self.refund, [term('明细', '退款CAD')]),
                ]
            }
        ] * 3

    def run_with(self, target, name, failing):
        original = getattr(target, name)
        setattr(target, name, failing(original))
        try:
            return self.r4.run_book(self.result, [self.cad, self.fee, self.refund], self.replies)[1]
        finally:
            setattr(target, name, original)

    def assert_kept_to(self, found, cid, kind):
        f = found[cid]
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_crashed'))
        self.assertEqual(f['book']['crash']['type'], kind)
        self.assertTrue(f['book']['crash']['at'] and all(a.split(':')[0].endswith('.py') for a in f['book']['crash']['at']))
        # Where it failed, never what: the error's message may quote a figure or a cell.
        self.assertNotIn('quoted', json.dumps(f))
        self.assertEqual(found[self.cad]['verdict'], 'match')

    def test_r5_a_failure_while_judging_one_number_leaves_the_others_checked(self):
        def failing(original):
            def compared(env, cid, book, value):
                if cid == self.fee:
                    raise KeyError('a quoted cell')
                return original(env, cid, book, value)

            return compared

        self.assert_kept_to(self.run_with(rcbook.BookEnv, 'compared', failing), self.fee, 'KeyError')

    def test_r5_a_failure_while_calculating_one_number_leaves_the_others_checked(self):
        def failing(original):
            def take(tables, t):
                if t['column'] == '平台费CAD':
                    raise ZeroDivisionError('quoted')
                return original(tables, t)

            return take

        self.assert_kept_to(self.run_with(rcbook, 'take', failing), self.fee, 'ZeroDivisionError')

    def test_r5_a_failure_converting_by_the_row_changes_nothing(self):
        def failing(original):
            def by_row_one(env, cid, known):
                raise TypeError('quoted')

            return by_row_one

        found = self.run_with(rcbook.BookEnv, '_by_row', failing)
        self.assertEqual(found[self.cad]['verdict'], 'match')
        self.assertNotIn('book_crashed', [f['reason_code'] for f in found.values()])


SALES6 = {
    'name': '销量',
    'headers': ['地区', '件数', '金额'],
    'rows': [['华东', '12', '360.00'], ['华南', '8', '240.50']],
    'totals': [{'label': '合计', 'cells': ['合计', '20', '600.50'], 'from': 0, 'to': 2}],
}
# The stand-in text the page writes for data with no report: the table's name, size, columns and first rows.
ALONE6 = '数据表「销量」，2 行，3 列\n\n地区\t件数\t金额\n\n华东\t12\t360.00\n\n华南\t8\t240.50\n'


class Round6(TestCase):
    """A single data file with no report: summarised, its total rows checked by the program, and open to questions,
    with no number of the stand-in text checked."""

    def test_r6_total_rows_of_a_table_on_its_own(self):
        out = json.loads(rcweb.book_subtotals(json.dumps([SALES6])))['ok']
        self.assertEqual([(x['column'], x['verdict']) for x in out], [('件数', 'match'), ('金额', 'match')])

    def test_r6_summary_and_questions_start_with_no_numbers_to_check(self):
        empty = {'claims': [], 'findings': []}
        tables = json.dumps([{'name': '销量', 'columns': SALES6['headers']}])
        summary = json.loads(rcweb.summary_next(ALONE6.encode(), json.dumps(empty), '[]', '[]', tables))['ok']
        sent = json.loads(json.loads(summary['request'])['messages'][0]['content'])
        self.assertEqual((sent['numbers'], sent['data_tables'][0]['columns']), ([], ['地区', '件数', '金额']))
        start = json.loads(rcweb.book_start(ALONE6.encode()))
        result = {**start, 'claims': [], 'findings': []}
        asked = json.loads(
            rcweb.ask_next(b'', ALONE6.encode(), '{}', json.dumps(result), '', '一共有多少行？', '[]', '[]', json.dumps([SALES6]))
        )
        self.assertIn('request', asked['ok'])


# A made-up statistical bulletin: a total and its parts, a share, a growth rate, and a table the text cites.
BULLETIN7 = (
    '# 示例市 2025 年统计公报（编造数据）\n\n'
    '全年地区生产总值 5000.0 亿元。其中，第一产业增加值 400.0 亿元，第二产业增加值 1799.9 亿元，第三产业增加值 2800.0 亿元。\n\n'
    '第三产业增加值占地区生产总值的比重为 56.0%。\n\n'
    '全年地区生产总值比上年增长 5.2%。\n\n'
    '第一产业和第二产业增加值共 2300.0 亿元。\n\n'
    '表1 主要农产品产量\n\n品种\t产量（万吨）\n\n粮食\t120.4\n\n蔬菜\t85.1\n\n水果\t40.2\n\n'
    '全年粮食产量 120.4 万吨。\n'
)
TABLE7 = {
    'name': '表1 主要农产品产量',
    'headers': ['品种', '产量（万吨）'],
    'rows': [['粮食', '120.4'], ['蔬菜', '85.1'], ['水果', '40.2']],
}


class Round7(TestCase):
    """A report with no data, checked against itself: its parts against its total, a share of its own numbers, the
    same item in the text and in its table; a growth rate needs data from outside; no number may use itself."""

    def setUp(self):
        self.start = json.loads(rcweb.book_start(BULLETIN7.encode()))
        claims = self.start['claims']
        table_at = BULLETIN7.index('表1')
        self.ids = {c['literal']: c['claim_id'] for c in claims}
        # The page's own-number table: every number outside the report's table, except the year.
        prose = [c for c in claims if c['location']['start'] < table_at or c['literal'] == '120.4 万']
        rows = [[c['claim_id'], c['literal']] for c in prose if not c['literal'].startswith('2025')]
        self.own = {'name': '报告里的数', 'headers': ['编号', '数值'], 'rows': rows, 'own': True}

    def run_book(self, ids, replies):
        out = json.loads(
            rcweb.book_next(
                BULLETIN7.encode(), json.dumps(self.start), json.dumps([TABLE7, self.own]), json.dumps(ids), '[]', json.dumps(replies)
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return {f['claim_id']: f for f in out['ok']['result']['findings']}

    def mine(self, *literals):
        return term('报告里的数', '数值', 编号=[self.ids[x] for x in literals])

    def reading(self, cid, add, divide_by=()):
        return {'id': cid, 'reading': 'it', 'kind': 'amount', 'add': add, 'divide_by': list(divide_by), 'convert': None}

    def test_r7_the_report_checked_against_itself(self):
        i = self.ids
        gdp, share, growth, pair, grain = i['5000.0 亿元'], i['56.0%'], i['5.2%'], i['2300.0 亿元'], i['120.4 万']
        first = [
            self.reading(gdp, [self.mine('400.0 亿元', '1799.9 亿元', '2800.0 亿元')]),
            self.reading(share, [self.mine('2800.0 亿元')], [self.mine('5000.0 亿元')]),
            {'id': growth, 'reading': 'growth', 'missing': 'needs last year', 'outside': False},
            self.reading(pair, [self.mine('400.0 亿元', '1799.9 亿元')]),
            self.reading(grain, [term(TABLE7['name'], '产量（万吨）', 品种=['粮食'])]),
        ]
        again = [{'id': growth, 'reading': 'growth', 'missing': 'needs last year', 'outside': False}]
        found = self.run_book([gdp, share, growth, pair, grain], [{'numbers': first}, {'numbers': again}, {'numbers': [first[3]]}])
        # The parts are rounded as written: 400.0 + 1799.9 + 2800.0 is within their rounding of 5000.0.
        self.assertEqual((found[gdp]['verdict'], found[gdp]['warnings']), ('match', ['own_rounding']))
        self.assertEqual(found[share]['verdict'], 'match')
        self.assertEqual((found[grain]['verdict'], found[grain]['book']['add'][0]['table']), ('match', TABLE7['name']))
        self.assertEqual((found[growth]['verdict'], found[growth]['reason_code']), ('unresolved', 'book_external'))
        self.assertEqual((found[pair]['verdict'], found[pair]['reason_code']), ('mismatch', 'value_differs'))

    def test_r7_a_total_above_every_row_is_not_checked(self):
        # Statistical tables often open with 总计 and then list only some of the items: nothing to add up.
        table = {**TABLE7, 'totals': [{'label': '总计', 'cells': ['总计', '245.7'], 'from': 0, 'to': 0}]}
        self.assertEqual(json.loads(rcweb.book_subtotals(json.dumps([table])))['ok'], [])

    def test_r7_a_number_never_uses_itself(self):
        gdp = self.ids['5000.0 亿元']
        itself = self.reading(gdp, [self.mine('5000.0 亿元')])
        found = self.run_book([gdp], [{'numbers': [itself]}, {'numbers': [itself]}])
        self.assertEqual((found[gdp]['verdict'], found[gdp]['reason_code']), ('unresolved', 'book_failed'))

    def test_r7_the_model_is_told_the_report_checks_itself_and_sees_every_number_by_id(self):
        out = json.loads(
            rcweb.book_next(
                BULLETIN7.encode(),
                json.dumps(self.start),
                json.dumps([TABLE7, self.own]),
                json.dumps([self.ids['5000.0 亿元']]),
                '[]',
                '[]',
            )
        )
        sent = json.loads(json.loads(out['ok']['request'])['messages'][0]['content'])
        self.assertIn('note', sent)
        self.assertIn(f'⟦{self.ids["400.0 亿元"]}⟧', sent['report'])
        self.assertNotIn('1799.9', sent['report'])


# A made-up bulletin with a written zero, small numbers that mean different things, and percentage points.
BULLETIN8 = (
    '退款合计 0.00 元。\n\n全年收入 500.00 元。\n\n全年有 3 个台风登陆。\n\n全年新建 3 个园区。\n\n'
    '全年国内生产总值 500.0 亿元。\n\n上年城镇化率为 66.1%。\n\n年末城镇化率为 67.0%，比上年提高 0.9 个百分点。\n\n'
    '其中，全年国内生产总值 500.0 亿元。\n'
)
LEDGER8 = {'name': '收入', 'headers': ['日期', '金额'], 'rows': [['2026-01-02', '300.00'], ['2026-01-09', '180.00']]}


class Round8(TestCase):
    """A real bulletin checked against itself, and the ledger review that stopped with engine_failed: a written 0.00
    made the check of any number that did not agree divide by zero; small numbers matched other numbers that only
    happened to be equal; a change in percentage points was read as three numbers subtracted."""

    def setUp(self):
        self.start = json.loads(rcweb.book_start(BULLETIN8.encode()))
        claims = self.start['claims']
        self.ids = {}
        for c in claims:
            self.ids.setdefault(c['literal'], []).append(c['claim_id'])
        rows = [[c['claim_id'], c['literal']] for c in claims]
        self.own = {'name': '报告里的数', 'headers': ['编号', '数值'], 'rows': rows, 'own': True}

    def run_book(self, ids, replies, tables=None):
        out = json.loads(
            rcweb.book_next(
                BULLETIN8.encode(),
                json.dumps(self.start),
                json.dumps(tables or [LEDGER8, self.own]),
                json.dumps(ids),
                '[]',
                json.dumps(replies),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return {f['claim_id']: f for f in out['ok']['result']['findings']}

    @staticmethod
    def reading(cid, add):
        return {'id': cid, 'reading': 'it', 'kind': 'amount', 'add': add, 'divide_by': [], 'convert': None}

    def mine(self, *ids, sign='plus'):
        return {**term('报告里的数', '数值', 编号=list(ids)), 'sign': sign}

    def test_r8_a_written_zero_never_stops_the_check_of_a_number_that_does_not_agree(self):
        income = self.ids['500.00 元'][0]
        wrong = self.reading(income, [term('收入', '金额')])
        found = self.run_book([income], [{'numbers': [wrong]}, {'numbers': [wrong]}], tables=[LEDGER8])
        self.assertEqual((found[income]['verdict'], found[income]['reason_code']), ('mismatch', 'value_differs'))

    def test_r8_an_equal_number_counts_only_for_the_same_item(self):
        storms, parks = self.ids['3'][0], self.ids['3'][1]
        gdp, again = self.ids['500.0 亿元']
        chance = self.reading(storms, [self.mine(parks)])
        same = self.reading(again, [self.mine(gdp)])
        found = self.run_book([storms, again], [{'numbers': [chance, same]}, {'numbers': [chance]}])
        self.assertEqual(found[again]['verdict'], 'match')
        self.assertNotEqual(found[storms]['verdict'], 'match')

    def test_r8_percentage_points_are_two_rates_or_outside_data(self):
        pp = next(c['claim_id'] for c in self.start['claims'] if '百分点' in c['literal'] or c['literal'] == '0.9')
        now, before = self.ids['67.0%'][0], self.ids['66.1%'][0]
        two = self.reading(pp, [self.mine(now), self.mine(before, sign='minus')])
        self.assertEqual(self.run_book([pp], [{'numbers': [two]}])[pp]['verdict'], 'match')
        three = self.reading(pp, [self.mine(now), self.mine(before, sign='minus'), self.mine(self.ids['3'][0], sign='minus')])
        found = self.run_book([pp], [{'numbers': [three]}, {'numbers': [three]}])[pp]
        self.assertEqual((found['reason_code'], found['book']['missing']), ('book_external', 'needs_two_rates'))

    def test_r8_a_report_checked_against_itself_sends_only_the_paragraphs_around_its_numbers(self):
        long = '\n\n'.join(f'第{k}段文字，没有要核对的内容。' for k in range(60)) + '\n\n' + BULLETIN8
        start = json.loads(rcweb.book_start(long.encode()))
        gdp = next(c['claim_id'] for c in start['claims'] if c['literal'] == '500.0 亿元')
        rows = [[c['claim_id'], c['literal']] for c in start['claims']]
        own = {'name': '报告里的数', 'headers': ['编号', '数值'], 'rows': rows, 'own': True}
        out = json.loads(rcweb.book_next(long.encode(), json.dumps(start), json.dumps([own]), json.dumps([gdp]), '[]', '[]'))
        sent = json.loads(json.loads(out['ok']['request'])['messages'][0]['content'])
        self.assertLess(len(sent['report']), len(long) / 3)
        self.assertIn(f'⟦{gdp}⟧', sent['report'])


def own_table(start):
    return {
        'name': '报告里的数',
        'headers': ['编号', '数值'],
        'rows': [[c['claim_id'], c['literal']] for c in start['claims']],
        'own': True,
    }


class Round10(TestCase):
    """An official bulletin checked against itself: a figure per head divided by the population at the year's end was
    called a mismatch, though such figures use the average over the year; a total worked back from a rounded share
    showed no range. Made-up reports."""

    WITH_CHANGE = '年末常住人口 1000 万人，比上年末减少 20 万人。\n\n全年地区生产总值 5000.0 亿元。\n\n人均地区生产总值 49505 元。\n'
    WITHOUT = '年末常住人口 1000 万人。\n\n全年地区生产总值 5000.0 亿元。\n\n人均地区生产总值 49505 元。\n'
    SHARES = '全年地区生产总值 5000.0 亿元，第一产业增加值 401.2 亿元，占地区生产总值的比重为 8.0%。\n\n第三产业占比 60.0%，第三产业增加值 2800.0 亿元。\n\n第一产业和第三产业增加值共 3300.0 亿元。\n'

    def check(self, text, readings):
        start = json.loads(rcweb.book_start(text.encode()))
        ids = {c['literal']: c['claim_id'] for c in start['claims']}
        own = own_table(start)
        mine = lambda *lits: term('报告里的数', '数值', 编号=[ids[x] for x in lits])  # noqa: E731
        numbers = [
            {
                'id': ids[lit],
                'reading': 'it',
                'kind': 'amount',
                'add': [mine(*add)],
                'divide_by': [mine(*by)] if by else [],
                'convert': None,
            }
            for lit, add, by in readings
        ]
        out = json.loads(
            rcweb.book_next(
                text.encode(),
                json.dumps(start),
                json.dumps([own]),
                json.dumps([n['id'] for n in numbers]),
                '[]',
                json.dumps([{'numbers': numbers}] * 3),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return ids, {f['claim_id']: f for f in out['ok']['result']['findings']}

    def test_r10_a_figure_per_head_uses_the_average_population(self):
        ids, found = self.check(self.WITH_CHANGE, [('49505 元', ['5000.0 亿元'], ['1000 万'])])
        f = found[ids['49505 元']]
        self.assertEqual(f['verdict'], 'match')
        self.assertEqual((f['book']['per_capita']['change'], f['book']['per_capita']['direction']), ('20 万', '减少'))

    def test_r10_without_the_change_a_figure_per_head_has_no_verdict(self):
        ids, found = self.check(self.WITHOUT, [('49505 元', ['5000.0 亿元'], ['1000 万'])])
        f = found[ids['49505 元']]
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_per_capita'))

    def test_r10_only_an_unambiguous_reading_calls_a_number_wrong(self):
        ids, found = self.check(
            self.SHARES,
            [
                ('5000.0 亿元', ['401.2 亿元'], ['8.0%']),
                ('60.0%', ['2800.0 亿元'], ['5000.0 亿元']),
                ('3300.0 亿元', ['401.2 亿元', '2800.0 亿元'], None),
            ],
        )
        gdp, share, pair = found[ids['5000.0 亿元']], found[ids['60.0%']], found[ids['3300.0 亿元']]
        # Worked back from a share written to one place: within that rounding, with the range and what limits it.
        self.assertEqual((gdp['verdict'], gdp['book']['range']['coarse']), ('match', '8.0%'))
        self.assertIn('own_rounding', gdp['warnings'])
        # A share that does not come out: the basis may differ; no verdict, never a mismatch.
        self.assertEqual((share['verdict'], share['reason_code']), ('unresolved', 'book_own_unclear'))
        # Parts that do not add up to the total written: that is a mismatch.
        self.assertEqual(pair['verdict'], 'mismatch')


class Round11(TestCase):
    """A text report with one CSV: the page took it to the single-table check, whose readings cannot add up rows over
    two group columns, divide by a total no row holds, add two columns, average or compare totals; every such number
    was left with no reading. It now goes to the workbook check, like the same data in an xlsx. Made-up data."""

    SALES = {
        'name': 'sales.csv',
        'headers': ['月份', '果园', '品种', '线上（元）', '门店（元）', '订单数'],
        'rows': [
            ['2026-07', '甲园', '苹果', '1200', '800', '50'],
            ['2026-07', '甲园', '梨', '600', '400', '30'],
            ['2026-07', '乙园', '苹果', '900', '700', '40'],
            ['2026-07', '乙园', '梨', '300', '500', '20'],
            ['2026-08', '甲园', '苹果', '1500', '900', '60'],
            ['2026-08', '甲园', '梨', '700', '300', '35'],
            ['2026-08', '乙园', '苹果', '1100', '600', '45'],
            ['2026-08', '乙园', '梨', '500', '400', '25'],
        ],
    }
    REPORT = (
        '示例果园 8月简报（编造数据）\n\n'
        '8月两园线上销售额合计 3,800 元，比7月增长 26.7%。其中乙园线上 1,650 元。\n\n'
        '苹果占8月线上销售额的 68.4%。\n\n'
        '8月线上和门店销售额共 6,000 元，共 165 单，平均每单 36.36 元。\n'
    )

    def test_r11_totals_shares_averages_and_changes_against_one_csv(self):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        ids = {c['literal']: c['claim_id'] for c in start['claims']}
        t = lambda column, sign='plus', **f: term('sales.csv', column, sign, **f)  # noqa: E731
        aug, jul = {'月份': '2026-08'}, {'月份': '2026-07'}
        online, shop, orders = '线上（元）', '门店（元）', '订单数'
        readings = {
            # every row of a month, over both group columns
            '3,800 元': ('amount', [t(online, **aug)], []),
            # the change of that total
            '26.7%': ('change', [t(online, **aug), t(online, 'minus', **jul)], [t(online, **jul)]),
            # one orchard over both kinds; the report is wrong here (1,600)
            '1,650 元': ('amount', [t(online, **aug, 果园='乙园')], []),
            # a share with no total row: the month's total is the divisor
            '68.4%': ('amount', [t(online, **aug, 品种='苹果')], [t(online, **aug)]),
            # two columns added
            '6,000 元': ('amount', [t(online, **aug), t(shop, **aug)], []),
            '165': ('amount', [t(orders, **aug)], []),
            # an average: two columns over a third
            '36.36 元': ('amount', [t(online, **aug), t(shop, **aug)], [t(orders, **aug)]),
        }
        numbers = [
            {'id': ids[lit], 'reading': 'it', 'kind': kind, 'add': add, 'divide_by': by, 'convert': None}
            for lit, (kind, add, by) in readings.items()
        ]
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(start),
                json.dumps([self.SALES]),
                json.dumps([n['id'] for n in numbers]),
                '[]',
                json.dumps([{'numbers': numbers}] * 3),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        found = {f['claim_id']: f['verdict'] for f in out['ok']['result']['findings']}
        verdicts = {lit: found[ids[lit]] for lit in readings}
        self.assertEqual(verdicts, {**{lit: 'match' for lit in readings}, '1,650 元': 'mismatch'})


class Round12(TestCase):
    """A summary of published tables (made-up): its rows name "Housing" and "Total spending", while the data table writes
    "4. Housing" and "Total spending(5)", and states its unit on a line above the column names. Only values the report
    named were listed, so the model could not see these rows and had to guess their exact labels."""

    TABLE = {
        'name': 'Table_3',
        'title': ['Table 3 Spending by service', '£ billion'],
        'headers': ['#1', '2023-24', '2024-25'],
        'rows': [
            ['1. General public services', '120.4', '125.9'],
            ['2. Defence(1)', '55.2', '58.6'],
            ['4. Housing', '201.3', '210.8'],
            ['of which: hospitals', '150.2', '155.1'],
            ['Total spending(5)', '376.9', '395.3'],
        ],
    }
    REPORT = 'Spending by function\n\n£ billion\n\n\t2023-24\t2024-25\n\nHousing\t201.3\t210.8\n\nTotal spending\t376.9\t395.3\n'

    def test_r12_label_core(self):
        self.assertEqual(
            [
                rcbook.label_core(v)
                for v in ['4. Housing', 'Total spending(5)', 'transport (3), (4)', 'Defence [note 2]', 'of which: hospitals']
            ],
            ['Housing', 'Total spending', 'transport', 'Defence', 'of which: hospitals'],
        )

    def test_r12_rows_the_report_names_are_listed_with_the_title(self):
        table = rcbook.Table(self.TABLE)
        described = table.describe(self.REPORT, 15)
        self.assertEqual(described['title'], ['Table 3 Spending by service', '£ billion'])
        labels = next(c for c in described['columns'] if c['type'] == 'text')['values']
        self.assertEqual(labels, ['4. Housing', 'Total spending(5)'])

    def test_r12_a_row_found_by_its_label_is_checked(self):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        ids = {c['literal']: c['claim_id'] for c in start['claims']}
        reading = lambda lit, label, year: {  # noqa: E731
            'id': ids[lit],
            'reading': 'it',
            'kind': 'amount',
            'add': [
                {'sign': 'plus', 'table': 'Table_3', 'function': 'sum', 'column': year, 'filters': [{'column': '#1', 'values': [label]}]}
            ],
            'divide_by': [],
            'convert': None,
        }
        numbers = [reading('201.3', '4. Housing', '2023-24'), reading('395.3', 'Total spending(5)', '2024-25')]
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(start),
                json.dumps([self.TABLE]),
                json.dumps([n['id'] for n in numbers]),
                '[]',
                json.dumps([{'numbers': numbers}]),
            )
        )
        found = {f['claim_id']: f['verdict'] for f in out['ok']['result']['findings']}
        self.assertEqual([found[n['id']] for n in numbers], ['match', 'match'])


class Round13(TestCase):
    """A summary of published tables (made-up). One figure is written with the wrong sign: the model read it once with
    plus and once with minus alone, two different values, so it was called uncertain instead of 符号不同. A share of
    GDP comes from a table whose unit line says per cent, whose cells have no % sign, so the reading was refused."""

    TABLE = {
        'name': 'Table_2',
        'title': ['Table 2 Spending by service', '£ billion'],
        'headers': ['#1', '2023-24'],
        'rows': [['1. Defence(1)', '46.7'], ['2. Housing', '33.9'], ['Total spending(2)', '80.6']],
    }
    SHARE = {
        'name': 'Table_2b',
        'title': ['Table 2b Spending as a per cent of GDP', 'per cent'],
        'headers': ['#1', '2023-24'],
        'rows': [['1. Defence(1)', '1.9'], ['Total spending(2)', '3.4']],
    }
    REPORT = '\t2023-24\n\nDefence\t-46.7\n\nHousing\t33.9\n\nTotal spending, per cent of GDP\t3.4%\n'

    def run_book(self, replies):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        ids = {c['literal']: c['claim_id'] for c in start['claims']}
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(start),
                json.dumps([self.TABLE, self.SHARE]),
                json.dumps([ids['-46.7'], ids['3.4%']]),
                '[]',
                json.dumps([{'numbers': [r(ids) for r in reply]} for reply in replies]),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        found = {f['claim_id']: f for f in out['ok']['result']['findings']}
        return found[ids['-46.7']], found[ids['3.4%']]

    @staticmethod
    def reading(literal, table, row, sign='plus'):
        return lambda ids: {
            'id': ids[literal],
            'reading': 'it',
            'kind': 'amount',
            'add': [{'sign': sign, 'table': table, 'function': 'sum', 'column': '2023-24', 'filters': [{'column': '#1', 'values': [row]}]}],
            'divide_by': [],
            'convert': None,
        }

    def test_r13_a_wrong_sign_read_both_ways_is_still_called_wrong(self):
        share = self.reading('3.4%', 'Table_2b', 'Total spending(2)')
        first = [self.reading('-46.7', 'Table_2', '1. Defence(1)'), share]
        # The second, fresh reading takes the figure with minus alone, to agree with the minus the report writes.
        second = [self.reading('-46.7', 'Table_2', '1. Defence(1)', sign='minus')]
        defence, gdp = self.run_book([first, second])
        self.assertEqual((defence['verdict'], defence['reason_code']), ('mismatch', 'sign_differs'))
        self.assertEqual((gdp['verdict'], gdp['reason_code']), ('match', 'consistent'))

    def test_r13_minus_alone_is_never_a_way_to_agree(self):
        alone = [self.reading('-46.7', 'Table_2', '1. Defence(1)', sign='minus'), self.reading('3.4%', 'Table_2b', 'Total spending(2)')]
        defence, _ = self.run_book([alone, [alone[0]]])
        self.assertEqual((defence['verdict'], defence['reason_code']), ('mismatch', 'sign_differs'))


class Round14(TestCase):
    """A ledger (made-up): Chinese headings and notes, rows of products with long English names, and a removal detail.
    The English rules read "1,250件" as 1, so a heading gave a number 1 that was matched to the total in thousands. A
    count of cleared stock was read once over the saleable rows (one filter too few) and once over the clearance
    orders, which gives the reported number: called uncertain, though the second reading found it in the tables."""

    NAMES = ' '.join(['Soft Bristle Toothbrush for Small Dogs, Gentle Daily Care, Curved Handle, Easy Grip'] * 3)
    REPORT = (
        '一、买家退货 1,250件（US/CA 1,240件 + AU 10件）\n\n'
        '（一）退回明细\n\n第一部分 处理\n\n'
        '处理情况\t数量\n\n清算·可售\t743\n\n' + f'K-1\t{NAMES}\t1\n\nK-2\t{NAMES}\t2\n\nK-3\t{NAMES}\t3\n\n'
    )
    TABLE = {
        'name': '移除订单',
        'headers': ['订单类型', '库存属性', '发货数量'],
        'rows': [['清算', '可售', '300'], ['清算', '可售', '443'], ['退回', '可售', '5'], ['退回', '不可售', '12']],
    }

    def test_r14_pieces_of_a_number_and_no_ordinals(self):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        units = self.REPORT.encode('utf-16-le')
        head = [c for c in start['claims'] if units[: 2 * c['location']['start']].decode('utf-16-le').count('\n') == 0]
        # The English rules leave a piece of each number with thousands separators (site/src/lib/noise.ts drops it:
        # a digit and a comma before it, or a comma and three digits after); an ordinal is never a number.
        self.assertEqual([c['literal'] for c in head], ['1', '1'])
        for c in head:
            after = units[2 * c['location']['end'] :].decode('utf-16-le')
            self.assertRegex(after, r'^,\d{3}(?!\d)')
        lines = [units[: 2 * c['location']['start']].decode('utf-16-le').count('\n') for c in start['claims']]
        self.assertFalse({2, 4} & set(lines))

    def run_book(self, replies):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        cid = next(c['claim_id'] for c in start['claims'] if c['literal'] == '743')
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(start),
                json.dumps([self.TABLE]),
                json.dumps([cid]),
                '[]',
                json.dumps([{'numbers': [{**r, 'id': cid}]} for r in replies]),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return next(f for f in out['ok']['result']['findings'] if f['claim_id'] == cid)

    @staticmethod
    def reading(**filters):
        return {
            'reading': 'cleared',
            'kind': 'amount',
            'add': [
                {
                    'sign': 'plus',
                    'table': '移除订单',
                    'function': 'sum',
                    'column': '发货数量',
                    'filters': [{'column': c, 'values': [v]} for c, v in filters.items()],
                }
            ],
            'divide_by': [],
            'convert': None,
        }

    def test_r14_a_second_reading_that_gives_the_number_is_a_match(self):
        found = self.run_book([self.reading(库存属性='可售'), self.reading(订单类型='清算')])
        self.assertEqual((found['verdict'], found['reason_code']), ('match', 'consistent'))
        self.assertEqual(found['book']['add'][0]['filters'], [{'column': '订单类型', 'values': ['清算']}])

    def test_r14_two_readings_that_differ_and_miss_stay_uncertain(self):
        found = self.run_book([self.reading(库存属性='可售'), self.reading()])
        self.assertEqual((found['verdict'], found['reason_code']), ('unresolved', 'book_unclear'))
        # Two readings that agree on another number: a mismatch.
        found = self.run_book([self.reading(库存属性='可售'), self.reading(库存属性='可售')])
        self.assertEqual((found['verdict'], found['reason_code']), ('mismatch', 'value_differs'))


class Round15(TestCase):
    """A ledger (made-up) whose last section says its figures come from another system and a person's confirmation.
    No table holds them, so the model's tries failed and the number was shown as 没能算出 (to be confirmed). The model
    now says the source is outside, and the number needs outside data."""

    REPORT = '三、清算（来源：订单表）\n\n清算\t743\n\n四、本地部分（来源：外部系统/业务确认）\n\n本地抽检不良\t0\t本批免抽检\n'
    TABLE = Round14.TABLE

    def run_book(self, replies):
        start = json.loads(rcweb.book_start(self.REPORT.encode()))
        cid = next(c['claim_id'] for c in start['claims'] if c['literal'] == '0')
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(start),
                json.dumps([self.TABLE]),
                json.dumps([cid]),
                '[]',
                json.dumps([{'numbers': [{**r, 'id': cid}]} for r in replies]),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return next(f for f in out['ok']['result']['findings'] if f['claim_id'] == cid)

    def test_r15_a_figure_from_outside_the_workbook_needs_outside_data(self):
        outside = {'reading': '本地抽检不良', 'missing': '来自外部系统和业务确认，表里没有本地抽检的数据', 'outside': True}
        found = self.run_book([outside])
        self.assertEqual((found['verdict'], found['reason_code']), ('unresolved', 'book_external'))
        self.assertTrue(found['book']['outside'])

    def test_r15_a_missing_calculation_is_still_one(self):
        # The tables should hold it and the model found no way: no outside source named, still 没找到算法.
        missing = {'reading': '本地抽检不良', 'missing': '表里没有抽检结果这一列', 'outside': False}
        found = self.run_book([missing, missing])
        self.assertEqual((found['verdict'], found['reason_code']), ('unresolved', 'book_missing'))
        self.assertNotIn('outside', found['book'])

    def test_r16_a_calculation_made_up_when_asked_again_does_not_replace_the_answer(self):
        # Not said to be from outside, asked again, a calculation whose filter value no column holds: still 没找到算法,
        # never 没能算出; and a filter that keeps no rows never makes a 0 agree.
        missing = {'reading': '本地抽检不良', 'missing': '表里没有抽检结果这一列', 'outside': False}
        for made_up in ({'订单类型': '本地'}, {'订单类型': '清算', '库存属性': '不可售'}):
            tried = Round14.reading(**made_up)
            found = self.run_book([missing, tried])
            self.assertEqual((found['verdict'], found['reason_code']), ('unresolved', 'book_missing'))


class Round17(TestCase):
    """A bulletin printed from a web page (made-up) lost the words before a figure per head at the edge of the paper.
    The program tells a figure per head by those words, so it divided by the population at the year's end and the
    figure had no verdict, though the report states the change in population. The model's reading says per head."""

    CUT = '全年地区生产总值 5000.0 亿元。\n\n年末常住人口 1000 万人，比上年末减少 20 万人。\n\n全年经济稳定，增长较快⟨…⟩总值 49505 元。\n'
    NO_CHANGE = '全年地区生产总值 5000.0 亿元。\n\n年末常住人口 1000 万人。\n\n全年经济稳定，增长较快⟨…⟩总值 49505 元。\n'

    def check(self, text, reading):
        start = json.loads(rcweb.book_start(text.encode()))
        ids = {c['literal']: c['claim_id'] for c in start['claims']}
        mine = lambda lit: term('报告里的数', '数值', 编号=[ids[lit]])  # noqa: E731
        number = {
            'id': ids['49505 元'],
            'reading': reading,
            'kind': 'amount',
            'add': [mine('5000.0 亿元')],
            'divide_by': [mine('1000 万')],
            'convert': None,
        }
        out = json.loads(
            rcweb.book_next(
                text.encode(),
                json.dumps(start),
                json.dumps([own_table(start)]),
                json.dumps([number['id']]),
                '[]',
                json.dumps([{'numbers': [number]}] * 3),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        f = next(f for f in out['ok']['result']['findings'] if f['claim_id'] == number['id'])
        return f['verdict'], f['reason_code']

    def test_r17_a_figure_per_head_by_its_reading_uses_the_derived_average(self):
        # 5000.0 亿 / ((1000 + 1020) / 2 万) = 49504.95: agrees.
        self.assertEqual(self.check(self.CUT, '人均地区生产总值'), ('match', 'consistent'))
        # Read as a plain division by the year-end population it does not come out, and that is no verdict either way.
        self.assertEqual(self.check(self.CUT, '地区生产总值除以人口'), ('unresolved', 'book_own_unclear'))

    def test_r17_without_the_change_the_average_needs_outside_data(self):
        self.assertEqual(self.check(self.NO_CHANGE, '人均地区生产总值'), ('unresolved', 'book_per_capita'))


class Round18(TestCase):
    """A census report (made-up) gives each level with its change since an earlier year and the rate of that change.
    The rate is the change divided by the earlier level, the level less the change (plus it for a fall)."""

    TEXT = (
        '全国共有门店2400.0万个，比2018年末增加400.0万个，增长20.0%；从业人员1900.0万人，减少100.0万人，下降5.0%。'
        '仓库数量800.0万个，增加120.0万个，增长15.0%。\n'
    )

    def check(self, rate, change, level, sign):
        start = json.loads(rcweb.book_start(self.TEXT.encode()))
        ids = {}
        for c in start['claims']:
            ids.setdefault(c['literal'], c['claim_id'])
        mine = lambda lit, s='plus': {**term('报告里的数', '数值', 编号=[ids[lit]]), 'sign': s}  # noqa: E731
        number = {
            'id': ids[rate],
            'reading': 'growth rate',
            'kind': 'amount',
            'add': [mine(change)],
            'divide_by': [mine(level), mine(change, sign)],
            'convert': None,
        }
        out = json.loads(
            rcweb.book_next(
                self.TEXT.encode(),
                json.dumps(start),
                json.dumps([own_table(start)]),
                json.dumps([number['id']]),
                '[]',
                json.dumps([{'numbers': [number]}] * 3),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        f = next(f for f in out['ok']['result']['findings'] if f['claim_id'] == number['id'])
        return f['verdict'], f['reason_code']

    def test_r18_a_rate_is_its_change_over_the_earlier_level(self):
        self.assertEqual(self.check('20.0%', '400.0万', '2400.0万', 'minus'), ('match', 'consistent'))
        self.assertEqual(self.check('5.0%', '100.0万', '1900.0万', 'plus'), ('match', 'consistent'))

    def test_r18_a_rate_that_does_not_follow_is_wrong(self):
        # 120.0 / (800.0 - 120.0) = 17.6%, not 15.0%: two readings agree, so it is a mismatch.
        self.assertEqual(self.check('15.0%', '120.0万', '800.0万', 'minus')[0], 'mismatch')
        # A change from another sentence is not this rate's change: no verdict, as for any other ratio.
        self.assertEqual(self.check('15.0%', '100.0万', '800.0万', 'minus'), ('unresolved', 'book_own_unclear'))


class Round19(TestCase):
    """A census report (made-up) gives levels by region with their share of the total stated earlier. The program
    works such a share out itself; the level and the total of a share or a rate that agrees agree with it; a reading
    across a line a printed page cut off gets no verdict."""

    TEXT = (
        '（一）门店情况。全国共有连锁门店2400.0万个，比2018年末增加400.0万个，增长20.0%；仓库800.0万个。\n\n'
        '按区域分，东部地区连锁门店1200.0万个，占50.0%；西部地区600.0万个，占25.0%；北部地区300.0万个，占13.0%。\n'
    )
    MISSING = {'reading': '比重', 'missing': '报告没有给出', 'outside': False}

    def run_book(self, text, asked, answer):
        """The findings of the numbers asked about (by literal), each answered by answer(literal, ids) in every call."""
        start = json.loads(rcweb.book_start(text.encode()))
        ids = {}
        for c in start['claims']:
            ids.setdefault(c['literal'], c['claim_id'])
        lit = {v: k for k, v in ids.items()}
        reply = {'numbers': [{'id': ids[x], **answer(x, ids)} for x in asked]}
        out = json.loads(
            rcweb.book_next(
                text.encode(),
                json.dumps(start),
                json.dumps([own_table(start)]),
                json.dumps([ids[x] for x in asked]),
                '[]',
                json.dumps([reply] * 3),
            )
        )
        self.assertTrue(out['ok'].get('done'), out)
        return out['ok']['calls'], {lit[f['claim_id']]: f for f in out['ok']['result']['findings'] if f['claim_id'] in lit}

    def test_r19_a_share_over_the_total_stated_earlier_needs_no_model(self):
        calls, found = self.run_book(self.TEXT, ['50.0%', '25.0%'], lambda x, ids: self.MISSING)
        self.assertEqual(calls, 0)
        for share in ('50.0%', '25.0%'):
            f = found[share]
            self.assertEqual((f['verdict'], f['reason_code']), ('match', 'consistent'))
            self.assertTrue(f['book']['by_program'])
            self.assertEqual(f['book']['divide_by'][0]['literal'], '2400.0万')

    def test_r19_a_share_that_does_not_come_out_is_never_outside_data(self):
        # 300.0 / 2400.0 = 12.5%, not 13.0%. The model says the report lacks it; the program's reading stands in, and a
        # ratio of the report's own numbers that does not come out gets no verdict.
        calls, found = self.run_book(self.TEXT, ['13.0%'], lambda x, ids: self.MISSING)
        self.assertEqual(calls, 2)
        self.assertEqual((found['13.0%']['verdict'], found['13.0%']['reason_code']), ('unresolved', 'book_own_unclear'))

    def test_r19_the_numbers_of_an_agreeing_share_or_rate_agree(self):
        def answer(x, ids):
            if x != '20.0%':
                return self.MISSING
            mine = lambda lit, s='plus': {**term('报告里的数', '数值', 编号=[ids[lit]]), 'sign': s}  # noqa: E731
            return {
                'reading': '增速',
                'kind': 'amount',
                'add': [mine('400.0万')],
                'divide_by': [mine('2400.0万'), mine('400.0万', 'minus')],
                'convert': None,
            }

        _, found = self.run_book(self.TEXT, ['20.0%', '400.0万', '1200.0万', '50.0%', '800.0万'], answer)
        self.assertEqual(found['20.0%']['verdict'], 'match')
        for level, relation in (('400.0万', '20.0%'), ('2400.0万', '20.0%'), ('1200.0万', '50.0%')):
            f = found[level]
            self.assertEqual((f['verdict'], f['warnings'], f['book']['relation']['literal']), ('match', ['in_relation'], relation))
        # Not the input of an agreeing share or rate: what the model said stands.
        self.assertEqual((found['800.0万']['verdict'], found['800.0万']['reason_code']), ('unresolved', 'book_external'))
        # A total used by a share of another sentence is not shown as agreeing with it.
        self.assertNotEqual(found['2400.0万']['book']['relation']['literal'], '50.0%')

    def sum_of_parts(self, text):
        def answer(x, ids):
            mine = lambda lit: term('报告里的数', '数值', 编号=[ids[lit]])  # noqa: E731
            return {'reading': '从业人员', 'kind': 'amount', 'add': [mine('2000.0万'), mine('1000.0万')], 'divide_by': [], 'convert': None}

        return self.run_book(text, ['5000.0万'], answer)[1]['5000.0万']

    def test_r19_a_reading_across_a_cut_line_gets_no_verdict(self):
        cut = '全国从业人员5000.0万人，比上年末⟨…⟩\n\n人员1000.0万人。第一产业从业人员2000.0万人；第二产业从业人员2500⟨…⟩\n'
        f = self.sum_of_parts(cut)
        self.assertEqual((f['verdict'], f['reason_code'], f['book'].get('clipped')), ('unresolved', 'book_own_unclear', True))
        # The same reading with nothing cut off is a mismatch: 2000.0 + 1000.0 is not 5000.0.
        whole = '全国从业人员5000.0万人，其中第一产业从业人员2000.0万人，其他人员1000.0万人。\n'
        self.assertEqual(self.sum_of_parts(whole)['verdict'], 'mismatch')


class Round22(TestCase):
    """A rate of change written after its level and the change in it, in one clause (made-up figures): the program
    works it out itself, whatever reading the model gives, even when a later clause of the sentence runs into a line a
    printed page cut off."""

    run_book = Round19.run_book
    TEXT = '第二产业从业人员1640.0万人，减少80.0万人，下降4.7%；第三产业从业人员2600⟨…⟩\n\n个体户从业人员1500.0万人。\n'

    def level_only(self, rate, change, level):
        """The model's reading of the rate: the change over the level now (80.0 / 1640.0 = 4.9%, not 4.7%)."""

        def answer(x, ids):
            mine = lambda lit: term('报告里的数', '数值', 编号=[ids[lit]])  # noqa: E731
            return {'reading': '降幅', 'kind': 'amount', 'add': [mine(change)], 'divide_by': [mine(level)], 'convert': None}

        return answer

    def test_r22_a_rate_is_worked_out_from_its_own_clause(self):
        # 80.0 / (1640.0 + 80.0) = 4.65%, written 4.7%: settled by the program, the model not asked.
        calls, found = self.run_book(self.TEXT, ['4.7%'], self.level_only('4.7%', '80.0万', '1640.0万'))
        f = found['4.7%']
        self.assertEqual((calls, f['verdict'], f['reason_code'], f['book'].get('by_program')), (0, 'match', 'consistent', True))
        self.assertEqual([t['literal'] for t in f['book']['divide_by']], ['1640.0万', '80.0万'])

    def test_r22_a_rise_divides_by_the_level_less_the_change(self):
        text = '门店数量2400.0万个，增加400.0万个，增长20.0%；仓库8⟨…⟩\n'
        calls, found = self.run_book(text, ['20.0%'], self.level_only('20.0%', '400.0万', '2400.0万'))
        self.assertEqual((calls, found['20.0%']['verdict'], found['20.0%']['book'].get('by_program')), (0, 'match', True))

    def test_r22_a_cut_in_its_own_clause_or_another_direction_is_left_to_the_model(self):
        for text in (
            '第二产业从业人员1640.0万人，减少80.0万人，下⟨…⟩\n\n降4.7%；第三产业2600.0万人。\n',
            '第二产业从业人员1640.0万人，增加80.0万人，下降4.7%；第三产业2600.0万人。\n',
        ):
            calls, found = self.run_book(text, ['4.7%'], self.level_only('4.7%', '80.0万', '1640.0万'))
            self.assertEqual(calls, 1, text)
            self.assertFalse(found['4.7%']['book'].get('by_program'), text)


class Round23(TestCase):
    """A share worked out from the report's own numbers (made-up figures) that lands on the edge between two roundings
    of its last place gets a reason of its own with the numbers, not the general one; a share a little further off is
    given its calculated value; only one far off keeps the general reason."""

    run_book = Round19.run_book
    MISSING = Round19.MISSING

    def share(self, part, literal):
        text = (
            '全国共有连锁门店2400.0万个。\n\n'
            f'按区域分，东部地区连锁门店1200.0万个，占50.0%；北部地区{part}万个，占{literal}；西部地区600.0万个，占25.0%。\n'
        )
        calls, found = self.run_book(text, ['50.0%', literal, '25.0%'], lambda x, ids: self.MISSING)
        self.assertEqual([found[x]['verdict'] for x in ('50.0%', '25.0%')], ['match', 'match'])
        return found[literal]

    def test_r23_a_share_on_the_edge_of_rounding_says_so_with_its_numbers(self):
        # 428.5 / 2400.0 = 17.854%: half up 17.9%, the report 17.8% (17.85% first, then half to even).
        f = self.share('428.5', '17.8%')
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_own_rounding'))
        self.assertEqual(
            f['book']['boundary'], {'value': '17.854%', 'rounded': '17.9%', 'reported': '17.8%', 'step': '17.85%', 'how': 'half_even'}
        )

    def test_r23_the_other_side_of_the_edge_rounded_half_up_in_two_steps(self):
        # 428.3 / 2400.0 = 17.846%: half up 17.8%, the report 17.9% (17.85% first, then half up).
        f = self.share('428.3', '17.9%')
        self.assertEqual((f['verdict'], f['reason_code']), ('unresolved', 'book_own_rounding'))
        self.assertEqual((f['book']['boundary']['value'], f['book']['boundary']['how']), ('17.846%', 'half_up'))

    def test_r23_off_by_less_than_a_unit_gives_the_value_far_off_keeps_the_general_reason(self):
        # 429.0 / 2400.0 = 17.875%: past the edge, within one unit of 17.8%.
        near = self.share('429.0', '17.8%')
        self.assertEqual((near['reason_code'], near['book'].get('near')), ('book_own_unclear', {'value': '17.875%', 'reported': '17.8%'}))
        # 408.0 / 2400.0 = 17.0%, written 17.8%: far off.
        far = self.share('408.0', '17.8%')
        self.assertEqual((far['reason_code'], 'near' in far['book'], 'boundary' in far['book']), ('book_own_unclear', False, False))
