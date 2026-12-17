"""Browser bridge for ReportCheck. Calls the unmodified library; adds no verification logic."""

import json
import re
from reportcheck import __version__, POLICY
from reportcheck.common import CheckError, canonical
from reportcheck.parser import dataset, report
from reportcheck.contracts import draft, confirm
from reportcheck.extractor import extract
from reportcheck.engine import check
from reportcheck.provenance import value_matches_for

CSV_LIMIT = 5 * 1024 * 1024
REPORT_LIMIT = 2 * 1024 * 1024


def _err(exc):
    return json.dumps({'error': exc.code})


def info():
    return json.dumps({'engine_version': __version__, 'policy': POLICY})


def draft_contract(csv_bytes):
    try:
        if len(csv_bytes) > CSV_LIMIT:
            raise CheckError('csv_too_large')
        data = dataset(bytes(csv_bytes))
        return json.dumps(
            {
                'ok': {
                    'contract': draft(data),
                    'headers': data['headers'],
                    'rows': [r['values'] for r in data['rows'][:8]],
                    'row_count': len(data['rows']),
                }
            }
        )
    except CheckError as exc:
        return _err(exc)


def prepare(csv_bytes, report_bytes, contract_json):
    """Parse, confirm the user-reviewed contract, and extract claims (stage 1)."""
    try:
        if len(report_bytes) > REPORT_LIMIT:
            raise CheckError('report_too_large')
        data = dataset(bytes(csv_bytes))
        text = report(bytes(report_bytes))
        contract = json.loads(contract_json)
        if contract.get('status') != 'confirmed':
            contract = confirm(contract, data)
        extraction = extract(text, data, contract)
        return json.dumps({'ok': {'contract': contract, 'claims': extraction['claims']}})
    except CheckError as exc:
        return _err(exc)


def run(csv_bytes, report_bytes, contract_json):
    """Full verification (stage 2). Same call path as storage.compute minus process isolation."""
    try:
        data = dataset(bytes(csv_bytes))
        text = report(bytes(report_bytes))
        result = check(data, text, json.loads(contract_json))
        return canonical(result).decode('utf-8')
    except CheckError as exc:
        return _err(exc)


def check_report(csv_bytes, report_bytes, contract_json):
    """What the page shows first: the engine's result plus the numbers the rules skipped, which wait for the agent."""
    try:
        from agent_report import Report

        data = dataset(bytes(csv_bytes))
        text = report(bytes(report_bytes))
        return canonical(Report(data, text, json.loads(contract_json)).start).decode('utf-8')
    except CheckError as exc:
        return _err(exc)


def value_matches(csv_bytes, contract_json, result_json):
    try:
        data = dataset(bytes(csv_bytes))
        return json.dumps({'ok': value_matches_for(data, json.loads(contract_json), json.loads(result_json))})
    except CheckError as exc:
        return _err(exc)


# ---------------------------------------------------------------- agent
# The browser runs the same agent files that were evaluated (tools/agent_v6.py and the ones it builds on). The episode loop is replayed
# deterministically: JavaScript sends the model answers received so far, Python re-runs run_episode
# and either returns the next request body (sent by the page with the visitor's own key) or the result.

_AGENT = {}


class _NeedCall(Exception):
    pass


def _replay(env, answers, schema, run, request_body):
    from reportcheck.protocol import validate_schema
    from reportcheck.structured_output import project_schema

    projected = project_schema(schema)
    for answer in answers:
        validate_schema(answer, projected)
    pending = iter(answers)

    def call(payload):
        try:
            return next(pending)
        except StopIteration:
            raise _NeedCall(payload) from None

    try:
        return {'done': True, **run(env, call)}
    except _NeedCall as need:
        payload = need.args[0]
        return {'request': request_body(payload), 'history': payload['history'], 'calls_left': payload['calls_left']}


def agent_plan(csv_bytes, report_bytes, contract_json, shown_json='null'):
    """Rules first; the numbers they could not map or skipped are the agent's task, in report order. shown_json: ids
    of the numbers a saved result has, so that opening it again adds none."""
    try:
        import agent_v5
        from agent_report import Report

        data = dataset(bytes(csv_bytes))
        text = report(bytes(report_bytes))
        task = Report(data, text, json.loads(contract_json), json.loads(shown_json))
        _AGENT.clear()
        _AGENT.update(task=task, envs={})
        claims = task.claims()
        items = []
        for claim_id in task.pending():
            claim = claims[claim_id]
            row = {'claim_id': claim_id, 'literal': claim['literal'], 'sentence': claim.get('sentence') or claim.get('context')}
            try:
                env = task.env(claim_id, {})
            except CheckError as exc:
                row['blocked'] = exc.code
            else:
                _AGENT['envs'][claim_id] = env
                row['masked'] = env.request['sentence']
            items.append(row)
        return json.dumps(
            {
                'ok': {
                    'claims': items,
                    'max_calls': agent_v5.MAX_CALLS,
                    'protocol': agent_v5.PROTOCOL_ID,
                    'claims_total': len(claims),
                }
            }
        )
    except CheckError as exc:
        return _err(exc)


def agent_next(claim_id, answers_json, done_json='{}'):
    """Replays the answers so far; returns the next request body, or the outcome when the episode ended."""
    try:
        import agent_v5

        if 'task' not in _AGENT:
            raise CheckError('agent_state_missing')
        env = _AGENT['task'].env(claim_id, json.loads(done_json or '{}'))
        _AGENT['envs'][claim_id] = env
        adapter = agent_v5.AgentAdapter('/nonexistent', provider='anthropic', model='claude-opus-5-5', config={})

        def body(payload):
            spec = adapter._specification(payload, agent_v5.AGENT_SCHEMA, 'agent', enforce_input=True)
            return canonical(adapter.wire(spec, '')[0]).decode('utf-8')

        def run(e, call):
            resolved, outcome = agent_v5.run_episode(e, call)
            return {'resolution': resolved, 'outcome': outcome}

        return json.dumps({'ok': _replay(env, json.loads(answers_json), agent_v5.AGENT_SCHEMA, run, body)})
    except CheckError as exc:
        return _err(exc)


def agent_finish(resolutions_json):
    """The result with the agent's mappings, every one computed and decided by the program."""
    try:
        if 'task' not in _AGENT:
            raise CheckError('agent_state_missing')
        return canonical(_AGENT['task'].finish(json.loads(resolutions_json))).decode('utf-8')
    except CheckError as exc:
        return _err(exc)


def agent_labels(claim_id):
    """Readable names for the agent's references, for display in this browser only (never sent to the model)."""
    try:
        env = _AGENT.get('envs', {}).get(claim_id)
        if env is None:
            raise CheckError('agent_state_missing')
        names = {c['column_id']: c['name'] for c in env.contract['columns']}
        out = {}
        for ref, entry in env.book.items():
            if set(entry) == {'column'}:
                out[ref] = names.get(entry['column'], entry['column'])
            elif set(entry) == {'column', 'equals'}:
                out[ref] = names.get(entry['column'], entry['column']) + '=' + entry['equals'][4:]
        return json.dumps({'ok': out})
    except CheckError as exc:
        return _err(exc)


def ask_next(csv_bytes, report_bytes, contract_json, result_json, focus, question, answers_json, others_json='[]', tables_json='[]'):
    """One box for the whole report: free questions answered through tools over this check, its report text, its
    data, and summaries of the other reports checked on this device (others_json, built by the page). With tables_json,
    the report was checked against those tables, and questions are answered from them."""
    try:
        import rcqa

        tables = json.loads(tables_json or '[]')
        if tables:
            env = rcqa.BookAsk(
                json.loads(result_json), tables, focus or None, question, report(bytes(report_bytes)), json.loads(others_json or '[]')
            )
            return json.dumps({'ok': rcqa.run_report(env, json.loads(answers_json))})
        data = dataset(bytes(csv_bytes))
        contract = json.loads(contract_json)
        result = json.loads(result_json)
        env = rcqa.ReportEnv(data, contract, result, focus or None, question, report(bytes(report_bytes)), json.loads(others_json or '[]'))
        return json.dumps({'ok': rcqa.run_report(env, json.loads(answers_json))})
    except CheckError as exc:
        return _err(exc)


def summary_next(report_bytes, result_json, ids_json, answers_json, tables_json='[]'):
    """What the report is about and its key numbers: the next request body, or the summary when it is done.
    ids_json lists the numbers the page may show (dates, codes and list numbers already left out); tables_json names the
    data tables and their columns when the report is checked against tables."""
    try:
        import rcsum

        env = rcsum.SummaryEnv(report(bytes(report_bytes)), json.loads(result_json), json.loads(ids_json), json.loads(tables_json or '[]'))
        return json.dumps({'ok': _replay(env, json.loads(answers_json), rcsum.SUMMARY_SCHEMA, rcsum.run_summary, rcsum.summary_body)})
    except CheckError as exc:
        return _err(exc)


# A one-row stand-in so the engine can find the numbers of a report that is checked against a whole workbook.
_NO_DATA = 'reportcheck-item,reportcheck-value\nreportcheck-none,1\n'.encode()


_RANGE_BEFORE = re.compile(r'\d\s*(?:至|到|－|—|–|~|～)\s*$')


def _own_cell(text, claims):
    """A row of a sheet is one line with its cells separated by tabs. The rules read past a tab as if it were a space:
    "-142.83, tab, -699.87" as a range, and "1385.97, tab, 多写了 10" as "more than 1385.97". What the next cell says is
    not about this number, so a range or a qualifier found only there is taken back."""
    from reportcheck.extractor_zh import QUAL_AFTER, QUAL_BEFORE

    units = text.encode('utf-16-le')
    for c in claims:
        after = units[2 * c['location']['end'] :][:80].decode('utf-16-le', 'ignore')
        if not re.match(r' *\t', after):
            continue
        cell = re.split(r'[\t\n]', units[: 2 * c['location']['start']].decode('utf-16-le', 'ignore'))[-1]
        if c.get('parse_reason') == 'unsupported_range_scope' and not _RANGE_BEFORE.search(cell):
            c['parse_reason'] = None
        rest = after.lstrip()
        if c.get('lang') == 'zh' and any(rest.startswith(w) for w, _ in QUAL_AFTER):
            if not any(cell.rstrip().endswith(w) for w, _ in QUAL_BEFORE):
                c.update(comparator='eq', approximation='none')
                if c.get('parse_reason') == 'unsupported_qualifier':
                    c['parse_reason'] = None


def book_start(report_bytes):
    """The numbers in a report that is checked against a whole workbook; nothing is decided about them yet."""
    try:
        from rcbook import PENDING, with_totals

        if len(report_bytes) > REPORT_LIMIT:
            raise CheckError('report_too_large')
        data = dataset(_NO_DATA)
        contract = draft(data)
        for column in contract['columns']:
            if column['role'] == 'metric':
                column.update(unit='count', input_scale='1', semantic_type='count')
        text = report(bytes(report_bytes))
        result = with_totals(check(data, text, confirm(contract, data)), text)
        _own_cell(text, result['claims'])
        result['findings'] = [
            {
                **f,
                'verdict': 'unresolved',
                'reason_code': PENDING,
                'resolution': None,
                'steps': [],
                'warnings': [],
                'missing_slots': [],
                'attribution': [],
            }
            for f in result['findings']
        ]
        for f in result['findings']:
            f.pop('expected', None)
        result['summary'].update(claims=len(result['claims']), match=0, mismatch=0, unresolved=len(result['findings']))
        return canonical(result).decode('utf-8')
    except CheckError as exc:
        return _err(exc)


def book_subtotals(tables_json):
    """Total and subtotal rows of the data tables against the rows they close: no model call."""
    try:
        import rcbook

        return json.dumps({'ok': rcbook.subtotal_checks(json.loads(tables_json))})
    except CheckError as exc:
        return _err(exc)


def book_next(report_bytes, result_json, tables_json, ids_json, spans_json, answers_json):
    """The key numbers against every table of the workbook: the next request body, or the result when it is done."""
    try:
        import rcbook

        result = json.loads(result_json)
        env = rcbook.BookEnv(report(bytes(report_bytes)), result, json.loads(tables_json), json.loads(ids_json), json.loads(spans_json))
        out = _replay(env, json.loads(answers_json), rcbook.BOOK_SCHEMA, rcbook.run_book, rcbook.book_body)
        if out.get('done'):
            out = {'done': True, 'calls': out['calls'], 'result': rcbook.merge(result, out['findings'])}
        return json.dumps({'ok': out})
    except CheckError as exc:
        return _err(exc)
