"""Persistent batch limits, shared by restarted processes and both model arms."""
import re
from fractions import Fraction

from .common import CheckError
from .gateway import connection, nanos


class BatchLedger:
    def __init__(self, ledger, batch_id, limit, namespace='experiment', max_calls=None, binding=''):
        if not isinstance(batch_id, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}', batch_id):
            raise CheckError('batch_id_invalid')
        if namespace not in {'experiment', 'natural'}:
            raise CheckError('batch_namespace_invalid')
        try:
            amount = Fraction(str(limit))
        except (ValueError, ZeroDivisionError):
            raise CheckError('batch_budget_invalid') from None
        if not 0 < amount <= (4 if namespace == 'experiment' else 1):
            raise CheckError('batch_budget_invalid')
        if max_calls is not None and (type(max_calls) is not int or max_calls < 1):
            raise CheckError('batch_call_limit_invalid')
        self.ledger = ledger
        self.prefix = namespace + ':' + batch_id + ':'
        self.limit = amount
        self.max_calls = max_calls
        self.report_id = None
        self.task_limit = '.05'
        # Bind the approved ceiling once; changing output folders or restarting
        # cannot give the same experiment a fresh wallet or enlarge its ceiling.
        with connection(ledger.path, isolation_level=None) as db:
            db.execute('CREATE TABLE IF NOT EXISTS batch_limits (scope TEXT PRIMARY KEY, amount INTEGER, max_calls INTEGER, binding TEXT)')
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT amount,max_calls,binding FROM batch_limits WHERE scope=?', (self.prefix,)).fetchone()
            expected = (nanos(amount), max_calls, binding)
            if old is not None and tuple(old) != expected:
                raise CheckError('batch_approval_changed')
            if old is None:
                db.execute('INSERT INTO batch_limits VALUES (?,?,?,?)', (self.prefix, *expected))
            db.execute('COMMIT')

    def select_report(self, report_id, task_limit):
        # Callers hash protocol/report IDs, so external text never enters ledger tasks.
        if not re.fullmatch(r'[a-zA-Z0-9_.-]{1,80}', report_id):
            raise CheckError('batch_report_id_invalid')
        self.report_id = report_id
        self.task_limit = task_limit

    def reserve(self, call_id, task, cost, **kwargs):
        if self.report_id is None:
            raise CheckError('batch_report_required')
        self.ledger.reserve(call_id, self.prefix + self.report_id, cost,
                            task_limit=self.task_limit, category_limit=self.limit,
                            category_prefix=self.prefix, category_max_calls=self.max_calls)

    def settle(self, call_id, actual):
        self.ledger.settle(call_id, actual)

    def summary(self):
        with connection(self.ledger.path) as db:
            rows = db.execute('SELECT reserved,charged,status FROM calls WHERE substr(task,1,?)=?',
                              (len(self.prefix), self.prefix)).fetchall()
        used = sum(charged if charged is not None else reserved for reserved, charged, _ in rows)
        return {'limit_usd': str(self.limit), 'known_or_reserved_usd': str(Fraction(used, 1000000000)),
                'attempts': len(rows), 'unsettled_calls': sum(status != 'settled' for _, _, status in rows)}


def experiment_ledger(cache_dir, experiment_id, experiment_budget):
    """Only live runners call this; Fake and read-only replay create no ledger."""
    from pathlib import Path
    from .gateway import Ledger
    if experiment_id is None or experiment_budget is None:
        raise CheckError('experiment_budget_and_id_required')
    return BatchLedger(Ledger(Path(cache_dir) / 'runtime/ledger.sqlite3'), experiment_id, experiment_budget)
