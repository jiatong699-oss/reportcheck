import io
import json
import shutil
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from reportcheck.common import CheckError, digest, require_digest
from reportcheck import cli
from reportcheck.parser import dataset
from reportcheck.contracts import validate
from reportcheck.comparison import prepare

ROOT = Path(__file__).resolve().parents[1]


class LineEndingTests(TestCase):
    def test_hint_does_not_accept_transformed_or_modified_evidence(self):
        raw = b'row,value\nNorth,100\n'
        expected = digest(raw)
        require_digest(raw, expected, 'test_integrity')
        with self.assertRaises(CheckError) as caught:
            require_digest(raw.replace(b'\n', b'\r\n'), expected, 'test_integrity')
        self.assertEqual(caught.exception.payload(), {'error': 'test_integrity', 'hint': 'line_endings_changed'})
        with self.assertRaises(CheckError) as changed:
            require_digest(b'row,value\r\nNorth,200\r\n', expected, 'test_integrity')
        self.assertIsNone(changed.exception.hint)

    def test_crlf_contract_is_valid_only_for_its_original_bytes(self):
        contract = json.loads((ROOT / 'examples/semantic/contract.json').read_bytes())
        raw = (ROOT / 'examples/semantic/data.csv').read_bytes()
        crlf = raw.replace(b'\n', b'\r\n')
        with self.assertRaises(CheckError) as caught:
            validate(contract, dataset(crlf))
        self.assertEqual(caught.exception.hint, 'line_endings_changed')
        # Native CRLF is supported when the contract binds those exact bytes.
        from reportcheck.contracts import draft, confirm

        data = dataset(crlf)
        own = draft(data)
        for c in own['columns']:
            if c['role'] == 'metric':
                c.update(unit='USD', input_scale='1')
        validate(confirm(own, data), data)

    def test_benchmark_hint_and_cli_json_keep_primary_error(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copytree(ROOT / 'bench/mvp', root / 'bench')
            gold = root / 'bench/gold.draft.json'
            gold.write_bytes(gold.read_bytes().replace(b'\n', b'\r\n'))
            with self.assertRaises(CheckError) as caught:
                prepare(root / 'bench/manifest.json')
            self.assertEqual(caught.exception.hint, 'line_endings_changed')
            err = io.StringIO()
            with redirect_stderr(err), self.assertRaises(SystemExit) as exited:
                cli.main(['compare', str(root / 'bench/manifest.json'), '--out', str(root / 'out'), '--rules-only'])
            self.assertEqual(exited.exception.code, 3)
            self.assertEqual(json.loads(err.getvalue()), {'error': 'benchmark_file_integrity_failed', 'hint': 'line_endings_changed'})
