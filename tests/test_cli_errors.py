import io
import json
from contextlib import redirect_stderr, redirect_stdout
from unittest import TestCase
from unittest.mock import patch
from reportcheck import cli


class CliErrorTests(TestCase):
    def test_unexpected_exceptions_are_private_system_errors(self):
        for failure in (RuntimeError, AttributeError, AssertionError, IndexError, NotImplementedError):
            with self.subTest(failure=failure), patch.object(cli, 'execute', side_effect=failure('private/path secret file content')):
                out = io.StringIO()
                err = io.StringIO()
                with redirect_stdout(out), redirect_stderr(err), self.assertRaises(SystemExit) as caught:
                    cli.main(['demo'])
                self.assertEqual(caught.exception.code, 4)
                self.assertEqual(json.loads(err.getvalue()), {'error': 'internal_error', 'type': failure.__name__})
                self.assertEqual(out.getvalue(), '')

    def test_eof_during_real_interactive_confirmation_is_controlled(self):
        err = io.StringIO()
        with (
            patch.object(cli, 'interactive_input_available', return_value=True),
            patch('builtins.input', side_effect=EOFError('private text')),
        ):
            with redirect_stderr(err), self.assertRaises(SystemExit) as caught:
                with patch.object(cli, 'execute', side_effect=lambda _: cli.interactive_contract({'columns': []})):
                    cli.main(['demo'])
        self.assertEqual(caught.exception.code, 3)
        self.assertEqual(json.loads(err.getvalue()), {'error': 'contract_confirmation_cancelled'})

    def test_absent_stdin_is_noninteractive(self):
        with patch.object(cli.sys, 'stdin', None):
            self.assertFalse(cli.interactive_input_available())
