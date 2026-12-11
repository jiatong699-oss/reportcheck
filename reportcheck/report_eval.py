"""Full-report extraction accounting, with exact span matching and no guessed gold alignment."""
from pathlib import Path
from .common import CheckError,read_json,digest,canonical,atomic_write
from .comparison import normalized
from .metrics import evaluate,metric
from .structured_output import failure_category
from .reproducibility import engine_identity


def score_spans(gold,predictions):
    key=lambda item:(item['report_id'],item['span']['start'],item['span']['end'])
    index={key(g):g for g in gold}
    if len(index)!=len(gold):raise CheckError('duplicate_gold_span')
    seen=set();aligned=[];extras=duplicates=alignment_failures=reference_failures=correct=0
    for number,prediction in enumerate(predictions):
        k=key(prediction);target=index.get(k) if not (prediction.get('alignment_error') or prediction.get('reference_error')) else None
        if prediction.get('alignment_error') and failure_category(prediction['alignment_error'])!='reference':alignment_failures+=1
        if prediction.get('reference_error') or (prediction.get('alignment_error') and failure_category(prediction['alignment_error'])=='reference'):reference_failures+=1
        if target and k in seen:duplicates+=1
        elif target:
            if prediction['verdict']==target['label'] and normalized(prediction.get('resolution'))==normalized(target.get('resolution')):correct+=1
        else:extras+=1
        if target:seen.add(k)
        aligned.append({'target_id':target['target_id'] if target else f'extra:{number}',
            'verdict':prediction['verdict'],'resolution':normalized(prediction.get('resolution')) if prediction['verdict']!='unresolved' else None,
            'semantics':(prediction.get('resolution') or {}).get('operation') if prediction['verdict']!='unresolved' else None})
    gold=[{**g,'resolution':normalized(g['resolution'])} for g in gold]
    result=evaluate(gold,aligned);clusters=len({g['source_group'] for g in gold})
    result['extraction_recall']=metric(len(seen),len(gold),clusters)
    result['unresolved_rate']=metric(sum(p['verdict']=='unresolved' for p in predictions),len(predictions),clusters)
    result['missing_targets']=len(gold)-len(seen)
    result.update(extra_predictions=extras,duplicate_predictions=duplicates,alignment_failures=alignment_failures,reference_failures=reference_failures,emitted_predictions=len(predictions),verdict_and_mapping_correct=correct)
    result['extraction_precision']=metric(len(seen),len(predictions),clusters)
    result['unresolved_denominator']='all emitted atomic claims, including unmatched or duplicate claims; missing targets reported separately'
    result['annotation_level']='ai_drafted_awaiting_human_review'
    return result


def prepare(manifest_path, split='all'):
    from .parser import dataset
    from .contracts import validate
    from .report_annotation import literal_at
    manifest=read_json(manifest_path);root=Path(manifest_path).resolve().parent
    if manifest.get('schema_version')!='report-evaluation-v1':raise CheckError('invalid_report_evaluation_manifest')
    def artifact(name):
        path=(root/name).resolve()
        if not path.is_relative_to(root):raise CheckError('report_artifact_integrity_failed')
        from .common import require_digest
        require_digest(path.read_bytes(),manifest.get('files',{}).get(name),'report_artifact_integrity_failed')
        return path
    cases=[c for c in manifest['cases'] if split=='all' or c['split']==split]
    if not cases:raise CheckError('empty_evaluation_split')
    if len({c['id'] for c in cases})!=len(cases):raise CheckError('duplicate_report_id')
    gold=[g for g in read_json(artifact(manifest['gold'])) if g['report_id'] in {c['id'] for c in cases}]
    if len({g['target_id'] for g in gold}) != len(gold):raise CheckError('duplicate_gold_target')
    planned=[]
    for case in cases:
        raw=artifact(case['data']).read_bytes();text=artifact(case['report']).read_bytes().decode('utf-8-sig')
        data=dataset(raw);contract=read_json(artifact(case['contract']));validate(contract,data)
        for g in gold:
            if g['report_id']==case['id']:
                literal=literal_at(text,g['span'])
                if 'literal' in g and literal!=g['literal']:raise CheckError('gold_literal_mismatch')
        planned.append((case,raw,text,data,contract))
    score_spans(gold,[])  # Duplicates fail before running any arm.
    return manifest,gold,planned


def run(manifest_path,out,split='all',models=False,provider_path=None,live=False,
        cache_dir='bench/cache',budget='0.05',max_calls=20,transport=None,
        experiment_id=None,experiment_budget=None):
    from fractions import Fraction
    from .engine import check
    from .model_adapter import ModelAdapter, FakeAdapter, ReportBudget
    from .model_resolver import AdapterResolver, resolve_claim
    from .full_report import REPORT_SCHEMA, payload, aligned_claims
    manifest,gold,planned=prepare(manifest_path,split)
    out=Path(out)
    if out.exists():raise CheckError('output_exists')
    models=models or live or transport is not None
    if live:
        if manifest.get('natural_ai_reports',0) or manifest.get('target_policy')=='all_frozen_human_spans_v1':
            from .reproducibility import validate_engine_binding
            validate_engine_binding(manifest)
        if not all(manifest.get(k) is True for k in ('public_api_approved','baseline_full_data_approved','pii_reviewed')) or not manifest.get('license'):
            raise CheckError('public_comparison_material_not_approved')
        if not provider_path:raise CheckError('provider_config_required')
        from .gateway import validate_provider
        config=validate_provider(read_json(provider_path))
        transport=ModelAdapter(cache_dir,provider=config['provider'],config=config,allow_live=True)
    elif models and transport is None:
        if provider_path:
            config=read_json(provider_path)
            transport=ModelAdapter(cache_dir,provider=config['provider'],config=config,allow_live=False)
        else:transport=FakeAdapter(cache_dir)
    if not live and transport is not None and transport.allow_live:raise CheckError('live_flag_required')
    batch=None
    if live:
        from .batch_budget import experiment_ledger
        batch=experiment_ledger(cache_dir,experiment_id,experiment_budget)
        transport.ledger=batch
    predictions={k:[] for k in ('rules','rules_model','direct_model')};records=[];details=[]
    out.mkdir(parents=True)

    class Recorder:
        def call(self,payload,schema,role='resolver'):
            record={'report_id':case['id'],'method':'rules_model' if role=='resolver' else 'direct_model',
                    'new_request_attempts':0,'cache_hit':False}
            before=transport.budget.attempts
            try:
                answer,metadata=transport.call(payload,schema,role)
                record.update(metadata)
                return answer,metadata
            except CheckError as exc:
                record.update(getattr(exc,'model_record',{}));record['error']=exc.code
                record['new_request_attempts']=transport.budget.attempts-before
                raise
            finally:records.append(record)

    def add_findings(method,result):
        claims={c['claim_id']:c for c in result['claims']}
        for f in result['findings']:
            c=claims[f['claim_id']]
            predictions[method].append({'report_id':case['id'],'literal':c['literal'],
                'span':{k:c['location'][k] for k in ('start','end')},'verdict':f['verdict'],'resolution':f['resolution']})

    for case,raw,text,data,contract in planned:
        rule=check(data,text,contract)
        add_findings('rules',rule)
        details.append({'report_id':case['id'],'summary':rule['summary']})
        if not models:continue
        transport.budget=ReportBudget(budget,max_calls)  # Both arms share this report's cap.
        if batch:batch.select_report(digest(canonical({'protocol':'full','report':case['id']})),budget)
        recorder=Recorder()
        resolved={}
        for claim,finding in zip(rule['claims'],rule['findings']):
            if finding['reason_code']!='mapping_ambiguous':continue
            before_records=len(records)
            try:
                mapping,_=resolve_claim(AdapterResolver(recorder),claim,data,contract)
                resolved[claim['claim_id']]=mapping
            except CheckError as exc:
                if len(records)==before_records:
                    records.append({'report_id':case['id'],'method':'rules_model','error':exc.code,
                                    'failure_stage':'before_transport','new_request_attempts':0,'cache_hit':False,
                                    'cost_usd':'0','new_cost_usd':'0'})
                else:records[-1]['validation_error']=exc.code
            for recorded in records[before_records:]:recorded['claim_id']=claim['claim_id']
        add_findings('rules_model',check(data,text,contract,model_resolutions=resolved))
        try:
            answer,_=recorder.call(payload(text,raw,contract),REPORT_SCHEMA,'report_judge')
            predictions['direct_model']+=aligned_claims(answer,text,data,contract,case['id'])
        except CheckError as exc:
            # Entire malformed response yields no aligned targets; all gold stay
            # in recall denominators and the report failure is separately counted.
            if records:records[-1]['validation_error']=exc.code
        atomic_write(out/'responses.json',canonical(records))
    from .structured_output import failure_counts
    rows=[]
    for method in predictions:
        active=method=='rules' or models
        fake=method!='rules' and models and transport.provider=='fake'
        scores=score_spans(gold,predictions[method]) if active else None
        if scores:scores['annotation_level']=manifest.get('annotation_level','unspecified')
        calls=[r for r in records if r['method']==method]
        unique=list({r.get('cache_key',str(i)):r for i,r in enumerate(calls)}.values())
        rows.append({'method':method,'status':'not_run' if not active else 'fake_replay_not_quality_evidence' if fake else 'completed_with_failures' if any(r.get('error') or r.get('validation_error') for r in calls) else 'completed',
            'technical_failures':failure_counts(calls,predictions[method]),'metrics':scores if not fake else None,'diagnostics':scores if fake else None,
            'predictions':predictions[method], 'model_id':transport.model if method!='rules' and models else None,
            'response_dates':sorted({r['date'] for r in calls if r.get('date')}),
            'failed_calls':sum(bool(r.get('error') or r.get('validation_error')) for r in calls),
            'known_attributed_cost_usd':str(sum((Fraction(r['cost_usd']) for r in unique if r.get('cost_usd') is not None),Fraction(0))),
            'calls_with_unknown_cost':sum(r.get('cost_usd') is None and r.get('new_request_attempts',0)>0 for r in calls),
            'new_request_attempts':sum(r.get('new_request_attempts',0) for r in calls),
            'preflight_failures':sum(r.get('failure_stage')=='before_transport' for r in calls),
            'cache_hits':sum(bool(r.get('cache_hit')) for r in calls)})
    output={'task':'full_report_extraction_and_verification','split':split,'reports':len(planned),'gold_targets':len(gold),
        'engine':engine_identity(),
        'manifest_sha256':digest(Path(manifest_path).read_bytes()),'annotation_level':manifest.get('annotation_level'),
        'human_reviewed':sum(g.get('review_status')=='human_reviewed' for g in gold),'natural_ai_reports':manifest.get('natural_ai_reports',0),
        'author_visible_test':manifest.get('author_visible_test',True),'rules':rows[0]['metrics'],
        'rules_model':rows[1],'direct_model':rows[2],'rows':rows,'per_report':details,'predictions':predictions['rules'],
        'limitations':['Fake responses only diagnose plumbing; model quality metrics are N/A.',
                      'Report/source clustering and annotation provenance govern interpretation; sentence count is not independent sample count.']}
    if batch:output['experiment_budget']={'id':experiment_id,**batch.summary()}
    atomic_write(out/'report-evaluation.json',canonical(output));atomic_write(out/'responses.json',canonical(records))
    return 0
