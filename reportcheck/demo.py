import copy
import json
from pathlib import Path
from .common import CheckError, canonical, atomic_write, read_json, digest
from .storage import save_run
from .engine import exit_code
from .contracts import draft,confirm
from .parser import dataset

ROOT=Path(__file__).resolve().parent.parent


def local_example(out):
    return save_run(out,(ROOT/'examples/sales/data.csv').read_bytes(),(ROOT/'examples/sales/report.md').read_bytes(),read_json(ROOT/'examples/sales/contract.json'))


def public_bundle(out):
    import tempfile
    out=Path(out)
    if out.exists():
        raise CheckError('output_exists')
    with tempfile.TemporaryDirectory(prefix='reportcheck-public-') as tmp:
        saved=local_example(Path(tmp)/'run')
        saved['id']='local-case-01';saved['session_id']='public-readonly'
        saved['result']['disclosure']['source']='historical_rule_result'
        saved['publication']={'kind':'author_written_rule_example','real_model_calls':0,'replay_only':True,
            'license':'project_authored_example_permission_pending_external_publication','externally_publishable':False}
        blob=canonical(saved)
        (out/'cases').mkdir(parents=True)
        atomic_write(out/'cases/local-case-01.json',blob)
        atomic_write(out/'cases/index.json',canonical({'cases':[{'id':'local-case-01','title':'季度报告：增长 12% 还是 20%？','artifact':'local-case-01.json','sha256':digest(blob)}],
            'paid_api':False,'real_model_evidence':False}))
    return out


def command(args):
    if args.demo_command=='refresh':
        if not args.live or not args.manifest:
            raise CheckError('explicit_live_manifest_required')
        from .live import refresh
        return refresh(args.manifest,args.out,args.mode)
    if args.demo_command=='build':
        if not args.out:
            raise CheckError('output_required')
        public_bundle(args.out);return 0
    if args.out:
        if args.case!='local-case-01':
            raise CheckError('case_not_registered')
        result=local_example(args.out)
        print(json.dumps({'kind':'local_author_written_rule_demo','real_model_calls':0,'summary':result['result']['summary']},ensure_ascii=False))
        return exit_code(result['result'])
    print(json.dumps({'cases':[{'id':'local-case-01','kind':'author_written_rule_example','model_calls':0}],'real_ai_demo':'pending_approved_provider_and_real_responses'}))
    return 0


def bench_run(manifest_path,out,live=False):
    manifest=read_json(manifest_path)
    if manifest.get('execution_enabled') is not True:
        raise CheckError('bench_execution_disabled')
    if manifest.get('generation',{}).get('enabled'):
        if not live:
            raise CheckError('explicit_live_flag_required')
        from .writer import generate
        return generate(manifest_path,out)
    cases=manifest.get('cases',[])
    if not cases or len(cases)>100:
        raise CheckError('invalid_bench_cases')
    out=Path(out)
    if out.exists():
        raise CheckError('output_exists')
    summary=[]
    for case in cases:
        for field in ['data','report','contract']:
            if field not in case:
                raise CheckError('invalid_bench_case')
        key=case['id']
        if not key.isidentifier():
            raise CheckError('invalid_case_id')
        saved=save_run(out/key,Path(case['data']).read_bytes(),Path(case['report']).read_bytes(),read_json(case['contract']))
        summary.append({'id':key,'summary':saved['result']['summary'],'split':case.get('split','author_visible_diagnostic')})
    atomic_write(out/'summary.json',canonical({'cases':summary,'annotation_level':'single_annotator_provisional','real_model_calls':0}))
    return 0
