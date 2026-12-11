import unittest
from fractions import Fraction as F
from reportcheck.engine import check
from reportcheck.parser import dataset
from reportcheck.contracts import draft, confirm
from reportcheck.numeric import parse_literal
from reportcheck.common import CheckError

CSV = b'\xe5\x9c\xb0\xe5\x8c\xba,\xe5\xad\xa3\xe5\xba\xa6,\xe8\x90\xa5\xe4\xb8\x9a\xe6\x94\xb6\xe5\x85\xa5,\xe8\xae\xa2\xe5\x8d\x95\xe9\x87\x8f\n\xe5\x8d\x8e\xe4\xb8\x9c,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xb8\x80\xe5\xad\xa3\xe5\xba\xa6,4000000,1250\n\xe5\x8d\x8e\xe4\xb8\x9c,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xba\x8c\xe5\xad\xa3\xe5\xba\xa6,4800000,1410\n\xe5\x8d\x8e\xe5\x8d\x97,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xb8\x80\xe5\xad\xa3\xe5\xba\xa6,800000,610\n\xe5\x8d\x8e\xe5\x8d\x97,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xba\x8c\xe5\xad\xa3\xe5\xba\xa6,1100000,720\n\xe5\x8d\x8e\xe5\x8c\x97,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xb8\x80\xe5\xad\xa3\xe5\xba\xa6,1500000,530\n\xe5\x8d\x8e\xe5\x8c\x97,2026\xe5\xb9\xb4\xe7\xac\xac\xe4\xba\x8c\xe5\xad\xa3\xe5\xba\xa6,1410000,505\n'
CASES = [
    ('华东地区营业收入从2026年第一季度到2026年第二季度增长20%。', ['match']),
    ('华东地区营业收入从2026年第一季度到2026年第二季度增长12%。', ['mismatch']),
    ('华东地区2026年第二季度营业收入为480万元。', ['match']),
    ('华东地区2026年第二季度营业收入为523万元。', ['mismatch']),
    ('华东地区2026年第二季度营业收入为500万元。', ['unresolved']),
    ('华南地区营业收入由2026年第一季度的80万元增至2026年第二季度的110万元，增长37.5%。', ['match', 'match', 'match']),
    ('华北地区订单量从2026年第一季度到2026年第二季度减少25单。', ['match']),
    ('华北地区订单量从2026年第一季度到2026年第二季度减少35单。', ['mismatch']),
    ('华北地区营业收入从2026年第一季度到2026年第二季度下降6%。', ['match']),
    ('华东地区营业收入比上季度增长20%。', ['unresolved']),
    ('华南地区营业收入2026年第二季度同比增长15%。', ['unresolved']),
    ('预计华东地区营业收入增速为2.6%至3.1%。', ['unresolved', 'unresolved']),
    ('华东和华南两地区2026年第二季度营业收入合计590万元。', []),
    ('华东地区2026年第二季度营业收入约为480万元。', ['unresolved']),
    ('2026年第二季度营业收入为480万元。', ['unresolved']),
    ('见表2。华东地区订单量在2026年第二季度为1410单。', ['match']),
]


class ChineseTests(unittest.TestCase):
    def setUp(self):
        self.data = dataset(CSV)
        c = draft(self.data)
        for col in c['columns']:
            if col['name'] == '营业收入':
                col.update(role='metric', semantic_type='amount', unit='CNY', input_scale='1')
            if col['name'] == '订单量':
                col.update(role='metric', semantic_type='count', unit='单', input_scale='1')
            if col['name'] == '季度':
                col.update(role='time', order=['2026年第一季度', '2026年第二季度'])
            if col['name'] == '地区':
                col.update(role='entity')
        self.contract = confirm(c, self.data)

    def test_sixteen_author_cases(self):
        for text, expected in CASES:
            self.assertEqual([f['verdict'] for f in check(self.data, text, self.contract)['findings']], expected)

    def test_numeric_chinese_units(self):
        for literal, value, q in [
            ('1万', 10000, 10000),
            ('334億元', 33400000000, 100000000),
            ('3 652 000', 3652000, 1),
            ('0.1個百分點', F(1, 1000), F(1, 1000)),
            ('3.9％', F(39, 1000), F(1, 1000)),
        ]:
            p = parse_literal(literal)
            self.assertEqual((p['value'], p['q']), (value, q))
        for literal in ['1万万', '万', '1e3万']:
            with self.assertRaises(CheckError):
                parse_literal(literal)

    def test_scoped_series_and_utf16(self):
        text = '😀华东地区2026年第二季度核心营业收入为480万元。'
        r = check(self.data, text, self.contract)
        self.assertEqual(r['findings'][0]['verdict'], 'unresolved')
        self.assertIn('series', r['findings'][0]['missing_slots'])
        c = r['claims'][0]
        loc = c['location']
        self.assertEqual(text.encode('utf-16-le')[loc['start'] * 2 : loc['end'] * 2].decode('utf-16-le'), c['literal'])
        for col in self.contract['columns']:
            if col['name'] == '营业收入':
                col['aliases'].append('核心营业收入')
        self.assertEqual(check(self.data, text, self.contract)['findings'][0]['verdict'], 'match')

    def test_english_subseries_is_not_ignored(self):
        from test_engine import fixture

        d, c = fixture()
        r = check(d, 'North core revenue was $120 in Q2.', c)
        self.assertEqual(r['findings'][0]['verdict'], 'unresolved')
        self.assertIn('series', r['findings'][0]['missing_slots'])

    def test_both_range_endpoints_remain_unsupported(self):
        r = check(self.data, '华东地区2026年第二季度营业收入为2.6%至3.1%。', self.contract)
        self.assertEqual([c['parse_reason'] for c in r['claims']], ['unsupported_range_scope'] * 2)
