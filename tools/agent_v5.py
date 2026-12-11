"""ADR0039: the mapping agent, version 5 — reads like an analyst. Builds on v4 (tools/agent_v4.py).

v4 still left many numbers for review whenever two readings of a sentence were plausible. v5 adds:

1. The whole paragraph around the number (numbers masked), not just the sentence and its neighbour.
2. A test tool: for up to six candidate readings, the program computes each one and says only whether
   it agrees with the reported number at the reported precision. Never a value: the agent still sees no
   data value, no computed result and not the reported number itself.
3. A decision rule: list the readings the text allows; if exactly one of them agrees, take it; if the
   text clearly states one reading, take it even when it does not agree (the report may be wrong, which
   is what the check is for); otherwise leave the number for review. Never take a reading the text does
   not allow just because it agrees.

The program still reads the cells, computes and decides. The evidence names the reading that was used.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck.common import CheckError, canonical  # noqa: E402
from reportcheck.protocol import validate_schema  # noqa: E402
import agent_mapping as v3  # noqa: E402
import agent_v4 as v4  # noqa: E402

PROTOCOL_ID = 'agent-mapping-json-v5'
MAX_CALLS = 6
EFFORT = 'medium'
OUTPUT_TOKENS = 8192
INPUT_LIMIT = 40000
MAX_TESTS = 6
PARAGRAPH_LIMIT = 1500

SYSTEM = v4.SYSTEM.replace(
    '- Take entities and periods from the sentence, the adjacent sentence, rule_hint and neighbours.',
    '- Take entities and periods from the sentence, the surrounding paragraph, rule_hint and neighbours.').replace(
    '- Do not choose a series, group or period the text does not indicate; if more than one reading stays '
    'plausible, answer unresolved.',
    '- A reading is allowed when the text is compatible with it. A subject that names no group (such as "the team", '
    '"the region", "we", "sales") allows each single value of that entity column and the sum of all of them; a named '
    'group or period allows only that one. Test the allowed readings before answering unresolved.') + (
    '\nDecide like an analyst:\n'
    '1. List the readings the text allows (operation, metric, rows and periods).\n'
    '2. If more than one is allowed, call test with them. test computes each reading and says only whether it agrees '
    'with the reported number at the reported precision; it never shows a value.\n'
    '3. If exactly one allowed reading agrees, submit it.\n'
    '4. If the text clearly states one reading, submit it even when it does not agree: the report may be wrong, and '
    'finding that is the purpose of the check.\n'
    '5. If several readings stay allowed and none or more than one agrees, answer unresolved.\n'
    'Never submit a reading the text does not allow just because it agrees.')

TOOLS = dict(v4.TOOLS)
TOOLS['test'] = ('Compute up to six candidate mappings. For each: whether it picks exactly one row per selection and, '
                 'if so, whether the computed value agrees with the reported number (true/false). No values are returned.')
SYSTEM_FULL = SYSTEM + '\nTools (one per call; action field):\n' + '\n'.join(f'- {k}: {v}' for k, v in TOOLS.items())

AGENT_SCHEMA = {'anyOf': v4.AGENT_SCHEMA['anyOf'] + [
    v3._action('test', mappings={'type': 'array', 'items': v4.MAPPING, 'maxItems': MAX_TESTS}),
]}


def paragraph_of(text, claim):
    """The text around the claim's sentence, without that sentence, capped in length: its paragraph, or the
    whole section under the same heading when the paragraph is little more than the sentence."""
    sentence = claim.get('sentence') or claim.get('context') or ''
    at = text.find(sentence) if sentence else -1
    if at < 0:
        return ''
    start = text.rfind('\n\n', 0, at); start = 0 if start < 0 else start + 2
    end = text.find('\n\n', at + len(sentence)); end = len(text) if end < 0 else end
    if len(text[start:end]) - len(sentence) < 80:
        heading = max(text.rfind('\n#', 0, at), -1)
        start = 0 if heading < 0 else text.find('\n', heading + 1) + 1
        following = text.find('\n#', at + len(sentence))
        end = len(text) if following < 0 else following
    paragraph = (text[start:at] + ' … ' + text[at + len(sentence):end]).replace('\n', ' ')
    paragraph = re.sub(r'\s+', ' ', re.sub(r'^#+\s*', '', paragraph)).strip(' …')
    return paragraph[:PARAGRAPH_LIMIT]


class AgentEnv(v4.AgentEnv):
    """v4 tools plus the paragraph and the test tool."""

    def __init__(self, claim, finding, data, contract, neighbours=(), paragraph=''):
        neighbour = claim.get('neighbor_sentence', '')
        context = paragraph if neighbour and neighbour in paragraph else ' '.join(x for x in (neighbour, paragraph) if x)
        super().__init__({**claim, 'neighbor_sentence': context}, finding, data, contract, neighbours)
        self.claim = claim
        self.request['paragraph'] = self.request.pop('adjacent_sentence')

    def test(self, mappings):
        """Agreement of each candidate with the reported number. Observations carry booleans, never values."""
        if not isinstance(mappings, list) or not mappings or len(mappings) > MAX_TESTS:
            return {'ok': False, 'error': 'invalid_test_list'}
        results = []
        for i, mapping in enumerate(mappings):
            observation, resolved = self.check(mapping)
            item = {'index': i}
            if resolved is None:
                item.update(selects_one_row=False, **{k: v for k, v in observation.items() if k in ('error', 'selections')})
            else:
                finding = v4.finding_for(self.claim, resolved, self.data, self.contract)
                item['selects_one_row'] = True
                if finding['verdict'] == 'unresolved':
                    item.update(agrees=None, reason=finding.get('reason_code'))
                else:
                    item['agrees'] = finding['verdict'] == 'match'
            results.append(item)
        return {'ok': True, 'results': results}


def run_episode(env, call, max_calls=MAX_CALLS):
    """call(payload) -> validated action dict. Returns (mapping or None, outcome without content)."""
    history = []; actions = []; tested = []
    for n in range(max_calls):
        answer = call(env.payload(history, max_calls - n))
        action = answer['action']; actions.append(action)
        if action == 'unresolved':
            return None, {'end': 'unresolved', 'calls': n + 1, 'actions': actions}
        if action == 'submit':
            observation, resolved = env.check(answer['mapping'])
            if resolved is not None:
                agreed = None
                for result in tested:
                    if result.get('mapping') == resolved:
                        agreed = result.get('agrees')
                return resolved, {'end': 'submitted', 'calls': n + 1, 'actions': actions, 'tested_agrees': agreed}
        elif action == 'test':
            observation = env.test(answer['mappings'])
            for mapping, result in zip(answer['mappings'], observation.get('results', [])):
                _, resolved = env.check(mapping)
                tested.append({'mapping': resolved, 'agrees': result.get('agrees')})
        elif action == 'check':
            observation, _ = env.check(answer['mapping'])
        elif action == 'rows':
            observation = env.rows(answer['filters'])
        else:
            observation = env.find_values(answer['column'], answer['text'])
        history.append({'call': answer, 'result': observation})
    return None, {'end': 'call_limit', 'calls': max_calls, 'actions': actions}


finding_for = v4.finding_for
plan = v4.plan
neighbours_for = v4.neighbours_for


def run_report(data, text, contract, call_for, **kwargs):
    """v4's whole-report task with the v5 environment and episode."""
    def make_env(claim, rule, neighbours):
        return AgentEnv(claim, rule, data, contract, neighbours, paragraph_of(text, claim))
    return v4.run_report(data, text, contract, call_for, make_env=make_env, episode=run_episode, **kwargs)


class AgentAdapter(v4.AgentAdapter):
    """The same transport with this protocol's prompt and schema."""

    def validate_response(self, response, spec):
        if spec.get('protocol', {}).get('id') == PROTOCOL_ID:
            from reportcheck.structured_output import project_schema
            validate_schema(response, project_schema(spec['schema']))
            return response
        return super().validate_response(response, spec)

    def _specification(self, payload, schema, role, *, enforce_input):
        if role != 'agent':
            return super()._specification(payload, schema, role, enforce_input=enforce_input)
        from reportcheck.structured_output import PROJECTION, project_schema
        if self.provider not in {'anthropic', 'fake'} or self.model not in {'claude-opus-5-5', 'authored-fixture-v1'}:
            raise CheckError('agent_fixed_model_required')
        parameters = {'max_output_tokens': OUTPUT_TOKENS, 'api_version': '2026-10-21',
                      'output_config': {'effort': EFFORT, 'format': {'type': 'json_schema', 'schema': project_schema(schema)}}}
        spec = {'provider': self.provider, 'model': self.model, 'parameters': parameters,
                'prompt': {'system': SYSTEM_FULL, 'payload': payload}, 'schema': schema,
                'protocol': {'id': PROTOCOL_ID, 'projection': PROJECTION}}
        if enforce_input and len(canonical(self.wire(spec, '')[0])) + 1024 > INPUT_LIMIT:
            raise CheckError('input_token_bound_exceeded')
        return spec

    def wire(self, spec, key):
        if spec.get('protocol', {}).get('id') != PROTOCOL_ID:
            return super().wire(spec, key)
        p = spec['parameters']
        body = {'model': spec['model'], 'messages': [{'role': 'user', 'content': canonical(spec['prompt']['payload']).decode()}],
                'system': spec['prompt']['system'], 'max_tokens': p['max_output_tokens'], 'output_config': p['output_config']}
        return body, {'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': p['api_version']}
