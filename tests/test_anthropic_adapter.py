"""Synthetic protocol fixtures only: no provider credentials or live traffic."""

import json
import os
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from reportcheck.common import CheckError, signature
from reportcheck.model_adapter import ModelAdapter, ReportBudget
from reportcheck.protocol import RESOLVER_SCHEMA
from test_model_adapter import config, ANSWER


def response(stop='end_turn', content=None, usage=None):
    return {
        'model': 'transport-test-only',
        'stop_reason': stop,
        'usage': usage if usage is not None else {'input_tokens': 100, 'output_tokens': 50},
        'content': content if content is not None else [{'type': 'text', 'text': json.dumps(ANSWER)}],
    }


class AnthropicTests(TestCase):
    def test_thinking_then_multiple_text_blocks(self):
        t = ModelAdapter(provider='anthropic', config=config('anthropic'))
        text = json.dumps(ANSWER)
        raw = response(
            content=[
                {'type': 'thinking', 'thinking': 'do not persist', 'signature': 'opaque'},
                {'type': 'redacted_thinking', 'data': 'opaque'},
                {'type': 'text', 'text': text[:10]},
                {'type': 'text', 'text': text[10:]},
            ]
        )
        answer, usage, _ = t.unpack(raw)
        self.assertEqual(answer, ANSWER)
        self.assertEqual(usage['output_tokens'], 50)

    def test_effort_and_limits_change_key_and_wire_without_sampling(self):
        t = ModelAdapter(provider='anthropic', config={**config('anthropic'), 'effort': 'low'})
        spec = t.specification({}, RESOLVER_SCHEMA, 'resolver')
        body, headers = t.wire(spec, 'test-key')
        self.assertEqual(headers['anthropic-version'], '2026-10-21')
        self.assertEqual(body['output_config'], {'effort': 'low'})
        self.assertEqual(body['max_tokens'], 2048)
        for forbidden in ('temperature', 'top_p', 'top_k', 'thinking', 'tools'):
            self.assertNotIn(forbidden, body)
        t.config['effort'] = 'medium'
        self.assertNotEqual(signature(spec), signature(t.specification({}, RESOLVER_SCHEMA, 'resolver')))
        t.config['output_tokens'] = 4097
        with self.assertRaisesRegex(CheckError, 'output_limit_invalid'):
            t.specification({}, RESOLVER_SCHEMA, 'resolver')

    def test_stop_reasons_are_not_success_even_with_valid_json(self):
        t = ModelAdapter(provider='anthropic', config=config('anthropic'))
        for stop, code in [
            ('refusal', 'provider_refused'),
            ('max_tokens', 'provider_output_truncated'),
            ('model_context_window_exceeded', 'provider_output_truncated'),
            ('tool_use', 'provider_incomplete_response'),
            ('pause_turn', 'provider_incomplete_response'),
        ]:
            with self.subTest(stop=stop), self.assertRaisesRegex(CheckError, code):
                t.unpack(response(stop))

    def test_empty_malformed_and_unexpected_blocks_fail_closed(self):
        t = ModelAdapter(provider='anthropic', config=config('anthropic'))
        for blocks, code in [
            ([], 'provider_empty_text'),
            ([{'type': 'thinking', 'thinking': 'x'}], 'provider_empty_text'),
            ([{'type': 'text', 'text': '{"unresolved":true, "unresolved":false}'}], 'provider_invalid_json'),
            ([{'type': 'text', 'text': 'NaN'}], 'provider_invalid_json'),
            ([{'type': 'text', 'text': '```json\n{}\n```'}], 'provider_invalid_json'),
            ([{'type': 'tool_use', 'input': {}}], 'provider_unexpected_content'),
        ]:
            with self.subTest(blocks=blocks), self.assertRaisesRegex(CheckError, code):
                t.unpack(response(content=blocks))

    def test_truncated_refusal_and_bad_json_keep_cost_without_retry(self):
        for raw in [response('max_tokens'), response('refusal'), response(content=[{'type': 'text', 'text': 'broken'}])]:
            with (
                self.subTest(stop=raw['stop_reason']),
                TemporaryDirectory() as tmp,
                patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test-credential-never-store'}),
            ):
                t = ModelAdapter(tmp, provider='anthropic', config=config('anthropic'), allow_live=True)
                with patch.object(t, '_post', return_value=raw) as post:
                    with self.assertRaises(CheckError) as first:
                        t.call({}, RESOLVER_SCHEMA)
                    self.assertEqual(Fraction(first.exception.model_record['cost_usd']), Fraction(350, 1000000))
                    self.assertIsNone(first.exception.model_record['response'])
                    with self.assertRaises(CheckError) as cached:
                        t.call({}, RESOLVER_SCHEMA)
                    self.assertEqual(post.call_count, 1)
                    self.assertEqual(cached.exception.model_record['new_cost_usd'], '0')
                self.assertEqual(t.budget.spent, Fraction(350, 1000000))

    def test_unpriced_cache_usage_blocks_following_request(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test-credential-never-store'}):
            t = ModelAdapter(tmp, provider='anthropic', config=config('anthropic'), allow_live=True)
            raw = response(usage={'input_tokens': 100, 'output_tokens': 50, 'cache_read_input_tokens': 20})
            with patch.object(t, '_post', return_value=raw) as post:
                with self.assertRaisesRegex(CheckError, 'unpriced_usage'):
                    t.call({}, RESOLVER_SCHEMA)
                with self.assertRaisesRegex(CheckError, 'cost_unknown'):
                    t.call({'different': True}, RESOLVER_SCHEMA)
                self.assertEqual(post.call_count, 1)

    def test_thinking_is_absent_from_saved_record(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test-credential'}):
            t = ModelAdapter(tmp, provider='anthropic', config=config('anthropic'), allow_live=True)
            raw = response(
                content=[{'type': 'thinking', 'thinking': 'private-thinking-sentinel'}, {'type': 'text', 'text': json.dumps(ANSWER)}]
            )
            with patch.object(t, '_post', return_value=raw):
                t.call({}, RESOLVER_SCHEMA)
            for path in Path(tmp).glob('*.json'):
                self.assertNotIn('private-thinking-sentinel', path.read_text())
                self.assertNotIn('test-credential', path.read_text())

    def test_larger_output_limit_reserves_before_sending(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test-credential-never-store'}):
            t = ModelAdapter(tmp, provider='anthropic', config=config('anthropic'), allow_live=True, budget=ReportBudget('0.0001', 1))
            with patch.object(t, '_post', side_effect=AssertionError('must not send')):
                with self.assertRaisesRegex(CheckError, 'report_budget_exhausted'):
                    t.call({}, RESOLVER_SCHEMA)
