"""Questions about a checked report (site/engine-py/rcqa.py): where a number comes from, how it is calculated, the
report text, the data, and other reports on this device. The model is scripted; no network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcqa  # noqa: E402
import rcweb  # noqa: E402
from reportcheck.common import CheckError  # noqa: E402


class ReportQuestionTests(TestCase):
    def setUp(self):
        sample = json.loads((ROOT / 'site/src/samples/samples.json').read_bytes())['samples'][0]
        self.csv, self.text, self.contract = sample['csv'].encode(), sample['report'].encode(), json.dumps(sample['contract'])
        self.result = rcweb.run(self.csv, self.text, self.contract)
        self.others = json.dumps(
            [{'title': 'Annual services review', 'claims': 7, 'match': 7, 'mismatch': 0, 'unresolved': 0, 'mismatches': []}]
        )

    def ask(self, answers, question='Where does 720 come from?', focus=''):
        out = json.loads(rcweb.ask_next(self.csv, self.text, self.contract, self.result, focus, question, json.dumps(answers), self.others))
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

    def test_the_answer_may_cite_only_lines_a_tool_showed(self):
        first = self.ask([])
        self.assertIn('request', first)
        body = json.loads(first['request'])
        self.assertEqual(body['system'], rcqa.REPORT_SYSTEM)
        self.assertEqual(json.loads(body['messages'][0]['content'])['other_checks_on_this_device'], 1)
        unseen = self.ask([{'action': 'answer', 'text': 'Line 5.', 'claims': [], 'lines': [5]}])
        self.assertEqual(unseen['history'][-1]['result']['error'], 'cited_lines_not_seen')
        done = self.ask(
            [
                {'action': 'find_value', 'number': '720'},
                {'action': 'answer', 'text': 'Line 5, orders, Coastal Q2.', 'claims': [], 'lines': [5]},
            ]
        )
        self.assertTrue(done['done'])
        self.assertEqual(done['answer']['lines'], [5])

    def test_requests_stay_within_the_relay_limit(self):
        steps = [
            {'action': 'overview'},
            {'action': 'find_value', 'number': '720'},
            {'action': 'search_report', 'text': 'orders'},
            {'action': 'aggregate', 'operation': 'sum', 'column': 'orders', 'filters': []},
            {'action': 'other_checks'},
        ]
        last = self.ask(steps)
        self.assertLess(len(last['request']), 64000)

    def test_question_is_required(self):
        with self.assertRaises(CheckError):
            rcqa.ReportEnv({'rows': []}, json.loads(self.contract), json.loads(self.result), None, ' ')
