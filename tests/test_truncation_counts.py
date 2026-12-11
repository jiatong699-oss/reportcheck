"""Invented text only; counters are never answers or evaluation labels."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from reportcheck.truncation import counts, complete_items
from reportcheck.common import CheckError, canonical
from reportcheck.model_adapter import ModelAdapter, ReportBudget
from reportcheck.protocol import RESOLVER_SCHEMA
from test_model_adapter import config
from helpers import response


class TruncationCountsTests(TestCase):
    def test_nested_escaped_multibyte_items_and_partial_tail(self):
        first = {'x': 'escaped " },] 😀中文'}
        second = {'a': [{'b': 2}]}
        text = '{"other":true,"claims":[' + json.dumps(first, ensure_ascii=False) + ',' + json.dumps(second) + ',{"private":'
        blocks = [
            {'type': 'thinking', 'thinking': 'DO_NOT_STORE_THINKING'},
            {'type': 'text', 'text': text[:30]},
            {'type': 'text', 'text': text[30:]},
        ]
        actual = counts(blocks)
        self.assertEqual(actual, {'text_characters': len(text), 'text_utf8_bytes': len(text.encode()), 'complete_top_level_items': 2})
        self.assertNotIn('DO_NOT_STORE_THINKING', canonical(actual).decode())
        self.assertNotIn('escaped', canonical(actual).decode())

    def test_missing_empty_truncated_and_malformed_arrays(self):
        for text, expected in [
            ('', None),
            ('{"clai', None),
            ('{"claims":', None),
            ('{"claims":[]}', 0),
            ('{"claims":[', 0),
            ('[{"x":', 0),
            ('[{}', 1),
            ('[12', 0),
            ('[12e', 0),
            ('[{}, {"a":1,"a":2}', 1),
            ('{"claims":true}', None),
            ('[{}, {"nested":[1,2]}]', 2),
        ]:
            with self.subTest(text=text):
                self.assertEqual(complete_items(text), expected)

    def test_malformed_blocks_or_surrogates_never_break_accounting(self):
        self.assertIsNone(counts([{'type': 'text', 'text': 1}])['text_characters'])
        result = counts([{'type': 'text', 'text': '\ud800'}])
        self.assertEqual(result['text_characters'], 1)
        self.assertIsNone(result['text_utf8_bytes'])

    def test_truncated_call_caches_counts_and_cost_without_text_or_thinking(self):
        with TemporaryDirectory() as tmp:
            c = config('anthropic')
            adapter = ModelAdapter(tmp, provider='anthropic', config=c, allow_live=True, budget=ReportBudget('.2', 1))
            text = '{"claims":[{"private":"ANSWER_MUST_NOT_PERSIST"},{"incomplete":'
            returned = response(
                stop_reason='max_tokens',
                content=[{'type': 'thinking', 'thinking': 'NO_THINKING'}, {'type': 'text', 'text': text}],
                model=c['model'],
            )
            with patch.dict('os.environ', {'ANTHROPIC_API_KEY': 'UNIT_SECRET'}), patch.object(ModelAdapter, '_post', return_value=returned):
                with self.assertRaises(CheckError) as caught:
                    adapter.call({'sentence': 'invented'}, RESOLVER_SCHEMA)
            record = caught.exception.model_record
            self.assertEqual(record['truncation_counts']['complete_top_level_items'], 1)
            self.assertEqual(record['cost_usd'], '7/20000')
            cache = next(Path(tmp).glob('*.json')).read_text()
            for private in ['ANSWER_MUST_NOT_PERSIST', 'NO_THINKING', 'UNIT_SECRET']:
                self.assertNotIn(private, cache)
            self.assertIsNone(record['response'])
