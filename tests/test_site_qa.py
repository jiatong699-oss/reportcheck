"""Questions about a checked report (site/engine-py/rcqa.py): where a number comes from, how it is calculated, the
report text, the data, and other reports on this device, through tool calls. The model is scripted; no network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcqa  # noqa: E402
from test_site_book import REPAIRS, RETURNS, TABLES  # noqa: E402
import rcweb  # noqa: E402
from reportcheck.common import CheckError  # noqa: E402


def turn(*calls):
    """One reply as the API returns it: thinking first, then the tool calls."""
    used = [{'type': 'tool_use', 'id': f'toolu_{i}', 'name': name, 'input': given} for i, (name, given) in enumerate(calls)]
    return [{'type': 'thinking', 'thinking': '', 'signature': 'c2ln'}, *used]


class ReportQuestionTests(TestCase):
    def setUp(self):
        sample = json.loads((ROOT / 'site/src/samples/samples.json').read_bytes())['samples'][0]
        self.csv, self.text, self.contract = sample['csv'].encode(), sample['report'].encode(), json.dumps(sample['contract'])
        self.result = rcweb.run(self.csv, self.text, self.contract)
        self.others = json.dumps(
            [{'title': 'Annual services review', 'claims': 7, 'match': 7, 'mismatch': 0, 'unresolved': 0, 'mismatches': []}]
        )

    def ask(self, turns, question='Where does 720 come from?', focus=''):
        out = json.loads(rcweb.ask_next(self.csv, self.text, self.contract, self.result, focus, question, json.dumps(turns), self.others))
        self.assertIn('ok', out, out)
        return out['ok']

    def env(self):
        from reportcheck.parser import dataset, report

        return rcqa.ReportEnv(
            dataset(self.csv), json.loads(self.contract), json.loads(self.result), None, 'q', report(self.text), json.loads(self.others)
        )

    def test_where_a_number_comes_from(self):
        out = self.env().find_value('720')
        self.assertEqual(
            [(c['line'], c['column'], c['row']) for c in out['cells']], [(5, 'orders', {'region': 'Coastal', 'quarter': 'Q2'})]
        )
        self.assertEqual(self.env().find_value('$480,000')['cells'][0]['row'], {'region': 'Central', 'quarter': 'Q2'})
        self.assertEqual(self.env().find_value('999999')['count'], 0)

    def test_totals_means_and_counts_are_computed_by_code(self):
        env = self.env()
        total = env.aggregate('sum', 'orders', [{'column': 'quarter', 'value': 'Q2'}])
        self.assertEqual((total['value'], total['rows_used'], total['lines']), ('2635', 3, [3, 5, 7]))
        self.assertEqual(env.aggregate('mean', 'revenue_usd', [{'column': 'region', 'value': 'coastal'}])['value'], '95000')
        self.assertEqual(env.aggregate('count', 'orders', [])['value'], '6')
        self.assertEqual(env.aggregate('max', 'nope', [])['error'], 'unknown_column')

    def test_arithmetic_is_exact(self):
        env = self.env()
        self.assertEqual(env.calc('(480,000 - 400,000) / 400,000 * 100')['value'], '20')
        self.assertEqual(env.calc('264 + 162 - 420')['value'], '6')
        self.assertEqual(env.calc('1 / 3')['value'], '≈0.333333')
        self.assertEqual(env.calc('12.5% × 8')['value'], '1')
        self.assertEqual(env.calc('1 / 0')['error'], 'calc_division_by_zero')
        self.assertEqual(env.calc('2 ** 3')['error'], 'calc_invalid')
        self.assertEqual(env.calc('import os')['error'], 'calc_invalid')

    def test_report_text_and_other_reports(self):
        env = self.env()
        passages = env.search_report('coastal')['passages']
        self.assertTrue(passages and all('coastal' in p['text'].lower() for p in passages))
        self.assertTrue(any(p['claims'] for p in passages))
        self.assertEqual(env.other_checks()['checks'][0]['title'], 'Annual services review')

    def test_the_first_request_offers_the_tools(self):
        first = json.loads(self.ask([])['request'])
        self.assertEqual(first['system'], rcqa.SYSTEM)
        self.assertEqual([t['name'] for t in first['tools']], list(rcqa.TOOLS))
        self.assertTrue(all(t['strict'] and t['input_schema']['additionalProperties'] is False for t in first['tools']))
        self.assertNotIn('tool_choice', first)
        self.assertEqual(json.loads(first['messages'][0]['content'])['other_checks_on_this_device'], 1)
        self.assertTrue(all(hasattr(rcqa.ReportEnv, name) for name in rcqa.TOOLS if name not in rcqa.FINAL))

    def test_several_tools_in_one_turn_are_answered_together(self):
        first = turn(
            ('find_value', {'number': '720'}), ('aggregate', {'operation': 'sum', 'column': 'orders', 'filters': []}), ('overview', {})
        )
        out = self.ask([first])
        question, reply, results = json.loads(out['request'])['messages']
        self.assertEqual((question['role'], reply), ('user', {'role': 'assistant', 'content': first}))
        self.assertEqual([r['tool_use_id'] for r in results['content']], [b['id'] for b in first if b['type'] == 'tool_use'])
        self.assertEqual(json.loads(results['content'][0]['content'])['cells'][0]['line'], 5)
        self.assertEqual([h['call']['action'] for h in out['history']], ['find_value', 'aggregate', 'overview'])

    def test_a_conversation_only_grows(self):
        """The model's thinking is valid only after exactly the messages it was written for."""
        turns = [turn(('rows', {'filters': [{'value': 'Q2', 'column': 'quarter'}]})), turn(('overview', {})), turn(('other_checks', {}))]
        before = None
        for n in range(len(turns) + 1):
            body = self.ask(turns[:n])['request']
            grown = body[: body.rindex(']}')]
            self.assertTrue(before is None or grown.startswith(before))
            before = grown
        self.assertIn('{"value":"Q2","column":"quarter"}', before)  # key order as received

    def test_the_answer_may_cite_only_lines_a_tool_showed(self):
        answer = ('answer', {'text': 'Line 5, orders, Coastal Q2.', 'claims': [], 'lines': [5]})
        unseen = self.ask([turn(answer)])
        self.assertEqual(unseen['history'][-1]['result']['error'], 'cited_lines_not_seen')
        result = json.loads(unseen['request'])['messages'][-1]['content'][0]
        self.assertTrue(result['is_error'])
        # Looked up and cited in one turn: the model had not seen the line when it wrote the answer.
        self.assertNotIn('done', self.ask([turn(('find_value', {'number': '720'}), answer)]))
        done = self.ask([turn(('find_value', {'number': '720'})), turn(answer)])
        self.assertEqual((done['done'], done['calls'], done['answer']['lines']), (True, 2, [5]))

    def test_unusable_calls_come_back_as_errors(self):
        out = self.ask([turn(('rows', {'filters': 'Q2'}), ('drop_table', {}), ('calc', {'expression': '1/0'}))])
        self.assertEqual([h['result']['error'] for h in out['history']], ['invalid_input', 'unknown_tool', 'calc_division_by_zero'])
        for bad in ({'action': 'overview'}, [], [{'type': 'tool_use', 'name': 'overview'}]):
            reply = rcweb.ask_next(self.csv, self.text, self.contract, self.result, '', 'q', json.dumps([bad]), self.others)
            self.assertEqual(json.loads(reply), {'error': 'invalid_model_response_schema'})

    def test_plain_text_is_asked_to_use_the_answer_tool_and_the_turns_end(self):
        text = [{'type': 'text', 'text': 'It comes from line 5.'}]
        self.assertEqual(json.loads(self.ask([text])['request'])['messages'][-1]['content'], [{'type': 'text', 'text': rcqa.NO_CALL}])
        last = json.loads(self.ask([text] * (rcqa.MAX_TURNS - 1))['request'])
        self.assertEqual(last['messages'][-1]['content'][-1]['text'], rcqa.LAST_TURN)
        over = self.ask([text] * rcqa.MAX_TURNS)
        self.assertEqual((over['done'], over['answer'], over['calls']), (True, None, rcqa.MAX_TURNS))

    def test_only_numbers_the_rules_could_not_map_are_checked_again(self):
        findings = json.loads(self.result)['findings']
        open_ids = [f['claim_id'] for f in findings if f['reason_code'] == 'mapping_ambiguous']
        settled = next(f['claim_id'] for f in findings if f['verdict'] == 'match')
        refused = self.ask([turn(('recheck', {'text': 'x', 'claims': [settled]}))])
        self.assertEqual(refused['history'][-1]['result']['error'], 'recheck_needs_mapping_ambiguous_claims')
        done = self.ask([turn(('recheck', {'text': 'x', 'claims': [settled, *open_ids]}))])
        self.assertEqual((done['answer']['kind'], done['answer']['claims']), ('recheck', open_ids))

    def test_reading_stops_before_the_relay_limit(self):
        everything = turn(*[('overview', {}), ('rows', {'filters': []}), ('search_report', {'text': 'e'}), ('other_checks', {})] * 6)
        out = self.ask([everything] * (rcqa.MAX_TURNS - 1))
        self.assertEqual(out['history'][-1]['result']['error'], 'reading_limit_reached_answer_now')
        self.assertLess(len(out['request']), 96000)

    def test_question_is_required(self):
        with self.assertRaises(CheckError):
            rcqa.ReportEnv({'rows': []}, json.loads(self.contract), json.loads(self.result), None, ' ')


class WorkbookQuestionTests(TestCase):
    """A table made from raw data, checked against it: what a number is made of, from every table."""

    REPORT = 'Workshop 2026\n\nRepairs\tPaid fees\n\n120\t$3,640.00\n'

    def setUp(self):
        self.result = json.loads(rcweb.book_start(self.REPORT.encode()))
        self.ids = {c['literal']: c['claim_id'] for c in self.result['claims']}
        add = [
            {'sign': 'plus', 'table': 'Repairs', 'function': 'sum', 'column': 'Fee', 'filters': [{'column': 'Outcome', 'values': ['paid']}]}
        ]
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(),
                json.dumps(self.result),
                json.dumps(TABLES),
                json.dumps([self.ids['$3,640.00']]),
                '[]',
                json.dumps(
                    [
                        {
                            'numbers': [
                                {
                                    'id': self.ids['$3,640.00'],
                                    'reading': 'paid fees',
                                    'kind': 'amount',
                                    'add': add,
                                    'divide_by': [],
                                    'convert': None,
                                }
                            ]
                        }
                    ]
                ),
            )
        )
        self.result = out['ok']['result']

    def ask(self, turns, question='What is $3,640.00 made of?'):
        out = json.loads(
            rcweb.ask_next(
                b'', self.REPORT.encode(), '{}', json.dumps(self.result), '', question, json.dumps(turns), '[]', json.dumps(TABLES)
            )
        )
        self.assertIn('ok', out, out)
        return out['ok']

    def env(self):
        return rcqa.BookAsk(self.result, TABLES, None, 'q', self.REPORT)

    def test_the_request_offers_the_workbook_tools_and_names_the_tables(self):
        body = json.loads(self.ask([])['request'])
        self.assertEqual(body['system'], rcqa.BOOK_SYSTEM)
        self.assertEqual([t['name'] for t in body['tools']], list(rcqa.BOOK_TOOLS))
        opening = json.loads(body['messages'][0]['content'])
        self.assertEqual(opening['tables'], [{'name': 'Repairs', 'rows': 120}, {'name': 'Returns', 'rows': 30}])
        self.assertNotIn('45.50', body['messages'][0]['content'])

    def test_evidence_shows_what_a_checked_number_is_made_of(self):
        out = self.env().evidence(self.ids['$3,640.00'])
        self.assertEqual((out['verdict'], out['reading']), ('match', 'paid fees'))
        term = out['add'][0]
        self.assertEqual((term['table'], term['column'], term['rows_used']), ('Repairs', 'Fee', 80))
        self.assertEqual([r['row'] for r in term['first_rows']], list(range(1, rcqa.SHOWN_ROWS + 1)))

    def test_any_number_can_be_worked_out_from_the_tables(self):
        env = self.env()
        out = env.calculate(
            [
                {
                    'sign': 'plus',
                    'table': 'Repairs',
                    'function': 'count',
                    'column': '',
                    'filters': [{'column': 'Outcome', 'values': ['refused']}],
                },
                {
                    'sign': 'plus',
                    'table': 'Returns',
                    'function': 'sum',
                    'column': 'Units',
                    'filters': [{'column': 'Fate', 'values': ['scrapped']}],
                },
            ],
            [],
        )
        self.assertEqual(
            (out['result'], [t['value'] for t in out['add']], [t['rows_used'] for t in out['add']]), ('24', ['15', '9'], [15, 9])
        )
        self.assertIn(('Returns', 22), env.seen)
        self.assertEqual(env.calculate([], [])['error'], 'add_needs_a_term')
        bad = env.calculate([{'sign': 'plus', 'table': 'Nope', 'function': 'count', 'column': '', 'filters': []}], [])
        self.assertEqual(bad['error'], 'unknown_table:Nope')
        self.assertEqual(env.rows('Returns', [{'column': 'Fate', 'values': ['resold']}])['matching_rows'], 21)
        self.assertEqual(env.find_value('45.5')['cells'][0], {'table': 'Repairs', 'row': 1, 'column': 'Fee', 'value': '45.50'})
        self.assertEqual([t['name'] for t in env.tables_()['tables']], ['Repairs', 'Returns'])

    def test_the_answer_may_cite_only_rows_a_tool_showed(self):
        answer = ('answer', {'text': 'Paid repairs, rows 1 to 80 of Repairs.', 'claims': [], 'rows': [{'table': 'Repairs', 'row': 2}]})
        refused = self.ask([turn(answer)])
        self.assertEqual(refused['history'][-1]['result']['error'], 'cited_rows_not_seen')
        done = self.ask([turn(('evidence', {'claim_id': self.ids['$3,640.00']})), turn(answer)])
        self.assertEqual((done['done'], done['answer']['rows']), (True, [{'table': 'Repairs', 'row': 2}]))

    def test_a_long_conversation_stays_under_the_relay_limit(self):
        big = turn(*[('rows', {'table': 'Repairs', 'filters': []}), ('tables', {}), ('overview', {})] * 6)
        out = self.ask([big] * (rcqa.MAX_TURNS - 1))
        self.assertLess(len(out['request']), 96000)


class DifferenceQuestionTests(TestCase):
    """A total that does not agree: the answer can say where the difference may come from, in any table, and cite it."""

    INCOME = [
        {'name': 'Income', 'headers': ['Kind', 'Amount'], 'rows': [['order', '100.00'], ['order', '250.00'], ['refund', '-40.00']]},
        # A sheet of bare numbers, its columns named by position.
        {'name': 'Small items', 'headers': ['#1', '#2'], 'rows': [['fix', '7.25'], ['', '3.10']]},
    ]
    REPORT = 'Order income was 357.25.\n'

    def test_evidence_lists_the_cells_that_may_explain_a_difference(self):
        result = json.loads(rcweb.book_start(self.REPORT.encode()))
        cid = result['claims'][0]['claim_id']
        orders = [
            {'sign': 'plus', 'table': 'Income', 'function': 'sum', 'column': 'Amount', 'filters': [{'column': 'Kind', 'values': ['order']}]}
        ]
        reply = {'numbers': [{'id': cid, 'reading': 'order income', 'kind': 'amount', 'add': orders, 'divide_by': [], 'convert': None}]}
        out = json.loads(
            rcweb.book_next(
                self.REPORT.encode(), json.dumps(result), json.dumps(self.INCOME), json.dumps([cid]), '[]', json.dumps([reply, reply])
            )
        )
        result = out['ok']['result']
        self.assertEqual(result['findings'][0]['verdict'], 'mismatch')
        env = rcqa.BookAsk(result, self.INCOME, None, 'Where is the difference?', self.REPORT)
        seen = env.evidence(cid)['difference']
        self.assertEqual(seen['report_minus_reading'], '7.25')
        self.assertEqual(
            seen['may_come_from'], [{'kind': 'cell', 'cells': [{'table': 'Small items', 'row': 1, 'column': '#2', 'value': '7.25'}]}]
        )
        # The cell evidence showed can be cited in the answer.
        answer = {'text': 'It may come from the 7.25 in Small items.', 'claims': [cid], 'rows': [{'table': 'Small items', 'row': 1}]}
        reply_text, refused = env.final('answer', answer, env.seen)
        self.assertIsNone(refused)
        self.assertEqual(reply_text['rows'], [{'table': 'Small items', 'row': 1}])
