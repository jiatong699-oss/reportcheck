"""Agent v5: paragraph context and the test tool. No network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))
import agent_v4 as v4  # noqa: E402
import agent_v5 as v5  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.parser import dataset  # noqa: E402
from reportcheck.protocol import validate_schema  # noqa: E402
from reportcheck.structured_output import project_schema  # noqa: E402

SAMPLES = json.loads((ROOT / 'site/src/samples/samples.json').read_text('utf-8'))['samples']


def sample(sample_id, report=None):
    s = next(x for x in SAMPLES if x['id'] == sample_id)
    return dataset(s['csv'].encode('utf-8')), report or s['report'], s['contract']


def refs(payload):
    out = {}
    for entry in payload['candidates']:
        out[entry['label']] = entry['ref']
        for option in entry.get('values') or []:
            out[option['label']] = option['ref']
    return out


def readings(payload):
    """The four readings of "The team closed N tickets in March": each team, and both teams together."""
    r = refs(payload)
    time = next(e for e in payload['candidates'] if e['role'] == 'time')
    march = next(o['ref'] for o in time['values'] if o.get('rank') == 0)
    one = lambda team: {'operation': 'value', 'metric': r['tickets'], 'entity': [r[team]], 'period_a': march, 'period_b': None}  # noqa: E731
    both = {
        'operation': 'sum',
        'metric': r['tickets'],
        'parts': [r['Billing'], r['Technical']],
        'total': None,
        'entity': [],
        'period': march,
    }
    return [one('Billing'), one('Technical'), both]


class Analyst:
    """Scripted agent following the v5 decision rule: test the allowed readings, take the only one that agrees."""

    def __init__(self):
        self.seen = []

    def __call__(self, payload):
        self.seen.append(payload)
        validate = lambda a: validate_schema(a, project_schema(v5.AGENT_SCHEMA)) or a  # noqa: E731
        options = readings(payload)
        if not payload['history']:
            return validate({'action': 'test', 'mappings': options})
        results = payload['history'][-1]['result']['results']
        agreeing = [options[r['index']] for r in results if r.get('agrees') is True]
        if len(agreeing) == 1:
            return validate({'action': 'submit', 'mapping': agreeing[0]})
        return validate({'action': 'unresolved', 'reason': 'no single reading agrees'})


class V5Tests(TestCase):
    def setUp(self):
        self.data, self.text, self.contract = sample('support-update')

    def test_prompt_builds_on_v4(self):
        self.assertIn('surrounding paragraph', v5.SYSTEM)
        self.assertIn('Never submit a reading the text does not allow', v5.SYSTEM)

    def test_the_only_agreeing_reading_is_taken(self):
        agent = Analyst()
        result, episodes = v5.run_report(self.data, self.text, self.contract, lambda i: agent)
        index = next(i for i, c in enumerate(result['claims']) if c['literal'] == '1,180')
        finding = result['findings'][index]
        self.assertEqual((finding['verdict'], finding['resolution']['operation']), ('match', 'value'))
        outcome = episodes[result['claims'][index]['claim_id']]
        self.assertEqual((outcome['end'], outcome['tested_agrees']), ('submitted', True))
        # The test observation holds booleans only, never a value.
        observation = json.dumps(agent.seen[1]['history'][0]['result'])
        self.assertNotIn('1180', observation)
        self.assertNotIn('940', observation)
        self.assertEqual([r.get('agrees') for r in agent.seen[1]['history'][0]['result']['results']], [True, False, False])

    def test_a_wrong_number_that_matches_no_reading_stays_for_review(self):
        data, text, contract = sample('support-update', self.text.replace('1,180', '1,250'))
        result, episodes = v5.run_report(data, text, contract, lambda i: Analyst())
        index = next(i for i, c in enumerate(result['claims']) if c['literal'] == '1,250')
        self.assertEqual(result['findings'][index]['verdict'], 'unresolved')
        self.assertEqual(episodes[result['claims'][index]['claim_id']]['end'], 'unresolved')

    def test_paragraph_is_masked_context_without_the_sentence(self):
        result = check(self.data, self.text, self.contract)
        claim = next(c for c in result['claims'] if c['literal'] == '1,180')
        paragraph = v5.paragraph_of(self.text, claim)
        self.assertNotIn('1,180', paragraph)
        env = v5.AgentEnv(claim, result['findings'][result['claims'].index(claim)], self.data, self.contract, (), paragraph)
        self.assertIn('paragraph', env.request)
        self.assertNotIn('adjacent_sentence', env.request)
        self.assertFalse(any(ch.isdigit() for ch in env.request['paragraph']))

    def test_section_is_context_when_each_sentence_is_a_paragraph(self):
        result = check(self.data, self.text, self.contract)
        claim = next(c for c in result['claims'] if c['literal'] == '1,180')
        paragraph = v5.paragraph_of(self.text, claim)
        self.assertIn('Billing handled', paragraph)
        self.assertNotIn('The team closed', paragraph)
        self.assertNotIn('resolution rate', paragraph)

    def test_prompt_lets_a_generic_subject_be_tested(self):
        self.assertIn('names no group', v5.SYSTEM)
        self.assertNotIn('if more than one reading stays plausible, answer unresolved', v5.SYSTEM)
        self.assertIn('Never submit a reading the text does not allow just because it agrees.', v5.SYSTEM)

    def test_test_tool_limits(self):
        result = check(self.data, self.text, self.contract)
        claim = next(c for c in result['claims'] if c['literal'] == '1,180')
        env = v5.AgentEnv(claim, result['findings'][result['claims'].index(claim)], self.data, self.contract)
        self.assertEqual(env.test([])['error'], 'invalid_test_list')
        bad = env.test([{'operation': 'value', 'metric': 'M_ZZ', 'entity': [], 'period_a': None, 'period_b': None}])
        self.assertFalse(bad['results'][0]['selects_one_row'])

    def test_request_uses_v5_prompt_and_medium_effort(self):
        adapter = v5.AgentAdapter('/nonexistent', provider='anthropic', model='claude-opus-5-5', config={})
        result = check(self.data, self.text, self.contract)
        claim = next(c for c in result['claims'] if c['literal'] == '1,180')
        env = v5.AgentEnv(claim, result['findings'][result['claims'].index(claim)], self.data, self.contract)
        spec = adapter._specification(env.payload([], v5.MAX_CALLS), v5.AGENT_SCHEMA, 'agent', enforce_input=True)
        body = adapter.wire(spec, '')[0]
        self.assertEqual(body['output_config']['effort'], 'medium')
        self.assertIn('Decide like an analyst', body['system'])
        self.assertIn('- test:', body['system'])

    def test_v4_unchanged_in_behaviour(self):
        self.assertEqual(v4.PROTOCOL_ID, 'agent-mapping-json-v4')


class PrecomputeTests(TestCase):
    def test_records_for_examples_with_a_scripted_reply(self):
        from tempfile import TemporaryDirectory
        import precompute_samples

        def post(body, headers):
            payload = json.loads(body['messages'][0]['content'])
            if 'together' in payload['sentence']:
                r = refs(payload)
                time = next(e for e in payload['candidates'] if e['role'] == 'time')
                period = next(o['ref'] for o in time['values'] if o.get('rank') == 1)
                answer = {
                    'action': 'submit',
                    'mapping': {
                        'operation': 'sum',
                        'metric': r['revenue_usd'],
                        'parts': [r['Central'], r['Coastal']],
                        'total': None,
                        'entity': [],
                        'period': period,
                    },
                }
            else:
                answer = {'action': 'unresolved', 'reason': 'scripted'}
            return {
                'model': 'claude-opus-5-5',
                'id': 'm',
                'stop_reason': 'end_turn',
                'usage': {'input_tokens': 1000, 'output_tokens': 100},
                'content': [{'type': 'text', 'text': json.dumps(answer)}],
            }

        with TemporaryDirectory() as tmp:
            out = Path(tmp) / 'records.json'
            summary = precompute_samples.run('test-key-not-real', '1', post=post, today='2026-11-18', log=lambda *_: None, out=out)
            records = json.loads(out.read_text('utf-8'))
        self.assertEqual(summary['protocol'], v5.PROTOCOL_ID)
        total = next(e for e in records['q2-revenue'].values() if e['end'] == 'submitted')
        self.assertEqual(total['resolution']['operation'], 'sum')
        self.assertEqual(total['recorded'], '2026-11-18')
        self.assertIn('Central', total['labels'].values())
        self.assertNotIn('test-key-not-real', out.name + json.dumps(records))
