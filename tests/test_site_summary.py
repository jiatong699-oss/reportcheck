"""The report summary (site/engine-py/rcsum.py): key numbers are picked from the engine's numbers, every number the
summary writes is in the report, and the request fits the relay. The model is scripted; no network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import rcsum  # noqa: E402
import rcweb  # noqa: E402

RELAY_LIMIT = 64000


class SummaryTests(TestCase):
    def setUp(self):
        sample = json.loads((ROOT / 'site/src/samples/samples.json').read_bytes())['samples'][0]
        self.text = sample['report']
        self.result = rcweb.run(sample['csv'].encode(), self.text.encode(), json.dumps(sample['contract']))
        self.claims = {c['literal']: c['claim_id'] for c in json.loads(self.result)['claims']}
        self.ids = json.dumps(sorted(self.claims.values()))

    def step(self, answers, ids=None):
        out = json.loads(rcweb.summary_next(self.text.encode(), self.result, ids or self.ids, json.dumps(answers)))
        self.assertIn('ok', out, out)
        return out['ok']

    def reply(self, headline='Regional revenue for Q2.', points=('Central revenue rose from $400,000 to $480,000.',), key=None):
        return {
            'headline': headline,
            'points': list(points),
            'columns': [],
            'key': key if key is not None else [{'id': self.claims['12%'], 'why': 'Central growth'}],
        }

    def test_first_step_is_an_allowed_request(self):
        first = self.step([])
        body = json.loads(first['request'])
        self.assertEqual(body['system'], rcsum.SUMMARY_SYSTEM)
        payload = json.loads(body['messages'][0]['content'])
        self.assertEqual({n['id'] for n in payload['numbers']}, set(self.claims.values()))
        self.assertIn('Central revenue grew', payload['report'])
        self.assertLess(len(first['request']), RELAY_LIMIT)

    def test_a_clean_reply_is_the_summary(self):
        done = self.step([self.reply()])
        self.assertTrue(done['done'])
        self.assertEqual(done['calls'], 1)
        self.assertEqual(done['summary']['key'], [{'id': self.claims['12%'], 'why': 'Central growth'}])

    def test_unknown_and_repeated_ids_are_dropped(self):
        key = [{'id': 'c999', 'why': 'x'}, {'id': self.claims['720'], 'why': 'orders'}, {'id': self.claims['720'], 'why': 'again'}]
        done = self.step([self.reply(key=key)])
        self.assertEqual([k['id'] for k in done['summary']['key']], [self.claims['720']])
        only = self.step([self.reply(key=[{'id': self.claims['720'], 'why': 'orders'}])], ids=json.dumps([self.claims['12%']]))
        self.assertEqual(only['summary']['key'], [])

    def test_a_number_not_in_the_report_is_sent_back_once_then_left_out(self):
        bad = self.reply(points=('Revenue reached $999,999.', 'Central revenue rose to $480,000.'))
        retry = self.step([bad])
        self.assertIn('request', retry)
        self.assertEqual(retry['history'][0]['result'], {'ok': False, 'error': 'numbers_not_in_report', 'numbers': ['999999']})
        fixed = self.step([bad, self.reply()])
        self.assertEqual(fixed['calls'], 2)
        still = self.step([bad, bad])
        self.assertTrue(still['done'])
        self.assertEqual(still['summary']['points'], ['Central revenue rose to $480,000.'])

    def test_dates_written_as_in_the_report_are_allowed(self):
        env = rcsum.SummaryEnv('退货 2025-04-01~2026-03-31，共 1,250 件，占 76%。', {'claims': []}, [])
        summary, unknown = env.check({'headline': '2025-04-01 至 2026-03-31 退货 1250 件', 'points': ['占 76%'], 'columns': [], 'key': []})
        self.assertEqual(unknown, [])
        self.assertEqual(env.check({'headline': '退货 1,251 件', 'points': [], 'columns': [], 'key': []})[1], ['1251'])

    def test_a_long_report_is_cut_to_fit_the_relay(self):
        text = '第一季度退货 1,250 件，其中可售 950 件，次品 180 件，占比 76%。' * 3000
        claims = [{'claim_id': f'c{i}', 'literal': str(i), 'sentence': '数字' * 200} for i in range(1, 600)]
        env = rcsum.SummaryEnv(text, {'claims': claims}, [c['claim_id'] for c in claims])
        body = rcsum.summary_body(
            env.payload([{'reply': {'headline': 'x' * 240, 'points': ['y' * 240] * 5, 'key': []}, 'result': {'ok': False}}], 1)
        )
        self.assertLess(len(body), RELAY_LIMIT)
        self.assertTrue(env.fixed['report_cut'])

    def test_an_empty_report_is_refused(self):
        self.assertEqual(json.loads(rcweb.summary_next(b'  ', self.result, self.ids, '[]')), {'error': 'report_empty'})


class ShippedTests(TestCase):
    def test_every_bridge_module_is_copied_to_the_browser_engine(self):
        script = (ROOT / 'site/scripts/prepare-engine.mjs').read_text('utf-8')
        for module in sorted((ROOT / 'site/engine-py').glob('*.py')):
            self.assertIn(f"'{module.name}'", script, f'{module.name} is not copied by prepare-engine.mjs')


class TableSummaryTests(TestCase):
    TEXT = '月份\t票数\t运费合计\n\n2026-11\t42\t18,350\n\n2026-12\t37\t16,020\n'
    TABLES = [{'name': '发货明细', 'columns': ['运单号', '发货日期', '运费']}]

    def test_a_table_report_gets_its_columns_explained_from_the_data_tables(self):
        result = json.loads(rcweb.book_start(self.TEXT.encode()))
        ids = [c['claim_id'] for c in result['claims']]
        first = json.loads(rcweb.summary_next(self.TEXT.encode(), json.dumps(result), json.dumps(ids), '[]', json.dumps(self.TABLES)))
        payload = json.loads(json.loads(first['ok']['request'])['messages'][0]['content'])
        self.assertEqual(payload['data_tables'], self.TABLES)
        self.assertNotIn('18,350', json.dumps(payload['data_tables'], ensure_ascii=False))
        reply = {
            'headline': '每月发货票数和运费合计',
            'points': ['11 月 42 票'],
            'columns': [{'name': '运费合计', 'meaning': '当月所有运单的运费相加，来自「发货明细」的运费列'}],
            'key': [],
        }
        done = json.loads(
            rcweb.summary_next(self.TEXT.encode(), json.dumps(result), json.dumps(ids), json.dumps([reply]), json.dumps(self.TABLES))
        )
        self.assertEqual(done['ok']['summary']['columns'], reply['columns'])

    def test_a_column_meaning_may_not_invent_a_number(self):
        env = rcsum.SummaryEnv(self.TEXT, {'claims': []}, [])
        _, unknown = env.check({'headline': 'x', 'points': [], 'columns': [{'name': '运费合计', 'meaning': '约 99 票的运费'}], 'key': []})
        self.assertEqual(unknown, ['99'])
        self.assertEqual(
            env.clean({'headline': 'x', 'points': [], 'columns': [{'name': 'a', 'meaning': '约 99 票'}], 'key': []})['columns'], []
        )
