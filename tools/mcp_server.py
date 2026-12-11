#!/usr/bin/env python3
"""ReportCheck as an MCP server (stdio), so an assistant such as Claude Desktop can check a report.

    {"mcpServers": {"reportcheck": {"command": "python3", "args": ["/path/to/reportcheck/tools/mcp_server.py"]}}}

Tools:
  check_report    rules only, on this machine: every number, its verdict, calculation and source cells.
  recheck_report  the same, then the agent (tools/agent_v6.py) for the numbers the rules could not map or skipped.
                  Needs ANTHROPIC_API_KEY in the server's environment; max_usd caps the spend.

Plain JSON-RPC 2.0, one message per line; no dependencies beyond this repository.
"""

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT / 'tools'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
from reportcheck import __version__  # noqa: E402
from reportcheck.common import CheckError, read_json  # noqa: E402

PROTOCOL_VERSION = '2025-06-18'
FILES = {
    'csv_path': {'type': 'string', 'description': 'Path to the CSV the report cites'},
    'report_path': {'type': 'string', 'description': 'Path to the report (Markdown or plain text)'},
    'contract_path': {'type': 'string', 'description': 'Path to a confirmed column contract (reportcheck init + contract confirm)'},
}
TOOLS = [
    {
        'name': 'check_report',
        'description': 'Check every number in a report against its CSV. Returns each number with its verdict '
        '(match, mismatch or needs review), the calculation and the source cells.',
        'inputSchema': {'type': 'object', 'properties': FILES, 'required': list(FILES), 'additionalProperties': False},
    },
    {
        'name': 'recheck_report',
        'description': 'Like check_report, then looks again at the numbers whose data rows were unclear '
        '(including totals and shares). Uses the Anthropic API key the server was started with.',
        'inputSchema': {
            'type': 'object',
            'properties': {**FILES, 'max_usd': {'type': 'number', 'description': 'Spending cap, default 1'}},
            'required': list(FILES),
            'additionalProperties': False,
        },
    },
]


def _load(args):
    from reportcheck.parser import dataset, report

    try:
        data = dataset(Path(args['csv_path']).read_bytes())
        text = report(Path(args['report_path']).read_bytes())
        contract = read_json(args['contract_path'])
    except OSError:
        raise CheckError('input_file_unreadable') from None
    if contract.get('status') != 'confirmed':
        raise CheckError('confirmed_contract_required')
    return data, text, contract


def _numbers(result):
    out = []
    for claim, finding in zip(result['claims'], result['findings']):
        item = {
            'number': claim['literal'],
            'sentence': claim.get('context'),
            'verdict': finding['verdict'],
            'reason': finding.get('reason_code'),
        }
        if finding.get('expected'):
            item['from_data'] = finding['expected']['display']
        cells = [s['cell'] for s in finding.get('steps', []) if s.get('op') == 'select']
        if cells:
            item['source_cells'] = cells
        res = finding.get('resolution') or {}
        if res.get('operation'):
            item['operation'] = res['operation']
        if res.get('source') == 'model':
            item['mapped_by'] = 'agent'
        out.append(item)
    return out


def check_report(args):
    from reportcheck.engine import check

    result = check(*_load(args))
    return {'summary': {k: result['summary'][k] for k in ('claims', 'match', 'mismatch', 'unresolved')}, 'numbers': _numbers(result)}


def recheck_report(args, post=None):
    import agent_check

    key = os.environ.get('ANTHROPIC_API_KEY', '')
    if not key:
        raise CheckError('anthropic_api_key_not_set')
    _load(args)  # validate inputs before spending
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / 'out'
        summary = agent_check.run(
            args['csv_path'],
            args['report_path'],
            args['contract_path'],
            out,
            key,
            str(args.get('max_usd', 1)),
            post=post,
            log=lambda *_: None,
        )
        result = read_json(out / 'result.json')
    return {
        'summary': {k: result['summary'][k] for k in ('claims', 'match', 'mismatch', 'unresolved')},
        'before_recheck': summary['rules_only'],
        'calls': summary['calls'],
        'cost_usd': summary['cost_usd'],
        'numbers': _numbers(result),
    }


HANDLERS = {'check_report': check_report, 'recheck_report': recheck_report}


def handle(message, handlers=HANDLERS):
    """One JSON-RPC message in; the response out (None for notifications)."""
    method = message.get('method')
    mid = message.get('id')
    if mid is None:
        return None
    if method == 'initialize':
        result = {
            'protocolVersion': PROTOCOL_VERSION,
            'capabilities': {'tools': {}},
            'serverInfo': {'name': 'reportcheck', 'version': __version__},
        }
    elif method == 'ping':
        result = {}
    elif method == 'tools/list':
        result = {'tools': TOOLS}
    elif method == 'tools/call':
        params = message.get('params') or {}
        handler = handlers.get(params.get('name'))
        if handler is None:
            return {'jsonrpc': '2.0', 'id': mid, 'error': {'code': -32602, 'message': 'unknown tool'}}
        try:
            body = handler(params.get('arguments') or {})
            result = {'content': [{'type': 'text', 'text': json.dumps(body, ensure_ascii=False, indent=1)}], 'isError': False}
        except CheckError as exc:
            result = {'content': [{'type': 'text', 'text': json.dumps({'error': exc.code})}], 'isError': True}
        except (KeyError, TypeError):
            result = {'content': [{'type': 'text', 'text': json.dumps({'error': 'invalid_arguments'})}], 'isError': True}
    else:
        return {'jsonrpc': '2.0', 'id': mid, 'error': {'code': -32601, 'message': 'method not found'}}
    return {'jsonrpc': '2.0', 'id': mid, 'result': result}


def main():
    # JSON-RPC over stdio is UTF-8 whatever the platform's default encoding (Windows: cp1252).
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            reply = {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'parse error'}}
        else:
            reply = handle(message)
        if reply is not None:
            sys.stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
            sys.stdout.flush()


if __name__ == '__main__':
    main()
