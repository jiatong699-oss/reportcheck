import base64
import datetime
import json
import os
import shutil
import tempfile
import uuid
from pathlib import Path
from . import __version__
from .common import CheckError, atomic_write, canonical, read_json, signature, digest, require_digest
from .isolation import parse
from .engine import check
from .exports import export_files


def compute(csv_bytes, report_bytes, contract, actions=None, bits=4096, resolver=None, model_state=None):
    data=parse(csv_bytes,'dataset')
    text=parse(report_bytes,'report')
    result=check(data,text,contract,actions,bits)
    if resolver is not None:
        if getattr(getattr(resolver,'transport',None),'allow_live',False):
            raise CheckError('private_check_is_cache_only')
        from .model_resolver import mappings
        resolved,records=mappings(resolver,result,data,contract)
        model_state={'resolutions':resolved,'records':records}
    if model_state is not None:
        result=check(data,text,contract,actions,bits,model_state['resolutions'])
        result['resolver_records']=model_state['records']
        result['disclosure']={'mode':'rules_model','network_attempts':0,'model_calls':0,
            'source':'cached_semantic_mapping_then_local_verification','records_are_quality_evidence':False}
    spec={'schema_version':'run-spec-v1', 'dataset_sha256':digest(csv_bytes), 'report_sha256':digest(report_bytes),
        'contract':contract,'actions':actions or [],'numeric_policy':{'bits':bits}, 'engine_version':__version__,
        'capability_profile':result['capability_profile'],'privacy_choice':'local_rules','saved_response_refs':[],
        'parse_config':{'encoding':'utf-8-sig','delimiter':',','offset_unit':'utf16'},
        'claims_sha256':signature(result['claims']), 'result_sha256':digest(canonical(result))}
    if model_state is not None:
        spec.update(model_state=model_state,privacy_choice='rules_model_cache_only')
    return result,spec,data,text


def save_run(out, csv_bytes, report_bytes, contract, actions=None, parent=None, bits=4096, resolver=None, model_state=None):
    out=Path(out)
    if out.exists():
        raise CheckError('output_exists')
    result,spec,data,text=compute(csv_bytes,report_bytes,contract,actions,bits,resolver,model_state)
    run={'schema_version':'run-v1','run_id':str(uuid.uuid4()),'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
         'state':result['summary']['status'],'parent_run':parent,'spec_sha256':signature(spec),'result_sha256':spec['result_sha256'],
         'model_calls':0,'actual_cost_usd':'0','cache':'none','disclosure':'Files processed on this device; no model request.'}
    if 'model_state' in spec:
        run.update(cache='recorded_responses',disclosure='Offline cached semantic responses; numeric verification computed on this device. Authored fake responses are not model quality evidence.')
    out.parent.mkdir(parents=True,exist_ok=True)
    temp=Path(tempfile.mkdtemp(prefix='.reportcheck-',dir=out.parent))
    try:
        for name,blob in [('data.csv',csv_bytes),('report.md',report_bytes),('contract.json',canonical(contract)),
                          ('result.json',canonical(result)),('spec.json',canonical(spec)),('run.json',canonical(run))]:
            atomic_write(temp/name,blob)
        export_files(temp,result)
        # Atomic rename refuses an existing destination; do not overwrite previous runs.
        if out.exists():
            raise CheckError('output_exists')
        temp.rename(out)
    finally:
        if temp.exists():
            shutil.rmtree(temp)
    return {'result':result,'run':run,'dataset':data,'report':text,'contract':contract}


def load_run(path):
    path=Path(path)
    run=read_json(path/'run.json')
    spec=read_json(path/'spec.json')
    result=read_json(path/'result.json')
    if signature(spec)!=run['spec_sha256'] or digest(canonical(result))!=run['result_sha256']:
        raise CheckError('run_integrity_failed')
    for name,key in [('data.csv','dataset_sha256'),('report.md','report_sha256')]:
        require_digest((path/name).read_bytes(),spec[key],'input_integrity_failed')
    return run,spec,result


def replay(path,out):
    run,spec,old=load_run(path)
    if spec['engine_version']!=__version__:
        raise CheckError('replay_engine_version_mismatch')
    fresh=save_run(out,(Path(path)/'data.csv').read_bytes(),(Path(path)/'report.md').read_bytes(),
        spec['contract'],spec['actions'],parent=run['run_id'],bits=spec['numeric_policy']['bits'],model_state=spec.get('model_state'))
    if canonical(old)!=canonical(fresh['result']):
        shutil.rmtree(out)
        raise CheckError('replay_semantic_difference',4)
    return fresh
