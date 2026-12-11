import base64
import concurrent.futures
import copy
import http.client
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from reportcheck.common import CheckError, canonical, read_json
from reportcheck.parser import dataset, report
from reportcheck.contracts import draft, confirm, validate
from reportcheck.isolation import parse
from reportcheck.engine import check, exit_code
from reportcheck.storage import save_run, replay, load_run
from reportcheck.exports import html_bytes, safe_csv, csv_bytes
from reportcheck.server import ReviewServer
from reportcheck.gateway import Ledger, validate_provider, connection
from reportcheck.sanitizer import sanitize, restore
from reportcheck.metrics import evaluate, wilson
from test_engine import fixture


class IOTests(unittest.TestCase):
    def test_csv_records_vs_physical_lines_and_bom(self):
        d = parse(b'\xef\xbb\xbfregion,quarter,revenue\r\n"North\nArea",Q1,100\r\nNorth,Q2,120\r\n', 'dataset')
        self.assertEqual(d['rows'][0]['values']['region'], 'North\nArea')
        self.assertEqual(d['rows'][0]['source_lines'], [2, 3])
        self.assertEqual(d['rows'][1]['source_lines'], [4, 4])
        self.assertEqual(d['rows'][1]['record_number'], 2)

    def test_invalid_csv_and_limits(self):
        cases = [
            (b'', 'empty_csv'),
            (b'a,a\n1,2\n', 'duplicate_column_name'),
            (b'a,\n1,2\n', 'empty_column_name'),
            (b'a,b\n1\n', 'damaged_record'),
            (b'a\n"broken\n', 'damaged_record'),
            (b'\xff', 'invalid_utf8'),
            (b'a\n' + b'x' * 65537, 'damaged_record'),
            (('a\n' + '1\n' * 5001).encode(), 'too_many_rows'),
        ]
        for raw, code in cases:
            with self.subTest(code=code):
                with self.assertRaisesRegex(CheckError, code):
                    dataset(raw)
        with self.assertRaisesRegex(CheckError, 'report_too_large'):
            report(b'a' * (2 * 1024 * 1024 + 1))

    def test_contract_confirmation_hash_and_unknowns(self):
        d, c = fixture()
        unconfirmed = draft(d)
        with self.assertRaisesRegex(CheckError, 'contract_not_confirmed'):
            validate(unconfirmed, d)
        altered = copy.deepcopy(c)
        altered['dataset_sha256'] = 'x'
        with self.assertRaisesRegex(CheckError, 'contract_dataset_mismatch'):
            validate(altered, d)
        altered = copy.deepcopy(c)
        altered['columns'][-1]['sql'] = 'DROP'
        with self.assertRaisesRegex(CheckError, 'invalid_schema'):
            validate(altered, d)
        unconfirmed['columns'][-1]['input_scale'] = None
        c = confirm(unconfirmed, d)
        self.assertEqual(check(d, 'North revenue in Q2 was 120.', c)['findings'][0]['verdict'], 'unresolved')

    def test_immutable_replay_and_tamper(self):
        raw = b'region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,120\n'
        d, c = fixture(raw.decode())
        with tempfile.TemporaryDirectory() as tmp:
            first = Path(tmp) / 'first'
            second = Path(tmp) / 'second'
            a = save_run(first, raw, b'North revenue grew 12% from Q1 to Q2.', c)
            b = replay(first, second)
            self.assertEqual((first / 'result.json').read_bytes(), (second / 'result.json').read_bytes())
            self.assertNotEqual(a['run']['run_id'], b['run']['run_id'])
            with self.assertRaisesRegex(CheckError, 'output_exists'):
                replay(first, second)
            (first / 'data.csv').write_bytes(b'altered')
            with self.assertRaisesRegex(CheckError, 'input_integrity_failed'):
                load_run(first)

    def test_offline_path_attempts_no_network(self):
        d, c = fixture()

        def blocked(*a, **k):
            raise AssertionError('network attempted')

        with patch('socket.socket', blocked), patch('socket.getaddrinfo', blocked):
            r = check(d, 'North revenue grew 20% from Q1 to Q2.', c)
            self.assertEqual(r['summary']['match'], 1)
            parsed = parse(b'hello report', 'report')
            self.assertEqual(parsed, 'hello report')
        fresh = subprocess.run(
            [
                sys.executable,
                '-c',
                "import reportcheck.storage,sys; assert 'reportcheck.live' not in sys.modules; assert 'reportcheck.gateway' not in sys.modules",
            ],
            capture_output=True,
        )
        self.assertEqual(fresh.returncode, 0)

    def test_exports_are_inert_and_formula_safe(self):
        d, c = fixture()
        r = check(d, 'North revenue in Q2 was 120. <img src="https://example.invalid/x" onerror="alert(1)"><script>alert(2)</script>', c)
        blob = html_bytes(r).decode()
        self.assertNotIn('<script>', blob)
        self.assertNotIn('<img ', blob)
        self.assertIn("default-src 'none'", blob)
        for value in ['=1+1', ' +SUM(A1)', '-1+2', '@evil', '\t=cmd']:
            self.assertTrue(safe_csv(value).startswith("'"))
        self.assertTrue(csv_bytes(r).startswith(b'\xef\xbb\xbf'))

    def test_cli_exit_precedence_and_missing_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / 'd.csv'
            text = root / 'r.md'
            con = root / 'c.json'
            data.write_bytes(b'region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,120\n')
            text.write_text('North revenue grew 12% from Q1 to Q2.\nUnknown revenue was 99.')
            d, c = fixture(data.read_text())
            con.write_bytes(canonical(c))
            cmd = [sys.executable, '-m', 'reportcheck', 'check', str(data), str(text), '--out', str(root / 'no')]
            proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True)
            self.assertEqual(proc.returncode, 3, proc.stderr)
            self.assertEqual(json.loads(proc.stderr), {'error': 'contract_required'})
            cmd += ['--contract', str(con)]
            cmd[cmd.index(str(root / 'no'))] = str(root / 'yes')
            proc = subprocess.run(cmd, capture_output=True)
            self.assertEqual(proc.returncode, 1, proc.stderr)
            self.assertEqual(json.loads(proc.stdout)['overall'], 'incomplete')


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.server = ReviewServer(('127.0.0.1', 0))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def call(self, path, body=None, method=None, auth=True, origin=True, host=None, key=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        headers = {'Host': host or self.server.origin.removeprefix('http://')}
        if auth:
            headers['Authorization'] = 'Bearer ' + self.server.token
        if origin:
            headers['Origin'] = self.server.origin
        if key:
            headers['Idempotency-Key'] = key
        if body is not None:
            headers['Content-Type'] = 'application/json'
        conn.request(method or ('POST' if body is not None else 'GET'), path, canonical(body) if body is not None else None, headers)
        response = conn.getresponse()
        raw = response.read()
        status = response.status
        conn.close()
        return status, json.loads(raw)

    def test_host_origin_auth_and_paths(self):
        self.assertEqual(self.call('/api/info', auth=False)[0], 404)
        self.assertEqual(self.call('/api/info', host='attacker.invalid')[0], 403)
        self.assertEqual(self.call('/api/info', origin=False)[0], 200)
        self.assertEqual(self.call('/api/runs/guessed')[0], 404)
        self.assertEqual(self.call('/api/inspect', {'csv_base64': '', 'report': 'x'}, origin=False)[0], 403)
        self.assertEqual(self.call('/../README.md')[0], 404)
        with self.assertRaises(CheckError):
            ReviewServer(('0.0.0.0', 0))

    def test_idempotency_revision_and_delete_all_copies(self):
        raw = b'region,quarter,revenue\nNorth,Q1,100\nNorth,Q2,120\n'
        data = {'csv_base64': base64.b64encode(raw).decode(), 'report': 'North revenue grew 12% from Q1 to Q2.'}
        status, ins = self.call('/api/inspect', data, key='inspect1')
        self.assertEqual(status, 200)
        status, again = self.call('/api/inspect', data, key='inspect1')
        self.assertEqual(ins, again)
        self.assertEqual(self.call('/api/inspect', {**data, 'report': 'different'}, key='inspect1')[0], 409)
        _, c = fixture(raw.decode())
        status, saved = self.call('/api/check', {'session_id': ins['session_id'], 'contract': c, 'explicit_confirm': True})
        self.assertEqual(status, 200)
        status, new = self.call(
            '/api/actions', {'run_id': saved['id'], 'actions': [{'action_id': 'i', 'kind': 'ignore', 'claim_ids': ['c1']}]}
        )
        self.assertEqual(status, 200)
        self.assertNotEqual(new['id'], saved['id'])
        self.assertEqual(new['result']['findings'][0]['verdict'], 'mismatch')
        self.assertEqual(self.call('/api/sessions/' + ins['session_id'], method='DELETE')[0], 200)
        self.assertEqual(self.call('/api/runs/' + saved['id'])[0], 404)
        self.assertFalse(list(self.server.work.iterdir()))
        self.assertFalse(self.server.idempotency)
        self.assertEqual(self.call('/api/actions', {'run_id': new['id'], 'actions': []})[0], 404)


class GatewayAndEvalTests(unittest.TestCase):
    def test_atomic_budget_and_unknown_charge(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger = Ledger(Path(tmp) / 'ledger.sqlite3')

            def reserve(i):
                try:
                    ledger.reserve(str(i), 'task', '.03')
                    return True
                except CheckError:
                    return False

            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(sum(pool.map(reserve, range(2))), 1)
            with connection(ledger.path) as db:
                ident = db.execute('SELECT id FROM calls').fetchone()[0]
            ledger.settle(ident, None)
            with self.assertRaisesRegex(CheckError, 'ledger_requires_reconciliation'):
                ledger.reserve('x', 'other', '.001')

    def test_sanitizer_hides_values_and_strict_labels(self):
        d, c = fixture()
        r = check(d, 'North revenue grew 12% from Q1 to Q2.', c)
        for mode in ['standard', 'strict']:
            payload, book = sanitize(r['claims'][0], d, c, mode)
            body = canonical(payload).decode()
            for raw in ['12', '100', '120', 'Q1', 'Q2']:
                self.assertNotIn(raw, body)
            if mode == 'strict':
                self.assertNotIn('North', body)
                self.assertNotIn('revenue', body)
            metric = next(k for k, v in book.items() if v == {'column': 'col:revenue'})
            north = next(k for k, v in book.items() if v == {'column': 'col:region', 'equals': 'val:North'})
            q1 = next(k for k, v in book.items() if v == {'column': 'col:quarter', 'equals': 'val:Q1'})
            q2 = next(k for k, v in book.items() if v == {'column': 'col:quarter', 'equals': 'val:Q2'})
            resolution = restore({'operation': 'pct_change', 'metric': metric, 'filters': [north], 'base': q1, 'end': q2}, book)
            self.assertEqual(resolution['metric'], 'col:revenue')
            with self.assertRaises(CheckError):
                restore({'operation': 'value', 'metric': metric, 'filters': [north], 'code': 'os.system(...)'}, book)
        with self.assertRaises(CheckError):
            validate_provider({'status': 'pending'})

    def test_metrics_unknown_wrong_mapping_duplicates_and_zero(self):
        gold = [
            {'target_id': 'a', 'label': 'mismatch', 'resolution': 'right', 'semantics': 's', 'source_group': 'one'},
            {'target_id': 'b', 'label': 'unresolved', 'resolution': None, 'semantics': 's', 'source_group': 'one'},
        ]
        pred = [
            {'target_id': 'a', 'verdict': 'mismatch', 'resolution': 'wrong', 'semantics': 's'},
            {'target_id': 'b', 'verdict': 'mismatch', 'resolution': None, 'semantics': 's'},
            {'target_id': 'b', 'verdict': 'mismatch'},
        ]
        r = evaluate(gold, pred)
        self.assertEqual((r['tp'], r['fp'], r['fn']), (0, 3, 1))
        self.assertLessEqual(r['coverage']['point'], 1)
        self.assertIsNone(evaluate([], [])['precision']['point'])
        self.assertAlmostEqual(wilson(18, 20)[0], 0.698966, places=5)
        self.assertTrue(r['precision']['descriptive_only'])
