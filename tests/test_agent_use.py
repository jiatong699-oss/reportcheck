"""Using the agent outside the evaluation: the command-line tool and the browser bridge. No network."""

import json
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / 'tools', ROOT / 'site' / 'engine-py'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import agent_check  # noqa: E402
import rcweb  # noqa: E402
from reportcheck.common import CheckError, canonical  # noqa: E402
from reportcheck.realworld import read_case  # noqa: E402

FOLDER = ROOT / 'bench/realworld'
CASE = 'statcan-lfs-2026-10'


def reply(answer, usage=(2000, 120)):
    return {
        'model': 'claude-opus-5-5',
        'id': 'msg_test',
        'stop_reason': 'end_turn',
        'usage': {'input_tokens': usage[0], 'output_tokens': usage[1]},
        'content': [{'type': 'thinking', 'thinking': ''}, {'type': 'text', 'text': json.dumps(answer)}],
    }


class AgentCheckTests(TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        root = Path(self.tmp.name)
        case = 'eia-steo-2026-10'
        data, text, contract = read_case(FOLDER, case)
        (root / 'contract.json').write_bytes(canonical(contract))
        self.args = (FOLDER / case / 'data.csv', FOLDER / case / 'report.md', root / 'contract.json')
        self.root = root

    def tearDown(self):
        self.tmp.cleanup()

    def test_rules_then_agent_with_own_key_writes_evidence(self):
        sent = []

        def post(body, headers):
            sent.append((body, headers))
            payload = json.loads(body['messages'][0]['content'])
            hint = payload['rule_hint']
            if not payload['history']:
                metric = hint['metric'] or next(c['ref'] for c in payload['candidates'] if c['role'] == 'metric')
                return reply(
                    {
                        'action': 'check',
                        'mapping': {
                            'operation': hint['operation'] or 'value',
                            'metric': metric,
                            'entity': [],
                            'period_a': None,
                            'period_b': None,
                        },
                    }
                )
            return reply({'action': 'unresolved', 'reason': 'test'})

        summary = agent_check.run(*self.args, self.root / 'out', 'test-key-not-real', '1', post=post, log=lambda *_: None)
        self.assertEqual(summary['protocol'], 'agent-mapping-json-v5')
        self.assertEqual(len(summary['seconds_per_call']), summary['calls'])
        self.assertGreater(summary['agent_episodes'], 0)
        self.assertEqual(summary['calls'], len(sent))
        self.assertEqual(sent[0][1]['x-api-key'], 'test-key-not-real')
        self.assertNotIn('test-key-not-real', json.dumps(sent[0][0]))
        for name in ('result.json', 'findings.csv', 'evidence.html', 'agent-log.json'):
            self.assertTrue((self.root / 'out' / name).exists(), name)
        log = json.loads((self.root / 'out' / 'agent-log.json').read_bytes())
        self.assertTrue(all(e['end'] in {'unresolved', 'submitted', 'call_limit', 'preflight', 'stopped'} for e in log['episodes']))
        self.assertEqual(summary['not_sent'], 0)
        self.assertNotIn('test-key-not-real', (self.root / 'out' / 'agent-log.json').read_text())

    def flaky(self, faults):
        """A run whose requests fail as listed ({request number: error}); every answered number stays unresolved."""
        sent, pauses = [], []

        def post(body, headers):
            sent.append(json.dumps(body, sort_keys=True))
            fault = faults(len(sent), sent[-1])
            if fault:
                raise fault
            return reply({'action': 'unresolved', 'reason': 'test'})

        return agent_check.run(*self.args, self.root / 'out', 'k', '9', post=post, log=lambda *_: None, sleep=pauses.append), sent, pauses

    def test_a_passing_fault_is_retried(self):
        for fault in (
            OSError('reset'),
            TimeoutError(),
            HTTPError('u', 529, 'busy', {}, None),
            HTTPError('u', 429, 'slow down', {}, None),
            ValueError('cut off'),
        ):
            with self.subTest(fault=repr(fault)):
                shutil.rmtree(self.root / 'out', ignore_errors=True)
                summary, _, pauses = self.flaky(lambda n, _: fault if n == 1 else None)
                self.assertEqual((summary['request_failed'], summary['not_sent'], pauses), ({}, 0, [2]))

    def test_one_failing_number_leaves_the_others(self):
        first = []

        def faults(n, body):
            if n == 1:
                first.append(body)
            return OSError('reset') if body == first[0] else None

        summary, sent, pauses = self.flaky(faults)
        self.assertEqual(list(summary['request_failed'].values()), ['network'])
        self.assertEqual((sent.count(first[0]), pauses, summary['not_sent']), (3, [2, 8], 0))
        log = json.loads((self.root / 'out' / 'agent-log.json').read_bytes())
        self.assertEqual(sum(e['end'] == 'request_failed' for e in log['episodes']), 1)

    def test_a_dead_connection_stops_after_three_numbers_and_keeps_the_rules_result(self):
        summary, sent, _ = self.flaky(lambda *_: OSError('offline'))
        self.assertEqual(len(summary['request_failed']), 2)
        self.assertEqual(len(sent), 9)
        self.assertGreater(summary['not_sent'], 0)
        self.assertTrue((self.root / 'out' / 'result.json').exists())

    def test_a_refused_key_stops_at_once(self):
        with self.assertRaisesRegex(CheckError, 'provider_key_rejected'):
            self.flaky(lambda *_: HTTPError('u', 401, 'no', {}, None))

    def test_budget_cap_stops_before_overspending(self):
        calls = []

        def post(body, headers):
            calls.append(1)
            return reply({'action': 'unresolved', 'reason': 'x'}, usage=(200000, 2000))

        summary = agent_check.run(*self.args, self.root / 'out', 'k', '0.9', post=post, log=lambda *_: None)
        self.assertLessEqual(float(summary['cost_usd']), 0.9 + 1e-9)
        self.assertGreaterEqual(len(calls), 1)
        self.assertGreater(summary['not_sent'], 0)

    def test_unconfirmed_contract_and_existing_output_are_refused(self):
        bad = self.root / 'draft.json'
        bad.write_text(json.dumps({'columns': [], 'status': 'draft'}))
        with self.assertRaisesRegex(CheckError, 'confirmed_contract_required'):
            agent_check.run(self.args[0], self.args[1], bad, self.root / 'o1', 'k', post=lambda *a: None)
        (self.root / 'o2').mkdir()
        with self.assertRaisesRegex(CheckError, 'output_exists'):
            agent_check.run(*self.args, self.root / 'o2', 'k', post=lambda *a: None)


class BrowserBridgeTests(TestCase):
    def setUp(self):
        self.data_bytes = (FOLDER / CASE / 'data.csv').read_bytes()
        self.report_bytes = (FOLDER / CASE / 'report.md').read_bytes()
        self.contract = json.dumps(read_case(FOLDER, CASE)[2])

    def test_plan_replay_and_finish(self):
        plan = json.loads(rcweb.agent_plan(self.data_bytes, self.report_bytes, self.contract))['ok']
        claim = next(c for c in plan['claims'] if 'masked' in c)
        self.assertIn('<target>', claim['masked'])
        first = json.loads(rcweb.agent_next(claim['claim_id'], '[]'))['ok']
        body = json.loads(first['request'])
        self.assertEqual((body['model'], body['output_config']['effort']), ('claude-opus-5-5', 'medium'))
        self.assertGreaterEqual(body['max_tokens'], 8192)
        self.assertNotIn('JSON Schema', body['system'])
        done = json.loads(rcweb.agent_next(claim['claim_id'], json.dumps([{'action': 'unresolved', 'reason': 't'}])))['ok']
        self.assertEqual(done['outcome']['end'], 'unresolved')
        bad = json.loads(rcweb.agent_next(claim['claim_id'], json.dumps([{'action': 'compute'}])))
        self.assertEqual(bad, {'error': 'invalid_model_response_schema'})
        result = json.loads(rcweb.agent_finish('{}'))
        self.assertEqual(result['summary']['claims'], plan['claims_total'])

    def test_free_question_must_cite_lines_it_has_seen(self):
        sample = json.loads((ROOT / 'site/src/samples/samples.json').read_bytes())['samples'][0]
        csv, text, contract = sample['csv'].encode(), sample['report'].encode(), json.dumps(sample['contract'])
        result = json.loads(rcweb.run(csv, text, contract))
        claim = next(f['claim_id'] for f in result['findings'] if f.get('steps'))
        args = (csv, text, contract, json.dumps(result), claim, 'Where does this come from?')
        unseen = json.loads(rcweb.qa_next(*args, json.dumps([{'action': 'answer', 'text': 'x', 'lines': [999]}])))['ok']
        self.assertEqual(unseen['history'][0]['result']['error'], 'cited_lines_not_seen')
        evidence = json.loads(rcweb.qa_next(*args, json.dumps([{'action': 'evidence'}])))['ok']
        lines = [c['line'] for c in evidence['history'][0]['result']['cells'] if c['line'] is not None]
        done = json.loads(
            rcweb.qa_next(*args, json.dumps([{'action': 'evidence'}, {'action': 'answer', 'text': 'From the cells.', 'lines': lines}]))
        )['ok']
        self.assertEqual(done['answer'], {'text': 'From the cells.', 'lines': sorted(set(lines))})
        self.assertEqual(json.loads(rcweb.qa_next(*args[:5], ' ', '[]')), {'error': 'qa_question_invalid'})
