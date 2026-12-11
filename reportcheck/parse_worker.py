"""Child entry point: imports before audit lockdown, receives bytes over stdin only."""
import base64
import codecs
import json
import os
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from reportcheck.parser import dataset, report
from reportcheck.common import CheckError
try:
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
except ImportError:
    pass


def audit(event, args):
    if event == 'open' or event.startswith(('socket.', 'subprocess.', 'ctypes.', 'os.exec', 'os.spawn', 'os.system')):
        raise PermissionError('parser_capability_denied')

# Resolve lazy codecs before denying filesystem access; venv startup may not preload them.
codecs.lookup('utf-8-sig')
codecs.lookup('utf-16-le')
sys.addaudithook(audit)
try:
    raw = sys.stdin.buffer.read(32 * 1024 * 1024)
    payload = json.loads(raw)
    data = base64.b64decode(payload['data'], validate=True)
    out = dataset(data) if payload['kind'] == 'dataset' else report(data)
    print(json.dumps({'ok': out}, ensure_ascii=True))
except CheckError as exc:
    print(json.dumps({'error': exc.code}))
except Exception:
    print(json.dumps({'error': 'parser_failed'}))
