"""Agent v4: aggregate operations, neighbour context, whole-report task. No network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))
import agent_mapping as v3  # noqa: E402
import agent_v4 as v4  # noqa: E402
from agent_ops import validate_aggregate, verify_aggregate  # noqa: E402
from reportcheck.common import CheckError, canonical  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.parser import dataset  # noqa: E402
from reportcheck.protocol import validate_schema  # noqa: E402
from reportcheck.structured_output import project_schema  # noqa: E402

SAMPLES = json.loads((ROOT / 'site/src/samples/samples.json').read_text('utf-8'))['samples']


def sample(sample_id, report=None):
    s = next(x for x in SAMPLES if x['id'] == sample_id)
    return dataset(s['csv'].encode('utf-8')), report or s['report'], s['contract']


def target(result, literal):
    i = next(i for i, c in enumerate(result['claims']) if c['literal'] == literal)
    return i, result['claims'][i], result['findings'][i]


class Scripted:
    """Answers each payload with the next scripted action and records what the agent was shown."""

    def __init__(self, answers):
        self.answers = list(answers)
        self.seen = []

    def __call__(self, payload):
        self.seen.append(payload)
        answer = self.answers.pop(0)
        validate_schema(answer, project_schema(v4.AGENT_SCHEMA))
        return answer


def refs(env):
    """label -> ref for metric columns and entity/period values (test helper, labels are plain words here)."""
    out = {}
    for entry in env.request['candidates']:
        out[entry['label']] = entry['ref']
        for option in env.options.get(entry['ref'], entry.get('values', [])):
            out[option['label']] = option['ref']
    return out


class AggregateTests(TestCase):
    def setUp(self):
        self.data, self.text, self.contract = sample('q2-revenue')
        self.result = check(self.data, self.text, self.contract)
        self.i, self.claim, self.rule = target(self.result, '$590,000')

    def env(self):
        return v4.AgentEnv(self.claim, self.rule, self.data, self.contract)

    def sum_mapping(self, env, parts=('Central', 'Coastal')):
        r = refs(env)
        period = next(
            o['ref'] for o in env.options[next(e['ref'] for e in env.request['candidates'] if e['role'] == 'time')] if o.get('rank') == 1
        )
        return {
            'operation': 'sum',
            'metric': r['revenue_usd'],
            'parts': [r[p] for p in parts],
            'total': None,
            'entity': [],
            'period': period,
        }

    def test_the_rules_leave_the_total_for_review(self):
        self.assertEqual(self.rule['reason_code'], 'mapping_ambiguous')

    def test_sum_of_two_regions_is_checked_by_the_program(self):
        env = self.env()
        observation, resolved = env.check(self.sum_mapping(env))
        self.assertTrue(observation['ok'], observation)
        self.assertEqual([s['matching_rows'] for s in observation['selections']], [1, 1])
        finding = verify_aggregate(self.claim, resolved, self.data, self.contract)
        self.assertEqual((finding['verdict'], finding['reason_code']), ('match', 'consistent'))
        self.assertEqual([s['op'] for s in finding['steps']], ['select', 'select', 'sum'])

    def test_a_wrong_total_is_a_mismatch(self):
        data, text, contract = sample('q2-revenue', self.text.replace('$590,000', '$610,000'))
        result = check(data, text, contract)
        _, claim, rule = target(result, '$610,000')
        env = v4.AgentEnv(claim, rule, data, contract)
        _, resolved = env.check(self.sum_mapping(env))
        self.assertEqual(verify_aggregate(claim, resolved, data, contract)['verdict'], 'mismatch')

    def test_parts_must_each_pick_one_row(self):
        env = self.env()
        mapping = self.sum_mapping(env)
        mapping['period'] = None
        observation, resolved = env.check(mapping)
        self.assertFalse(observation['ok'])
        self.assertIsNone(resolved)
        self.assertEqual({s['matching_rows'] for s in observation['selections']}, {2})

    def test_bad_shapes_are_rejected_as_observations(self):
        env = self.env()
        r = refs(env)
        one = self.sum_mapping(env, parts=('Central',))
        self.assertEqual(env.check(one)[0]['error'], 'invalid_parts')
        wrong_prefix = dict(self.sum_mapping(env), metric=r['Central'])
        self.assertEqual(env.check(wrong_prefix)[0]['error'], 'invalid_resolver_ref')
        share_without_total = dict(self.sum_mapping(env), operation='share')
        self.assertEqual(env.check(share_without_total)[0]['error'], 'share_total_required')

    def test_share_of_a_total_row(self):
        data, text, contract = sample('q2-revenue', 'Central accounted for 81% of Coastal revenue in Q2.')
        column = {c['name']: c['column_id'] for c in contract['columns']}
        res = {
            'operation': 'share',
            'metric': column['revenue_usd'],
            'filters': [],
            'parts': [{'column': column['region'], 'equals': 'val:Central'}],
            'total': {'column': column['region'], 'equals': 'val:Coastal'},
            'period': {'column': column['quarter'], 'equals': 'val:Q2'},
        }
        claim = check(data, text, contract)['claims'][0]
        finding = verify_aggregate(claim, res, data, contract)
        # 480,000 / 110,000 is far from 81%: the program, not the agent, decides.
        self.assertEqual(finding['verdict'], 'mismatch')
        self.assertEqual(finding['expected']['quantity_kind'], 'share')
        self.assertEqual(finding['steps'][-1]['op'], 'divide_by_total')

    def test_aggregate_validation_rejects_overlaps(self):
        region = next(c['column_id'] for c in self.contract['columns'] if c['name'] == 'region')
        metric = next(c['column_id'] for c in self.contract['columns'] if c['name'] == 'revenue_usd')
        central = {'column': region, 'equals': 'val:Central'}
        with self.assertRaises(CheckError):
            validate_aggregate(
                {'operation': 'share', 'metric': metric, 'filters': [], 'parts': [central], 'total': central}, self.data, self.contract
            )
        with self.assertRaises(CheckError):
            validate_aggregate(
                {'operation': 'sum', 'metric': metric, 'filters': [central], 'parts': [central, central]}, self.data, self.contract
            )


class EnvTests(TestCase):
    def test_no_values_reach_the_agent(self):
        data, text, contract = sample('q2-revenue')
        result = check(data, text, contract)
        index, claim, rule = target(result, '$590,000')
        env = v4.AgentEnv(claim, rule, data, contract, v4.neighbours_for(result, index, {}))
        strings = []

        def walk(value):
            if isinstance(value, str):
                strings.append(value)
            elif isinstance(value, dict):
                for k, v in value.items():
                    walk(k)
                    walk(v)
            elif isinstance(value, list):
                for v in value:
                    walk(v)

        walk(env.payload([], v4.MAX_CALLS))
        self.assertFalse([x for x in strings if x != 'agent-input-v1' and any(ch.isdigit() for ch in x)])
        self.assertIn('sum', env.request['operations'])

    def test_neighbours_are_references_from_the_same_sentence(self):
        data, text, contract = sample(
            'q2-revenue', 'Central revenue grew by 20% from Q1 to Q2, and Central and Coastal together generated $590,000.'
        )
        result = check(data, text, contract)
        index, claim, rule = target(result, '$590,000')
        neighbours = v4.neighbours_for(result, index, {})
        env = v4.AgentEnv(claim, rule, data, contract, neighbours)
        self.assertEqual(len(env.neighbours), 1)
        self.assertEqual(env.neighbours[0]['operation'], 'pct_change')
        self.assertTrue(all(isinstance(v, (str, list)) for v in env.neighbours[0].values()))

    def test_v3_stays_frozen(self):
        from reportcheck.common import digest

        self.assertEqual(
            digest((ROOT / 'tools/agent_mapping.py').read_bytes()), 'ff28e4d29051db578629b523b76d4e64ca79327556996d98043fdbd42950d804'
        )
        self.assertEqual(v3.PROTOCOL_ID, 'agent-mapping-json-v3')


class ReportTaskTests(TestCase):
    def test_whole_report_with_a_scripted_agent(self):
        data, text, contract = sample('q2-revenue')
        before = check(data, text, contract)['summary']
        scripts = {}

        def call_for(index):
            def call(payload):
                if index not in scripts:
                    env_refs = {}
                    for entry in payload['candidates']:
                        env_refs[entry['label']] = entry['ref']
                        for option in entry.get('values') or []:
                            env_refs[option['label']] = option['ref']
                    time = next(e for e in payload['candidates'] if e['role'] == 'time')
                    q2 = next(o['ref'] for o in time['values'] if o.get('rank') == 1)
                    mapping = {
                        'operation': 'sum',
                        'metric': env_refs['revenue_usd'],
                        'parts': [env_refs['Central'], env_refs['Coastal']],
                        'total': None,
                        'entity': [],
                        'period': q2,
                    }
                    scripts[index] = Scripted([{'action': 'check', 'mapping': mapping}, {'action': 'submit', 'mapping': mapping}])
                return scripts[index](payload)

            return call

        result, episodes = v4.run_report(data, text, contract, call_for)
        self.assertEqual(len(episodes), 1)
        outcome = next(iter(episodes.values()))
        self.assertEqual((outcome['end'], outcome['calls']), ('submitted', 2))
        self.assertEqual(result['summary']['unresolved'], before['unresolved'] - 1)
        self.assertEqual(result['summary']['match'], before['match'] + 1)
        _, _, finding = target(result, '$590,000')
        self.assertEqual(
            (finding['verdict'], finding['resolution']['source'], finding['resolution']['operation']), ('match', 'model', 'sum')
        )

    def test_request_uses_medium_effort_and_the_v4_prompt(self):
        adapter = v4.AgentAdapter('/nonexistent', provider='anthropic', model='claude-opus-5-5', config={})
        data, text, contract = sample('q2-revenue')
        result = check(data, text, contract)
        index, claim, rule = target(result, '$590,000')
        env = v4.AgentEnv(claim, rule, data, contract)
        spec = adapter._specification(env.payload([], v4.MAX_CALLS), v4.AGENT_SCHEMA, 'agent', enforce_input=True)
        body = adapter.wire(spec, '')[0]
        self.assertEqual(body['output_config']['effort'], 'medium')
        self.assertEqual(body['max_tokens'], v4.OUTPUT_TOKENS)
        self.assertIn('share:', body['system'])
        self.assertNotIn('JSON Schema', body['system'])


class BridgeTests(TestCase):
    """The browser bridge (site/engine-py/rcweb.py) runs the same v4 agent."""

    def test_plan_next_finish_with_a_total(self):
        if str(ROOT / 'site' / 'engine-py') not in sys.path:
            sys.path.insert(0, str(ROOT / 'site' / 'engine-py'))
        import rcweb

        s = next(x for x in SAMPLES if x['id'] == 'q2-revenue')
        plan = json.loads(rcweb.agent_plan(s['csv'].encode(), s['report'].encode(), json.dumps(s['contract'])))['ok']
        self.assertEqual(plan['protocol'], 'agent-mapping-json-v5')
        item = next(c for c in plan['claims'] if c['literal'] == '$590,000')
        first = json.loads(rcweb.agent_next(item['claim_id'], '[]', '{}'))['ok']
        body = json.loads(first['request'])
        self.assertEqual(body['output_config']['effort'], 'medium')
        payload = json.loads(body['messages'][0]['content'])
        r = {}
        for entry in payload['candidates']:
            r[entry['label']] = entry['ref']
            for option in entry.get('values') or []:
                r[option['label']] = option['ref']
        time = next(e for e in payload['candidates'] if e['role'] == 'time')
        mapping = {
            'operation': 'sum',
            'metric': r['revenue_usd'],
            'parts': [r['Central'], r['Coastal']],
            'total': None,
            'entity': [],
            'period': next(o['ref'] for o in time['values'] if o.get('rank') == 1),
        }
        done = json.loads(rcweb.agent_next(item['claim_id'], json.dumps([{'action': 'submit', 'mapping': mapping}]), '{}'))['ok']
        self.assertEqual(done['outcome']['end'], 'submitted')
        result = json.loads(rcweb.agent_finish(json.dumps({item['claim_id']: done['resolution']})))
        finding = next(f for f in result['findings'] if f['claim_id'] == item['claim_id'])
        self.assertEqual((finding['verdict'], finding['resolution']['operation']), ('match', 'sum'))
        self.assertEqual(result['summary']['unresolved'], 0)
