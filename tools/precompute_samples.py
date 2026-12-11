#!/usr/bin/env python3
"""Run the agent (tools/agent_v5.py) once on the site's example reports and save the runs for the site.

    read -rsp "API key: " ANTHROPIC_API_KEY; export ANTHROPIC_API_KEY
    python3 tools/precompute_samples.py --max-usd 1
    unset ANTHROPIC_API_KEY

Writes site/src/sample-agent-records.json: for every number the rules could not map, the agent's steps
(actions and tool results, which hold references, labels and booleans only), how it ended and the mapping
it submitted. The site applies these runs when an example opens, so visitors see the full result
without a key; the program recomputes every verdict from the mapping in the browser.
"""

import argparse
import datetime
import json
import os
import sys
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck.common import CheckError, atomic_write, canonical, read_json  # noqa: E402
import agent_check  # noqa: E402
import agent_v5 as agent  # noqa: E402
from agent_report import targeted  # noqa: E402

OUT = ROOT / 'site/src/sample-agent-records.json'


def _labels(env):
    names = {c['column_id']: c['name'] for c in env.contract['columns']}
    out = {}
    for ref, entry in env.book.items():
        if set(entry) == {'column'}:
            out[ref] = names.get(entry['column'], entry['column'])
        elif 'equals' in entry:
            out[ref] = entry['equals'][4:]
    return out


def run(key, max_usd='1', post=None, today=None, log=print, out=OUT):
    from reportcheck.parser import dataset

    caller = agent_check.Caller(key, max_usd, post)
    samples = read_json(ROOT / 'site/src/samples/samples.json')['samples']
    records = {}
    for s in samples:
        data, text, contract = dataset(s['csv'].encode('utf-8')), s['report'], s['contract']
        trace = {}
        envs = {}
        spent = {}

        def call_for(index, trace=trace, spent=spent):
            def call(payload):
                before = caller.spent
                answer = caller(payload)
                trace.setdefault(index, []).append((payload['history'], answer))
                spent[index] = spent.get(index, Fraction(0)) + caller.spent - before
                return answer

            return call

        def make_env(claim, rule, neighbours, envs=envs, text=text, data=data, contract=contract):
            env = agent.AgentEnv(claim, rule, data, contract, neighbours, agent.paragraph_of(text, claim))
            envs[claim['claim_id']] = env
            return env

        result, episodes = agent.v4.run_report(
            data,
            text,
            contract,
            call_for,
            make_env=make_env,
            episode=agent.run_episode,
            claim_for=lambda c, text=text: targeted(c, text),
            stop_on=('agent_check_budget_reached',),
        )
        index_of = {c['claim_id']: i for i, c in enumerate(result['claims'])}
        saved = {}
        for claim_id, outcome in episodes.items():
            if outcome['end'] in {'stopped', 'preflight'}:
                continue
            calls = trace.get(index_of[claim_id], [])
            history, final = calls[-1] if calls else ([], None)
            steps = [{'action': h['call'], 'result': h['result']} for h in history] + ([{'action': final}] if final else [])
            episode = {
                'steps': steps,
                'end': outcome['end'],
                'calls': outcome['calls'],
                'cost': round(float(spent.get(index_of[claim_id], 0)), 4),
                'recorded': today or datetime.date.today().isoformat(),
                'labels': _labels(envs[claim_id]) if claim_id in envs else {},
            }
            if outcome.get('mapping'):
                episode['resolution'] = outcome['mapping']
            saved[claim_id] = episode
            log(f'  {s["id"]} {claim_id}: {outcome["end"]} after {outcome["calls"]} call(s)')
        if saved:
            records[s['id']] = saved
    atomic_write(Path(out), json.dumps(records, ensure_ascii=False, indent=1, sort_keys=True).encode('utf-8') + b'\n')
    return {
        'samples': len(records),
        'episodes': sum(len(v) for v in records.values()),
        'calls': caller.calls,
        'cost_usd': f'{float(caller.spent):.4f}',
        'protocol': agent.PROTOCOL_ID,
        'out': str(out),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--max-usd', default='1', help='hard spending cap (default 1)')
    args = parser.parse_args(argv)
    key = os.environ.get('ANTHROPIC_API_KEY', '')
    if not key:
        print(json.dumps({'error': 'ANTHROPIC_API_KEY not set'}), file=sys.stderr)
        return 3
    try:
        summary = run(key, args.max_usd)
    except CheckError as exc:
        print(canonical(exc.payload()).decode(), file=sys.stderr)
        return exc.exit_code
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
