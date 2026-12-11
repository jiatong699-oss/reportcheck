"""Matched, claim-provided three-arm experiment. Never invent model outcomes.
The direct baseline deliberately receives PUBLIC source values under a separate gate.
Offline evaluation does not import the network gateway.
"""
import copy
import uuid
from pathlib import Path
from .common import CheckError,canonical,read_json,digest,atomic_write,signature,require_keys,require_digest
from .contracts import validate
from .parser import dataset
from .engine import check,verify
from .resolver import validate_resolution
from .metrics import evaluate
from .sanitizer import sanitize,restore
from . import __version__

METHODS=['rules','rules_model','direct_model']

def normalized(res):
    if not res:return None
    result={k:copy.deepcopy(res[k]) for k in ['operation','metric','filters','base','end'] if k in res}
    if 'filters' in result:result['filters'].sort(key=lambda x:(x['column'],x['equals']))
    return result

def prepare(manifest_path):
    manifest=read_json(manifest_path);root=Path(manifest_path).resolve().parent
    if manifest.get('schema_version') == 'report-evaluation-v1':
        from .natural_claims import prepare as natural_prepare
        return natural_prepare(manifest_path)
    if manifest.get('schema_version')!='mvp-comparison-v1':raise CheckError('invalid_comparison_manifest')
    def checked(name):
        path=(root/name).resolve()
        if not path.is_relative_to(root):raise CheckError('benchmark_file_integrity_failed')
        require_digest(path.read_bytes(),manifest.get('files',{}).get(name),'benchmark_file_integrity_failed')
        return path
    gold=read_json(checked(manifest['gold']))
    cases=manifest.get('cases',[])
    if not 1<=len(cases)<=100 or len({c['id'] for c in cases})!=len(cases):raise CheckError('invalid_comparison_cases')
    if {c['id'] for c in cases}!={g['target_id'] for g in gold} or len(gold)!=len(cases):raise CheckError('gold_targets_mismatch')
    planned=[]
    for case in cases:
        raw=checked(case['data']).read_bytes();data=dataset(raw);contract=read_json(checked(case['contract']));validate(contract,data)
        result=check(data,case['report'],contract)
        # Preregistered single numeric statement per item; never align by nearest number.
        if len(result['claims'])!=1:raise CheckError('comparison_requires_one_claim_per_item')
        planned.append((case,raw,data,contract,result['claims'][0],result['findings'][0]))
    for item in gold:item['resolution']=normalized(item['resolution'])
    return manifest,root,gold,planned

def baseline_payload(case,raw,contract):
    return {'task':'Check this single numeric statement against the provided public CSV. Calculate and judge yourself. Do not use tools.' + (' Judge ONLY provided_target at its exact span, not other numbers in the sentence.' if 'provided_target' in case else ''),
        **({'provided_target': case['provided_target']} if 'provided_target' in case else {}),
        'report':case['report'],'csv':raw.decode('utf-8-sig'),'contract':contract,
        'policy':{'operations':['value','diff','pct_change'],'zero_or_negative_base':'unresolved','ambiguous_mapping':'unresolved','rounding':'report written precision; only exact midpoints allow half_up or half_even unless explicitly set',
                  'response':'JSON object with verdict: match|mismatch|unresolved, resolution: {operation,metric,filters,base?,end?}. Use only col: column IDs and val: source strings. For unresolved, resolution must be null.'}}

def baseline_result(answer,data,contract):
    require_keys(answer,{'verdict','resolution'},{'verdict','resolution'})
    if not isinstance(answer['verdict'],str) or answer['verdict'] not in {'match','mismatch','unresolved'}:raise CheckError('invalid_baseline_verdict')
    if answer['verdict']=='unresolved':
        if answer['resolution'] is not None:raise CheckError('invalid_baseline_resolution')
    else:validate_resolution(answer['resolution'],data,contract)
    # Structural validation only: do not replace the baseline's arithmetic/verdict with ours.
    return answer

def prediction(case,finding):
    return {'target_id':case['id'],'verdict':finding['verdict'],
        'resolution':normalized(finding.get('resolution')) if finding['verdict']!='unresolved' else None,
        'semantics':finding.get('resolution',{}).get('operation') if finding['verdict']!='unresolved' else None}

def run(manifest_path,out,provider_path=None,live=False,split='all',cache_dir=None,budget='0.05',max_calls=20,models=True,
        experiment_id=None,experiment_budget=None):
    from .model_adapter import adapter,ReportBudget
    from .protocol import RESOLVER_SCHEMA,BASELINE_SCHEMA,resolver_response
    manifest,root,gold,planned=prepare(manifest_path)
    if split not in {'all','dev','test'}:raise CheckError('invalid_split')
    planned=[p for p in planned if split=='all' or p[0]['split']==split]
    ids={p[0]['id'] for p in planned};gold=[g for g in gold if g['target_id'] in ids]
    if not planned:raise CheckError('empty_comparison_split')
    out=Path(out)
    if out.exists():raise CheckError('output_exists')
    provider=read_json(provider_path) if provider_path else None
    if live:
        if manifest.get('natural_ai_reports',0) or manifest.get('target_policy')=='all_frozen_human_spans_v1':
            from .reproducibility import validate_engine_binding
            validate_engine_binding(manifest)
        if not (manifest.get('public_api_approved') is True and manifest.get('baseline_full_data_approved') is True and manifest.get('pii_reviewed') is True and manifest.get('license')):
            raise CheckError('public_comparison_material_not_approved')
        if not provider_path:raise CheckError('provider_config_required')
        from .gateway import validate_provider
        provider=validate_provider(read_json(provider_path))
    transport=adapter(cache_dir or root.parent/'cache',config=provider,allow_live=live,budget=ReportBudget(budget,max_calls)) if models else None
    if live and (not transport or transport.provider=='fake'):raise CheckError('real_provider_selection_required')
    batch=None
    if live:
        from .batch_budget import experiment_ledger
        batch=experiment_ledger(cache_dir or root.parent/'cache',experiment_id,experiment_budget)
        transport.ledger=batch
    from .structured_output import failure_counts
    records=[];predictions={method:[] for method in METHODS};budgets={}
    out.mkdir(parents=True)
    if provider:atomic_write(out/'provider-snapshot.json',canonical(provider))
    def call(method,case,payload):
        transport.budget=budgets.setdefault(case.get('report_id',case['id']),ReportBudget(budget,max_calls))
        if batch:batch.select_report(signature({'protocol':'single','report':case.get('report_id',case['id'])}),budget)
        record={'method':method,'case_id':case['id'],'cache_hit':False,'new_request_attempts':0}
        before=transport.budget.attempts
        try:
            answer,metadata=transport.call(payload,BASELINE_SCHEMA if method=='direct_model' else RESOLVER_SCHEMA,'judge' if method=='direct_model' else 'resolver')
            record.update(metadata);record['answer']=answer
        except CheckError as exc:
            record.update(getattr(exc,'model_record',{}))
            record['error']=exc.code;record['new_request_attempts']=transport.budget.attempts-before
        return record
    for case,raw,data,contract,claim,rule in planned:
        predictions['rules'].append(prediction(case,rule))
        if not models:continue
        hybrid=rule
        if rule.get('reason_code')=='mapping_ambiguous':
            try:
                payload,book=sanitize(claim,data,contract,'standard')
                if 'provided_target' in case:
                    payload['instruction'] += ' Resolve only the masked number enclosed in <target> tags.'
                record=call('rules_model',case,payload)
            except CheckError as exc:
                record={'method':'rules_model','case_id':case['id'],'error':exc.code,
                        'failure_stage':'before_transport','new_request_attempts':0,'cache_hit':False,
                        'cost_usd':'0','new_cost_usd':'0'}
            try:
                if 'answer' in record:
                    resolver_response(record['answer'])
                    resolution=restore(record['answer'],book);validate_resolution(resolution,data,contract)
                    hybrid=verify(claim,resolution,data,contract)
            except CheckError as exc:record['validation_error']=exc.code
            records.append(record)
        predictions['rules_model'].append(prediction(case,hybrid))
        record=call('direct_model',case,baseline_payload(case,raw,contract))
        judged={'verdict':'unresolved','resolution':None}
        try:
            if 'answer' in record:judged=baseline_result(record['answer'],data,contract)
        except (CheckError,TypeError,KeyError) as exc:record['validation_error']=exc.code if isinstance(exc,CheckError) else 'invalid_baseline_response'
        records.append(record);predictions['direct_model'].append(prediction(case,judged))
    atomic_write(out/'responses.json',canonical(records))
    rows=[]
    for method in METHODS:
        active=method=='rules' or models
        calls=[r for r in records if r['method']==method]
        is_fake=method!='rules' and transport is not None and transport.provider=='fake'
        # Fixture outputs derived from authored labels are never evidence of model quality.
        measures=evaluate(gold,predictions[method]) if active and not is_fake else None
        if measures:measures['annotation_level']=manifest.get('annotation_level','unspecified')
        from fractions import Fraction
        unique=list({r.get('cache_key',r['case_id']):r for r in calls}.values())
        actual=sum((Fraction(r['cost_usd']) for r in unique if r.get('cost_usd') is not None),Fraction(0))
        rows.append({'method':method,'status':'completed_local' if method=='rules' else 'not_run' if not models else 'fake_replay_not_quality_evidence' if is_fake else 'live_or_cached_with_failures' if any('error' in r or 'validation_error' in r for r in calls) else 'real_response_replay' if not live else 'completed_live',
            'technical_failures':failure_counts(calls),'metrics':measures,'predictions':predictions[method], 'known_attributed_cost_usd':str(actual) if active else None,
            'calls_with_unknown_cost':sum(r.get('cost_usd') is None and (r.get('new_request_attempts',0)>0 or r.get('source') in {'real_provider_failure','real_provider_response'}) for r in unique) if active else None,
            'new_request_attempts':sum(r.get('new_request_attempts',0) for r in calls),'cache_hits':sum(r['cache_hit'] for r in calls),
            'preflight_failures':sum(r.get('failure_stage')=='before_transport' for r in calls),
            'model_id':transport.model if method!='rules' and transport else None,
            'response_dates':sorted({r['date'] for r in calls if r.get('date')}),
            'cost_note':'Historical cost attributed once per unique cache record; cached playback costs zero.'})
    natural = manifest.get('target_policy') == 'all_frozen_human_spans_v1'
    from .reproducibility import engine_identity
    result={'engine':engine_identity(),'schema_version':'comparison-v2','split':split,'items':len(gold),'manifest_sha256':digest(Path(manifest_path).read_bytes()),'engine_version':__version__,
        'annotation_level':manifest.get('annotation_level'),'benchmark_kind':manifest.get('benchmark_kind'),'author_visible_test':manifest.get('author_visible_test',True),
        'task':'claim-provided fidelity; extraction recall is NOT measured','human_gold_complete':all(g.get('review_status')=='human_reviewed' and g.get('reviewer') for g in gold),
        'privacy':'Rules local; hybrid masks both sentences and omits data values; direct baseline uses full PUBLIC data only.',
        'rows':rows,'limitations':['Small, templated, author-visible diagnostic; not a real-world quality estimate.','No independent annotator; no natural AI reports.','Authored fake responses have no quality metrics. Missing/invalid responses remain unresolved.']}
    if natural:
        result.update(target_policy=manifest['target_policy'], reports=len({p[0]['report_id'] for p in planned}),
                      target_count_preserved=len(planned)==len(gold),
                      unavailable_rule_targets=sum(p[4] is None for p in planned),
                      unsupported_rule_targets=sum(p[5].get('reason_code')=='unsupported_operation' for p in planned),
                      limitations=['All frozen human targets retained, including missing extraction and unsupported operations.',
                                   'Provided-target task; extraction recall belongs to the separate full-report experiment.',
                                   'Single annotator, clustered small sample; descriptive only. Fake metrics are N/A.'])
    if batch:result['experiment_budget']={'id':experiment_id,**batch.summary()}
    atomic_write(out/'comparison.json',canonical(result))
    lines=['# Three-method comparison','',f"Split: {split}; {len(gold)} items; labels: {result['annotation_level']}.",
        'Claim-provided task. Authored fake responses exercise plumbing only; model quality metrics are N/A.','',
        '| Method | Status | Precision | Recall | Coverage | Model | Cache hits |',
        '|---|---|---:|---:|---:|---|---:|']
    def cell(metric):
        if not metric or metric['point'] is None:return 'N/A'
        lo,hi=metric['wilson95'];return f"{metric['numerator']}/{metric['denominator']} ({metric['point']:.1%}; 95% {lo:.1%}–{hi:.1%})"
    for row in rows:
        m=row['metrics'] or {};lines.append('| '+' | '.join([row['method'],row['status'],cell(m.get('precision')),cell(m.get('recall')),cell(m.get('coverage')),row['model_id'] or '—',str(row['cache_hits'])])+' |')
    atomic_write(out/'comparison.md',('\n'.join(lines)+'\n').encode())
    return 0
