import json
import os
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from reportcheck.common import CheckError, canonical, signature
from reportcheck.model_adapter import FakeAdapter, ModelAdapter, ReportBudget
from reportcheck.model_resolver import FakeResolver, AdapterResolver
from reportcheck.protocol import RESOLVER_SCHEMA, resolver_response
from reportcheck.comparison import prepare
from reportcheck.sanitizer import sanitize, restore
from reportcheck.storage import save_run, replay

ROOT = Path(__file__).resolve().parents[1]
ANSWER = {'unresolved': True, 'reason': 'ambiguous'}


def config(provider='openai'):
    from reportcheck.model_adapter import ENDPOINTS, KEYS

    return {
        'provider': provider,
        'model': 'transport-test-only',
        'endpoint': ENDPOINTS[provider],
        'status': 'approved_public_only',
        'api_key_env': KEYS[provider],
        'reviewed_at': 'test-only',
        'terms_url': 'https://example.invalid',
        'retention': 'test-only',
        'training': 'test-only',
        'reasoning_cost_bounded': True,
        'input_per_million_usd': '1',
        'output_per_million_usd': '5',
        'max_input_tokens': 16000,
        'second_control': {
            'kind': 'finite_balance',
            'verified_at': 'test-only',
            'evidence': 'test-only',
            'automatic_topup': False,
            'limit_usd': '10',
        },
    }


class AdapterTests(TestCase):
    def test_fake_cache_miss_never_touches_network_or_key(self):
        with (
            TemporaryDirectory() as tmp,
            patch.dict(os.environ, {'OPENAI_API_KEY': 'test-secret-must-not-leak'}),
            patch.object(ModelAdapter, '_post', side_effect=AssertionError('network')),
        ):
            with self.assertRaisesRegex(CheckError, 'resolver_cache_miss'):
                FakeAdapter(tmp).call({'sentence': 'masked'}, RESOLVER_SCHEMA)

    def test_cache_key_includes_all_five_inputs(self):
        t = FakeAdapter()
        spec = t.specification({'sentence': 'A'}, RESOLVER_SCHEMA, 'resolver')
        key = signature(spec)
        for field in ['provider', 'model', 'parameters', 'prompt', 'schema']:
            other = {**spec, field: {'changed': True}}
            self.assertNotEqual(signature(other), key)

    def test_cached_real_response_replays_without_credentials_and_detects_corruption(self):
        with (
            TemporaryDirectory() as tmp,
            patch.dict(os.environ, {}, clear=True),
            patch.object(ModelAdapter, '_post', side_effect=AssertionError('network')),
        ):
            t = ModelAdapter(tmp, provider='openai', model='recorded-test-only')
            spec = t.specification({'sentence': 'masked'}, RESOLVER_SCHEMA, 'resolver')
            # Isolated transport fixture, never committed or used in published metrics.
            t.store(
                spec,
                {
                    'source': 'real_provider_response',
                    'response': ANSWER,
                    'cost_usd': '1/1000',
                    'usage': {'input_tokens': 10, 'output_tokens': 2},
                    'date': 'test-only',
                },
            )
            answer, meta = t.call({'sentence': 'masked'}, RESOLVER_SCHEMA)
            self.assertEqual(answer, ANSWER)
            self.assertTrue(meta['cache_hit'])
            self.assertEqual(meta['new_cost_usd'], '0')
            path = Path(tmp) / (signature(spec) + '.json')
            entry = json.loads(path.read_text())
            entry['record']['response']['reason'] = 'tampered'
            path.write_bytes(canonical(entry))
            with self.assertRaisesRegex(CheckError, 'cache_integrity_failed'):
                t.call({'sentence': 'masked'}, RESOLVER_SCHEMA)

    def test_both_sentences_and_candidates_are_numeric_blind(self):
        _, _, _, plans = prepare(ROOT / 'bench/mvp/manifest.json')
        _, _, data, contract, claim, _ = plans[6]
        claim = {**claim, 'neighbor_sentence': 'Previous revenue was 987654.32 in 2025.'}
        payload, book = sanitize(claim, data, contract, 'standard')
        self.assertIn('adjacent_sentence', payload)
        self.assertNotRegex(payload['sentence'] + payload['adjacent_sentence'], r'\d')
        self.assertNotIn('987654.32', canonical(payload).decode())
        self.assertNotIn('csv', payload)
        bad = {'operation': 'value', 'metric': 'M_ZZZ', 'entity': [], 'period_a': None, 'period_b': None}
        with self.assertRaises(CheckError):
            restore(bad, book)
        for bad in [{'unresolved': 1, 'reason': 'x'}, {**ANSWER, 'verdict': 'match'}, {'unresolved': True}]:
            with self.subTest(bad=bad), self.assertRaises(CheckError):
                resolver_response(bad)

    def test_cached_mapping_run_replay_is_exact_without_cache(self):
        _, _, _, plans = prepare(ROOT / 'bench/mvp/manifest.json')
        case, raw, data, contract, _, _ = plans[6]
        with TemporaryDirectory() as tmp, patch.object(ModelAdapter, '_post', side_effect=AssertionError('network')):
            first = save_run(Path(tmp) / 'run', raw, case['report'].encode(), contract, resolver=FakeResolver(ROOT / 'bench/cache'))
            self.assertTrue(first['result']['resolver_records'][0].get('cache_hit'))
            self.assertEqual(first['result']['findings'][0]['resolution']['source'], 'model')
            second = replay(Path(tmp) / 'run', Path(tmp) / 'replay')
            self.assertEqual(first['result'], second['result'])

    def test_report_budget_pre_reserves_and_unknown_cost_blocks(self):
        b = ReportBudget('.01', 2)
        b.reserve(Fraction('.006'))
        with self.assertRaisesRegex(CheckError, 'report_budget_exhausted'):
            b.reserve(Fraction('.005'))
        b.settle(Fraction('.006'), Fraction('.002'))
        b.reserve(Fraction('.005'))
        with self.assertRaisesRegex(CheckError, 'report_call_limit'):
            b.reserve(Fraction('0'))
        b.settle(Fraction('.005'), None)
        with self.assertRaisesRegex(CheckError, 'cost_unknown'):
            b.reserve(Fraction('0'))

    def test_provider_wire_and_usage_shapes_without_network(self):
        for provider in ['openai', 'anthropic']:
            t = ModelAdapter(provider=provider, config=config(provider))
            spec = t.specification({}, RESOLVER_SCHEMA, 'resolver')
            body, headers = t.wire(spec, 'test-only-credential')
            self.assertNotIn('test-only-credential', canonical(body).decode())
            if provider == 'openai':
                self.assertIn('Authorization', headers)
                self.assertEqual(body['max_completion_tokens'], 300)
                raw = {
                    'model': t.model,
                    'usage': {'prompt_tokens': 10, 'completion_tokens': 5},
                    'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(ANSWER)}}],
                }
            else:
                self.assertIn('x-api-key', headers)
                self.assertEqual(body['max_tokens'], 2048)
                self.assertNotIn('temperature', body)
                self.assertNotIn('thinking', body)
                raw = {
                    'model': t.model,
                    'usage': {'input_tokens': 10, 'output_tokens': 5},
                    'stop_reason': 'end_turn',
                    'content': [{'type': 'text', 'text': json.dumps(ANSWER)}],
                }
            answer, usage, model = t.unpack(raw)
            self.assertEqual(answer, ANSWER)
            self.assertEqual(usage, {'input_tokens': 10, 'output_tokens': 5})
            self.assertEqual(model, t.model)

    def test_paid_path_stub_is_cached_and_stops_before_budget_overrun(self):
        # Mock transport is a unit boundary test, not a provider integration test.
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'OPENAI_API_KEY': 'credential-do-not-store'}):
            t = ModelAdapter(tmp, provider='openai', config=config(), allow_live=True, budget=ReportBudget('.05', 1))
            raw = {
                'model': t.model,
                'usage': {'prompt_tokens': 10, 'completion_tokens': 5},
                'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(ANSWER)}}],
            }
            with patch.object(t, '_post', return_value=raw) as send:
                _, meta = t.call({'sentence': 'A'}, RESOLVER_SCHEMA)
                self.assertEqual(meta['usage']['input_tokens'], 10)
                self.assertFalse(meta['cache_hit'])
                t.call({'sentence': 'A'}, RESOLVER_SCHEMA)
                self.assertEqual(send.call_count, 1)
                with self.assertRaisesRegex(CheckError, 'report_call_limit'):
                    t.call({'sentence': 'B'}, RESOLVER_SCHEMA)
                self.assertEqual(send.call_count, 1)
            for path in Path(tmp).glob('*.json'):
                self.assertNotIn('credential-do-not-store', path.read_text())

    def test_provider_credential_echo_is_never_cached(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {'OPENAI_API_KEY': 'credential-do-not-store'}):
            from reportcheck.gateway import validate_provider

            with self.assertRaisesRegex(CheckError, 'credential_echo_blocked'):
                validate_provider({**config(), 'retention': 'credential-do-not-store'})
            t = ModelAdapter(tmp, provider='openai', config=config(), allow_live=True)
            raw = {
                'model': t.model,
                'usage': {'prompt_tokens': 10, 'completion_tokens': 5},
                'choices': [
                    {'finish_reason': 'stop', 'message': {'content': json.dumps({'unresolved': True, 'reason': 'credential-do-not-store'})}}
                ],
            }
            with patch.object(t, '_post', return_value=raw), self.assertRaises(CheckError) as failed:
                t.call({}, RESOLVER_SCHEMA)
            self.assertEqual(Fraction(failed.exception.model_record['cost_usd']), Fraction(35, 1000000))
            with patch.object(t, '_post', side_effect=AssertionError('network')), self.assertRaises(CheckError) as cached:
                t.call({}, RESOLVER_SCHEMA)
            self.assertTrue(cached.exception.model_record['cache_hit'])
            self.assertEqual(cached.exception.model_record['cost_usd'], failed.exception.model_record['cost_usd'])
            for path in Path(tmp).glob('*.json'):
                self.assertNotIn('credential-do-not-store', path.read_text())
