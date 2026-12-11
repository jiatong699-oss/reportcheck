"""Developer-visible real-world regressions and predeclared mutation checks."""
import copy
import hashlib
import json
from fractions import Fraction as F
from pathlib import Path
from .common import CheckError
from .parser import dataset
from .contracts import draft, confirm
from .engine import check
from .numeric import source_value, quantize


def read_case(root, name):
    root=Path(root)
    manifest=json.loads((root/'manifest.json').read_text('utf-8'))
    entry=next((e for e in manifest['cases'] if e['id']==name),None)
    if entry is None or Path(name).name!=name:
        raise CheckError('unknown_realworld_case')
    folder=root/name
    for name,expected in entry['files'].items():
        if Path(name).name!=name or hashlib.sha256((folder/name).read_bytes()).hexdigest()!=expected:
            raise CheckError('realworld_artifact_hash_mismatch')
    meta=json.loads((folder/'meta.json').read_text('utf-8'))
    data=dataset((folder/'data.csv').read_bytes())
    contract=draft(data)
    for col in contract['columns']:
        settings=meta['columns'].get(col['name'],{})
        aliases=list(dict.fromkeys(col.get('aliases',[])+settings.get('aliases',[])))
        col.update(settings)
        col['aliases']=aliases
        if col['role']=='metric':
            for k,v in dict(value_basis='stored_value',rounding_convention='midpoint_compatible',approx_trailing_zero_policy='unresolved',rate_change_interpretation='require_confirmation',missing_values=['']).items():col.setdefault(k,v)
        else:
            for k in ['semantic_type','unit','input_scale','value_basis','rounding_convention','approx_trailing_zero_policy','rate_change_interpretation','missing_values']:
                col.pop(k,None)
    return data,(folder/'report.md').read_text('utf-8'),confirm(contract,data)


def aligned_finding(result, location, literal=None):
    for claim,finding in zip(result['claims'],result['findings']):
        if all(claim['location'][k]==location[k] for k in ['start','end']) and (literal is None or claim['literal']==literal):
            return finding
    return None


def replace_span(text,location,replacement):
    raw=text.encode('utf-16-le')
    return (raw[:2*location['start']]+replacement.encode('utf-16-le')+raw[2*location['end']:]).decode('utf-16-le')


def regression(root):
    root=Path(root);manifest=json.loads((root/'manifest.json').read_text('utf-8'))
    anchors=json.loads((root/'anchors.json').read_text('utf-8'))['anchors']
    summaries={};anchor_failures=0
    for entry in manifest['cases']:
        data,text,contract=read_case(root,entry['id']);r=check(data,text,contract)
        summaries[entry['id']]=r['summary']
        for a in anchors:
            if a['case']!=entry['id']:continue
            f=aligned_finding(r,a['location'],a['literal'])
            anchor_failures+=not f or f['verdict']!='match'
    return {'reports':summaries,'flagged_mismatches':sum(s['mismatch'] for s in summaries.values()),'anchors':len(anchors),'anchor_failures':anchor_failures,'not_independent_gold':True}


def finite(value,places=6):
    q=F(1,10**places);rounded=quantize(value,q,'half_even')
    scaled=int(rounded*10**places);sign='-' if scaled<0 else '';scaled=abs(scaled)
    return sign+str(scaled//10**places)+('.'+str(scaled%10**places).zfill(places) if places else '')


def controlled_mutations(root):
    """Six author-written control templates on unchanged ABS observations.

    Expected numbers come directly from the table and explicit formulas, not
    from verifier predictions. These are controls, separate from verbatim text.
    """
    data,_,contract=read_case(root,'abs-lf-2026-09')
    metric=next(c for c in contract['columns'] if c['name']=='employed')
    rate=next(c for c in contract['columns'] if c['name']=='unemployment_rate')
    rows=[r for r in data['rows'] if r['values']['adjustment']=='Trend']
    start,end=rows[-2:];a=source_value(start['values']['employed'],metric);b=source_value(end['values']['employed'],metric)
    period=end['values']['month'];base=start['values']['month']
    level=finite(b,3)
    good=f'Trend employed was {level} in {period}.'
    templates=[('wrong_number',good,f'Trend employed was {finite(b+7,3)} in {period}.'),
               ('wrong_period',good,f'Trend employed was {level} in {base}.'),
               ('wrong_entity',good,f'Seasonally adjusted employed was {level} in {period}.'),
               ('rounding_error',good,f'Trend employed was {finite(quantize(b,F(1,1000),"half_even")+F(1,1000),3)} in {period}.'),
               ('wrong_direction',f'Trend employed increased by {finite(b-a,3)} from {base} to {period}.',f'Trend employed decreased by {finite(b-a,3)} from {base} to {period}.')]
    ra=source_value(start['values']['unemployment_rate'],rate);rb=source_value(end['values']['unemployment_rate'],rate)
    # A confirmed policy is explicit in this controlled case; no rate ambiguity is silently waived.
    c=copy.deepcopy(contract)
    for col in c['columns']:
        if col['name']=='unemployment_rate':col['rate_change_interpretation']='pct_change'
    difference=finite((rb-ra)*100,6)
    good=f'Trend unemployment_rate increased by {difference} percentage points from {base} to {period}.'
    bad=f'Trend unemployment_rate increased by {difference}% from {base} to {period}.'
    out=[{'operator':op,'data':data,'contract':contract,'clean':clean,'mutated':bad,'origin':'controlled_template_on_real_data'} for op,clean,bad in templates]
    out.append({'operator':'percent_vs_pp','data':data,'contract':c,'clean':good,'mutated':bad,'origin':'controlled_template_on_real_data'})
    return out


def mutation_run(root):
    root=Path(root);plan=json.loads((root/'mutations.json').read_text('utf-8'))
    total=caught=0
    for item in plan['mutations']:
        data,text,contract=read_case(root,item['case']);location=item['location']
        raw=text.encode('utf-16-le')[2*location['start']:2*location['end']].decode('utf-16-le')
        if raw!=item['original']:raise CheckError('mutation_anchor_changed')
        modified=replace_span(text,location,item['replacement'])
        end=location['start']+len(item['replacement'].encode('utf-16-le'))//2
        f=aligned_finding(check(data,modified,contract),{'start':location['start'],'end':end},item['replacement'])
        total+=1;caught+=bool(f and f['verdict']==item['expected'])
    controls={}
    for t in controlled_mutations(root):
        clean=check(t['data'],t['clean'],t['contract']);bad=check(t['data'],t['mutated'],t['contract'])
        controls[t['operator']]={'clean_targets':len(clean['findings']),'clean_all_match':bool(clean['findings']) and all(f['verdict']=='match' for f in clean['findings']),
                                'mutated_targets':len(bad['findings']),'caught':bool(bad['findings']) and any(f['verdict']=='mismatch' for f in bad['findings'])}
    return {'verbatim_numeric':{'total':total,'caught':caught,'missed':total-caught},'controlled_templates_on_real_data':controls,'real_model_calls':0,'independent_gold':False}
