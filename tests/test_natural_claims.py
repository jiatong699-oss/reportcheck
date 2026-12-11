"""Entirely invented annotations in temporary directories; no active user packets."""

import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from reportcheck.common import CheckError, canonical, digest, utf16
from reportcheck.contracts import draft, confirm
from reportcheck.parser import dataset
from reportcheck.comparison import prepare, run, baseline_payload

TEXT = '😀中文 North revenue in Q2 was $12 and $12.\nNorth revenue doubled by 2x.\n| Hidden revenue | 99 |\n'


def fixture(root):
    raw = b'region,period,revenue\nNorth,Q1,10\nNorth,Q2,12\n'
    data = dataset(raw)
    contract = draft(data, profile='mvp-v0.1')
    contract['columns'][-1].update(unit='USD', input_scale='1', scale='1')
    (root / 'data.csv').write_bytes(raw)
    (root / 'contract.json').write_bytes(canonical(confirm(contract, data)))
    (root / 'report.md').write_bytes(TEXT.encode())
    gold = []
    for i, start in enumerate([TEXT.index('$12'), TEXT.rindex('$12'), TEXT.index('2x'), TEXT.index('99')]):
        literal = '$12' if i < 2 else '2' if i == 2 else '99'
        gold.append(
            {
                'target_id': f't{i}',
                'report_id': 'r',
                'span': {'start': utf16(TEXT, start), 'end': utf16(TEXT, start + len(literal))},
                'literal': literal,
                'label': 'unresolved',
                'resolution': None,
                'semantics': None,
                'source_group': 'synthetic',
                'review_status': 'human_reviewed',
                'reviewer': 'unit-only',
                'rationale': 'secret annotation notes',
            }
        )
    (root / 'gold.json').write_bytes(canonical(gold))
    manifest = {
        'schema_version': 'report-evaluation-v1',
        'gold': 'gold.json',
        'annotation_level': 'single_annotator_provisional',
        'cases': [
            {
                'id': 'r',
                'data': 'data.csv',
                'report': 'report.md',
                'contract': 'contract.json',
                'split': 'test',
                'source_group': 'synthetic',
            }
        ],
        'files': {p.name: digest(p.read_bytes()) for p in root.iterdir() if p.is_file()},
    }
    (root / 'manifest.json').write_bytes(canonical(manifest))
    return root / 'manifest.json'


class NaturalClaimTests(TestCase):
    def test_multiple_targets_missed_extraction_and_unsupported_all_survive(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = fixture(root)
            _, _, gold, planned = prepare(path)
            assert len(planned) == len(gold) == 4
            assert planned[0][0]['report'] == planned[1][0]['report']
            assert planned[0][0]['provided_target']['span'] != planned[1][0]['provided_target']['span']
            assert planned[-1][4] is None
            from reportcheck.sanitizer import sanitize

            payloads = [sanitize({**row[4], 'neighbor_sentence': ''}, row[2], row[3], 'standard')[0] for row in planned[:2]]
            assert payloads[0] != payloads[1]
            assert all('<target><V_' in p['sentence'] for p in payloads)
            assert all('$12' not in canonical(p).decode() for p in payloads)
            for case, raw, _, contract, _, _ in planned:
                encoded = canonical(baseline_payload(case, raw, contract)).decode()
                assert 'secret annotation notes' not in encoded and 'reviewer' not in encoded
            run(path, root / 'out', models=False)
            result = json.loads((root / 'out/comparison.json').read_text())
            assert result['target_count_preserved'] and result['items'] == 4
            assert len(result['rows'][0]['predictions']) == 4
            assert result['rows'][0]['metrics']['coverage']['denominator'] == 4
            assert result['unavailable_rule_targets'] >= 1

    def test_no_gold_answers_enter_inputs_and_fake_failures_keep_every_target(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = fixture(root)
            _, _, _, before = prepare(path)
            gold = json.loads((root / 'gold.json').read_text())
            for row in gold:
                row['label'] = 'match'
                row['rationale'] = 'new secret notes'
            (root / 'gold.json').write_bytes(canonical(gold))
            manifest = json.loads(path.read_text())
            manifest['files']['gold.json'] = digest((root / 'gold.json').read_bytes())
            path.write_bytes(canonical(manifest))
            _, _, _, after = prepare(path)
            assert before == after
            run(path, root / 'out', cache_dir=root / 'empty-cache')
            result = json.loads((root / 'out/comparison.json').read_text())
            assert all(len(row['predictions']) == 4 for row in result['rows'])
            assert all(row['metrics'] is None for row in result['rows'][1:])

    def test_no_extraction_and_nonhuman_or_corrupt_targets(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = fixture(root)
            with patch('reportcheck.engine.check', return_value={'claims': [], 'findings': []}):
                assert len(prepare(path)[3]) == 4
            manifest = json.loads(path.read_text())
            original = json.loads((root / 'gold.json').read_text())
            for change in ['nonhuman', 'duplicate', 'utf16', 'literal', 'orphan', 'empty']:
                gold = copy.deepcopy(original)
                if change == 'nonhuman':
                    gold[0]['review_status'] = 'draft'
                if change == 'duplicate':
                    gold[1]['span'] = gold[0]['span']
                if change == 'utf16':
                    gold[0]['span'] = {'start': 1, 'end': 2}
                if change == 'literal':
                    gold[0]['literal'] = 'wrong'
                if change == 'orphan':
                    gold[0]['report_id'] = 'unregistered-report'
                if change == 'empty':
                    gold = []
                (root / 'gold.json').write_bytes(canonical(gold))
                manifest['files']['gold.json'] = digest((root / 'gold.json').read_bytes())
                path.write_bytes(canonical(manifest))
                with self.assertRaises(CheckError):
                    prepare(path)
