"""Human annotation workflow, independent of verifier predictions and Fake answers.

This records a human attestation; it cannot establish who actually filled a file.
Synthetic and author-visible provenance remain after review.
"""
import csv
import io
import shutil
from pathlib import Path
from .common import CheckError,canonical,digest,read_json,atomic_write,require_digest
from .contracts import validate
from .parser import dataset
from .resolver import validate_resolution

FIELDS=['target_id','split','report','reviewed_label','reviewed_resolution','reviewer','notes']


def material(manifest_path):
    manifest_path=Path(manifest_path)
    manifest=read_json(manifest_path);root=manifest_path.resolve().parent
    if manifest.get('schema_version')!='mvp-comparison-v1':raise CheckError('invalid_comparison_manifest')
    cases=manifest.get('cases',[])
    if not 1<=len(cases)<=100 or len({c['id'] for c in cases})!=len(cases):raise CheckError('invalid_comparison_cases')
    files={}
    for name,expected in manifest.get('files',{}).items():
        path=(root/name).resolve()
        if not path.is_relative_to(root) or path==root or Path(name).is_absolute():raise CheckError('benchmark_path_invalid')
        raw=path.read_bytes()
        require_digest(raw,expected,'benchmark_file_integrity_failed')
        files[name]=raw
    plans={}
    for case in cases:
        if case.get('split') not in {'dev','test'} or not isinstance(case.get('report'),str):raise CheckError('invalid_comparison_cases')
        if case['data'] not in files or case['contract'] not in files:raise CheckError('benchmark_file_integrity_failed')
        data=dataset(files[case['data']]);contract=read_json(root/case['contract']);validate(contract,data)
        plans[case['id']]=(data,contract)
    return manifest,files,plans


def prepare(manifest_path,out):
    manifest,files,_=material(manifest_path)
    out=Path(out)
    if out.exists():raise CheckError('output_exists')
    out.mkdir(parents=True)
    source=out/'source';source.mkdir()
    for name,raw in files.items():atomic_write(source/name,raw)
    original=Path(manifest_path).read_bytes();atomic_write(source/'manifest.json',original)
    atomic_write(out/'review-source.json',canonical({'schema_version':'human-review-v1',
        'manifest_sha256':digest(original),'human_reviewed':0,'proposal_visibility':'not_shown_in_packet',
        'note':'Draft answers remain in source for provenance. This is not an independent blind benchmark.'}))
    stream=io.StringIO(newline='');writer=csv.DictWriter(stream,fieldnames=FIELDS);writer.writeheader()
    lines=['# ReportCheck 人工复核包','',
        '在 annotation.csv 逐条填写 reviewed_label、reviewed_resolution、reviewer、notes。',
        '标签为 match / mismatch / unresolved。确认不了时写 unresolved，resolution 写 null，并说明缺少什么。',
        '其余标签填写 JSON 对应关系：operation、metric、filters；变化运算另填 base、end。',
        'col: 前缀标列，val: 前缀标原始实体/期间值。notes 写独立计算或歧义理由。',
        '不要运行核验器或读取 Fake 答案来代替标注；草拟答案仅为源材料溯源保留。',
        '本包是已暴露的合成诊断样例，人工复核不会把它变为自然错误或独立盲测。','']
    shown=set()
    for case in manifest['cases']:
        writer.writerow({k:case.get({'target_id':'id'}.get(k,k),'') for k in FIELDS})
        if case['data'] not in shown:
            shown.add(case['data']);lines += ['## 数据 '+case['data'],'','```csv',files[case['data']].decode('utf-8-sig').strip(),'```','',
                '列契约见 source/'+case['contract']+'；核对单位、缩放、舍入约定。','']
        lines += ['### '+case['id']+' · '+case['split'],'',case['report'],'']
    atomic_write(out/'annotation.csv',stream.getvalue().encode('utf-8-sig'))
    atomic_write(out/'review.md',('\n'.join(lines)+'\n').encode())
    return {'packet':str(out),'total':len(manifest['cases']),'reviewed':0,'status':'awaiting_human_review'}


def load_reviews(packet):
    packet=Path(packet);source=packet/'source'/'manifest.json';lock=read_json(packet/'review-source.json')
    if lock.get('schema_version')!='human-review-v1' or digest(source.read_bytes())!=lock.get('manifest_sha256'):
        raise CheckError('review_source_changed')
    manifest,files,plans=material(source)
    raw=(packet/'annotation.csv').read_bytes()
    if len(raw)>2*1024*1024:raise CheckError('annotation_too_large')
    reader=csv.DictReader(io.StringIO(raw.decode('utf-8-sig'),newline=''))
    if reader.fieldnames!=FIELDS:raise CheckError('annotation_columns_invalid')
    rows=list(reader);ids=[r['target_id'] for r in rows];cases={c['id']:c for c in manifest['cases']}
    if len(ids)!=len(set(ids)) or set(ids)!=set(cases):raise CheckError('annotation_targets_mismatch')
    reviewed=[];pending=[];errors=[]
    import json
    for row in rows:
        key=row['target_id'];case=cases[key]
        if row.get(None) is not None or any(value is None for value in row.values()):raise CheckError('annotation_row_invalid')
        if row['split']!=case['split'] or row['report']!=case['report']:raise CheckError('annotation_source_changed')
        if not any(row[k].strip() for k in FIELDS[3:]):pending.append(key);continue
        try:
            label=row['reviewed_label'].strip();reviewer=row['reviewer'].strip();notes=row['notes'].strip()
            if label not in {'match','mismatch','unresolved'} or not reviewer or not notes:raise CheckError('annotation_incomplete')
            # Use the same strict JSON reader as the rest of the project, without
            # accepting duplicate fields, NaN or an implicit proposed answer.
            def unique(pairs):
                obj={}
                for name,value in pairs:
                    if name in obj:raise ValueError()
                    obj[name]=value
                return obj
            resolution=json.loads(row['reviewed_resolution'],object_pairs_hook=unique,parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            if label=='unresolved':
                if resolution is not None:raise CheckError('unresolved_resolution_must_be_null')
            else:validate_resolution(resolution,*plans[key])
            reviewed.append({'target_id':key,'label':label,'resolution':resolution,
                'semantics':resolution['operation'] if resolution else None,'source_group':case.get('source_group'),
                'rationale':notes,'reviewer':reviewer,'review_status':'human_attested'})
        except (ValueError,TypeError,KeyError,RecursionError,CheckError) as exc:
            errors.append({'target_id':key,'error':exc.code if isinstance(exc,CheckError) else 'annotation_resolution_invalid'})
    status={'total':len(cases),'reviewed':len(reviewed),'pending':pending,'errors':errors,
        'complete':len(reviewed)==len(cases) and not errors,'quality_evidence':'human_attestation_not_identity_verification'}
    return status,reviewed,manifest,files


def validate_packet(packet):
    if (Path(packet)/'report-source.json').exists():
        from .report_annotation import status
        return status(packet)
    return load_reviews(packet)[0]


def freeze(packet,out):
    if (Path(packet)/'report-source.json').exists():
        from .report_annotation import freeze as freeze_report
        return freeze_report(packet,out)
    status,gold,manifest,files=load_reviews(packet)
    if not status['complete']:raise CheckError('human_review_incomplete')
    out=Path(out)
    if out.exists():raise CheckError('output_exists')
    packet=Path(packet);out.mkdir(parents=True)
    # New immutable dataset version, never update bench/mvp or its draft labels.
    needed={case[field] for case in manifest['cases'] for field in ('data','contract')}
    for name in needed:atomic_write(out/name,files[name])
    atomic_write(out/'gold.reviewed.json',canonical(gold))
    shutil.copyfile(packet/'annotation.csv',out/'annotation.csv')
    reviewers=sorted({g['reviewer'] for g in gold})
    result={**manifest,'gold':'gold.reviewed.json','human_reviewed':len(gold),
        'annotation_level':'single_annotator_provisional' if len(reviewers)==1 else 'human_reviewed_no_independence_claim',
        'reviewers':reviewers,'public_api_approved':False,'baseline_full_data_approved':False,'pii_reviewed':False,
        'review_source_manifest_sha256':read_json(packet/'review-source.json')['manifest_sha256'],
        'files':{name:digest((out/name).read_bytes()) for name in sorted(needed|{'gold.reviewed.json','annotation.csv'})}}
    atomic_write(out/'manifest.json',canonical(result))
    atomic_write(out/'freeze.json',canonical({'schema_version':'review-freeze-v1',
        'manifest_sha256':digest((out/'manifest.json').read_bytes()),'human_reviewed':len(gold),
        'independent_blind_gold':False,'natural_ai_reports':0,'public_api_approved':False}))
    return {'manifest':str(out/'manifest.json'),'reviewed':len(gold),'status':'frozen_human_attestation'}
