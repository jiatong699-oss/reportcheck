import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError, canonical, utf16
from reportcheck.contracts import draft, confirm
from reportcheck.parser import dataset
from reportcheck.report_annotation import prepare, annotate, candidates, literal_at, status, freeze


def packet(root, text):
    raw = b'region,period,revenue\nNorth,Q1,10\nNorth,Q2,12\n'
    data = dataset(raw)
    c = draft(data)
    c['columns'][-1].update(unit='USD', input_scale='1')
    (root / 'data.csv').write_bytes(raw)
    (root / 'contract.json').write_bytes(canonical(confirm(c, data)))
    (root / 'report.md').write_bytes(text.encode())
    out = root / 'packet'
    prepare(root / 'data.csv', root / 'report.md', root / 'contract.json', out)
    return out


def dialogue(p, answers, redo=None):
    values = iter(answers)
    output = io.StringIO()
    with (
        patch('reportcheck.extractor.extract', side_effect=AssertionError('extractor forbidden')),
        patch('reportcheck.engine.check', side_effect=AssertionError('predictions forbidden')),
    ):
        result = annotate(p, redo, input_fn=lambda _: next(values), output=output)
    return result, output.getvalue()


class ReportAnnotationTests(TestCase):
    def test_independent_broad_numbers_and_utf16(self):
        text = '😀中文 $1,234.50, -12%, (34), 3.4k, 2M, 2.1bn; 10–20 and 10-20. CO2 in 2024.'
        rows = candidates(text)
        literals = [r['literal'] for r in rows]
        for value in ('$1,234.50', '-12%', '(34)', '3.4k', '2M', '2.1bn', '10', '20', '2', '2024'):
            self.assertIn(value, literals)
        for row in rows:
            self.assertEqual(literal_at(text, row['span']), row['literal'])
        self.assertEqual(rows[0]['span']['start'], utf16(text, text.index('$')))
        with self.assertRaises(CheckError):
            literal_at(text, {'start': 1, 'end': 2})

    def test_repeat_literal_manual_occurrence_resume_and_freeze(self):
        with TemporaryDirectory() as tmp:
            p = packet(Path(tmp), '😀中文 12 and 12. Twelve then Twelve.')
            result, _ = dialogue(p, ['1', '1', '3', 'My independent ambiguity', 'human', ':quit'])
            self.assertEqual(result['reviewed'], 1)
            result, shown = dialogue(
                p, ['2', '2', '2', 'It is an identifier', '', 'n', 'm', 'Twelve', '2', '1', '3', 'Unclear written number', 'n']
            )
            self.assertTrue(result['complete'])
            self.assertNotIn('My independent ambiguity', shown)
            state = json.loads((p / 'annotations.json').read_text())
            manual = state['items'][-1]
            self.assertTrue(manual['manual'])
            text = (p / 'report.md').read_text()
            self.assertEqual(manual['span']['start'], utf16(text, text.rindex('Twelve')))
            result, _ = dialogue(p, ['2', '4', 'Independent exclusion', ''], redo=manual['id'])
            self.assertTrue(result['complete'])
            out = Path(tmp) / 'frozen'
            freeze(p, out)
            self.assertEqual(len(json.loads((out / 'gold.json').read_text())), 1)
            self.assertFalse(json.loads((out / 'manifest.json').read_text())['public_api_approved'])

    def test_exclusion_requires_category_and_notes_and_manual_dedup(self):
        with TemporaryDirectory() as tmp:
            p = packet(Path(tmp), 'In 2024.')
            result, shown = dialogue(p, ['m', '2024', '1', '1', '2', 'bad', '1', '', 'period description', 'human', 'n'])
            self.assertTrue(result['complete'])
            self.assertIn('此位置已在列表中', shown)
            self.assertIn('不能为空', shown)
            state = json.loads((p / 'annotations.json').read_text())
            self.assertEqual(state['items'][0]['reason'], 'period')
            del state['items'][0]['reason']
            (p / 'annotations.json').write_bytes(canonical(state))
            with self.assertRaisesRegex(CheckError, 'exclusion_reason'):
                status(p)

    def test_mapping_questions_and_no_automatic_verdict(self):
        with TemporaryDirectory() as tmp:
            p = packet(Path(tmp), 'North revenue is 12.')
            # value / revenue / North / Q2; human label deliberately independent.
            result, _ = dialogue(p, ['1', '1', '2', '1', '1', '1', '2', 'Manual subtraction', 'human', 'n'])
            self.assertTrue(result['complete'])
            row = json.loads((p / 'annotations.json').read_text())['items'][0]
            self.assertEqual(row['label'], 'mismatch')
            self.assertEqual(row['resolution']['operation'], 'value')

    def test_external_edits_and_atomic_failure_preserve_saved_bytes(self):
        with TemporaryDirectory() as tmp:
            p = packet(Path(tmp), '12.')
            path = p / 'annotations.json'
            before = path.read_bytes()
            values = iter(['1', '2', '4', 'reason', '', 'human'])

            def external(_):
                value = next(values)
                if value == 'human':
                    path.write_bytes(before + b'\n')
                return value

            with self.assertRaisesRegex(CheckError, 'changed_during_review'):
                annotate(p, input_fn=external, output=io.StringIO())
            self.assertEqual(path.read_bytes(), before + b'\n')
            with patch('reportcheck.common.os.replace', side_effect=OSError('disk')):
                with self.assertRaises(OSError):
                    dialogue(p, ['1', '2', '4', 'reason', '', 'human'])
            self.assertEqual(path.read_bytes(), before + b'\n')

    def test_quit_mid_entry_does_not_save_partial_answer_and_source_changes_fail(self):
        with TemporaryDirectory() as tmp:
            p = packet(Path(tmp), '12.')
            before = (p / 'annotations.json').read_bytes()
            result, _ = dialogue(p, ['1', '2', '4', ':quit'])
            self.assertEqual(result['reviewed'], 0)
            self.assertEqual((p / 'annotations.json').read_bytes(), before)
            (p / 'report.md').write_bytes(b'13.')
            with self.assertRaisesRegex(CheckError, 'source_changed'):
                status(p)
