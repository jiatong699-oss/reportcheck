import base64
import json
import os
import subprocess
import sys
from pathlib import Path
from .common import CheckError


def parse(data, kind):
    limit = 20 * 1024 * 1024 if kind == 'dataset' else 2 * 1024 * 1024
    if len(data) > limit:
        raise CheckError('csv_too_large' if kind == 'dataset' else 'report_too_large')
    payload = json.dumps({'data': base64.b64encode(data).decode('ascii'), 'kind': kind}).encode()
    env = {k: os.environ[k] for k in ('SYSTEMROOT', 'WINDIR', 'PATH') if k in os.environ}
    try:
        child = subprocess.run([sys.executable, '-I', str(Path(__file__).with_name('parse_worker.py'))],
            input=payload, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, timeout=30, check=False)
        out = json.loads(child.stdout)
    except (subprocess.TimeoutExpired, ValueError):
        raise CheckError('parser_timeout_or_crash') from None
    if 'error' in out:
        raise CheckError(out['error'])
    return out['ok']
