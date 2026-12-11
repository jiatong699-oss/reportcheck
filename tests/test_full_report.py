import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError, utf16
from reportcheck.full_report import payload, REPORT_SCHEMA, aligned_claims
from reportcheck.model_adapter import FakeAdapter, FAKE_MODEL
from reportcheck.protocol import validate_schema
from reportcheck.report_eval import prepare, run, score_spans

ROOT = Path(__file__).resolve().parents[1]


class FullReportTests(TestCase):
    def test_schema_and_exact_alignment_including_emoji(self):
        _, _, plans = prepare(ROOT / 'bench/mvp-reports/manifest.json')
        _, raw, _, data, contract = plans[0]
        text = '😀中文 12 and 12.'
        start = utf16(text, text.rindex('12'))
        claim = {
            'literal': '12',
            'sentence': text,
            'span': {'start': start, 'end': start + 2},
            'sentence_span': {'start': 0, 'end': utf16(text, len(text))},
            'verdict': 'unresolved',
            'resolution': None,
        }
        validate_schema({'claims': [claim]}, REPORT_SCHEMA)
        row = aligned_claims({'claims': [claim]}, text, data, contract, 'r')[0]
        self.assertNotIn('alignment_error', row)
        bad = {**claim, 'literal': '13'}
        self.assertIn('alignment_error', aligned_claims({'claims': [bad]}, text, data, contract, 'r')[0])
        with self.assertRaises(CheckError):
            validate_schema({'claims': [{**claim, 'span': {'start': True, 'end': 3}}]}, REPORT_SCHEMA)
        sent = payload(text, raw, contract)
        self.assertEqual(sent['report'], text)
        self.assertNotIn('targets', sent)

    def test_wrong_span_extra_duplicate_and_wrong_mapping_share_scoring(self):
        resolution = {'operation': 'value', 'metric': 'col:x', 'filters': []}
        gold = [
            {
                'target_id': 'a',
                'report_id': 'r',
                'span': {'start': 0, 'end': 2},
                'label': 'mismatch',
                'resolution': resolution,
                'semantics': 'value',
                'source_group': 's',
            }
        ]
        good = {'report_id': 'r', 'span': {'start': 0, 'end': 2}, 'verdict': 'mismatch', 'resolution': resolution}
        bad = {**good, 'alignment_error': 'bad_slice'}
        from reportcheck.structured_output import failure_counts

        self.assertEqual(failure_counts([], [bad]), {'alignment': 1})
        self.assertEqual(failure_counts([], [{**bad, 'reference_error': 'invalid_metric_ref'}]), {'alignment': 1, 'reference': 1})
        scores = score_spans(gold, [bad])
        self.assertEqual((scores['missing_targets'], scores['alignment_failures'], scores['fp']), (1, 1, 1))
        scores = score_spans(gold, [good, good, {**good, 'span': {'start': 3, 'end': 5}, 'verdict': 'match'}])
        self.assertEqual((scores['tp'], scores['fp'], scores['extra_predictions'], scores['duplicate_predictions']), (1, 1, 1, 1))
        self.assertEqual(scores['extraction_precision']['denominator'], 3)

    def test_all_three_arms_from_full_reports_fake_no_quality_claims(self):
        manifest = ROOT / 'bench/mvp-reports/manifest.json'
        _, _, plans = prepare(manifest)
        with TemporaryDirectory() as tmp:
            cache = Path(tmp) / 'cache'
            fake = FakeAdapter(cache)
            # Independent empty extraction fixture: no gold or rule outputs copied.
            for _, raw, text, _, contract in plans:
                spec = fake.specification(payload(text, raw, contract), REPORT_SCHEMA, 'report_judge')
                fake.store(
                    spec,
                    {
                        'source': 'authored_fake_fixture',
                        'response': {'claims': []},
                        'model_id': FAKE_MODEL,
                        'usage': None,
                        'cost_usd': '0',
                        'date': 'fixture',
                    },
                )
            with patch.object(FakeAdapter, '_post', side_effect=AssertionError('network forbidden')):
                run(manifest, Path(tmp) / 'out', models=True, cache_dir=cache)
            result = json.loads((Path(tmp) / 'out/report-evaluation.json').read_text())
            records = json.loads((Path(tmp) / 'out/responses.json').read_text())
            self.assertEqual(sum(r['method'] == 'direct_model' for r in records), 10)
            self.assertEqual(sum(r['method'] == 'rules_model' for r in records), 17)
            self.assertIsNone(result['direct_model']['metrics'])
            self.assertEqual(result['direct_model']['diagnostics']['missing_targets'], 50)
            self.assertEqual(result['rules_model']['diagnostics']['extraction_recall']['denominator'], 50)
            self.assertEqual(result['direct_model']['new_request_attempts'], 0)

    def test_malformed_responses_are_report_failures_not_dropped_gold(self):
        class Malformed(FakeAdapter):
            def call(self, *args):
                return {'claims': 'invalid'}, {'source': 'authored_fake_fixture', 'cache_hit': True, 'new_request_attempts': 0}

        with TemporaryDirectory() as tmp:
            run(ROOT / 'bench/mvp-reports/manifest.json', Path(tmp) / 'out', transport=Malformed())
            result = json.loads((Path(tmp) / 'out/report-evaluation.json').read_text())
            self.assertEqual(result['direct_model']['failed_calls'], 10)
            self.assertEqual(result['direct_model']['diagnostics']['missing_targets'], 50)
            with self.assertRaisesRegex(CheckError, 'not_approved'):
                run(ROOT / 'bench/mvp-reports/manifest.json', Path(tmp) / 'other', live=True)
