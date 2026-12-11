import json, unittest, tempfile, shutil
from pathlib import Path
from reportcheck.realworld import regression, mutation_run, read_case, replace_span
from reportcheck.common import CheckError

ROOT = Path(__file__).resolve().parents[1] / 'bench/realworld'


class RealWorldTests(unittest.TestCase):
    def test_eleven_reports_and_all_legacy_verified_anchors(self):
        r = regression(ROOT)
        self.assertEqual(len(r['reports']), 11)
        self.assertEqual(r['flagged_mismatches'], 0)
        self.assertEqual(r['anchors'], 17)
        self.assertEqual(r['anchor_failures'], 0)
        en = [v for k, v in r['reports'].items() if not k.endswith('-zh')]
        zh = [v for k, v in r['reports'].items() if k.endswith('-zh')]
        self.assertEqual((sum(s['claims'] for s in en), sum(s['match'] for s in en)), (317, 9))
        self.assertEqual((sum(s['claims'] for s in zh), sum(s['match'] for s in zh)), (46, 8))

    def test_fixed_mutations_and_six_operator_controls(self):
        r = mutation_run(ROOT)
        self.assertEqual(r['verbatim_numeric'], {'total': 44, 'caught': 44, 'missed': 0})
        self.assertEqual(len(r['controlled_templates_on_real_data']), 6)
        self.assertTrue(all(v['clean_all_match'] and v['caught'] for v in r['controlled_templates_on_real_data'].values()))

    def test_integrity_and_unicode_replacement(self):
        with tempfile.TemporaryDirectory() as temp:
            dst = Path(temp) / 'cases'
            shutil.copytree(ROOT, dst)
            entry = json.loads((dst / 'manifest.json').read_text())['cases'][0]
            (dst / entry['id'] / 'data.csv').write_bytes(b'tampered')
            with self.assertRaisesRegex(CheckError, 'hash_mismatch'):
                read_case(dst, entry['id'])
        self.assertEqual(replace_span('😀中12。', {'start': 3, 'end': 5}, '34'), '😀中34。')
