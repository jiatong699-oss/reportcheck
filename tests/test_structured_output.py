"""Protocol regression with local, invented responses only; no API calls."""

import copy
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError, canonical, signature
from reportcheck.full_report import REPORT_SCHEMA, aligned_claims
from reportcheck.model_adapter import ModelAdapter, ReportBudget
from reportcheck.protocol import RESOLVER_SCHEMA, BASELINE_SCHEMA, validate_schema
from reportcheck.structured_output import project_schema
from helpers import response
from test_model_adapter import config
from test_reference_enums import materials


class StructuredTests(TestCase):
    def setUp(self):
        t = TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.tmp = Path(t.name)
        self.config = {
            **config('anthropic'),
            'model': 'claude-opus-5-5',
            'effort': 'low',
            'output_tokens': 2048,
            'input_per_million_usd': '4',
            'output_per_million_usd': '20',
            'structured_output_roles': ['resolver', 'judge', 'report_judge'],
        }
        self.data, self.contract = materials()[:2]
        self.enterContext(patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'unit-key'}))
        self.transport = ModelAdapter(
            self.tmp / 'cache', provider='anthropic', config=self.config, allow_live=True, budget=ReportBudget('.25', 3)
        )
        self.enterContext(patch.object(ModelAdapter, '_post', side_effect=AssertionError('network prohibited')))

    def test_projection_closed_vocab_no_mutation_and_local_validation(self):
        for schema in (RESOLVER_SCHEMA, BASELINE_SCHEMA, REPORT_SCHEMA):
            original = canonical(schema)
            projected = project_schema(schema)
            assert canonical(schema) == original
            assert 'maxLength' not in canonical(projected).decode()
            assert 'maxItems' not in canonical(projected).decode()
        with self.assertRaisesRegex(CheckError, 'unsupported_api_schema_keyword'):
            project_schema({'type': 'string', 'unknown': True})
        value = {'unresolved': True, 'reason': 'x' * 201}
        validate_schema(value, project_schema(RESOLVER_SCHEMA))
        with self.assertRaises(CheckError):
            validate_schema(value, RESOLVER_SCHEMA)
        value = {'operation': 'value', 'metric': 'M_A', 'entity': ['E_A', 'E_A'], 'period_a': None, 'period_b': None}
        validate_schema(value, project_schema(RESOLVER_SCHEMA))
        with self.assertRaises(CheckError):
            validate_schema(value, RESOLVER_SCHEMA)

    def test_wire_cache_separation_writer_legacy_unchanged(self):
        for role, schema in [('resolver', RESOLVER_SCHEMA), ('judge', BASELINE_SCHEMA), ('report_judge', REPORT_SCHEMA)]:
            spec = self.transport.specification({}, schema, role)
            body, _ = self.transport.wire(spec, '')
            assert body['output_config']['effort'] == 'low'
            assert body['output_config']['format']['schema'] == project_schema(schema)
            assert spec['schema'] == schema and spec['protocol']['projection'] == 'projection-v1'
            old = copy.deepcopy(self.config)
            old.pop('structured_output_roles')
            legacy = ModelAdapter(provider='anthropic', config=old).specification({}, schema, role)
            assert signature(spec) != signature(legacy)
            for mutator in [
                lambda x: x['protocol'].update(projection='next'),
                lambda x: x['parameters']['output_config'].update(effort='high'),
                lambda x: x['parameters'].update(max_output_tokens=1024),
                lambda x: x['schema'].update(const=None),
            ]:
                changed = copy.deepcopy(spec)
                mutator(changed)
                assert signature(changed) != signature(spec)
        old = copy.deepcopy(self.config)
        old.pop('structured_output_roles')
        assert self.transport.specification({}, {'type': 'string'}, 'writer') == ModelAdapter(
            provider='anthropic', config=old
        ).specification({}, {'type': 'string'}, 'writer')
        for roles in [['writer'], ['resolver', 'resolver'], 'resolver']:
            bad = copy.deepcopy(self.config)
            bad['structured_output_roles'] = roles
            with self.assertRaises(CheckError):
                ModelAdapter(provider='anthropic', config=bad).specification({}, {}, 'writer')

    def test_strict_failures_metered_cached_without_retry(self):
        invalid = [
            '```json\n{}\n```',
            '{"unresolved":true,"reason":"a","reason":"b"}',
            '{"unresolved":true,"reason":NaN}',
            '{"unresolved":true,"reason":"a","extra":1}',
            '{"operation":"VALUE","metric":"M_A","entity":[],"period_a":null,"period_b":null}',
        ]
        for index, text in enumerate(invalid):
            t = ModelAdapter(
                self.tmp / str(index), provider='anthropic', config=self.config, allow_live=True, budget=ReportBudget('.25', 3)
            )
            reply = response(content=[{'type': 'text', 'text': text}])
            with patch.object(ModelAdapter, '_post', return_value=reply) as post:
                for _ in range(2):
                    with self.assertRaises(CheckError) as caught:
                        t.call({}, RESOLVER_SCHEMA)
                    assert caught.exception.model_record['cost_usd'] is not None
                assert post.call_count == 1

    def test_unknown_usage_timeout_model_change_and_stop_reasons(self):
        cases = [
            (response(usage={}), 'unpriced_usage'),
            (TimeoutError('private path'), 'provider_failed_requires_reconciliation'),
            (response(model='other'), 'provider_model_changed_requires_review'),
            (response(stop_reason='max_tokens'), 'provider_output_truncated'),
            (response(stop_reason='refusal'), 'provider_refused'),
        ]
        for index, (reply, code) in enumerate(cases):
            t = ModelAdapter(
                self.tmp / str(index), provider='anthropic', config=self.config, allow_live=True, budget=ReportBudget('.25', 3)
            )
            kwargs = {'side_effect': reply} if isinstance(reply, Exception) else {'return_value': reply}
            with patch.object(ModelAdapter, '_post', **kwargs) as post:
                with self.assertRaisesRegex(CheckError, code) as caught:
                    t.call({}, RESOLVER_SCHEMA)
                assert post.call_count == 1
                if index < 2:
                    assert t.budget.unknown and caught.exception.model_record['cost_usd'] is None
                    with self.assertRaisesRegex(CheckError, 'cost_unknown'):
                        t.call({'different': True}, RESOLVER_SCHEMA)
                    assert post.call_count == 1

    def test_local_alignment_and_reference_checks_stay_strict(self):
        data, contract = self.data, self.contract
        row = {
            'literal': '4',
            'sentence': '4',
            'span': {'start': 0, 'end': 1},
            'sentence_span': {'start': 0, 'end': 1},
            'verdict': 'unresolved',
            'resolution': None,
        }
        result = aligned_claims({'claims': [row]}, '5', data, contract, 'unit')
        assert result[0]['alignment_error'] == 'model_span_text_mismatch'
        from reportcheck.resolver import validate_resolution

        with self.assertRaises(CheckError):
            validate_resolution({'operation': 'value', 'metric': 'invented', 'filters': []}, data, contract)

    def test_structured_timeout_and_default_timeout(self):
        from io import BytesIO

        class Opener:
            def open(self, req, timeout):
                self.timeout = timeout
                return BytesIO(json.dumps(response()).encode())

        opener = Opener()
        from reportcheck.model_adapter import post_json

        post_json('anthropic', {'output_config': {'format': {'type': 'json_schema'}}}, {}, opener)
        assert opener.timeout == 240
        post_json('anthropic', {}, {}, opener)
        assert opener.timeout == 20

    def test_technical_counts_separate_references_spans_and_valid_abstentions(self):
        from reportcheck.structured_output import failure_counts, failure_category

        data, contract = self.data, self.contract
        row = {
            'literal': '4',
            'sentence': '4',
            'span': {'start': 0, 'end': 1},
            'sentence_span': {'start': 0, 'end': 1},
            'verdict': 'unresolved',
            'resolution': None,
        }
        bad_span = aligned_claims({'claims': [row]}, '5', data, contract, 'unit')
        bad_ref = {**row, 'verdict': 'match', 'resolution': {'operation': 'value', 'metric': 'invented', 'filters': []}}
        bad_ref = aligned_claims({'claims': [bad_ref]}, '4', data, contract, 'unit')
        assert bad_ref[0]['reference_error'] == 'invalid_metric_ref'
        assert 'alignment_error' not in bad_ref[0]
        records = [{'error': 'resolver_unresolved'}, {'validation_error': 'unknown_value_ref'}]
        before = canonical([records, bad_span, bad_ref])
        assert failure_counts(records, bad_span + bad_ref) == {'alignment': 1, 'reference': 2}
        assert canonical([records, bad_span, bad_ref]) == before
        for code in ['invalid_selector_ref', 'missing_base_end', 'invalid_period_refs']:
            assert failure_category(code) == 'reference'

    def test_failure_layers_are_independent_and_deduplicated(self):
        from reportcheck.structured_output import failure_counts

        records = [
            {'error': 'provider_invalid_json'},
            {'error': 'invalid_model_response_schema'},
            {'error': 'invalid_metric_ref'},
            {'error': 'model_span_text_mismatch'},
        ]
        assert failure_counts(records) == {'json_parse': 1, 'schema': 1, 'reference': 1, 'alignment': 1}
        record = {
            'error': 'invalid_metric_ref',
            'validation_errors': ['invalid_metric_ref', 'invalid_metric_ref', 'model_span_text_mismatch'],
        }
        assert failure_counts([record]) == {'reference': 1, 'alignment': 1}

        data, contract = self.data, self.contract
        row = {
            'literal': '4',
            'sentence': '😀4',
            'span': {'start': 1, 'end': 2},
            'sentence_span': {'start': 0, 'end': 3},
            'verdict': 'unresolved',
            'resolution': None,
        }
        emitted = aligned_claims({'claims': [row]}, '😀4', data, contract, 'unit')
        assert failure_counts([], emitted) == {'alignment': 1}
