"""Explicit maintainer-only network gateway. Offline entry points never import this."""
import datetime
from contextlib import contextmanager
import json
import math
import os
import sqlite3
import urllib.request
from fractions import Fraction
from pathlib import Path
from .common import CheckError, canonical, digest, require_keys

NANO=1000000000

@contextmanager
def connection(path, **kwargs):
    db=sqlite3.connect(path, **kwargs)
    try:
        with db:
            yield db
    finally:
        db.close()



def nanos(usd):
    amount=Fraction(str(usd))*NANO
    return -(-amount.numerator//amount.denominator)


class Ledger:
    """BEGIN IMMEDIATE provides persistent serial reservation and duplicate protection."""
    def __init__(self,path):
        self.path=Path(path)
        self.path.parent.mkdir(parents=True,exist_ok=True)
        marker=self.path.with_suffix(self.path.suffix+'.initialized')
        if marker.exists() and not self.path.exists():
            raise CheckError('ledger_missing_requires_reconciliation')
        with connection(self.path) as db:
            db.execute('CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, task TEXT, day TEXT, reserved INTEGER, charged INTEGER, status TEXT)')
        if not marker.exists():
            marker.write_text('Persistent budget ledger; losing database blocks live calls.\n')

    def reserve(self,call_id,task,cost,task_limit='.05',daily_limit='1',pilot_limit='10',project_limit='60',category_limit=None,category_prefix='writer:',category_max_calls=None,additional_prefix_limits=()):
        reservation=nanos(cost)
        day=datetime.datetime.now(datetime.timezone.utc).date().isoformat()
        with connection(self.path,timeout=10,isolation_level=None) as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT id FROM calls WHERE id=?',(call_id,)).fetchone():
                raise CheckError('duplicate_call_do_not_resend')
            for where,args,limit in [('task=?',(task,),task_limit),('day=?',(day,),daily_limit),('1=1',(),min(Fraction(pilot_limit),Fraction(project_limit)))]:
                used=db.execute('SELECT COALESCE(SUM(COALESCE(charged,reserved)),0) FROM calls WHERE '+where,args).fetchone()[0]
                if used+reservation>nanos(limit):
                    raise CheckError('budget_exhausted')
            attempts=db.execute('SELECT COUNT(*) FROM calls WHERE task=?',(task,)).fetchone()[0]
            if attempts>=200:
                raise CheckError('attempt_limit')
            if category_limit is not None:
                # Literal prefix: '_' and '%' in a batch ID are not SQL wildcards.
                used=db.execute("SELECT COALESCE(SUM(COALESCE(charged,reserved)),0) FROM calls WHERE substr(task,1,?)=?",(len(category_prefix),category_prefix)).fetchone()[0]
                if used+reservation>nanos(category_limit):
                    raise CheckError('category_budget_exhausted')
                if category_max_calls is not None:
                    count=db.execute('SELECT COUNT(*) FROM calls WHERE substr(task,1,?)=?',(len(category_prefix),category_prefix)).fetchone()[0]
                    if count>=category_max_calls:raise CheckError('batch_call_limit')
            # Internal scoped policies share this transaction with the reservation.
            for prefix, ceiling, maximum_calls, code, call_code in additional_prefix_limits:
                used,count = db.execute('SELECT COALESCE(SUM(COALESCE(charged,reserved)),0),COUNT(*) FROM calls WHERE substr(task,1,?)=?', (len(prefix),prefix)).fetchone()
                if used+reservation>nanos(ceiling):
                    raise CheckError(code)
                if maximum_calls is not None and count>=maximum_calls:
                    raise CheckError(call_code)
            if db.execute("SELECT 1 FROM calls WHERE status IN ('unknown','reserved') LIMIT 1").fetchone():
                raise CheckError('ledger_requires_reconciliation')
            db.execute('INSERT INTO calls VALUES (?,?,?,?,NULL,?)',(call_id,task,day,reservation,'reserved'));db.execute('COMMIT')

    def settle(self,call_id,actual=None):
        with connection(self.path) as db:
            row=db.execute('SELECT reserved,status FROM calls WHERE id=?',(call_id,)).fetchone()
            if not row or row[1]!='reserved':
                raise CheckError('invalid_ledger_state')
            charge=None if actual is None else nanos(actual)
            if charge is not None and charge>row[0]:
                # Retain the higher observed charge and block further execution for reconciliation.
                db.execute("UPDATE calls SET charged=?,status='unknown' WHERE id=?",(charge,call_id))
            else:
                db.execute('UPDATE calls SET charged=?,status=? WHERE id=?',(charge,'unknown' if charge is None else 'settled',call_id))


def validate_provider(config):
    require_keys(config,{'provider','model','endpoint','status','reviewed_at','terms_url','retention','training',
        'api_key_env','input_per_million_usd','output_per_million_usd','output_tokens','max_input_tokens',
        'second_control','reasoning_cost_bounded','request_schema','effort','output_tokens_by_role','structured_output_roles','reference_enum_roles','output_limit_scope','operation_schema_version','input_tokens_by_role'}, {'provider','model','endpoint','status','api_key_env','second_control','reviewed_at','terms_url','retention','training','reasoning_cost_bounded'})
    if config['status']!='approved_public_only' or not config['reasoning_cost_bounded']:
        raise CheckError('provider_not_approved')
    from .model_adapter import ENDPOINTS,KEYS,secret_free
    secret_free(config)
    if config['provider'] not in ENDPOINTS or config['endpoint']!=ENDPOINTS[config['provider']] or config['api_key_env']!=KEYS[config['provider']]:
        raise CheckError('provider_endpoint_or_key_env_invalid')
    parsed=urllib.parse.urlsplit(config['endpoint'])
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.query:
        raise CheckError('invalid_provider_endpoint')
    control=config['second_control']
    if control.get('kind') not in {'hard_monthly_cap','finite_balance'} or not control.get('verified_at') or not control.get('evidence') or control.get('automatic_topup') is not False:
        raise CheckError('provider_hard_control_missing')
    if Fraction(str(control.get('limit_usd','0')))<=0 or Fraction(str(control['limit_usd']))>10:
        raise CheckError('provider_hard_control_missing')
    if any(not config.get(k) for k in ['terms_url','reviewed_at','retention','training']):
        raise CheckError('provider_review_incomplete')
    for key in ['input_per_million_usd','output_per_million_usd']:
        if Fraction(str(config.get(key,'-1')))<0:
            raise CheckError('price_not_locked')
    from .operation_contract import enabled
    enabled(config)
    from .input_limits import limit
    limit(config,'report_judge')
    from .output_limits import limits
    limits(config,config['provider'],config['model'])
    from .structured_output import configured_roles
    configured_roles(config, config['provider'])
    from .reference_enums import configured_roles as enum_roles
    enum_roles(config,config['provider'])
    return config


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise CheckError('provider_redirect_blocked')


def request(config,payload,ledger,call_id,task,role="resolver"):
    """Compatibility entry point; all paid paths now use the same cached adapter."""
    from .model_adapter import ModelAdapter,ReportBudget
    from .protocol import RESOLVER_SCHEMA,BASELINE_SCHEMA
    validate_provider(config)
    if os.environ.get('REPORTCHECK_PROVIDER','fake')!=config['provider']:
        raise CheckError('real_provider_selection_required')
    schemas={'resolver':RESOLVER_SCHEMA,'judge':BASELINE_SCHEMA,'writer':{
        'type':'object','additionalProperties':False,'required':['report'],
        'properties':{'report':{'type':'string','maxLength':20000}}}}
    # Budgets survive repeated calls within the same report/generation task.
    if not hasattr(ledger,'report_budgets'):ledger.report_budgets={}
    budget=ledger.report_budgets.setdefault(task,ReportBudget('3' if role=='writer' else '.05',20))
    transport=ModelAdapter(ledger.path.parent/'model-cache',provider=config['provider'],config=config,
                           allow_live=True,budget=budget,ledger=ledger)
    return transport.call(payload,schemas[role],role)
