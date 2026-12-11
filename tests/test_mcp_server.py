"""The MCP server speaks JSON-RPC over stdio and returns the rules' verdicts. No network."""

import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))
import mcp_server  # noqa: E402
from reportcheck.common import canonical  # noqa: E402
from reportcheck.realworld import read_case  # noqa: E402

FOLDER = ROOT / 'bench/realworld'
CASE = 'eia-steo-2026-10'


class McpTests(TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        root = Path(self.tmp.name)
        data, text, contract = read_case(FOLDER, CASE)
        (root / 'contract.json').write_bytes(canonical(contract))
        self.args = {
            'csv_path': str(FOLDER / CASE / 'data.csv'),
            'report_path': str(FOLDER / CASE / 'report.md'),
            'contract_path': str(root / 'contract.json'),
        }

    def tearDown(self):
        self.tmp.cleanup()

    def test_stdio_session(self):
        lines = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'check_report', 'arguments': self.args}},
        ]
        done = subprocess.run(
            [sys.executable, str(ROOT / 'tools/mcp_server.py')],
            input='\n'.join(json.dumps(m) for m in lines) + '\n',
            capture_output=True,
            text=True,
            encoding='utf-8',
            timeout=120,
        )
        replies = [json.loads(x) for x in done.stdout.splitlines()]
        self.assertEqual([r['id'] for r in replies], [1, 2, 3])
        self.assertEqual(replies[0]['result']['serverInfo']['name'], 'reportcheck')
        self.assertEqual({t['name'] for t in replies[1]['result']['tools']}, {'check_report', 'recheck_report'})
        body = json.loads(replies[2]['result']['content'][0]['text'])
        self.assertFalse(replies[2]['result']['isError'])
        self.assertEqual(body['summary']['claims'], len(body['numbers']))
        self.assertTrue(all(n['verdict'] in {'match', 'mismatch', 'unresolved'} for n in body['numbers']))

    def test_errors_are_tool_results_not_crashes(self):
        bad = dict(self.args, csv_path='/nonexistent.csv')
        reply = mcp_server.handle({'jsonrpc': '2.0', 'id': 9, 'method': 'tools/call', 'params': {'name': 'check_report', 'arguments': bad}})
        self.assertTrue(reply['result']['isError'])
        self.assertEqual(mcp_server.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'nope'})['error']['code'], -32601)

    def test_recheck_needs_a_key(self):
        import os

        old = os.environ.pop('ANTHROPIC_API_KEY', None)
        try:
            reply = mcp_server.handle(
                {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'recheck_report', 'arguments': self.args}}
            )
        finally:
            if old is not None:
                os.environ['ANTHROPIC_API_KEY'] = old
        self.assertEqual(json.loads(reply['result']['content'][0]['text'])['error'], 'anthropic_api_key_not_set')
