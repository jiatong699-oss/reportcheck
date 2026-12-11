import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from reportcheck.common import CheckError, digest
from reportcheck.gold_review import prepare, validate_packet, freeze, FIELDS

ROOT = Path(__file__).resolve().parents[1]


def fill(packet):
    # Unit fixture only. Never used to fill the actual user's review packet.
    path = packet / 'annotation.csv'
    with path.open(encoding='utf-8-sig', newline='') as stream:
        rows = list(csv.DictReader(stream))
    for row in rows:
        row.update(reviewed_label='unresolved', reviewed_resolution='null', reviewer='unit-test-only', notes='Synthetic test attestation')
    save(path, rows)
    return rows


def save(path, rows):
    with path.open('w', encoding='utf-8-sig', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)


class GoldReviewTests(TestCase):
    def test_empty_packet_never_counts_draft_as_human_gold(self):
        with TemporaryDirectory() as tmp:
            packet = Path(tmp) / 'packet'
            prepare(ROOT / 'bench/mvp/manifest.json', packet)
            status = validate_packet(packet)
            self.assertEqual(status['total'], 50)
            self.assertEqual(status['reviewed'], 0)
            self.assertEqual(len(status['pending']), 50)
            self.assertNotIn('proposed_label', (packet / 'annotation.csv').read_text(encoding='utf-8-sig'))
            with self.assertRaisesRegex(CheckError, 'human_review_incomplete'):
                freeze(packet, Path(tmp) / 'frozen')

    def test_freeze_is_new_version_preserves_provenance_and_disables_live(self):
        source = ROOT / 'bench/mvp/manifest.json'
        before = digest(source.read_bytes())
        with TemporaryDirectory() as tmp, patch('reportcheck.engine.check', side_effect=AssertionError('no circular labels')):
            packet = Path(tmp) / 'packet'
            prepare(source, packet)
            fill(packet)
            out = Path(tmp) / 'frozen'
            result = freeze(packet, out)
            manifest = json.loads((out / 'manifest.json').read_text())
            self.assertEqual(result['reviewed'], 50)
            self.assertEqual(manifest['annotation_level'], 'single_annotator_provisional')
            self.assertTrue(manifest['author_visible_test'])
            self.assertFalse(manifest['public_api_approved'])
            self.assertFalse(manifest['baseline_full_data_approved'])
            for name, expected in manifest['files'].items():
                self.assertEqual(digest((out / name).read_bytes()), expected)
            with self.assertRaisesRegex(CheckError, 'output_exists'):
                freeze(packet, out)
        self.assertEqual(digest(source.read_bytes()), before)

    def test_missing_reviewer_or_reason_is_not_completion(self):
        with TemporaryDirectory() as tmp:
            packet = Path(tmp) / 'packet'
            prepare(ROOT / 'bench/mvp/manifest.json', packet)
            rows = fill(packet)
            rows[0]['reviewer'] = ''
            rows[1]['notes'] = ''
            save(packet / 'annotation.csv', rows)
            status = validate_packet(packet)
            self.assertEqual(status['reviewed'], 48)
            self.assertEqual(len(status['errors']), 2)

    def test_non_candidate_resolution_is_rejected(self):
        with TemporaryDirectory() as tmp:
            packet = Path(tmp) / 'packet'
            prepare(ROOT / 'bench/mvp/manifest.json', packet)
            rows = fill(packet)
            rows[0].update(
                reviewed_label='match', reviewed_resolution=json.dumps({'operation': 'value', 'metric': 'col:made_up', 'filters': []})
            )
            save(packet / 'annotation.csv', rows)
            self.assertEqual(validate_packet(packet)['errors'][0]['error'], 'invalid_metric_ref')

    def test_targets_report_and_source_tampering_are_detected(self):
        for change in ('duplicate', 'report', 'source'):
            with self.subTest(change=change), TemporaryDirectory() as tmp:
                packet = Path(tmp) / 'packet'
                prepare(ROOT / 'bench/mvp/manifest.json', packet)
                rows = fill(packet)
                if change == 'duplicate':
                    rows[1]['target_id'] = rows[0]['target_id']
                    save(packet / 'annotation.csv', rows)
                elif change == 'report':
                    rows[0]['report'] = 'Modified'
                    save(packet / 'annotation.csv', rows)
                else:
                    (packet / 'source' / 'sales.csv').write_text('tampered')
                with self.assertRaises(CheckError):
                    validate_packet(packet)

    def test_human_label_is_not_replaced_by_verifier(self):
        with TemporaryDirectory() as tmp:
            packet = Path(tmp) / 'packet'
            prepare(ROOT / 'bench/mvp/manifest.json', packet)
            rows = fill(packet)
            # Deliberately contradict the easy true sentence: a tool validates
            # structure, not whether a human's judgment agrees with its own.
            rows[0].update(
                reviewed_label='mismatch',
                reviewed_resolution=json.dumps(
                    {
                        'operation': 'value',
                        'metric': 'col:revenue',
                        'filters': [{'column': 'col:region', 'equals': 'val:North'}, {'column': 'col:quarter', 'equals': 'val:Q2'}],
                    }
                ),
            )
            save(packet / 'annotation.csv', rows)
            out = Path(tmp) / 'frozen'
            freeze(packet, out)
            self.assertEqual(json.loads((out / 'gold.reviewed.json').read_text())[0]['label'], 'mismatch')
