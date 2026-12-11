import copy
import unittest
from reportcheck.parser import dataset
from reportcheck.contracts import draft, confirm
from reportcheck.engine import check, exit_code
from reportcheck.extractor import extract
from reportcheck.common import CheckError, codepoint, utf16
from reportcheck.behavior import row_permutation


def fixture(rows=None, rate=False):
    data = dataset((rows or 'region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,120\nSouth,Q1,80\nSouth,Q2,110\n').encode())
    contract = draft(data)
    for col in contract['columns']:
        if col['role'] == 'metric':
            col.update(unit='ratio' if rate else 'USD', input_scale='.01' if rate else '1', semantic_type='rate' if rate else 'amount')
    return data, confirm(contract, data)


class EngineTests(unittest.TestCase):
    def test_three_operations_and_offsets(self):
        d, c = fixture()
        text = '😀 North revenue grew 12% from Q1 to Q2.\nNorth revenue in Q2 was 120.\nNorth revenue increased by 20 from Q1 to Q2.'
        result = check(d, text, c)
        self.assertEqual([f['verdict'] for f in result['findings']], ['mismatch', 'match', 'match'])
        self.assertEqual(result['claims'][0]['location']['start'], 22)
        self.assertEqual(result['claims'][0]['location']['end'], 25)
        self.assertEqual(text[codepoint(text, 22) : codepoint(text, 25)], '12%')
        with self.assertRaises(CheckError):
            codepoint(text, 1)
        self.assertEqual(exit_code(result), 1)

    def test_endpoint_atomization(self):
        d, c = fixture()
        result = check(d, 'North revenue rose from 100 to 120, up 20% from Q1 to Q2.', c)
        self.assertEqual(len(result['claims']), 3)
        self.assertEqual([f['verdict'] for f in result['findings']], ['match'] * 3)

    def test_rate_ambiguity_pp_and_relative(self):
        d, c = fixture('region,quarter,revenue\nNorth,Q1,60%\nNorth,Q2,70%\n', True)
        a = check(d, 'North revenue increased 10% from Q1 to Q2.', c)
        self.assertEqual(a['findings'][0]['reason_code'], 'pp_or_relative_ambiguous')
        b = check(d, 'North revenue increased 10 percentage points from Q1 to Q2.', c)
        self.assertEqual(b['findings'][0]['verdict'], 'match')
        e = check(d, 'North revenue increased 16.7% relative from Q1 to Q2.', c)
        self.assertEqual(e['findings'][0]['verdict'], 'match')
        c['columns'][-1]['rate_change_interpretation'] = 'pct_change'
        self.assertEqual(check(d, 'North revenue increased 10% from Q1 to Q2.', c)['findings'][0]['verdict'], 'mismatch')

    def test_direction_and_negative_base(self):
        for base, expected in [('0', 'zero_base'), ('-10', 'negative_base')]:
            d, c = fixture(f'region,quarter,revenue\nNorth,Q1,{base}\nNorth,Q2,10\n')
            self.assertEqual(check(d, 'North revenue grew 20% from Q1 to Q2.', c)['findings'][0]['reason_code'], expected)
        d, c = fixture()
        self.assertEqual(check(d, 'North revenue declined 20% from Q1 to Q2.', c)['findings'][0]['reason_code'], 'direction_differs')
        d, c = fixture('region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,80\n')
        self.assertEqual(check(d, 'North revenue declined 20% from Q1 to Q2.', c)['findings'][0]['verdict'], 'match')

    def test_no_number_based_resolution(self):
        d, c = fixture()
        r = check(d, 'Revenue grew 20% from Q1 to Q2.', c)
        self.assertEqual(r['findings'][0]['verdict'], 'unresolved')
        self.assertIn('entity', r['findings'][0]['missing_slots'])
        self.assertEqual(check(d, 'Nothing numerical here.', c)['summary']['reason'], 'no_target_claims')
        self.assertEqual(exit_code(check(d, 'Nothing numerical here.', c)), 2)

    def test_scope_and_code(self):
        d, c = fixture()
        r = check(d, 'North revenue doubled from Q1 to Q2.\nNorth revenue declined.\n```\nNorth revenue in Q2 was 900.\n```\n', c)
        self.assertEqual(len(r['claims']), 0)
        self.assertEqual({x['family'] for x in r['uncovered_statements']}, {'multiple', 'direction'})
        self.assertTrue(r['excluded_regions'])
        for word in ['nearly', 'just under']:
            r = check(d, f'North revenue in Q2 was {word} 120.', c)
            self.assertEqual(r['findings'][0]['reason_code'], 'unsupported_qualifier')

    def test_markdown_inheritance(self):
        d, c = fixture()
        r = check(d, '| region | revenue Q1 (USD) | revenue Q2 (USD) |\n|---|---|---|\n| North | 100 | 120 |\n| South | 80 | 110 |\n', c)
        self.assertEqual(len(r['claims']), 4)
        self.assertEqual([f['verdict'] for f in r['findings']], ['match'] * 4)

    def test_missing_unit_duplicate_and_missing_value(self):
        d, c = fixture()
        c['columns'][-1]['input_scale'] = None
        self.assertEqual(check(d, 'North revenue in Q2 was 120.', c)['findings'][0]['reason_code'], 'unit_scale_unknown')
        d, c = fixture('region,quarter,revenue\nNorth,Q2,120\nNorth,Q2,120\n')
        self.assertEqual(check(d, 'North revenue in Q2 was 120.', c)['findings'][0]['reason_code'], 'non_unique_selection')
        d, c = fixture('region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,\n')
        self.assertEqual(check(d, 'North revenue in Q2 was 120.', c)['findings'][0]['reason_code'], 'missing_value')

    def test_action_revision_undo_and_cache_signature(self):
        d, c = fixture()
        text = 'The northern area revenue in Q2 was 120.'
        original = check(d, text, c)
        action = {
            'action_id': 'a1',
            'kind': 'resolve',
            'claim_ids': ['c1'],
            'resolution': {
                'operation': 'value',
                'metric': 'col:revenue',
                'filters': [{'column': 'col:region', 'equals': 'val:North'}, {'column': 'col:quarter', 'equals': 'val:Q2'}],
            },
        }
        revised = check(d, text, c, [action])
        self.assertEqual(revised['findings'][0]['verdict'], 'match')
        undone = check(d, text, c, [action, {'action_id': 'a2', 'kind': 'undo', 'target': 'a1'}])
        self.assertEqual(undone['findings'][0]['verdict'], 'unresolved')
        self.assertNotEqual(original['findings'][0]['semantic_signature'], revised['findings'][0]['semantic_signature'])
        self.assertNotEqual(
            check(d, 'North revenue grew 12% from Q1 to Q2.', c)['findings'][0]['semantic_signature'],
            check(d, 'North revenue grew 20% from Q1 to Q2.', c)['findings'][0]['semantic_signature'],
        )
        reviewed = check(d, 'North revenue grew 12% from Q1 to Q2.', c, [{'action_id': 'i', 'kind': 'ignore', 'claim_ids': ['c1']}])
        self.assertEqual(reviewed['findings'][0]['verdict'], 'mismatch')

    def test_alias_conflicts_and_row_reordering(self):
        d, c = fixture()
        self.assertTrue(row_permutation(d, 'North revenue grew 20% from Q1 to Q2.', c)['passed'])
        acts = [{'action_id': 'a', 'kind': 'alias', 'column': 'col:region', 'value': 'North', 'alias': 'northern area'}]
        self.assertEqual(check(d, 'The northern area revenue in Q2 was 120.', c, acts)['findings'][0]['verdict'], 'match')
        acts.append({'action_id': 'b', 'kind': 'alias', 'column': 'col:region', 'value': 'South', 'alias': 'northern area'})
        self.assertEqual(check(d, 'The northern area revenue in Q2 was 120.', c, acts)['findings'][0]['verdict'], 'unresolved')

    def test_scoped_quantum_and_undo(self):
        d, c = fixture('region,quarter,revenue\nNorth,Q1,1040\nNorth,Q2,41000\n')
        text = 'North revenue in Q1 was about 1,000.\nNorth revenue in Q2 was about 40,000.'
        a = {'action_id': 'q', 'kind': 'approximate', 'claim_ids': ['c1'], 'quantum': '100'}
        r = check(d, text, c, [a])
        self.assertEqual([f['verdict'] for f in r['findings']], ['match', 'unresolved'])
        b = {'action_id': 'g', 'kind': 'approximate', 'claim_ids': ['c1', 'c2'], 'quantum': '10000'}
        r = check(d, text, c, [a, b])
        self.assertEqual(r['findings'][0]['precision']['effective_quantum']['numerator'], '100')
        r = check(d, text, c, [a, b, {'action_id': 'undo', 'kind': 'undo', 'target': 'q'}])
        self.assertEqual(r['findings'][0]['precision']['effective_quantum']['numerator'], '10000')
