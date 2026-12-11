"""Exhaustive invented operation shapes; no natural reports or human annotations."""

import copy
import itertools
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from collections import Counter
from reportcheck.common import CheckError, signature
from reportcheck.operation_contract import schema, VERSION
from reportcheck.protocol import RESOLVER_SCHEMA, BASELINE_SCHEMA, validate_schema, resolver_response
from reportcheck.full_report import REPORT_SCHEMA, payload, aligned_claims
from reportcheck.comparison import baseline_payload, baseline_result
from reportcheck.reference_enums import decode
from reportcheck.structured_output import project_schema
from reportcheck.sanitizer import restore
from reportcheck.resolver import validate_resolution
from reportcheck.formal_failures import relation
from reportcheck.model_adapter import ModelAdapter
from test_reference_enums import materials, settings


def config():
    return {**settings(), 'operation_schema_version': 'v3'}


class OperationContractTests(TestCase):
    def setUp(self):
        self.data, self.contract, self.text, self.raw, self.request, self.book = materials()
        self.payloads = {
            'resolver': self.request,
            'judge': baseline_payload({'report': self.text}, self.raw, self.contract),
            'report_judge': payload('😀4', self.raw, self.contract),
        }
        self.schemas = {'resolver': RESOLVER_SCHEMA, 'judge': BASELINE_SCHEMA, 'report_judge': REPORT_SCHEMA}
        self.transport = ModelAdapter(provider='anthropic', config=config())
        self.enterContext(patch.object(ModelAdapter, '_post', side_effect=AssertionError('no network')))

    def spec(self, role):
        return self.transport.specification(self.payloads[role], self.schemas[role], role)

    def test_exhaustive_schema_decode_and_final_validation_agree_or_specific_relations(self):
        for role in self.schemas:
            spec = self.spec(role)
            book = spec['reference_codebook']
            periods = list(book['periods'])[:2]
            if role != 'resolver':
                groups = {}
                for code, ref in book['periods'].items():
                    groups.setdefault(ref['column'], []).append(code)
                periods = next(v[:2] for v in groups.values() if len(v) >= 2)
            accepted = Counter()
            rejected = 0
            for op, a, b in itertools.product(['value', 'diff', 'pct_change'], ['OMITTED', None, *periods], ['OMITTED', None, *periods]):
                row = {'operation': op, 'metric': next(iter(book['metrics']))}
                if role == 'resolver':
                    row['entity'] = []
                    for k, v in [('period_a', a), ('period_b', b)]:
                        if v != 'OMITTED':
                            row[k] = v
                    answer = row
                else:
                    row['filters'] = []
                    for k, v in [('base', a), ('end', b)]:
                        if v != 'OMITTED':
                            row[k] = v
                    answer = {'verdict': 'match', 'resolution': row}
                    if role == 'report_judge':
                        answer = {
                            'claims': [
                                dict(answer, literal='4', sentence='😀4', span={'start': 2, 'end': 3}, sentence_span={'start': 0, 'end': 3})
                            ]
                        }
                try:
                    validate_schema(answer, spec['wire_schema'])
                except CheckError:
                    rejected += 1
                    continue
                validate_schema(answer, project_schema(spec['wire_schema']))
                result = decode(answer, spec)
                try:
                    if role == 'resolver':
                        resolver_response(result)
                        context = restore(result, self.book)
                        validate_resolution(context, self.data, self.contract)
                    elif role == 'judge':
                        baseline_result(result, self.data, self.contract)
                    else:
                        emitted = aligned_claims(result, '😀4', self.data, self.contract, 'synthetic')
                        self.assertNotIn('alignment_error', emitted[0])
                        if 'reference_error' in emitted[0]:
                            raise CheckError(emitted[0]['reference_error'])
                    accepted['valid'] += 1
                except CheckError as exc:
                    context = (
                        result if role == 'resolver' else result['resolution'] if role == 'judge' else result['claims'][0]['resolution']
                    )
                    self.assertTrue(
                        relation(
                            exc.code, context, None if role == 'resolver' else self.data, None if role == 'resolver' else self.contract
                        ),
                        exc.code,
                    )
                    self.assertIn(exc.code, {'invalid_resolver_periods', 'duplicate_source_reference'})
                    accepted['registered_relation'] += 1
            self.assertGreater(rejected, 0)
            self.assertGreater(accepted['valid'], 0)
            self.assertGreater(accepted['registered_relation'], 0)

    def test_three_roles_closed_unresolved_shape_and_no_null_field_repair(self):
        for role in self.schemas:
            spec = self.spec(role)
            answer = {'unresolved': True, 'reason': 'ambiguous'} if role == 'resolver' else {'verdict': 'unresolved', 'resolution': None}
            if role == 'report_judge':
                answer = {
                    'claims': [dict(answer, literal='4', sentence='😀4', span={'start': 2, 'end': 3}, sentence_span={'start': 0, 'end': 3})]
                }
            validate_schema(answer, spec['wire_schema'])
            decode(answer, spec)
            bad = copy.deepcopy(answer)
            row = bad if role != 'report_judge' else bad['claims'][0]
            row['unexpected'] = None
            with self.assertRaises(CheckError):
                decode(bad, spec)
        with self.assertRaises(CheckError):
            validate_schema({'verdict': 'match', 'resolution': None}, schema('judge'))

    def test_legacy_cache_is_not_reused_and_all_versioned_fields_participate(self):
        with TemporaryDirectory() as tmp:
            old = ModelAdapter(tmp, provider='anthropic', config=settings())
            oldspec = old.specification(self.payloads['judge'], BASELINE_SCHEMA, 'judge')
            old.store(
                oldspec, {'source': 'real_provider_response', 'response': {'verdict': 'unresolved', 'resolution': None}, 'cost_usd': '0'}
            )
            new = ModelAdapter(tmp, provider='anthropic', config=config())
            spec = new.specification(self.payloads['judge'], BASELINE_SCHEMA, 'judge')
            self.assertEqual(spec['protocol']['id'], VERSION)
            self.assertEqual(spec['protocol']['references'], 'dynamic-reference-enum-v2')
            self.assertEqual(spec['protocol']['serialization'], 'enum-wire-v2')
            self.assertNotEqual(signature(spec), signature(oldspec))
            with self.assertRaisesRegex(CheckError, 'resolver_cache_miss'):
                new.call(self.payloads['judge'], BASELINE_SCHEMA, 'judge')
            self.assertEqual(old.call(self.payloads['judge'], BASELINE_SCHEMA, 'judge')[0]['resolution'], None)
            for field in ['wire_schema', 'reference_codebook', 'protocol']:
                changed = copy.deepcopy(spec)
                changed[field] = {'unit': 'changed'}
                self.assertNotEqual(signature(spec), signature(changed))

    def test_fake_v3_replay_three_roles_and_empty_candidate_domains(self):
        from reportcheck.model_adapter import FakeAdapter

        for role in self.schemas:
            with TemporaryDirectory() as tmp:
                fake = FakeAdapter(tmp)
                fake.config.update(operation_schema_version='v3', reference_enum_roles=list(self.schemas))
                spec = fake.specification(self.payloads[role], self.schemas[role], role)
                answer = (
                    {'unresolved': True, 'reason': 'ambiguous'} if role == 'resolver' else {'verdict': 'unresolved', 'resolution': None}
                )
                if role == 'report_judge':
                    answer = {'claims': []}
                fake.store(spec, {'source': 'authored_fake_fixture', 'response': answer, 'cost_usd': '0'})
                self.assertTrue(fake.call(self.payloads[role], self.schemas[role], role)[1]['cache_hit'])
            for book in [{'metrics': {}, 'entities': {}, 'periods': {}}, {'metrics': {'M_A': 'col:m'}, 'entities': {}, 'periods': {}}]:
                wire = schema(role, book)
                self.assertIsInstance(project_schema(wire), dict)
                self.assertNotIn('"enum": []', json.dumps(wire))

    def test_admission_limits_fail_before_post_and_relation_predicates_are_narrow(self):
        with patch('reportcheck.reference_enums.MAX_UNIONS', 0):
            with self.assertRaisesRegex(CheckError, 'reference_enum_union_limit'):
                self.spec('report_judge')
        self.assertFalse(relation('invalid_resolver_periods', {'operation': 'diff', 'period_a': None, 'period_b': None}))
        self.assertFalse(relation('extra_operation_fields', {'operation': 'value', 'base': None}))
        self.assertFalse(relation('duplicate_filter', {'filters': []}))
        self.assertTrue(relation('duplicate_filter', {'filters': [{'column': 'col:x'}, {'column': 'col:x'}]}))
        self.assertFalse(
            relation(
                'invalid_period_refs',
                {
                    'operation': 'diff',
                    'base': {'column': 'col:unknown', 'equals': 'val:a'},
                    'end': {'column': 'col:other', 'equals': 'val:b'},
                },
                self.data,
                self.contract,
            )
        )

    def test_v3_second_reference_defense_rejects_nonmember_for_all_roles(self):
        for role in self.schemas:
            spec = self.spec(role)
            book = spec['reference_codebook']
            if role == 'resolver':
                answer = {'operation': 'value', 'metric': 'M_ZZZ', 'entity': [], 'period_a': None, 'period_b': None}
            else:
                answer = {'verdict': 'match', 'resolution': {'operation': 'value', 'metric': 'M_ZZZ', 'filters': []}}
                if role == 'report_judge':
                    answer = {
                        'claims': [
                            dict(answer, literal='4', sentence='😀4', span={'start': 2, 'end': 3}, sentence_span={'start': 0, 'end': 3})
                        ]
                    }
            self.assertNotIn('M_ZZZ', book['metrics'])
            with self.assertRaisesRegex(CheckError, 'invalid_(?:metric|resolver)_ref'):
                decode(answer, spec)
