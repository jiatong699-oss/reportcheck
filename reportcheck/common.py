import hashlib
import json
import os
import tempfile
from pathlib import Path


class CheckError(Exception):
    def __init__(self, code, exit_code=3, hint=None):
        self.code = code
        self.exit_code = exit_code
        self.hint = hint
        super().__init__(code)

    def payload(self):
        return {'error':self.code,**({'hint':self.hint} if self.hint else {})}


def canonical(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def require_digest(data, expected, code):
    if digest(data)==expected:return
    # Diagnose only: never accept or silently rewrite changed evidence.
    hint='line_endings_changed' if b'\r\n' in data and digest(data.replace(b'\r\n',b'\n'))==expected else None
    raise CheckError(code,hint=hint)


def signature(obj):
    return digest(canonical(obj))


def read_json(path):
    data = Path(path).read_bytes()
    if len(data) > 24 * 1024 * 1024:
        raise CheckError("json_too_large")
    try:
        def pairs(items):
            out = {}
            for key, value in items:
                if key in out:
                    raise ValueError("duplicate_key")
                out[key] = value
            return out
        return json.loads(data, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (ValueError, UnicodeError, RecursionError):
        raise CheckError("invalid_json") from None


def atomic_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".reportcheck-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def exact(value):
    return {"numerator": str(value.numerator), "denominator": str(value.denominator)}


def utf16(text, offset):
    return len(text[:offset].encode("utf-16-le")) // 2


def codepoint(text, offset):
    try:
        return len(text.encode("utf-16-le")[:offset * 2].decode("utf-16-le"))
    except UnicodeError:
        raise CheckError("split_surrogate_pair") from None


def require_keys(obj, allowed, required=()):
    if not isinstance(obj, dict) or set(obj) - set(allowed) or set(required) - set(obj):
        raise CheckError("invalid_schema")
