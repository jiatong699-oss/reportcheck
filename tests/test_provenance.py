import copy
import unittest
from reportcheck.engine import check
from reportcheck.provenance import value_matches_for
from reportcheck.common import CheckError
from test_engine import fixture
from pathlib import Path
import json


class ProvenanceTests(unittest.TestCase):
    def test_candidates_do_not_resolve_ambiguous_claims(self):
        d, c = fixture()
        r = check(d, 'Revenue was $120.', c)
        self.assertEqual(r['findings'][0]['verdict'], 'unresolved')
        hits = r['value_matches']['c1']
        self.assertTrue(hits)
        self.assertTrue(all(h['candidate_only'] for h in hits))
        self.assertEqual(hits[0]['source_lines'], [3, 3])
        schema = json.loads((Path(__file__).parents[1] / 'schemas/result-provenance.schema.json').read_text())
        item = schema['additionalProperties']['items']
        for hit in hits:
            self.assertEqual(set(hit), set(item['properties']))
            self.assertEqual(hit['candidate_only'], item['properties']['candidate_only']['const'])
            self.assertEqual(len(hit['source_lines']), 2)
            self.assertGreaterEqual(hit['row'], 0)

    def test_caps_units_and_invalid_literal(self):
        d, c = fixture()
        r = check(d, 'North revenue was $120 in Q2.', c)
        old = copy.deepcopy(r['findings'])
        self.assertEqual(value_matches_for(d, c, r, 0), {'c1': []})
        self.assertLessEqual(len(value_matches_for(d, c, r, 1)['c1']), 1)
        self.assertEqual(r['findings'], old)
        r['claims'][0]['literal'] = '120%'
        self.assertEqual(value_matches_for(d, c, r), {'c1': []})
        r['claims'][0]['literal'] = 'not numeric'
        self.assertEqual(value_matches_for(d, c, r), {'c1': []})
        with self.assertRaises(CheckError):
            value_matches_for(d, c, r, -1)

    def test_unconfirmed_and_opposite_sign_are_not_proof(self):
        d, c = fixture()
        r = {'claims': [{'claim_id': 'c1', 'literal': '$-120'}]}
        hits = value_matches_for(d, c, r)['c1']
        self.assertTrue(hits)
        self.assertEqual(hits[0]['match_kind'], 'sign_mirrored')
        for col in c['columns']:
            col['confirmed'] = False
        self.assertEqual(value_matches_for(d, c, r), {'c1': []})
