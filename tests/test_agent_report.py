"""Agent v6 over a whole report: which numbers are added to the rules' own, and what each one is checked with."""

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
from agent_report import Report, sentences, targeted  # noqa: E402
from reportcheck import report_annotation  # noqa: E402
from reportcheck.common import canonical  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.parser import dataset  # noqa: E402
from reportcheck.realworld import read_case  # noqa: E402

FOLDER = ROOT / 'bench/realworld'
CASES = sorted(p.name for p in FOLDER.iterdir() if p.is_dir())
SAMPLES = {s['id']: s for s in json.loads((ROOT / 'site/src/samples/samples.json').read_text('utf-8'))['samples']}


def sample(name, text):
    s = SAMPLES[name]
    return Report(dataset(s['csv'].encode('utf-8')), text, s['contract'])


class AddedNumberTests(TestCase):
    def added(self, name, text):
        return {c['literal'] for k, c in sample(name, text).built.items() if k.startswith('t')}

    def test_numbers_in_skipped_sentences_are_added(self):
        text = '# Support\n\nAcross March and April, Billing handled a total of 2,394 tickets. April was highest (1,214 tickets).\n'
        task = sample('support-update', text)
        self.assertEqual([c['literal'] for c in task.rules['claims']], [])
        self.assertEqual([c['literal'] for c in task.start['claims']], ['2,394', '1,214'])
        self.assertEqual(task.pending(), [c['claim_id'] for c in task.start['claims']])
        self.assertEqual(task.start['summary']['unresolved'], 2)

    def test_labels_and_multiples_stay_out(self):
        text = (
            '# Support\n\nThe total[footnote 1] in 4Q26 was above the 20th percentile, 3 times the 2025 average (2006−25). '
            'The total was 1,180 tickets.\n\n| Team | Total |\n| --- | --- |\n| Billing | 1,180 |\n'
        )
        self.assertEqual(self.added('support-update', text), {'1,180'})
        self.assertEqual(len(sample('support-update', text).built), 1)

    def test_chinese_totals_and_shares_are_added(self):
        text = SAMPLES['zh-revenue']['report'] + '\n华东地区订单量占比约为35%，是去年的2倍。\n'
        task = sample('zh-revenue', text)
        self.assertEqual({c['literal'] for c in task.built.values()}, {'590万元', '35%'})
        share = next(c for c in task.built.values() if c['literal'] == '35%')
        self.assertEqual(share['approximation'], 'approx')
        self.assertIn('<target>35%</target>', share['context'])

    def test_a_parenthesis_is_no_longer_part_of_the_number(self):
        data, text, contract = read_case(FOLDER, 'statcan-lfs-2026-10')[:3]
        task = Report(data, text, contract)
        rules = {c['claim_id']: c['literal'] for c in task.rules['claims']}
        self.assertEqual((rules['c1'], task.claims()['c1']['literal']), ('(-4,700', '-4,700'))
        # "(25 to 54 years old)" is a range, which stays with the rules.
        self.assertEqual({c['literal'] for c in task.claims().values() if c['literal'].startswith('(')}, {'(25'})

    def test_ids_of_a_saved_result_are_kept_as_they_are(self):
        s = SAMPLES['zh-revenue']
        shown = [c['claim_id'] for c in s['result']['claims']]
        task = Report(dataset(s['csv'].encode('utf-8')), s['report'], s['contract'], shown)
        self.assertEqual([c['claim_id'] for c in task.start['claims']], shown)


class SameAsEvaluatedTests(TestCase):
    def test_sentences_are_split_as_in_the_evaluation(self):
        for case in CASES:
            text = read_case(FOLDER, case)[1]
            self.assertEqual(sentences(text), report_annotation.sentences(text), case)

    def test_an_added_number_is_the_claim_v6_was_evaluated_with(self):
        for case in CASES:
            data, text, contract = read_case(FOLDER, case)[:3]
            for claim_id, claim in Report(data, text, contract).built.items():
                a, b = next((a, b) for a, b in sentences(text) if claim['sentence'] == text[a:b].strip())
                i = sentences(text).index((a, b))
                parts = sentences(text)
                place = {
                    'span': {k: claim['location'][k] for k in ('start', 'end')},
                    'sentence_span': {'start': v6.utf16(text, a), 'end': v6.utf16(text, b)},
                    'previous_sentence': text[slice(*parts[i - 1])] if i else '',
                    'next_sentence': text[slice(*parts[i + 1])] if i + 1 < len(parts) else '',
                }
                again, _ = v6.synth_claim(text, {'provided_target': place}, claim_id)
                self.assertEqual({**again, 'location': None}, {**claim, 'location': None}, (case, claim['literal']))

    def test_numbers_the_rules_found_run_as_with_v5(self):
        data, text, contract = read_case(FOLDER, 'ons-cpi-2026-09')[:3]
        rules = check(data, text, contract)
        task = Report(data, text, contract)
        seen = 0
        for index in v5.plan(rules):
            claim = rules['claims'][index]
            if claim['claim_id'] in task.built:
                continue
            before = v5.AgentEnv(
                targeted(claim, text),
                rules['findings'][index],
                data,
                contract,
                v5.neighbours_for(rules, index, {}),
                v5.paragraph_of(text, claim),
            )
            self.assertEqual(task.env(claim['claim_id'], {}).payload([], 6), before.payload([], 6))
            seen += 1
        self.assertGreater(seen, 20)

    def test_without_added_numbers_the_result_is_the_engines(self):
        for name in ('q2-revenue', 'annual-services', 'support-update'):
            s = SAMPLES[name]
            self.assertEqual(canonical(sample(name, s['report']).start), canonical(s['result']), name)


class FinishTests(TestCase):
    TEXT = (
        '# Support\n\nBilling handled a total of {} tickets across March and April.\n'
        'Billing was highest in April ({} tickets).\n\nBilling handled 1,180 tickets in March.\n'
    )

    def finish(self, total, april):
        s = SAMPLES['support-update']
        data = dataset(s['csv'].encode('utf-8'))
        cell = lambda column, value: {'column': 'col:' + column, 'equals': 'val:' + value}  # noqa: E731
        task = Report(data, self.TEXT.format(total, april), s['contract'])
        ids = {c['literal']: k for k, c in task.built.items()}
        mapping = {
            'operation': 'sum',
            'metric': 'col:tickets',
            'filters': [cell('team', 'Billing')],
            'parts': [cell('month', 'March'), cell('month', 'April')],
        }
        value = {'operation': 'value', 'metric': 'col:tickets', 'filters': [cell('team', 'Billing'), cell('month', 'April')]}
        result = task.finish({ids[total]: mapping, ids[april]: value})
        return {f['claim_id']: f for f in result['findings']}, ids, result, data

    def test_the_program_decides_added_numbers(self):
        s = SAMPLES['support-update']
        rows = {(r['values']['team'], r['values']['month']): r['values']['tickets'] for r in dataset(s['csv'].encode('utf-8'))['rows']}
        march, april = (int(rows['Billing', m].replace(',', '')) for m in ('March', 'April'))
        findings, ids, result, _ = self.finish(str(march + april), str(april))
        self.assertEqual({findings[i]['verdict'] for i in ids.values()}, {'match'})
        self.assertEqual(findings[ids[str(april)]]['resolution']['source'], 'model')
        self.assertEqual(result['summary']['claims'], len(result['claims']))
        wrong = str(march + april + 90)
        findings, ids, result, _ = self.finish(wrong, str(april))
        self.assertEqual(findings[ids[wrong]]['verdict'], 'mismatch')
        self.assertEqual(result['summary']['mismatch'], 1)
