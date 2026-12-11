import csv
import io
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.common import CheckError, canonical, digest
from reportcheck.contracts import draft, confirm
from reportcheck.gold_review import prepare, validate_packet
from reportcheck.interactive_review import interactive
from reportcheck.parser import dataset


def packet_at(root, count=4):
    source = root / 'input'
    source.mkdir()
    raw = b'region,product,period,amount\nNorth,A,Q1,10\nNorth,A,Q2,20\nSouth,A,Q1,5\nSouth,A,Q2,8\n'
    data = dataset(raw)
    contract = draft(data)
    contract['columns'][-1].update(unit='USD', input_scale='1000')
    contract = confirm(contract, data)
    files = {
        'data.csv': raw,
        'contract.json': canonical(contract),
        'draft.json': canonical({'label': 'SECRET_DRAFT_LABEL', 'resolution': 'SECRET_DRAFT_MAPPING'}),
    }
    for name, content in files.items():
        (source / name).write_bytes(content)
    cases = [
        {
            'id': f'item-{i}',
            'split': 'dev',
            'report': f'Independent statement {i}: 20.',
            'adjacent_sentence': 'Previous context.',
            'data': 'data.csv',
            'contract': 'contract.json',
            'draft_label': 'CASE_DRAFT_SECRET',
        }
        for i in range(count)
    ]
    (source / 'manifest.json').write_bytes(
        canonical(
            {'schema_version': 'mvp-comparison-v1', 'cases': cases, 'files': {n: digest(v) for n, v in files.items()}, 'gold': 'draft.json'}
        )
    )
    packet = root / 'packet'
    prepare(source / 'manifest.json', packet)
    return packet


def answers(operation, notes='Human calculation: 20 - 10 = 10'):
    # Hand-written dialogue fixture; not taken from a verifier or draft label.
    return ['1', str(operation), '1', '1', '1'] + (['2'] if operation == 1 else ['1', '2']) + [notes]


def run_dialogue(packet, inputs, redo=None):
    output = io.StringIO()
    with (
        patch('reportcheck.engine.check', side_effect=AssertionError('prediction forbidden')),
        patch('reportcheck.engine.verify', side_effect=AssertionError('prediction forbidden')),
        patch('reportcheck.model_adapter.FakeAdapter.call', side_effect=AssertionError('fake forbidden')),
    ):
        result = interactive(packet, redo, input_fn=lambda _: next(inputs), output=output)
    return result, output.getvalue()


class InteractiveReviewTests(TestCase):
    def test_cli_entry_and_existing_validator_agree(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 1)
            proc = subprocess.run(
                [sys.executable, '-m', 'reportcheck', 'gold-review', 'interactive', str(packet)],
                input='3\nIndependent ambiguity reason\ntest reviewer\n',
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            checked = subprocess.run(
                [sys.executable, '-m', 'reportcheck', 'gold-review', 'validate', str(packet)], capture_output=True, text=True
            )
            self.assertEqual(checked.returncode, 0, checked.stderr)
            self.assertTrue(json.loads(checked.stdout)['complete'])

    def test_complete_three_operations_and_unresolved_without_suggestions(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp))
            sequence = answers(1, '中文, "quoted"\nsecond line') + ['human-test'] + answers(2) + answers(3) + ['3', 'Ambiguous metric']
            result, shown = run_dialogue(packet, iter(sequence))
            self.assertTrue(result['complete'])
            self.assertEqual(result['saved_this_session'], 4)
            self.assertEqual(result['errors'], [])
            with (packet / 'annotation.csv').open(encoding='utf-8', newline='') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['notes'], '中文, "quoted"\nsecond line')
            self.assertTrue(all(r['reviewer'] == 'human-test' for r in rows))
            resolutions = [json.loads(r['reviewed_resolution']) for r in rows]
            self.assertEqual([r['operation'] for r in resolutions[:3]], ['value', 'diff', 'pct_change'])
            self.assertEqual(len(resolutions[0]['filters']), 3)
            self.assertIsNone(resolutions[3])
            for forbidden in ['SECRET_DRAFT_LABEL', 'SECRET_DRAFT_MAPPING', 'CASE_DRAFT_SECRET', 'source=rule']:
                self.assertNotIn(forbidden, shown)
            for required in ['Previous context.', 'unit=USD', 'scale=1000', 'North', 'South', 'Q1', 'Q2']:
                self.assertIn(required, shown)

    def test_exit_mid_item_resume_and_redo_one_without_exposing_previous_answer(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 2)
            result, _ = run_dialogue(packet, iter(['3', 'PRIVATE_PREVIOUS_REASON', 'tester', '1', '1', ':quit']))
            self.assertEqual(result['reviewed'], 1)
            self.assertEqual(result['pending'], ['item-1'])
            result, shown = run_dialogue(packet, iter(['3', 'Second independent reason', '']))
            self.assertTrue(result['complete'])
            self.assertNotIn('编号：item-0', shown)
            self.assertNotIn('PRIVATE_PREVIOUS_REASON', shown)
            result, shown = run_dialogue(packet, iter(answers(1) + ['']), redo='item-0')
            self.assertTrue(result['complete'])
            self.assertEqual(result['saved_this_session'], 1)
            self.assertNotIn('编号：item-1', shown)
            self.assertNotIn('PRIVATE_PREVIOUS_REASON', shown)

    def test_invalid_entries_reprompt_notes_required_and_skip_preserves_bytes(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 1)
            before = (packet / 'annotation.csv').read_bytes()
            result, _ = run_dialogue(packet, iter(['4']))
            self.assertEqual(result['saved_this_session'], 0)
            self.assertEqual((packet / 'annotation.csv').read_bytes(), before)
            result, shown = run_dialogue(packet, iter(['bogus', '1', '99', '1', '1', '1', '1', '2', '', 'calculated', '', 'person']))
            self.assertTrue(result['complete'])
            self.assertIn('无效标签', shown)
            self.assertIn('无效编号', shown)
            self.assertIn('不能为空', shown)

    def test_eof_and_keyboard_interrupt_never_save_a_partial_row(self):
        for failure in (EOFError, KeyboardInterrupt):
            with self.subTest(failure=failure), TemporaryDirectory() as tmp:
                packet = packet_at(Path(tmp), 1)
                before = (packet / 'annotation.csv').read_bytes()
                with patch('builtins.input', side_effect=['3', failure()]):
                    result = interactive(packet, output=io.StringIO())
                self.assertEqual(result['saved_this_session'], 0)
                self.assertEqual((packet / 'annotation.csv').read_bytes(), before)

    def test_duplicate_selection_reprompts_and_external_edit_is_not_overwritten(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 1)
            # Skipping region leaves two Q2 records: do not silently pick one.
            result, shown = run_dialogue(packet, iter(['1', '1', '1', '0', '1', '2', '3', 'Not unique', 'tester']))
            self.assertTrue(result['complete'])
            self.assertIn('review_selection_not_unique', shown)
            with self.assertRaisesRegex(CheckError, 'review_target_unknown'):
                interactive(packet, redo='missing', input_fn=lambda _: 'unused')
            path = packet / 'annotation.csv'
            previous = path.read_bytes()
            sequence = iter(['3', 'reason', '', 'tester'])

            def changed(_):
                value = next(sequence)
                if value == 'tester':
                    path.write_bytes(previous + b'\n')
                return value

            with self.assertRaisesRegex(CheckError, 'annotation_changed_during_review'):
                interactive(packet, redo='item-0', input_fn=changed, output=io.StringIO())
            self.assertEqual(path.read_bytes(), previous + b'\n')

    def test_atomic_replace_failure_keeps_original_csv(self):
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 1)
            before = (packet / 'annotation.csv').read_bytes()
            with patch('reportcheck.common.os.replace', side_effect=OSError('disk error')):
                with self.assertRaises(OSError):
                    run_dialogue(packet, iter(['3', 'reason', '', 'tester']))
            self.assertEqual((packet / 'annotation.csv').read_bytes(), before)
            self.assertEqual(validate_packet(packet)['reviewed'], 0)
