"""Agent v3: masking, value-free tools, the episode loop and the transport. No network."""

import json
import os
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import agent_mapping as agent  # noqa: E402
from reportcheck.common import CheckError, read_json  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.formal_budget import FormalLedger  # noqa: E402
from reportcheck.gateway import Ledger  # noqa: E402
from reportcheck.model_adapter import ReportBudget  # noqa: E402
from reportcheck.realworld import read_case  # noqa: E402
from reportcheck.sanitizer import sanitize  # noqa: E402
from reportcheck.output_limits import FORMAL_SCOPE  # noqa: E402
from test_reference_enums import settings  # noqa: E402

FOLDER = ROOT / 'bench/realworld'


def config():
    out = settings()
    out.update(
        output_limit_scope=FORMAL_SCOPE, model='claude-opus-5-5', effort='low', input_per_million_usd='4', output_per_million_usd='20'
    )
    out['output_tokens_by_role']['report_judge'] = 16000
    return out


def ambiguous():
    for entry in read_json(FOLDER / 'manifest.json')['cases']:
        data, text, contract = read_case(FOLDER, entry['id'])
        result = check(data, text, contract)
        for claim, finding in zip(result['claims'], result['findings']):
            if finding['reason_code'] == 'mapping_ambiguous':
                yield entry['id'], claim, finding, data, contract


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from strings(v)


def digit_free(test, value):
    if isinstance(value, dict):
        value = {k: v for k, v in value.items() if k != 'schema_version'}  # the protocol name itself
    leaked = [s for s in strings(value) if any(ch.isdigit() for ch in s)]
    test.assertEqual(leaked, [])


class MaskingTests(TestCase):
    def test_same_refs_and_text_as_resolver_sanitizer_when_it_succeeds(self):
        compared = 0
        for _, claim, _, data, contract in ambiguous():
            try:
                expected, _ = sanitize(claim, data, contract, 'standard')
            except CheckError:
                continue
            request, _ = agent.agent_sanitize(claim, data, contract)
            plain = lambda t: re.sub(r'<(V_[A-Z]+):[a-z_]+>', r'<\1:number>', t)  # noqa: E731 - unit class only
            self.assertEqual(
                (plain(request['sentence']), plain(request['adjacent_sentence'])), (expected['sentence'], expected['adjacent_sentence'])
            )
            shape = lambda r: [(c['ref'], c['label'], [(o['ref'], o['label']) for o in c['values']]) for c in r['candidates']]  # noqa: E731
            self.assertEqual(shape(request), shape(expected))
            compared += 1
        self.assertGreater(compared, 100)

    def test_every_payload_string_is_digit_free_and_long_lists_are_searched(self):
        searched = residual = 0
        for _, claim, finding, data, contract in ambiguous():
            env = agent.AgentEnv(claim, finding, data, contract)
            digit_free(self, env.payload([], agent.MAX_CALLS))
            searched += any(c.get('search_required') for c in env.request['candidates'])
            residual += env.request['masking']['other_digit_tokens'] > 0
        self.assertGreater(searched, 50)  # USDA, Eurostat, NOAA: more than 20 entity values
        self.assertGreater(residual, 10)  # "0.3ppt"-style tokens the number pattern misses

    def test_cjk_text_is_masked_digit_by_digit_and_labels_are_replaced(self):
        for case, claim, finding, data, contract in ambiguous():
            if not case.startswith('hk-csd-unemployment-2026-q3-zh'):
                continue
            env = agent.AgentEnv(claim, finding, data, contract)
            self.assertGreater(len(re.findall('[\u4e00-\u9fff]', env.request['sentence'])), 8)  # CJK text survives
            digit_free(self, env.payload([], agent.MAX_CALLS))
        _, claim, finding, data, contract = next(x for x in ambiguous() if x[0] == 'noaa-ncei-us-climate-2026-09')
        env = agent.AgentEnv(claim, finding, data, contract)
        month = next(c for c in env.request['candidates'] if c['role'] == 'time')
        self.assertTrue(month['search_required'])
        self.assertTrue(all('<' + o['ref'] + '>' in env.request['sentence'] + env.request['adjacent_sentence'] for o in month['values']))
        self.assertTrue(month['values'])

    def test_time_options_carry_confirmed_order(self):
        _, claim, finding, data, contract = next(x for x in ambiguous() if x[0] == 'abs-lf-2026-09')
        env = agent.AgentEnv(claim, finding, data, contract)
        time = [c for c in env.request['candidates'] if c['role'] == 'time']
        self.assertTrue(time and all('rank' in o for o in time[0]['values']))


class NumberKindTests(TestCase):
    def test_unit_class_without_value(self):
        self.assertEqual(agent.number_kind('63.6%'), 'percent')
        self.assertEqual(agent.number_kind('6.47 percentage points'), 'percentage_points')
        self.assertEqual(agent.number_kind('$1.2 billion'), 'dollar_billion')
        self.assertEqual(agent.number_kind('1,234'), 'number')
        self.assertEqual(agent.number_kind('£40m'), 'number')


class ToolTests(TestCase):
    def setUp(self):
        self.case, self.claim, self.finding, self.data, self.contract = next(x for x in ambiguous() if x[0] == 'statcan-lfs-2026-10')
        self.env = agent.AgentEnv(self.claim, self.finding, self.data, self.contract)

    def refs(self, role):
        return [c for c in self.env.request['candidates'] if c['role'] == role]

    def test_observations_hold_no_table_numbers(self):
        entity = self.refs('entity')[0]
        metric = self.refs('metric')[0]
        rows = self.env.rows([entity['_all' if '_all' in entity else 'values'][0]['ref']] if entity['values'] else [])
        self.assertTrue(rows['ok'])
        self.assertGreaterEqual(rows['matching_rows'], 1)
        digit_free(self, rows['rows'])
        mapping = {'operation': 'value', 'metric': metric['ref'], 'entity': [], 'period_a': None, 'period_b': None}
        observation, resolved = self.env.check(mapping)
        digit_free(self, observation['selections'])
        self.assertIsNone(resolved)
        self.assertGreater(observation['selections'][0]['matching_rows'], 1)
        self.assertTrue(observation['selections'][0]['varying_columns'])

    def test_unique_selection_is_accepted_and_restored(self):
        row = self.data['rows'][0]
        filters = [
            self.env.valref[(c['column_id'], 'val:' + row['values'][c['name']])]
            for c in self.contract['columns']
            if c['role'] in {'entity', 'time'}
        ]
        entity = [f for f in filters if f.startswith('E_')]
        period = next((f for f in filters if f.startswith('T_')), None)
        metric = self.refs('metric')[0]['ref']
        observation, resolved = self.env.check(
            {'operation': 'value', 'metric': metric, 'entity': entity, 'period_a': period, 'period_b': None}
        )
        self.assertTrue(observation['ok'], observation)
        self.assertEqual(resolved['source'], 'model')

    def test_bad_refs_are_observations_not_crashes(self):
        self.assertEqual(self.env.rows(['E_ZZ_ZZ']), {'ok': False, 'error': 'unknown_value_ref'})
        self.assertFalse(self.env.find_values('C_ZZ', 'x')['ok'])
        observation, resolved = self.env.check({'operation': 'value', 'metric': 'E_A_A', 'entity': [], 'period_a': None, 'period_b': None})
        self.assertFalse(observation['ok'])
        self.assertIsNone(resolved)


class EpisodeTests(TestCase):
    def setUp(self):
        self.case, self.claim, self.finding, self.data, self.contract = next(x for x in ambiguous() if x[0] == 'statcan-lfs-2026-10')
        self.env = agent.AgentEnv(self.claim, self.finding, self.data, self.contract)
        row = self.data['rows'][0]
        refs = [
            self.env.valref[(c['column_id'], 'val:' + row['values'][c['name']])]
            for c in self.contract['columns']
            if c['role'] in {'entity', 'time'}
        ]
        metric = next(c['ref'] for c in self.env.request['candidates'] if c['role'] == 'metric')
        self.good = {
            'operation': 'value',
            'metric': metric,
            'entity': [r for r in refs if r.startswith('E_')],
            'period_a': next((r for r in refs if r.startswith('T_')), None),
            'period_b': None,
        }

    def scripted(self, answers):
        seen = []

        def call(payload):
            seen.append(payload)
            return answers[len(seen) - 1]

        return call, seen

    def test_tool_then_submit(self):
        call, seen = self.scripted([{'action': 'rows', 'filters': self.good['entity']}, {'action': 'submit', 'mapping': self.good}])
        resolved, outcome = agent.run_episode(self.env, call)
        self.assertEqual(outcome, {'end': 'submitted', 'calls': 2, 'actions': ['rows', 'submit']})
        self.assertEqual(seen[1]['history'][0]['call']['action'], 'rows')
        self.assertEqual(seen[1]['calls_left'], agent.MAX_CALLS - 1)
        self.assertIsNotNone(resolved)

    def test_rejected_submit_is_fed_back_and_the_limit_ends_the_episode(self):
        bad = {**self.good, 'entity': []}
        call, seen = self.scripted([{'action': 'submit', 'mapping': bad}] * agent.MAX_CALLS)
        resolved, outcome = agent.run_episode(self.env, call)
        self.assertIsNone(resolved)
        self.assertEqual(outcome['end'], 'call_limit')
        self.assertIn('final_call', seen[-1])
        self.assertFalse(seen[1]['history'][0]['result']['ok'])

    def test_unresolved(self):
        call, _ = self.scripted([{'action': 'unresolved', 'reason': 'two series fit'}])
        self.assertEqual(agent.run_episode(self.env, call)[1]['end'], 'unresolved')


class TransportTests(TestCase):
    def test_schema_is_closed_and_projectable(self):
        from reportcheck.structured_output import project_schema

        projected = project_schema(agent.AGENT_SCHEMA)
        self.assertEqual(len(projected['anyOf']), 4)
        self.assertNotIn('pattern', json.dumps(projected))

    def test_live_call_meters_caches_and_rejects_off_schema_output(self):
        _, claim, finding, data, contract = next(x for x in ambiguous() if x[0] == 'statcan-lfs-2026-10')
        env = agent.AgentEnv(claim, finding, data, contract)
        answers = [
            {'action': 'unresolved', 'reason': 'ambiguous'},
            {'action': 'rows', 'filters': ['South West', 'South West']},
            {'action': 'compute', 'what': 'sum'},
        ]
        sent = []

        def post(body, headers):
            sent.append(body)
            return {
                'model': 'claude-opus-5-5',
                'id': 'msg_1',
                'stop_reason': 'end_turn',
                'usage': {'input_tokens': 2000, 'output_tokens': 150},
                'content': [{'type': 'thinking', 'thinking': ''}, {'type': 'text', 'text': json.dumps(answers[len(sent) - 1])}],
            }

        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test-key-not-real'}):
            ledger = FormalLedger(Ledger(Path(tmp) / 'ledger.sqlite3'), 'binding', 'remaining')
            ledger.select_report('ch4-01')
            adapter = agent.AgentAdapter(
                Path(tmp) / 'cache',
                provider='anthropic',
                config=agent.agent_config(config()),
                allow_live=True,
                ledger=ledger,
                budget=ReportBudget('2', 200),
            )
            adapter._post = post
            answer, meta = adapter.call(env.payload([], 4), agent.AGENT_SCHEMA, 'agent')
            self.assertEqual(answer['action'], 'unresolved')
            self.assertEqual(meta['cost_usd'], '11/1000')
            self.assertNotIn('JSON Schema', sent[0]['system'])
            self.assertIn('Tools', sent[0]['system'])
            self.assertEqual(sent[0]['output_config']['effort'], 'low')
            again, meta2 = adapter.call(env.payload([], 4), agent.AGENT_SCHEMA, 'agent')
            self.assertTrue(meta2['cache_hit'])
            self.assertEqual(len(sent), 1)
            # Off-pattern refs pass the API schema and come back to the agent as an observation, not a stop.
            loose, _ = adapter.call(env.payload([], 3), agent.AGENT_SCHEMA, 'agent')
            self.assertEqual(env.rows(loose['filters']), {'ok': False, 'error': 'unknown_value_ref'})
            with self.assertRaises(CheckError):
                adapter.call(env.payload([], 2), agent.AGENT_SCHEMA, 'agent')
            self.assertEqual(ledger.summary()['attempts'], 3)

    def test_other_roles_keep_the_legacy_specification(self):
        adapter = agent.AgentAdapter('/nonexistent', provider='anthropic', config=agent.agent_config(config()))
        with self.assertRaises(CheckError):
            adapter.specification({}, {}, 'unknown-role')
