import unittest
from unittest.mock import patch
from reportcheck.reproducibility import engine_identity, validate_engine_binding
from reportcheck.common import CheckError


class SourceIdentityTests(unittest.TestCase):
    def test_actual_source_identity_has_module_hashes(self):
        result = engine_identity()
        self.assertEqual(result['version'], '0.2.2')
        self.assertIn('engine.py', result['source_sha256'])
        self.assertTrue(all(len(h) == 64 for h in result['source_sha256'].values()))

    def test_live_binding_rejects_drift_and_missing_registration(self):
        identity = {'version': '0.2.2', 'commit': 'a' * 40, 'source_sha256': {'engine.py': 'b' * 64}, 'code_dirty': False}
        with patch('reportcheck.reproducibility.engine_identity', return_value=identity):
            self.assertEqual(validate_engine_binding({'engine': identity}), identity)
            for manifest in [
                {},
                {'engine': {**identity, 'version': '0.2.1'}},
                {'engine': {**identity, 'code_dirty': True}},
                {'engine': {**identity, 'source_sha256': {}}},
            ]:
                with self.assertRaisesRegex(CheckError, 'engine_binding'):
                    validate_engine_binding(manifest)
