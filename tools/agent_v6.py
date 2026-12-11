"""ADR0040: agent v6 = the frozen v5 agent with a wider trigger. No change to the prompt, tools or visibility.

v5 runs only where the rules found a claim and reported mapping_ambiguous. The layered scorecard of the formal
runs showed most remaining errors one step earlier: the rules never produced a claim for the target. Two
reasons (rc_gaps, injected-error set and CSO counts):

1. The rules' number token did not line up with the target: "(1910.11" for "1910.11" (a parenthesis the
   rules took in), "5.2 percent" for "5.2".
2. The rules skipped the whole sentence as an unsupported operation because it contains "total" or "average",
   although "the total rise from 2015 to 2018 was 23.15 ppb" is a plain difference.

v6 builds the claim the rules would have built for that number (same number grammar, qualifiers, clause and
scope checks as reportcheck/extractor.py, without the sentence-level "unsupported operation" skip), drops an
unpaired parenthesis, and hands it to the v5 agent with an empty rule hint. The program still reads the cells,
computes and decides; an average stays unresolved because the agent has no operation for it.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck.common import CheckError, codepoint, utf16  # noqa: E402
from reportcheck.extractor import CHANGE, NEGATIVE, NUMBER, QUALIFIERS, VALUE_MARKER, clause_span, range_spans  # noqa: E402
from reportcheck.numeric import parse_literal  # noqa: E402
import agent_v5 as v5  # noqa: E402

TRIGGER = 'provided_target_not_extracted'
# Changed after the dev round (ADR0040 "dev"):
SPACED_THOUSANDS = re.compile(r'\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![\d,.])')   # "3 652 000": the number grammar splits it
NUMERIC_RANGE = re.compile(r'\b(?:between|ranged?(?:\s+(?:from|between))?)\s+[$€£]?[+\-−]?\d[\d,.]*\s*(?:%|percent)?\s+(?:and|to)\s+[$€£]?[+\-−]?\d'
                           r'|\d\s*[–—/]\s*\d', re.I)
FROZEN_AGENT_SHA256 = 'd187c94fd2375b91014966004249b80d02a450463002106ee34ae4bc39a367a6'


def _number_at(text, a, b, sa, sb):
    """The rules' number token covering [a, b) inside the sentence, with an unpaired parenthesis removed."""
    for m in NUMBER.finditer(text, sa, sb):
        raw = m.group(0); ms = m.start() + (len(raw) - len(raw.lstrip())); lit = raw.strip(); me = ms + len(lit)
        if not (ms <= a and b <= me):
            continue
        if lit.startswith('(') and lit.endswith(')'):
            lit, ms, me = lit[1:-1], ms + 1, me - 1       # "Denmark (42.03%)": an aside, not an accounting negative
        if lit.startswith('(') and ')' not in lit:
            lit, ms = lit[1:], ms + 1
        if lit.endswith(')') and '(' not in lit:
            lit, me = lit[:-1], me - 1
        return lit.strip(), ms, ms + len(lit.strip())
    return text[a:b], a, b


def synth_claim(text, item, claim_id='t1'):
    """The claim the rules would have built for the provided target, or (None, reason) when it cannot be read."""
    t = item['provided_target']
    a, b = codepoint(text, t['span']['start']), codepoint(text, t['span']['end'])
    sa, sb = codepoint(text, t['sentence_span']['start']), codepoint(text, t['sentence_span']['end'])
    for m in SPACED_THOUSANDS.finditer(text, sa, sb):
        if m.start() <= a and b <= m.end() and ' ' in m.group(0).replace('\u00a0', ' ').replace('\u202f', ' '):
            return None, 'unsupported_numeric_syntax'
    literal, ms, me = _number_at(text, a, b, sa, sb)
    try:
        parse_literal(literal)
    except (CheckError, ValueError, TypeError, ArithmeticError):
        return None, 'invalid_numeric'
    raw = text[sa:sb]; ra, rb = ms - sa, me - sa
    before = raw[:ra].rstrip().lower()
    qualifier = next(((word, kind) for word, kind in QUALIFIERS if before.endswith(word)), ('', 'eq'))
    cs, ce = clause_span(raw, ra, rb); clause = raw[cs:ce]
    operation, direction = 'value', None
    if CHANGE.search(clause):
        operation = 'pct_change' if '%' in literal or re.search(r'\bpercent\b', literal) else 'diff'
        direction = 'decrease' if NEGATIVE.search(clause) else 'increase'
        if VALUE_MARKER.search(before):
            operation, direction = 'value', None
    parse_reason = 'unsupported_qualifier' if qualifier[1] == 'unsupported' else None
    if re.search(r'\b(not|never|neither|except)\b', raw, re.I):
        parse_reason = 'unsupported_negation_scope'
    if NUMERIC_RANGE.search(raw) or any(x <= ra and rb <= y for x, y in range_spans(raw)):
        parse_reason = 'unsupported_range_scope'
    if re.search(r'\d(?:[kKM]|\s+(?:thousand|million|billion|bn))\s*(?:[kKM]|thousand|million|billion|bn)\b', raw):
        parse_reason = 'unsupported_numeric_scale'
    if parse_reason:
        return None, parse_reason
    claim = {'claim_id': claim_id, 'group_id': 'g0', 'candidate_id': 'n0', 'literal': literal,
             'location': {'start': utf16(text, ms), 'end': utf16(text, me), 'unit': 'utf16'},
             'sentence': raw.strip(), 'context': raw[:ra] + '<target>' + literal + '</target>' + raw[rb:],
             'local_prefix': before, 'clause': clause.strip(), 'operation_hint': operation, 'direction': direction,
             'comparator': qualifier[1] if qualifier[1] in {'gt', 'gte', 'lt', 'lte'} else 'eq',
             'approximation': 'approx' if qualifier[1] == 'approx' else 'none', 'parse_reason': None,
             'neighbor_sentence': (t.get('previous_sentence') or t.get('next_sentence') or '').strip(), 'source': 'agent_v6_target'}
    return claim, None


def stub_finding(claim_id):
    """What the agent sees as the rules' reading: nothing."""
    return {'claim_id': claim_id, 'verdict': 'unresolved', 'reason_code': TRIGGER, 'resolution': None,
            'missing_slots': ['metric', 'entity', 'period'], 'warnings': [], 'steps': []}


def needs_agent(claim, rule):
    """v6 trigger on top of v5: a provided target the rules did not extract."""
    return claim is None and (rule or {}).get('reason_code') == TRIGGER


def agent_finding(session, item, text, claim, rule, data, contract):
    """v5 where v5 runs; otherwise, for an unextracted target, the v5 agent on the rebuilt claim."""
    from reportcheck.formal_failures import failed_finding
    from reportcheck.formal_budget import FormalPause
    if not needs_agent(claim, rule):
        return None
    built, reason = synth_claim(text, item)
    if built is None:
        session.log(error=reason, kind='preflight')
        return {**rule, 'reason_code': 'agent_v6_' + reason}, {'end': 'preflight', 'error': reason}
    try:
        env = v5.AgentEnv(built, stub_finding(built['claim_id']), data, contract, (), v5.paragraph_of(text, built))
    except CheckError as exc:
        session.log(error=exc.code, kind='preflight')
        return failed_finding(rule, exc.code), {'end': 'preflight', 'error': exc.code}
    try:
        resolved, outcome = v5.run_episode(env, session.call)
    except FormalPause as exc:
        if exc.code == 'input_token_bound_exceeded':
            return failed_finding(rule, exc.code), {'end': 'preflight', 'error': exc.code}
        raise
    session.log(kind='episode', end=outcome['end'], calls=outcome['calls'], actions=outcome['actions'])
    if resolved is None:
        return {**rule, 'reason_code': 'agent_' + outcome['end']}, outcome
    return v5.finding_for(built, resolved, data, contract), outcome
