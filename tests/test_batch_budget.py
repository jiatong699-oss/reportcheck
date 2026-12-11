import json
import os
import shutil
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reportcheck.batch_budget import BatchLedger
from reportcheck.common import CheckError, canonical, signature
from reportcheck.gateway import Ledger, validate_provider
from reportcheck.model_adapter import ModelAdapter
from reportcheck.protocol import RESOLVER_SCHEMA
from test_model_adapter import config

ROOT = Path(__file__).resolve().parents[1]


class BatchBudgetTests(TestCase):
    def test_settlement_releases_reservation_across_restart(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'ledger'
            batch = BatchLedger(Ledger(path), 'same_id', '.3')
            batch.select_report('first', '1')
            batch.reserve('a', 'ignored', '.2')
            batch.settle('a', '.01')
            other = BatchLedger(Ledger(path), 'same_id', '.3')
            other.select_report('second', '1')
            other.reserve('b', 'ignored', '.2')  # Sum of reservations > .3, actual + next < .3.
            other.settle('b', '.15')
            self.assertEqual(Fraction(other.summary()['known_or_reserved_usd']), Fraction('.16'))
            with self.assertRaisesRegex(CheckError, 'category_budget_exhausted'):
                other.reserve('c', 'ignored', '.15')
            self.assertEqual(other.summary()['attempts'], 2)

    def test_limits_are_immutable_and_unknown_calls_block(self):
        with TemporaryDirectory() as tmp:
            ledger = Ledger(Path(tmp) / 'ledger')
            batch = BatchLedger(ledger, 'shared', '.2')
            with self.assertRaisesRegex(CheckError, 'batch_approval_changed'):
                BatchLedger(ledger, 'shared', '.3')
            for amount in ('0', '-1', '5', 'nan'):
                with self.assertRaises(CheckError):
                    BatchLedger(ledger, 'bad', amount)
            batch.select_report('full', '1')
            batch.reserve('a', 'ignored', '.01')
            batch.settle('a', None)
            fresh = BatchLedger(Ledger(ledger.path), 'shared', '.2')
            fresh.select_report('single', '1')
            with self.assertRaisesRegex(CheckError, 'ledger_requires_reconciliation'):
                fresh.reserve('b', 'ignored', '.01')

    def test_literal_scope_isolation_and_persistent_call_limit(self):
        with TemporaryDirectory() as tmp:
            ledger = Ledger(Path(tmp) / 'ledger')
            other = BatchLedger(ledger, 'axb', '.5')
            other.select_report('report', '.5')
            other.reserve('other', 'ignored', '.2')
            other.settle('other', '.2')
            batch = BatchLedger(ledger, 'a_b', '.1', max_calls=1)
            batch.select_report('report', '.1')
            batch.reserve('first', 'ignored', '.05')
            batch.settle('first', '.01')
            fresh = BatchLedger(Ledger(ledger.path), 'a_b', '.1', max_calls=1)
            fresh.select_report('another', '.1')
            with self.assertRaisesRegex(CheckError, 'batch_call_limit'):
                fresh.reserve('second', 'ignored', '.05')
            self.assertEqual(Fraction(fresh.summary()['known_or_reserved_usd']), Fraction('.01'))

    def test_role_outputs_affect_wire_reservations_and_cache_identity(self):
        prices = {
            **config('anthropic'),
            'output_tokens': 2048,
            'output_tokens_by_role': {'resolver': 1024, 'judge': 1024, 'report_judge': 4096},
        }
        adapter = ModelAdapter(provider='anthropic', config=prices)
        keys = []
        for role, maximum in [('resolver', 1024), ('judge', 1024), ('writer', 2048), ('report_judge', 4096)]:
            spec = adapter.specification({}, RESOLVER_SCHEMA, role)
            self.assertEqual(adapter.wire(spec, '')[0]['max_tokens'], maximum)
            self.assertEqual(adapter.estimate(spec)['output_tokens'], maximum)
            keys.append(signature(spec))
        self.assertEqual(len(set(keys)), 4)
        for bad in ({'unknown': 1}, {'resolver': True}, {'judge': 4097}, []):
            with self.subTest(bad=bad), self.assertRaisesRegex(CheckError, 'role_output_limits_invalid'):
                validate_provider({**prices, 'output_tokens_by_role': bad})

    def test_live_runners_require_explicit_shared_experiment_and_never_reset_it(self):
        from reportcheck.comparison import run as single_run
        from reportcheck.report_eval import run as full_run

        with (
            TemporaryDirectory() as tmp,
            patch.dict(os.environ, {'OPENAI_API_KEY': 'unit-credential-not-in-inputs', 'REPORTCHECK_PROVIDER': 'openai'}, clear=True),
        ):
            root = Path(tmp)
            manifests = []
            for corpus in ('mvp', 'mvp-reports'):
                destination = root / corpus
                shutil.copytree(ROOT / 'bench' / corpus, destination)
                path = destination / 'manifest.json'
                manifest = json.loads(path.read_text())
                manifest.update(public_api_approved=True, baseline_full_data_approved=True, pii_reviewed=True, license='unit-only')
                path.write_bytes(canonical(manifest))
                manifests.append(path)
            provider = root / 'provider.json'
            provider.write_bytes(canonical({**config(), 'output_tokens_by_role': {'resolver': 1024, 'judge': 1024, 'report_judge': 4096}}))
            with patch.object(ModelAdapter, '_post') as send:
                for runner, manifest in zip((single_run, full_run), manifests):
                    with self.assertRaisesRegex(CheckError, 'experiment_budget_and_id_required'):
                        runner(manifest, root / 'missing', provider_path=provider, live=True, cache_dir=root / 'cache')
                send.assert_not_called()
            # Pre-existing charges belong to the experiment, irrespective of output folder/protocol.
            shared = BatchLedger(Ledger(root / 'cache/runtime/ledger.sqlite3'), 'one-experiment', '.01')
            shared.select_report('previous', '.01')
            shared.reserve('old', 'ignored', '.009')
            shared.settle('old', '.009')
            with patch.object(ModelAdapter, '_post', side_effect=AssertionError('limit should block')) as send:
                single_run(
                    manifests[0],
                    root / 'single',
                    provider_path=provider,
                    live=True,
                    cache_dir=root / 'cache',
                    experiment_id='one-experiment',
                    experiment_budget='.01',
                )
                full_run(
                    manifests[1],
                    root / 'full',
                    provider_path=provider,
                    live=True,
                    cache_dir=root / 'cache',
                    experiment_id='one-experiment',
                    experiment_budget='.01',
                )
                send.assert_not_called()
            for file in (root / 'single/comparison.json', root / 'full/report-evaluation.json'):
                result = json.loads(file.read_text())
                self.assertEqual(result['experiment_budget']['attempts'], 1)
                self.assertEqual(Fraction(result['experiment_budget']['known_or_reserved_usd']), Fraction('.009'))

    def test_fake_evaluation_does_not_create_budget_storage(self):
        from reportcheck.report_eval import run

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            run(
                ROOT / 'bench/mvp-reports/manifest.json',
                root / 'out',
                models=True,
                cache_dir=root / 'cache',
                experiment_id='unused',
                experiment_budget='4',
            )
            self.assertFalse((root / 'cache').exists())
