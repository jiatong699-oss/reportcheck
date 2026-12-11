"""Record source identity without reading experiment reports, gold or credentials."""
import hashlib
import re
import subprocess
from pathlib import Path
from . import __version__
from .common import CheckError


def engine_identity():
    root=Path(__file__).resolve().parents[1]
    hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((root/'reportcheck').glob('*.py'))}
    try:
        commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True,stderr=subprocess.DEVNULL).strip()
        dirty=bool(subprocess.check_output(['git','status','--porcelain','--','reportcheck','pyproject.toml'],cwd=root,text=True,stderr=subprocess.DEVNULL).strip())
    except (OSError,subprocess.CalledProcessError):
        commit,dirty=None,None
    return {'version':__version__,'commit':commit,'source_sha256':hashes,'code_dirty':dirty}


def validate_engine_binding(manifest):
    """Live natural experiments must bind the actual version and source content."""
    declared=manifest.get('engine')
    current=engine_identity()
    if (not isinstance(declared,dict) or not re.fullmatch(r'[0-9a-f]{40}',str(declared.get('commit','')))
            or declared.get('version')!=current['version'] or declared.get('source_sha256')!=current['source_sha256']
            or declared.get('code_dirty') is not False or current['code_dirty'] is not False or current['commit'] is None):
        raise CheckError('formal_engine_binding_required')
    return current
