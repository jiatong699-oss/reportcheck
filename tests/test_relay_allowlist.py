"""The relay only forwards the site's own request shapes; its allowlist must match the current prompts."""

import sys
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))
import relay_allowlist  # noqa: E402


class RelayAllowlistTests(TestCase):
    def test_allowlist_is_current(self):
        self.assertEqual(relay_allowlist.main(['--check']), 0)

    def test_sample_bodies_are_on_the_list(self):
        import hashlib
        import json
        from reportcheck.structured_output import project_schema  # noqa: F401

        body = relay_allowlist.sample_body()
        sha = lambda t: hashlib.sha256(t.encode('utf-8')).hexdigest()  # noqa: E731
        pair = sha(body['system']) + ':' + sha(relay_allowlist.stable(body['output_config']['format']['schema']))
        pairs = json.loads(relay_allowlist.OUT.read_text('utf-8'))['pairs']
        self.assertEqual(pairs['agent'], pair)
        self.assertEqual(body['output_config']['effort'], 'medium')
        question = relay_allowlist.sample_question()
        self.assertEqual(pairs['report_question'], sha(question['system']) + ':' + sha(relay_allowlist.stable(question['tools'])))
