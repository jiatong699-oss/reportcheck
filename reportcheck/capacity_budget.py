"""ADR0030 budget, tied to the settled, closed ADR0029 parent scope."""
from fractions import Fraction
import sqlite3
from .batch_budget import BatchLedger
from .common import CheckError
from .gateway import connection
from .output_limits import CAPACITY_SCOPE

PARENT_SCOPE = 'enum-dev-validation-2026-11-08'
PARENT_SPENT = Fraction('0.117488')
LIMIT = '0.232512'
CALLS = 2
REPORT_LIMITS = {'report': '0.22', 'bls': '0.08'}


def parent_ledger_check(ledger, parent_binding):
    prefix = 'experiment:'+PARENT_SCOPE+':'
    try:
        with connection(ledger.path) as db:
            row = db.execute('SELECT amount,max_calls,binding FROM batch_limits WHERE scope=?', (prefix,)).fetchone()
            calls = db.execute('SELECT charged,status FROM calls WHERE substr(task,1,?)=?', (len(prefix), prefix)).fetchall()
    except sqlite3.DatabaseError:
        raise CheckError('capacity_closed_parent_ledger_required') from None
    if (row is None or tuple(row) != (350000000, 4, parent_binding)
            or len(calls) != 3 or any(status != 'settled' or charge is None for charge, status in calls)
            or Fraction(sum(charge for charge, _ in calls), 1000000000) != PARENT_SPENT):
        raise CheckError('capacity_closed_parent_ledger_required')


class CapacityLedger(BatchLedger):
    output_limit_scope = CAPACITY_SCOPE

    def __init__(self, ledger, binding, parent_binding):
        self.parent_binding = parent_binding
        parent_ledger_check(ledger, parent_binding)
        super().__init__(ledger, CAPACITY_SCOPE, LIMIT, max_calls=CALLS, binding=binding)

    def reserve(self, call_id, task, cost, **kwargs):
        parent_ledger_check(self.ledger, self.parent_binding)
        return super().reserve(call_id, task, cost, **kwargs)
