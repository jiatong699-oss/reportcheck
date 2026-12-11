"""Separate authorized public generation path; never used for private Resolver input."""
import uuid
from pathlib import Path
from .common import CheckError,read_json,digest,canonical,atomic_write


def generate(manifest_path,out):
    from .gateway import validate_provider,Ledger,request
    manifest=read_json(manifest_path)
    if manifest.get('execution_enabled') is not True or manifest.get('namespace')!='public':
        raise CheckError('generation_disabled')
    provider=validate_provider(manifest['provider'])
    generation=manifest['generation']
    if generation.get('repeats_per_dataset')!=2 or len(manifest.get('datasets',[]))!=5:
        raise CheckError('generation_plan_requires_five_datasets_two_repeats')
    root=Path(manifest_path).resolve().parent;plans=[]
    for case in manifest['datasets']:
        if case.get('public_api_approved') is not True or case.get('pii_reviewed') is not True or not case.get('license'):
            raise CheckError('public_material_not_approved')
        path=(root/case['path']).resolve()
        if not path.is_relative_to(root):
            raise CheckError('registered_path_outside_manifest')
        data=path.read_bytes()
        if digest(data)!=case['sha256']:
            raise CheckError('public_artifact_hash_mismatch')
        from .isolation import parse
        parse(data,'dataset')
        for repeat in range(2):
            plans.append((case['id'],repeat,data.decode('utf-8-sig')))
    target=Path(out)
    if target.exists():
        raise CheckError('output_exists')
    target.mkdir(parents=True)
    ledger_path=(root/manifest.get('ledger','runtime/model-ledger.sqlite3')).resolve()
    if not ledger_path.is_relative_to(root):
        raise CheckError('ledger_outside_manifest')
    ledger=Ledger(ledger_path);records=[]
    for case_id,repeat,csv_text in plans:
        ident=str(uuid.uuid4());record={'dataset_id':case_id,'repeat':repeat,'call_id':ident,'source':'writer_path'}
        try:
            answer,metadata=request(provider,{'public_csv':csv_text},ledger,ident,'writer:'+case_id,role='writer')
            record.update(answer=answer,call=metadata)
            record['status']='generated' if answer.get('report') else 'empty_or_refusal'
        except CheckError as exc:
            record['status']='failed_or_budget_stopped';record['error']=exc.code
        records.append(record)
        atomic_write(target/'generation.json',canonical({'records':records,'planned_reports':10,'generated_reports':sum(r['status']=='generated' for r in records),'edited':False}))
    return 0 if len(records)==10 and all(r['status']=='generated' for r in records) else 2
