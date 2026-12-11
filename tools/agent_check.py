#!/usr/bin/env python3
"""Check your own report with rules + agent v5, on your machine, with your own Anthropic key.

    read -rsp "API key: " ANTHROPIC_API_KEY; export ANTHROPIC_API_KEY
    python3 tools/agent_check.py --csv data.csv --report report.md --contract contract.json --out result
    unset ANTHROPIC_API_KEY

The rules check every number first; the numbers they cannot tie to the data go to the agent
(tools/agent_v5.py), one after another in report order, each answer becoming context for the next; it may test
candidate readings, and the program says only whether each agrees with the reported number.
The agent receives the sentence with every number masked plus column and value names, never a data
value. The program reads the cells, calculates (including totals and shares) and decides.
Writes result.json, findings.csv, evidence.html and agent-log.json.
"""

import argparse
import json
import os
import sys
import time
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck.common import CheckError, atomic_write, canonical, read_json  # noqa: E402
import agent_v5 as agent  # noqa: E402

PRICES = (Fraction(4), Fraction(20))  # USD per million tokens, claude-opus-5-5


def _targeted(claim, text):
    from reportcheck.common import codepoint

    start, end = codepoint(text, claim['location']['start']), codepoint(text, claim['location']['end'])
    ctx = claim.get('context') or ''
    i = text.find(ctx) if ctx else -1
    while i >= 0:
        if i <= start and end <= i + len(ctx):
            return {**claim, 'context': ctx[: start - i] + '<target>' + text[start:end] + '</target>' + ctx[end - i :]}
        i = text.find(ctx, i + 1)
    return claim


RETRIES = 2
PAUSES = (2, 8)  # seconds before each retry
GIVE_UP = 3  # numbers in a row whose requests fail before the rest is left
FAILING = 'agent_check_requests_failing'


class RequestFailed(Exception):
    """One number's request did not work out; the others go on."""


def failure(exc):
    """(code, worth retrying, may have been charged) for an error while sending one request."""
    import urllib.error

    if isinstance(exc, urllib.error.HTTPError):
        if exc.code in (401, 403):
            raise CheckError('provider_key_rejected') from None
        return f'http_{exc.code}', exc.code == 429 or exc.code >= 500, False
    if isinstance(exc, TimeoutError) or isinstance(getattr(exc, 'reason', None), TimeoutError):
        return 'timeout', True, True
    if isinstance(exc, OSError):
        return 'network', True, False
    return 'unreadable_reply', True, True


class Caller:
    """One structured-output request per agent step, with a hard spending cap."""

    def __init__(self, key, max_usd, post=None, sleep=None):
        self.key = key
        self.cap = Fraction(max_usd)
        self.spent = Fraction(0)
        self.calls = 0
        self.seconds = []
        self.adapter = agent.AgentAdapter(ROOT / 'runtime' / 'agent-check-unused', provider='anthropic', model='claude-opus-5-5', config={})
        self.post = post or self._post
        self.sleep = sleep or time.sleep
        self.in_a_row = 0

    def _post(self, body, headers):
        import urllib.request
        from reportcheck.gateway import NoRedirect
        from reportcheck.model_adapter import post_json

        opener = urllib.request.build_opener(NoRedirect())
        return post_json('anthropic', body, headers, opener, timeout=90, max_bytes=1048576)

    def __call__(self, payload):
        spec = self.adapter._specification(payload, agent.AGENT_SCHEMA, 'agent', enforce_input=True)
        body, headers = self.adapter.wire(spec, self.key)
        worst = (Fraction(len(canonical(body)) + 1024) * PRICES[0] + agent.OUTPUT_TOKENS * PRICES[1]) / 1000000
        try:
            returned = self._send(body, headers, worst)
            usage = self.adapter.meter(returned)
            if usage is not None:
                self.spent += (usage['input_tokens'] * PRICES[0] + usage['output_tokens'] * PRICES[1]) / 1000000
            else:
                self.spent += worst
            try:
                answer, _, model = self.adapter.unpack(returned)
                answer = self.adapter.validate_response(answer, spec)
            except CheckError as exc:
                raise RequestFailed(exc.code) from None
        except RequestFailed:
            self.in_a_row += 1
            if self.in_a_row >= GIVE_UP:
                raise CheckError(FAILING) from None
            raise
        if model != 'claude-opus-5-5':
            raise CheckError('provider_model_changed_requires_review')
        self.in_a_row = 0
        return answer

    def _send(self, body, headers, worst):
        """One request, sent again after a pause when the connection or the service fails for a moment. A request
        that timed out may have been charged, so it counts toward the cap and is sent twice at most."""
        timeouts = 0
        for attempt in range(RETRIES + 1):
            if self.spent + worst > self.cap:
                raise CheckError('agent_check_budget_reached')
            started = time.monotonic()
            try:
                returned = self.post(body, headers)
            except CheckError:
                raise
            except Exception as exc:
                code, again, charged = failure(exc)
                if charged:
                    self.spent += worst
                timeouts += code == 'timeout'
                if not again or attempt == RETRIES or timeouts > 1:
                    raise RequestFailed(code) from None
                self.sleep(PAUSES[attempt])
                continue
            self.calls += 1
            self.seconds.append(round(time.monotonic() - started, 3))
            return returned


def run(csv_path, report_path, contract_path, out, key, max_usd='1', post=None, log=print, sleep=None):
    from reportcheck.engine import check
    from reportcheck.exports import export_files
    from reportcheck.parser import dataset, report

    data = dataset(Path(csv_path).read_bytes())
    text = report(Path(report_path).read_bytes())
    contract = read_json(contract_path)
    if contract.get('status') != 'confirmed':
        raise CheckError('confirmed_contract_required')
    out = Path(out)
    if out.exists():
        raise CheckError('output_exists')
    rules = check(data, text, contract)
    caller = Caller(key, max_usd, post, sleep)
    pending = agent.plan(rules)
    log(f'{len(rules["claims"])} numbers; the rules could not map {len(pending)}, which go to the agent.')
    episodes = []
    traces = {}
    failed = {}

    def call_for(index):
        claim = rules['claims'][index]
        trace = traces.setdefault(claim['claim_id'], [])

        def call(payload):
            try:
                answer = caller(payload)
            except RequestFailed as exc:
                # This number stays open with the reason; the ones after it are still checked.
                failed[claim['claim_id']] = str(exc)
                return {'action': 'unresolved', 'reason': 'request_failed'}
            trace.append(answer)
            return answer

        return call

    def on_episode(claim, outcome):
        why = failed.get(claim['claim_id'])
        if why:
            outcome = {**outcome, 'end': 'request_failed', 'error': why}
        log(f'  {claim["literal"]}: {outcome["end"]}{f" ({why})" if why else ""} after {outcome.get("calls", 0)} call(s)')
        episodes.append(
            {'claim_id': claim['claim_id'], 'literal': claim['literal'], **outcome, 'actions': traces.get(claim['claim_id'], [])}
        )

    result, _ = agent.run_report(
        data,
        text,
        contract,
        call_for,
        on_episode=on_episode,
        claim_for=lambda c: _targeted(c, text),
        stop_on=('agent_check_budget_reached', FAILING),
    )
    out.mkdir(parents=True)
    atomic_write(out / 'result.json', canonical(result))
    export_files(out, result)
    summary = {
        'rules_only': {k: rules['summary'][k] for k in ('match', 'mismatch', 'unresolved')},
        'rules_agent': {k: result['summary'][k] for k in ('match', 'mismatch', 'unresolved')},
        'agent_episodes': len(episodes),
        'request_failed': failed,
        'not_sent': len(pending) - len(episodes),
        'calls': caller.calls,
        'cost_usd': f'{float(caller.spent):.4f}',
        'seconds_per_call': caller.seconds,
        'protocol': agent.PROTOCOL_ID,
    }
    atomic_write(out / 'agent-log.json', canonical({'summary': summary, 'episodes': episodes}))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--csv', required=True)
    parser.add_argument('--report', required=True)
    parser.add_argument('--contract', required=True, help='confirmed column contract (reportcheck init + contract confirm)')
    parser.add_argument('--out', required=True, help='new output directory')
    parser.add_argument('--max-usd', default='1', help='hard spending cap for this run (default 1)')
    args = parser.parse_args(argv)
    key = os.environ.get('ANTHROPIC_API_KEY', '')
    if not key:
        print(json.dumps({'error': 'ANTHROPIC_API_KEY not set (read -rsp ... ; export ANTHROPIC_API_KEY)'}), file=sys.stderr)
        return 3
    try:
        summary = run(args.csv, args.report, args.contract, args.out, key, args.max_usd)
    except CheckError as exc:
        print(canonical(exc.payload()).decode(), file=sys.stderr)
        return exc.exit_code
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 1 if summary['rules_agent']['mismatch'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
