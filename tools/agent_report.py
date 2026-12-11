"""Agent v6 over a whole report: the rules' numbers, plus the ones the rules skipped.

In the evaluation a person marked each number's place. Here the places come from the rules' own list of number
candidates, and agent_v6.synth_claim builds the claim from there, as in the evaluation. Two kinds are added:

- numbers in a sentence the rules left out because it speaks of a total, a share, an average or a highest value;
- numbers the rules read together with a parenthesis: "(+58,000" or "(42.03%)".

Chinese sentences go through the rules' own Chinese grammar, without that one skip. Markdown tables, years, footnote
marks, parts of words ("20th", "4Q26") and multiples ("3 times") stay out. Used by tools/agent_check.py and by the website (site/engine-py/rcweb.py).
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck import extractor_zh  # noqa: E402
from reportcheck.common import CheckError, codepoint, utf16  # noqa: E402
from reportcheck.engine import check  # noqa: E402
from reportcheck.provenance import value_matches_for  # noqa: E402
import agent_v5 as v5  # noqa: E402
import agent_v6 as v6  # noqa: E402
from agent_ops import AGGREGATES  # noqa: E402

YEAR = re.compile(r'(?:19|20)\d{2}')
AFTER = re.compile(r'[A-Za-z]|\s*(?:times\b|×|倍)')
BEFORE = re.compile(r'(?:[A-Za-z]|\[|note |(?:19|20)\d{2}\s?[-–−])$')
NOTHING = re.compile(r'(?!)')


def sentences(text):
    """(start, end) of each sentence, split the way the evaluation's targets were (reportcheck/report_annotation.py)."""
    out, start = [], 0
    for end in [m.end() for m in re.finditer(r'[.!?。！？](?=\s|$)|\n+', text)] + [len(text)]:
        if text[start:end].strip():
            out.append((start, end))
        start = end
    return out


def targeted(claim, text):
    """The claim with its own number marked by <target> tags, as in the evaluated runs."""
    start, end = codepoint(text, claim['location']['start']), codepoint(text, claim['location']['end'])
    ctx = claim.get('context') or ''
    i = text.find(ctx) if ctx else -1
    while i >= 0:
        if i <= start and end <= i + len(ctx):
            return {**claim, 'context': ctx[: start - i] + '<target>' + text[start:end] + '</target>' + ctx[end - i :]}
        i = text.find(ctx, i + 1)
    return claim


def _english(text, location, claim_id, parts):
    """agent_v6's claim for the number at this place, or None when it cannot be read."""
    at = next((i for i, (a, b) in enumerate(parts) if utf16(text, a) <= location['start'] and location['end'] <= utf16(text, b)), None)
    if at is None:
        return None
    a, b = parts[at]
    if '|' in text[a:b]:
        return None
    place = {
        'span': {'start': location['start'], 'end': location['end']},
        'sentence_span': {'start': utf16(text, a), 'end': utf16(text, b)},
        'previous_sentence': text[slice(*parts[at - 1])] if at else '',
        'next_sentence': text[slice(*parts[at + 1])] if at + 1 < len(parts) else '',
    }
    return v6.synth_claim(text, {'provided_target': place}, claim_id)[0]


def _chinese(text, data, contract):
    """Every claim the Chinese rules build when they do not leave out sentences about totals and shares."""
    skip = extractor_zh.UNSUPPORTED
    extractor_zh.UNSUPPORTED = NOTHING
    try:
        claims = extractor_zh.extract_zh(text, data, contract)['claims']
    finally:
        extractor_zh.UNSUPPORTED = skip
    return {c['location']['start']: c for c in claims if not c['parse_reason']}


def skipped(rules, text, data, contract):
    """{claim_id: claim} for the numbers the rules left out or could not read because of a parenthesis."""
    chinese = extractor_zh.is_chinese(text)
    as_rules = _chinese(text, data, contract) if chinese else {}
    parts = [] if chinese else sentences(text)
    built = {}
    for cand in rules['candidates']:
        if cand.get('disposition') != 'uncovered':
            continue
        start, end = codepoint(text, cand['location']['start']), codepoint(text, cand['location']['end'])
        if BEFORE.search(text[max(0, start - 8) : start]) or AFTER.match(text[end : end + 8]):
            continue
        claim_id = 't' + cand['candidate_id'][1:]
        if chinese:
            claim = as_rules.get(cand['location']['start'])
            claim = claim and targeted({**claim, 'claim_id': claim_id, 'source': 'agent_v6_target'}, text)
        else:
            claim = _english(text, cand['location'], claim_id, parts)
        if claim and not YEAR.fullmatch(claim['literal']):
            built[claim_id] = claim
    for claim, finding in zip(rules['claims'], rules['findings']):
        prose = claim['context'].strip() == claim['sentence']  # in a table cell, parentheses can mean a negative number
        if not chinese and prose and finding['verdict'] != 'match' and re.search(r'^\(|\)$', claim['literal']):
            again = _english(text, claim['location'], claim['claim_id'], parts)
            if again:
                built[claim['claim_id']] = again
    return built


class Report:
    """One report: what the rules decided, the numbers left for the agent, and the result with its answers.

    Numbers the rules found run exactly as with agent_v5, with mappings of nearby numbers as context; added ones
    run as in the v6 evaluation, without them. `shown` limits the added numbers to ids a saved result already has."""

    def __init__(self, data, text, contract, shown=None):
        self.data, self.text, self.contract = data, text, contract
        self.rules = check(data, text, contract)
        self.index = {c['claim_id']: i for i, c in enumerate(self.rules['claims'])}
        built = skipped(self.rules, text, data, contract)
        self.built = {k: v for k, v in built.items() if shown is None or k in shown}
        self.start = self._with_built(self.rules)

    def _with_built(self, result):
        claims = {c['claim_id']: c for c in result['claims']}
        findings = {f['claim_id']: f for f in result['findings']}
        for claim_id, claim in self.built.items():
            claims[claim_id] = {**claim, 'context': claim['sentence']}
            findings[claim_id] = {
                'claim_id': claim_id,
                'verdict': 'unresolved',
                'reason_code': 'mapping_ambiguous',
                'missing_slots': [],
                'warnings': [],
                'resolution': None,
                'steps': [],
                'review_actions': [],
            }
        order = sorted(claims.values(), key=lambda c: c['location']['start'])
        return self._counted({**result, 'claims': order, 'findings': [findings[c['claim_id']] for c in order]})

    def _counted(self, result):
        findings = result['findings']
        counts = {k: sum(f['verdict'] == k for f in findings) for k in ('match', 'mismatch', 'unresolved')}
        incomplete = bool(counts['unresolved'] or result['uncovered_statements'] or result['unparsed_areas'] or not findings)
        result['summary'] = {
            **result['summary'],
            **counts,
            'claims': len(findings),
            'overall': 'incomplete' if incomplete else 'supported_scope_complete',
            'status': 'partial' if incomplete else 'completed',
            'reason': None if findings else 'no_target_claims',
        }
        result['value_matches'] = value_matches_for(self.data, self.contract, result)
        return result

    def claims(self):
        return {c['claim_id']: c for c in self.start['claims']}

    def pending(self):
        """Ids of the numbers the agent takes, in report order."""
        return [f['claim_id'] for f in self.start['findings'] if f['reason_code'] == 'mapping_ambiguous']

    def env(self, claim_id, done):
        """What the agent works with for one number. done: {claim_id: mapping} the agent already submitted."""
        claim = self.built.get(claim_id)
        if claim:
            return v5.AgentEnv(claim, v6.stub_finding(claim_id), self.data, self.contract, (), v5.paragraph_of(self.text, claim))
        index = self.index.get(claim_id)
        if index is None:
            raise CheckError('agent_state_missing')
        claim = self.rules['claims'][index]
        before = {self.index[k]: res for k, res in done.items() if res and k in self.index and k not in self.built}
        return v5.AgentEnv(
            targeted(claim, self.text),
            self.rules['findings'][index],
            self.data,
            self.contract,
            v5.neighbours_for(self.rules, index, before),
            v5.paragraph_of(self.text, claim),
        )

    def finish(self, resolutions):
        """The result with the agent's mappings; the program computes and decides every one of them."""
        resolutions = {k: {**v, 'source': 'model'} for k, v in resolutions.items()}
        through_engine = {k: v for k, v in resolutions.items() if k not in self.built and v['operation'] not in AGGREGATES}
        result = self._with_built(check(self.data, self.text, self.contract, model_resolutions=through_engine))
        claims = {c['claim_id']: c for c in self.rules['claims']} | self.built
        for i, finding in enumerate(result['findings']):
            claim_id = finding['claim_id']
            if claim_id not in resolutions or claim_id in through_engine or finding['reason_code'] != 'mapping_ambiguous':
                continue
            new = v5.finding_for(claims[claim_id], resolutions[claim_id], self.data, self.contract)
            result['findings'][i] = {**new, 'resolution': resolutions[claim_id], 'review_actions': finding.get('review_actions', [])}
        return self._counted(result)
