import copy
from unittest import TestCase
from unittest.mock import patch
from reportcheck.common import CheckError
from reportcheck.model_adapter import ModelAdapter
from reportcheck.protocol import RESOLVER_SCHEMA
from reportcheck.full_report import REPORT_SCHEMA, payload
from reportcheck.output_limits import CAPACITY_SCOPE
from reportcheck.gateway import validate_provider
from test_reference_enums import materials, settings


class CapacityLimitsTests(TestCase):
    def test_only_named_report_role_and_model_can_use_8192(self):
        _, contract, text, raw, _, _ = materials()
        c = settings()
        c.update(model='claude-opus-5-5', effort='low', output_limit_scope=CAPACITY_SCOPE)
        c['output_tokens_by_role']['report_judge'] = 8192
        validate_provider(c)
        adapter = ModelAdapter(provider='anthropic', config=c)
        body = payload(text, raw, contract)
        spec = adapter.specification(body, REPORT_SCHEMA, 'report_judge')
        self.assertEqual(spec['parameters']['max_output_tokens'], 8192)
        self.assertEqual(adapter.wire(spec, '')[0]['max_tokens'], 8192)
        for key, value in [('model', 'different'), ('effort', 'high'), ('output_limit_scope', 'other-scope')]:
            bad = {**c, key: value}
            with self.assertRaises(CheckError):
                ModelAdapter(provider='anthropic', config=bad).specification(body, REPORT_SCHEMA, 'report_judge')
        for role in ['resolver', 'judge', 'writer']:
            bad = copy.deepcopy(c)
            bad['output_tokens_by_role'][role] = 8192
            with self.assertRaisesRegex(CheckError, 'role_output_limits_invalid'):
                validate_provider(bad)
        ordinary = copy.deepcopy(c)
        ordinary.pop('output_limit_scope')
        with self.assertRaisesRegex(CheckError, 'role_output_limits_invalid'):
            ModelAdapter(provider='anthropic', config=ordinary).specification(body, REPORT_SCHEMA, 'report_judge')
        # Even a valid provider exception cannot enter a paid transport without the scope ledger.
        with patch.object(adapter, '_post', side_effect=AssertionError('no transport')):
            adapter.allow_live = True
            with self.assertRaisesRegex(CheckError, 'capacity_scope_ledger_required'):
                adapter.call(body, REPORT_SCHEMA, 'report_judge')

    def test_default_and_non_report_ceiling_remain_4096(self):
        c = settings()
        c['output_tokens_by_role']['report_judge'] = 4096
        adapter = ModelAdapter(provider='anthropic', config=c)
        self.assertEqual(adapter.specification(materials()[4], RESOLVER_SCHEMA, 'resolver')['parameters']['max_output_tokens'], 1024)
