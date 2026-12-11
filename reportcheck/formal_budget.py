"""ADR0032: one immutable experiment wallet, persistent report and pilot caps."""
from fractions import Fraction
from .batch_budget import BatchLedger
from .common import CheckError
from .gateway import connection,nanos
from .output_limits import FORMAL_SCOPE

REPORTS = {'ch4-01':21,'ch4-02':26,'n2o-01':23,'n2o-02':32}


class FormalPause(Exception):
    """Cooperative checkpoint, deliberately not swallowed as an evaluated failure."""
    def __init__(self, code):
        self.code=code
        super().__init__(code)


class FormalLedger(BatchLedger):
    output_limit_scope=FORMAL_SCOPE

    def __init__(self, ledger, binding, phase='pilot', *, protocol='legacy-v2',transition=None):
        if phase not in {'pilot','remaining'} or not binding:
            raise CheckError('formal_binding_and_phase_required')
        # The general experiment gate stays $4; only this named policy admits $8.
        self.ledger=ledger; self.prefix='experiment:'+FORMAL_SCOPE+':'
        self.limit=Fraction(8); self.max_calls=800; self.report_id=None
        if protocol not in {'legacy-v2','eval-anthropic-json-v3'}:raise CheckError('formal_protocol_invalid')
        self.phase=phase;self.run_segment=('v3:'+binding+':') if protocol=='eval-anthropic-json-v3' else ''
        with connection(ledger.path,isolation_level=None) as db:
            db.execute('CREATE TABLE IF NOT EXISTS batch_limits (scope TEXT PRIMARY KEY, amount INTEGER, max_calls INTEGER, binding TEXT)')
            db.execute('BEGIN IMMEDIATE')
            expected=(nanos(8),800,binding)
            old=db.execute('SELECT amount,max_calls,binding FROM batch_limits WHERE scope=?',(self.prefix,)).fetchone()
            db.execute('CREATE TABLE IF NOT EXISTS formal_protocol_runs (scope TEXT, binding TEXT, predecessor TEXT, protocol TEXT, PRIMARY KEY(scope,binding))')
            if old is not None and tuple(old)!=expected:
                registered=db.execute('SELECT predecessor,protocol FROM formal_protocol_runs WHERE scope=? AND binding=?',(self.prefix,binding)).fetchone()
                if tuple(old[:2])!=expected[:2]:raise CheckError('batch_approval_changed')
                if protocol!='eval-anthropic-json-v3':raise CheckError('batch_approval_changed')
                if registered is None:
                    if (not isinstance(transition,dict) or set(transition)!={'old_binding','new_binding'}
                            or transition['old_binding']!=old[2] or transition['new_binding']!=binding):
                        raise CheckError('batch_approval_changed')
                    if db.execute("SELECT 1 FROM calls WHERE status!='settled' LIMIT 1").fetchone():
                        raise CheckError('ledger_requires_reconciliation')
                    db.execute('INSERT INTO formal_protocol_runs VALUES (?,?,?,?)',(self.prefix,binding,old[2],protocol))
                elif tuple(registered)!=(old[2],protocol):raise CheckError('batch_approval_changed')
            if old is None:db.execute('INSERT INTO batch_limits VALUES (?,?,?,?)',(self.prefix,*expected))
            db.execute('COMMIT')

    def select_report(self, report_id, task_limit='2'):
        if report_id not in REPORTS or Fraction(str(task_limit))!=2:
            raise CheckError('formal_fixed_report_limits_required')
        if self.phase=='pilot' and report_id!='ch4-01':
            raise FormalPause('pilot_review_required')
        self.report_id=report_id;self.task_limit='2'

    def reserve(self,call_id,task,cost,**kwargs):
        if self.report_id is None:raise CheckError('batch_report_required')
        report=self.prefix+self.report_id+':'
        pilot=self.prefix+'ch4-01:'+self.run_segment+'pilot:'
        limits=[(report,'2',200,'formal_report_budget_exhausted','formal_report_call_limit')]
        if self.phase=='pilot':limits.append((pilot,'.50',16,'pilot_budget_review_required','pilot_call_review_required'))
        try:
            # Daily $4 counts ALL existing UTC-day charges, conservatively. Other
            # entry points still use Ledger's default $1; no new wallet per day.
            self.ledger.reserve(call_id,report+self.run_segment+self.phase+':',cost,task_limit='8',daily_limit='4',
                category_limit='8',category_prefix=self.prefix,category_max_calls=800,
                additional_prefix_limits=limits)
        except CheckError as exc:
            if exc.code in {'budget_exhausted','category_budget_exhausted','formal_report_budget_exhausted',
                            'formal_report_call_limit','pilot_budget_review_required','pilot_call_review_required','batch_call_limit','attempt_limit'}:
                raise FormalPause(exc.code) from None
            raise

    def pilot_summary(self):
        prefix=self.prefix+'ch4-01:'+self.run_segment+'pilot:'
        with connection(self.ledger.path) as db:
            rows=db.execute('SELECT reserved,charged,status FROM calls WHERE substr(task,1,?)=?',(len(prefix),prefix)).fetchall()
        return {'known_or_reserved_usd':str(Fraction(sum(c if c is not None else r for r,c,_ in rows),1000000000)),
                'attempts':len(rows),'unsettled_calls':sum(s!='settled' for _,_,s in rows)}
