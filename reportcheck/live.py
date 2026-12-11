"""Real public Resolver runs are opt-in, registered, hash checked, and never exposed by HTTP."""
import uuid
from pathlib import Path
from .common import CheckError, read_json, digest, canonical, atomic_write, require_keys
from .storage import compute
from .sanitizer import sanitize,restore
from .resolver import validate_resolution


def refresh(manifest_path,out,mode):
    from .gateway import validate_provider,Ledger,request
    manifest=read_json(manifest_path)
    if manifest.get('execution_enabled') is not True or manifest.get('namespace')!='public':
        raise CheckError('public_manifest_not_approved')
    if not out:
        raise CheckError('output_required')
    target=Path(out)
    if target.exists():
        raise CheckError('output_exists')
    provider=validate_provider(manifest['provider'])
    cases=manifest.get('cases')
    if not isinstance(cases,list) or not cases or len(cases)>100:
        raise CheckError('invalid_registered_cases')
    # Validate EVERY case and all sanitization before any paid execution.
    planned=[]
    root=Path(manifest_path).resolve().parent
    for case in cases:
        if case.get('public_api_approved') is not True or not case.get('license') or case.get('pii_reviewed') is not True:
            raise CheckError('public_material_not_approved')
        paths={}
        for kind in ['data','report','contract']:
            path=(root/case[kind]).resolve()
            if not path.is_relative_to(root):
                raise CheckError('registered_path_outside_manifest')
            raw=path.read_bytes()
            if digest(raw)!=case[kind+'_sha256']:
                raise CheckError('public_artifact_hash_mismatch')
            paths[kind]=raw
        contract=read_json(root/case['contract'])
        result,spec,data,text=compute(paths['data'],paths['report'],contract)
        ids=case.get('claim_ids',[])
        for claim_id in ids:
            claim=next((c for c in result['claims'] if c['claim_id']==claim_id),None)
            if not claim:
                raise CheckError('unknown_registered_claim')
            finding=next(f for f in result['findings'] if f['claim_id']==claim_id)
            if finding['reason_code']!='mapping_ambiguous':
                raise CheckError('semantic_challenge_already_rule_resolved')
            payload,book=sanitize(claim,data,contract,mode)
            planned.append((case['id'],claim_id,claim,data,contract,payload,book))
    ledger_path=(root/manifest.get('ledger','runtime/model-ledger.sqlite3')).resolve()
    if not ledger_path.is_relative_to(root):
        raise CheckError('ledger_outside_manifest')
    target.mkdir(parents=True)
    atomic_write(target/'provider-snapshot.json',canonical(provider))
    ledger=Ledger(ledger_path)
    records=[]
    from .engine import verify
    for case_id,claim_id,claim,data,contract,payload,book in planned:
        call_id=str(uuid.uuid4())
        record={'case_id':case_id,'claim_id':claim_id,'mode':mode,'call_id':call_id}
        try:
            response,metadata=request(provider,payload,ledger,call_id,manifest.get('task_id','public-pilot')+':'+case_id+':'+mode)
            record.update(response=response,call=metadata,sanitized_request=payload)
            resolved=restore(response,book);validate_resolution(resolved,data,contract)
            record['finding']=verify(claim,resolved,data,contract)
        except CheckError as exc:
            record['error']=exc.code
        records.append(record)
        # All outcomes retained. No hidden retries or filtering for successful demonstrations.
        atomic_write(target/'responses.json',canonical({'records':records,'source':'maintainer_live_attempts'}))
    return 0 if records and all('call' in r for r in records) else 2
