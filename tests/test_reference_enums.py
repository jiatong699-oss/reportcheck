"""Invented temporary fixtures only. No runtime archives, gold or live network."""

import copy
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError, canonical, signature
from reportcheck.contracts import draft, confirm
from reportcheck.parser import dataset
from reportcheck.sanitizer import sanitize, restore
from reportcheck.protocol import RESOLVER_SCHEMA, BASELINE_SCHEMA, resolver_response, validate_schema
from reportcheck.full_report import REPORT_SCHEMA, payload as report_payload, aligned_claims
from reportcheck.comparison import baseline_payload, baseline_result
from reportcheck.model_adapter import ModelAdapter, FakeAdapter, FAKE_MODEL, ReportBudget
from reportcheck.resolver import validate_resolution
from reportcheck.reference_enums import schema_limits, PROTOCOL, configured_roles
from test_model_adapter import config

ROLES = ['resolver', 'judge', 'report_judge']


def materials(raw=b'region,year,other_period,revenue_private\nNorth,2023,Q1,11\nNorth,2024,Q2,13\nSouth,2023,Q1,17\nSouth,2024,Q2,19\n'):
    data = dataset(raw)
    contract = draft(data)
    for col in contract['columns']:
        if col['role'] == 'metric':
            col.update(unit='count', input_scale='1')
    contract = confirm(contract, data)
    text = 'North revenue_private was 13 in 2024.'
    claim = {'context': text, 'neighbor_sentence': ''}
    sanitized, book = sanitize(claim, data, contract, 'standard')
    return data, contract, text, raw, sanitized, book


def settings():
    return {
        **config('anthropic'),
        'structured_output_roles': ROLES,
        'reference_enum_roles': ROLES,
        'output_tokens_by_role': {'resolver': 1024, 'judge': 1024, 'report_judge': 4096},
    }


def replies(spec):
    book = spec['reference_codebook']
    metric = next(iter(book['metrics']))
    if spec['reference_role'] == 'resolver':
        return {
            'operation': 'value',
            'metric': metric,
            **({'entity': list(book['entities'])[:1]} if book['entities'] else {}),
            'period_a': None,
            'period_b': None,
        }
    resolution = {'operation': 'value', 'metric': metric, **({'filters': []} if book['entities'] or book['periods'] else {})}
    if spec['reference_role'] == 'judge':
        return {'verdict': 'match', 'resolution': resolution}
    return {
        'claims': [
            {
                'literal': '4',
                'sentence': '😀4',
                'span': {'start': 2, 'end': 3},
                'sentence_span': {'start': 0, 'end': 3},
                'verdict': 'match',
                'resolution': resolution,
            }
        ]
    }


class EnumTests(TestCase):
    def setUp(self):
        self.data, self.contract, self.text, self.raw, self.resolver_payload, self.book = materials()
        self.payloads = {
            'resolver': self.resolver_payload,
            'judge': baseline_payload({'report': self.text}, self.raw, self.contract),
            'report_judge': report_payload('😀4', self.raw, self.contract),
        }
        self.schemas = {'resolver': RESOLVER_SCHEMA, 'judge': BASELINE_SCHEMA, 'report_judge': REPORT_SCHEMA}
        self.transport = ModelAdapter(provider='anthropic', config=settings())
        self.enterContext(patch.object(ModelAdapter, '_post', side_effect=AssertionError('no network')))

    def spec(self, role):
        return self.transport.specification(self.payloads[role], self.schemas[role], role)

    def test_three_roles_enum_schema_has_no_source_names_and_no_mutation(self):
        for role in ROLES:
            before = canonical([self.payloads[role], self.schemas[role]])
            spec = self.spec(role)
            wire, _ = self.transport.wire(spec, '')
            schema = wire['output_config']['format']['schema']
            self.assertEqual(spec['protocol']['id'], PROTOCOL)
            encoded = canonical(schema).decode()
            for private in ['North', 'revenue_private', 'col:', 'val:', '2023', '2024']:
                self.assertNotIn(private, encoded)
            self.assertIn('M_A', encoded)
            self.assertIn('E_A', encoded)
            self.assertIn('T_A', encoded)
            validate_schema(replies(spec), schema)
            self.assertEqual(before, canonical([self.payloads[role], self.schemas[role]]))
            self.assertEqual(spec['protocol']['enum_schema_sha256'], signature(schema))
            self.assertNotIn('reference_codebook', wire)
            self.assertNotIn('JSON Schema:', wire['system'])
            self.assertIn('Local constraints:', wire['system'])

    def test_decoding_retains_original_schema_and_independent_position_checks(self):
        for role in ROLES:
            spec = self.spec(role)
            decoded = self.transport.validate_response(replies(spec), spec)
            validate_schema(decoded, self.schemas[role])
            if role == 'resolver':
                resolver_response(decoded)
                validate_resolution(restore(decoded, self.book), self.data, self.contract)
            elif role == 'judge':
                baseline_result(decoded, self.data, self.contract)
            else:
                rows = aligned_claims(decoded, '😀4', self.data, self.contract, 'invented')
                self.assertNotIn('validation_errors', rows[0])
                rows = aligned_claims(decoded, '😀5', self.data, self.contract, 'invented')
                self.assertEqual(rows[0]['alignment_error'], 'model_span_text_mismatch')

    def test_enum_valid_period_combination_still_rejected_by_local_reference_validator(self):
        spec = self.spec('judge')
        answer = replies(spec)
        periods = spec['reference_codebook']['periods']
        a = next(k for k, v in periods.items() if v['column'] == 'col:year')
        b = next(k for k, v in periods.items() if v['column'] == 'col:other_period')
        answer['resolution'].update(operation='diff', base=a, end=b)
        decoded = self.transport.validate_response(answer, spec)
        with self.assertRaisesRegex(CheckError, 'invalid_period_refs'):
            baseline_result(decoded, self.data, self.contract)

    def test_invalid_member_and_case_never_coerced(self):
        for role in ROLES:
            spec = self.spec(role)
            for bad in ['M_MISSING', 'm_a', 'col:revenue_private']:
                answer = replies(spec)
                target = answer if role == 'resolver' else answer if role == 'judge' else answer['claims'][0]
                target = target if role == 'resolver' else target['resolution']
                target['metric'] = bad
                with self.assertRaisesRegex(CheckError, 'invalid_.*ref'):
                    self.transport.validate_response(answer, spec)
        spec = self.spec('judge')
        answer = replies(spec)
        answer.pop('verdict')
        with self.assertRaisesRegex(CheckError, 'invalid_model_response_schema'):
            self.transport.validate_response(answer, spec)

    def test_candidate_reordering_is_deterministic_and_changes_isolate_cache(self):
        original = self.spec('resolver')
        request = copy.deepcopy(self.resolver_payload)
        request['candidates'].reverse()
        for candidate in request['candidates']:
            candidate['values'].reverse()
        other = self.transport.specification(request, RESOLVER_SCHEMA, 'resolver')
        self.assertEqual(signature(original), signature(other))
        next(c for c in request['candidates'] if c['role'] == 'entity')['values'].append({'ref': 'E_UNIT_NEW', 'label': 'Invented'})
        changed = self.transport.specification(request, RESOLVER_SCHEMA, 'resolver')
        self.assertNotEqual(signature(original), signature(changed))
        for field in ['enum_schema_sha256', 'codebook_sha256']:
            self.assertNotEqual(original['protocol'][field], changed['protocol'][field])
        fewer = copy.deepcopy(self.resolver_payload)
        index = next(i for i, c in enumerate(fewer['candidates']) if c['role'] == 'metric')
        fewer['candidates'].pop(index)
        self.assertNotEqual(signature(original), signature(self.transport.specification(fewer, RESOLVER_SCHEMA, 'resolver')))
        version = copy.deepcopy(original)
        version['protocol']['id'] = 'next-version'
        self.assertNotEqual(signature(original), signature(version))

    def test_fake_roundtrip_and_old_cache_cannot_be_reused(self):
        with TemporaryDirectory() as tmp:
            for role in ROLES:
                old = FakeAdapter(tmp)
                new = FakeAdapter(tmp, config={'reference_enum_roles': ROLES})
                legacy = old.specification(self.payloads[role], self.schemas[role], role)
                old.store(legacy, {'source': 'authored_fake_fixture', 'response': {'unresolved': True, 'reason': 'invented'}})
                with self.assertRaisesRegex(CheckError, 'cache_miss'):
                    new.call(self.payloads[role], self.schemas[role], role)
                spec = new.specification(self.payloads[role], self.schemas[role], role)
                self.assertNotEqual(signature(spec), signature(legacy))
                new.store(spec, {'source': 'authored_fake_fixture', 'response': replies(spec), 'model_id': FAKE_MODEL})
                answer, meta = new.call(self.payloads[role], self.schemas[role], role)
                validate_schema(answer, self.schemas[role])
                self.assertTrue(meta['cache_hit'])
                self.assertEqual(meta['new_request_attempts'], 0)
                self.assertTrue((Path(tmp) / (signature(legacy) + '.json')).exists())

    def test_empty_domains_do_not_invent_reference_values(self):
        _, c, _, raw, payload, _ = materials(b'x\n4\n')
        bp = baseline_payload({'report': '4'}, raw, c)
        for role, schema, p in [('resolver', RESOLVER_SCHEMA, payload), ('judge', BASELINE_SCHEMA, bp)]:
            spec = self.transport.specification(p, schema, role)
            response = replies(spec)
            decoded = self.transport.validate_response(response, spec)
            self.assertEqual(decoded.get('entity', decoded.get('resolution', {}).get('filters')), [])
        payload = copy.deepcopy(self.resolver_payload)
        payload['candidates'] = [c for c in payload['candidates'] if c['role'] != 'metric']
        spec = self.transport.specification(payload, RESOLVER_SCHEMA, 'resolver')
        self.assertEqual(self.transport.validate_response({'unresolved': True, 'reason': 'invented no metric'}, spec)['unresolved'], True)
        c = copy.deepcopy(c)
        c['columns'][0]['role'] = 'ignore'
        bp = baseline_payload({'report': '4'}, raw, c)
        spec = self.transport.specification(bp, BASELINE_SCHEMA, 'judge')
        self.assertEqual(self.transport.validate_response({'verdict': 'unresolved', 'resolution': None}, spec)['verdict'], 'unresolved')

    def test_schema_limit_boundaries(self):
        from reportcheck.sanitizer import letters
        from reportcheck import reference_enums as e

        self.assertEqual(schema_limits({'type': 'string', 'enum': ['M_' + letters(i) for i in range(512)]})['enum_entries'], 512)
        with self.assertRaisesRegex(CheckError, 'entry_limit'):
            schema_limits({'type': 'string', 'enum': ['M_' + letters(i) for i in range(513)]})
        for field, limit, code in [
            ('MAX_ENUM_BYTES', 2, 'byte_limit'),
            ('MAX_SCHEMA_BYTES', 2, 'schema_size_limit'),
            ('MAX_OPTIONAL', 0, 'optional_limit'),
            ('MAX_UNIONS', 0, 'union_limit'),
        ]:
            schema = {'type': 'object', 'properties': {'x': {'anyOf': [{'type': 'string', 'enum': ['M_A']}, {'type': 'null'}]}}}
            with patch.object(e, field, limit), self.assertRaisesRegex(CheckError, code):
                schema_limits(schema)
        exact = {'type': 'string', 'enum': ['X' * e.MAX_ENUM_BYTES]}
        schema_limits(exact)
        exact['enum'][0] += 'X'
        with self.assertRaisesRegex(CheckError, 'byte_limit'):
            schema_limits(exact)

    def test_schema_and_input_limits_stop_before_key_or_transport_no_truncation(self):
        def forbid(*args, **kwargs):
            raise AssertionError('credential lookup prohibited')

        with patch('os.environ.get', side_effect=forbid), patch('reportcheck.reference_enums.MAX_ENUM_ENTRIES', 1):
            with self.assertRaisesRegex(CheckError, 'entry_limit'):
                self.transport.call(self.resolver_payload, RESOLVER_SCHEMA)
        limited = ModelAdapter(provider='anthropic', config={**settings(), 'max_input_tokens': 1})
        with patch('os.environ.get', side_effect=forbid):
            with self.assertRaisesRegex(CheckError, 'input_token_bound_exceeded'):
                limited.call(self.payloads['judge'], BASELINE_SCHEMA, 'judge')

    def test_role_config_requires_structured_anthropic_and_excludes_writer(self):
        with self.assertRaisesRegex(CheckError, 'requires_structured'):
            configured_roles({'reference_enum_roles': ['judge']}, 'anthropic')
        for roles, provider in [(['writer'], 'fake'), (['judge', 'judge'], 'fake'), (['judge'], 'openai')]:
            with self.assertRaisesRegex(CheckError, 'roles_invalid'):
                configured_roles({'reference_enum_roles': roles}, provider)
        old = settings()
        old.pop('reference_enum_roles')
        new_writer = self.transport.specification({}, {'type': 'object', 'additionalProperties': False}, 'writer')
        old_writer = ModelAdapter(provider='anthropic', config=old).specification(
            {}, {'type': 'object', 'additionalProperties': False}, 'writer'
        )
        self.assertEqual(signature(new_writer), signature(old_writer))

    def test_metered_reference_failure_is_replayed_without_another_stub_call(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'invented-unit-key'}):
            t = ModelAdapter(tmp, provider='anthropic', config=settings(), allow_live=True, budget=ReportBudget('1', 3))
            answer = replies(self.spec('judge'))
            answer['resolution']['metric'] = 'M_MISSING'
            returned = {
                'model': t.model,
                'stop_reason': 'end_turn',
                'usage': {'input_tokens': 100, 'output_tokens': 20},
                'content': [{'type': 'text', 'text': json.dumps(answer)}],
            }
            with patch.object(ModelAdapter, '_post', return_value=returned) as post:
                for _ in range(2):
                    with self.assertRaisesRegex(CheckError, 'invalid_metric_ref') as caught:
                        t.call(self.payloads['judge'], BASELINE_SCHEMA, 'judge')
                    record = caught.exception.model_record
                    self.assertEqual(record['failure_category'], 'reference')
                    self.assertIsNotNone(record['cost_usd'])
                self.assertEqual(post.call_count, 1)

    def test_three_role_local_transport_stubs_have_original_output_contract(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'invented-unit-key'}):
            t = ModelAdapter(tmp, provider='anthropic', config=settings(), allow_live=True, budget=ReportBudget('1', 3))
            for role in ROLES:
                spec = t.specification(self.payloads[role], self.schemas[role], role)
                returned = {
                    'model': t.model,
                    'stop_reason': 'end_turn',
                    'usage': {'input_tokens': 100, 'output_tokens': 20},
                    'content': [{'type': 'text', 'text': json.dumps(replies(spec))}],
                }
                with patch.object(ModelAdapter, '_post', return_value=returned) as post:
                    for _ in range(2):
                        answer, meta = t.call(self.payloads[role], self.schemas[role], role)
                        validate_schema(answer, self.schemas[role])
                    self.assertEqual(post.call_count, 1)
                    self.assertTrue(meta['cache_hit'])

    def test_schema_admission_failures_are_not_reference_or_position_errors(self):
        from reportcheck.structured_output import failure_counts

        codes = [
            'reference_enum_entry_limit',
            'reference_enum_byte_limit',
            'reference_enum_schema_size_limit',
            'reference_enum_optional_limit',
            'reference_enum_union_limit',
        ]
        self.assertEqual(failure_counts([{'error': c} for c in codes]), {'schema': 5})
