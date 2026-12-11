import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from reportcheck.report_eval import run, score_spans


class ReportEvalTests(unittest.TestCase):
    def test_missing_and_duplicate_spans_are_not_hidden(self):
        gold = [
            {
                'target_id': 'a',
                'report_id': 'r',
                'span': {'start': 10, 'end': 12},
                'label': 'mismatch',
                'resolution': {'operation': 'value', 'metric': 'col:x', 'filters': []},
                'semantics': 'value',
                'source_group': 's',
            },
            {
                'target_id': 'b',
                'report_id': 'r',
                'span': {'start': 20, 'end': 22},
                'label': 'match',
                'resolution': None,
                'semantics': None,
                'source_group': 's',
            },
        ]
        p = {'report_id': 'r', 'span': {'start': 10, 'end': 12}, 'verdict': 'mismatch', 'resolution': {}}
        result = score_spans(gold, [p, p])
        self.assertEqual(result['extraction_recall']['numerator'], 1)
        self.assertEqual(result['missing_targets'], 1)
        self.assertEqual(result['fp'], 2)  # even right verdict needs the correct mapping
        shifted = {**p, 'span': {'start': 11, 'end': 13}}
        self.assertEqual(score_spans(gold, [shifted])['extraction_recall']['numerator'], 0)

    def test_ten_full_reports_preserve_fifty_authored_targets(self):
        root = Path(__file__).resolve().parents[1]
        with TemporaryDirectory() as tmp:
            run(root / 'bench/mvp-reports/manifest.json', Path(tmp) / 'result')
            result = json.loads((Path(tmp) / 'result/report-evaluation.json').read_text())
            self.assertEqual(result['reports'], 10)
            self.assertEqual(result['gold_targets'], 50)
            self.assertEqual(result['rules']['extraction_recall']['denominator'], 50)
            self.assertEqual(result['human_reviewed'], 0)
            self.assertEqual(result['natural_ai_reports'], 0)
            self.assertEqual(result['direct_model']['status'], 'not_run')

    def test_reference_diagnostics_change_but_scoring_does_not(self):
        from reportcheck.structured_output import failure_counts

        gold = [
            {
                'target_id': 'a',
                'report_id': 'r',
                'span': {'start': 0, 'end': 1},
                'label': 'mismatch',
                'resolution': None,
                'semantics': None,
                'source_group': 'unit',
            }
        ]
        old = {
            'report_id': 'r',
            'span': {'start': 0, 'end': 1},
            'verdict': 'mismatch',
            'resolution': None,
            'alignment_error': 'invalid_metric_ref',
        }
        new = {k: v for k, v in old.items() if k != 'alignment_error'}
        new.update(reference_error='invalid_metric_ref', validation_errors={'reference': 'invalid_metric_ref'})
        previous, current = score_spans(gold, [old]), score_spans(gold, [new])
        for field in (
            'tp',
            'fp',
            'fn',
            'missing_targets',
            'extra_predictions',
            'duplicate_predictions',
            'extraction_recall',
            'extraction_precision',
            'precision',
            'recall',
            'coverage',
        ):
            assert previous[field] == current[field]
        assert current['reference_failures'] == 1 and current['alignment_failures'] == 0
        assert failure_counts([], [new]) == {'reference': 1}
        both = {
            **new,
            'alignment_error': 'model_span_text_mismatch',
            'validation_errors': {'reference': 'invalid_metric_ref', 'alignment': 'model_span_text_mismatch'},
        }
        assert failure_counts([], [both]) == {'reference': 1, 'alignment': 1}
