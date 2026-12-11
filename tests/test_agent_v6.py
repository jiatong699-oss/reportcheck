"""Agent v6: claims rebuilt for numbers the rules skipped, and when they are handed to the agent. No network."""

import json
import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
import agent_v5 as v5  # noqa: E402
import agent_v6 as v6  # noqa: E402
from reportcheck.common import utf16  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.parser import dataset  # noqa: E402
from reportcheck.report_annotation import sentences  # noqa: E402

TEXT = (
    '# Support\n\nAcross March to April, the total rise was 72 tickets, an average of about 36 tickets per week. '
    'The April figure (1214 tickets) was high, about 5.2 percent above plan. Between 3 and 4 teams helped in total.\n'
)


def target(text, literal):
    """A number at a known place: 'Between |3' finds the 3 after "Between "."""
    anchor, _, literal = literal.rpartition('|')
    at = text.index(anchor + literal) + len(anchor)
    a, b = next((a, b) for a, b in sentences(text) if a <= at < b)
    return {
        'id': 't0',
        'provided_target': {
            'literal': literal,
            'span': {'start': utf16(text, at), 'end': utf16(text, at + len(literal))},
            'sentence': text[a:b],
            'sentence_span': {'start': utf16(text, a), 'end': utf16(text, b)},
            'previous_sentence': '',
            'next_sentence': '',
        },
    }


class RebuiltClaimTests(TestCase):
    def setUp(self):
        sample = next(
            s for s in json.loads((ROOT / 'site/src/samples/samples.json').read_text('utf-8'))['samples'] if s['id'] == 'support-update'
        )
        self.data, self.contract = dataset(sample['csv'].encode('utf-8')), sample['contract']

    def build(self, literal, text=TEXT):
        return v6.synth_claim(text, target(text, literal))

    def test_the_rules_skip_these_sentences(self):
        found = {c['literal'] for c in check(self.data, TEXT, self.contract)['claims']}
        self.assertFalse(found & {'72', '36'})
        self.assertTrue(v6.needs_agent(None, v6.stub_finding('t0')))
        self.assertFalse(v6.needs_agent({'claim_id': 'c1'}, {'reason_code': 'mapping_ambiguous'}))

    def test_skipped_sentence_numbers_become_claims(self):
        built = {}
        for literal in ('72', '36', '1214', '5.2'):
            built[literal], why = self.build(literal)
            self.assertIsNone(why)
        self.assertEqual(built['72']['operation_hint'], 'diff')
        self.assertEqual(built['36']['approximation'], 'approx')
        self.assertEqual(built['1214']['literal'], '1214')  # unpaired "(" dropped
        self.assertEqual(built['5.2']['literal'], '5.2 percent')  # unit kept
        self.assertIn('<target>5.2 percent</target>', built['5.2']['context'])
        env = v5.AgentEnv(built['72'], v6.stub_finding('t1'), self.data, self.contract, (), v5.paragraph_of(TEXT, built['72']))
        payload = env.payload([], v5.MAX_CALLS)
        self.assertIn('<target>', payload['sentence'])
        self.assertEqual(payload['rule_hint']['missing'], ['metric', 'entity', 'period'])
        self.assertFalse(any(ch.isdigit() for ch in payload['sentence'] + payload['paragraph']))

    def test_number_shapes_from_real_reports(self):
        cases = [
            ('Employment fell by around 3 000 from 3 652 000.', 'around |3', (None, 'unsupported_numeric_syntax')),  # spaced thousands
            ('The highest share was in Denmark (42.03%).', '42.03%', ('42.03%', None)),  # not a negative number
            ('The share ranged between 5.21% and 42.03%.', '5.21%', (None, 'unsupported_range_scope')),
            ('The average price rose by 8.2 pence per litre between August and September 2026.', '8.2', ('8.2', None)),
            (TEXT, 'Between |3', (None, 'unsupported_range_scope')),
        ]
        for text, literal, expected in cases:
            claim, why = self.build(literal, text)
            self.assertEqual((claim['literal'] if claim else None, why), expected, text)
