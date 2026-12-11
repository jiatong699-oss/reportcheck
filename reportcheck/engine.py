import copy
import re
import time
from fractions import Fraction
from . import POLICY, __version__
from .common import CheckError, exact, signature, require_keys
from .contracts import validate
from .extractor import extract
from .numeric import parse_literal, source_value, guard, compare
from .resolver import resolve, validate_resolution
from .provenance import value_matches_for


def active_actions(actions):
    seen=set()
    for action in actions:
        require_keys(action, {'action_id','kind','claim_ids','resolution','quantum','predicate','target','column','alias','value','reason'}, {'action_id','kind'})
        aid=action['action_id']
        if not isinstance(aid,str) or aid in seen or len(aid)>100:
            raise CheckError('invalid_action_id')
        seen.add(aid)
        if action['kind'] not in {'resolve','approximate','confirm','ignore','undo','alias'}:
            raise CheckError('invalid_action_kind')
        if action['kind']=='undo' and (action.get('target') not in seen or action['target']==aid):
            raise CheckError('unknown_undo_target')
        if action.get('claim_ids') is not None and (not isinstance(action['claim_ids'],list) or any(not isinstance(c,str) for c in action['claim_ids'])):
            raise CheckError('invalid_action_scope')
    disabled=set()
    effective=[]
    for action in reversed(actions):
        if action['action_id'] in disabled:
            continue
        if action['kind']=='undo':
            disabled.add(action['target'])
        else:
            effective.append(action)
    return list(reversed(effective))


def selected(data, contract, refs):
    names={c['column_id']:c['name'] for c in contract['columns']}
    rows=[r for r in data['rows'] if all(r['values'][names[x['column']]]==x['equals'][4:] for x in refs)]
    if len(rows)!=1:
        raise CheckError('empty_selection' if not rows else 'non_unique_selection')
    return rows[0]


def verify(claim, resolution, data, contract, approx=None, bits=4096, explain=True):
    out={'claim_id':claim['claim_id'], 'resolution':resolution, 'verdict':'unresolved','warnings':[], 'steps':[],
         'policy':POLICY, 'dependency_refs':[], 'attribution':[]}
    known_error=None
    try:
        if claim['parse_reason']:
            raise CheckError(claim['parse_reason'])
        validate_resolution(resolution,data,contract)
        col=next(c for c in contract['columns'] if c['column_id']==resolution['metric'])
        if not col.get('confirmed') or not col.get('unit') or not col.get('input_scale'):
            raise CheckError('unit_scale_unknown')
        if col.get('value_basis','stored_value')!='stored_value' or col.get('uncertainty') or col.get('source_quantum'):
            raise CheckError('unsupported_source_uncertainty')
        parsed=parse_literal(claim['literal'])
        if parsed['magnitude']=='M' and col.get('semantic_type') not in {'amount','count'}:
            raise CheckError('ambiguous_numeric_scale')
        op=resolution['operation']
        if col.get('semantic_type')=='rate' and op=='pct_change' and resolution.get('source')!='user' and not re.search(r'\brelative\b',claim['context'],re.I):
            policy=col.get('rate_change_interpretation','require_confirmation')
            if policy=='require_confirmation':
                raise CheckError('pp_or_relative_ambiguous')
            if policy=='diff':
                op='diff'
        refs=[resolution['filters']] if op=='value' else [resolution['filters']+[resolution['base']],resolution['filters']+[resolution['end']]]
        values=[]
        for selection in refs:
            row=selected(data,contract,selection)
            value=guard(source_value(row['values'][col['name']],col),bits)
            values.append(value)
            out['steps'].append({'op':'select', 'cell':row['row_id']+'/'+col['column_id'], 'row_id':row['row_id'],
                'column_id':col['column_id'], 'raw':row['values'][col['name']], 'source_lines':row['source_lines'], 'exact':exact(value),'unit':col['unit']})
            out['dependency_refs'].append({'selection':selection, 'unique':True,'cell':row['row_id']+'/'+col['column_id']})
        if op=='value':
            expected=values[0]
        else:
            if out['steps'][0]['row_id']==out['steps'][1]['row_id']:
                raise CheckError('duplicate_source_reference')
            expected=guard(values[1]-values[0],bits)
            out['steps'].append({'op':'subtract_end_minus_base','exact':exact(expected)})
            if op=='pct_change':
                if values[0]<=0:
                    raise CheckError('zero_base' if values[0]==0 else 'negative_base')
                expected=guard(expected/values[0],bits)
                out['steps'].append({'op':'divide_by_base','exact':exact(expected)})
        quantity_kind='relative_change' if op=='pct_change' else 'rate_difference' if op=='diff' and col['unit']=='ratio' else 'value'
        unit='ratio' if op=='pct_change' else col['unit']
        out['expected']={'exact':exact(expected),'unit':unit,'quantity_kind':quantity_kind,'display':str(expected)}
        is_ratio=unit=='ratio'
        unit_wrong=(parsed['unit'] in {'percent','pp'} and not is_ratio) or (parsed['unit']=='pp' and quantity_kind!='rate_difference')
        local_yuan = parsed['currency']=='yuan' and unit in {'CNY','RMB','HKD','MOP','TWD'}
        if parsed['currency'] and (is_ratio or (parsed['currency'] not in {'dollar',unit} and not local_yuan)):
            unit_wrong=True
        if parsed['currency']=='dollar' and unit not in {'USD','AUD','CAD','NZD','SGD','HKD'}:
            unit_wrong=True
        # Explicit report currency names are checked independently of the written amount.
        codes=set(re.findall(r'\b(?:USD|AUD|EUR|GBP|CAD|NZD|SGD|HKD)\b',(claim.get('clause') or claim['context'])))
        if codes and codes!={unit}:
            unit_wrong=True
        if is_ratio and parsed['unit'] is None:
            raise CheckError('report_rate_unit_unknown')
        direction_wrong=False
        compared=expected
        if claim['direction'] and op!='value':
            direction_wrong=(claim['direction']=='increase' and expected<0) or (claim['direction']=='decrease' and expected>0)
            # Direction words express a positive change magnitude. Signed literals must agree.
            if parsed['value']>=0:
                compared=abs(expected)
            elif claim['direction']=='increase':
                direction_wrong=True
        known_error='unit_incompatible' if unit_wrong else 'direction_differs' if direction_wrong else None
        passed,warnings,precision=compare(compared,parsed,col,claim['comparator'],claim['approximation'],approx)
        out['precision']=precision
        out['reported']={'exact':exact(parsed['value']),'unit':parsed['unit'] or col['unit'],'literal':claim['literal']}
        out['warnings']=warnings
        out['verdict']='match' if passed and not unit_wrong and not direction_wrong else 'mismatch'
        out['reason_code']='consistent' if out['verdict']=='match' else 'unit_incompatible' if unit_wrong else 'direction_differs' if direction_wrong else 'value_differs'
        if out['verdict']=='mismatch':
            out['attribution']=suggestions(claim,resolution,data,contract,approx,bits) if explain else []
    except CheckError as exc:
        out['reason_code']=known_error or exc.code
        if known_error:
            out['verdict']='mismatch'
            out['unfinished_dimensions']=[exc.code]
    return out


def suggestions(claim,resolution,data,contract,approx,bits):
    """Bounded single-dimension diagnostic search. Never changes the accepted mapping."""
    alternatives=[]
    cols={c['column_id']:c for c in contract['columns']}
    metric=cols[resolution['metric']]
    for other in contract['columns']:
        if other['role']=='metric' and other['column_id']!=metric['column_id'] and other.get('unit')==metric.get('unit') and other.get('semantic_type')==metric.get('semantic_type'):
            alt=copy.deepcopy(resolution);alt['metric']=other['column_id'];alternatives.append(('other_metric',alt))
    for index,ref in enumerate(resolution['filters']):
        col=cols[ref['column']]
        if col['role']=='entity':
            values=list(dict.fromkeys(r['values'][col['name']] for r in data['rows']))
            for value in values[:10]:
                if 'val:'+value!=ref['equals']:
                    alt=copy.deepcopy(resolution);alt['filters'][index]['equals']='val:'+value;alternatives.append(('other_entity',alt))
    for key in ['base','end']:
        if key not in resolution:continue
        ref=resolution[key];order=cols[ref['column']].get('order',[])
        if ref['equals'][4:] in order:
            at=order.index(ref['equals'][4:])
            for i in [at-1,at+1]:
                if 0<=i<len(order):
                    alt=copy.deepcopy(resolution);alt[key]['equals']='val:'+order[i];alternatives.append(('neighbor_period',alt))
    if resolution['operation'] in {'diff','pct_change'}:
        alt=copy.deepcopy(resolution);alt['operation']='diff' if resolution['operation']=='pct_change' else 'pct_change';alternatives.append(('other_operation',alt))
    hints=[]
    for kind,alt in alternatives[:20]:
        finding=verify(claim,alt,data,contract,approx,bits,explain=False)
        if finding['verdict']=='match':
            hints.append({'kind':kind,'resolution':alt,'text':'A single alternative matches; this is a clue, not proof of the author’s intent.'})
        if len(hints)==5:break
    return hints or [{'kind':'no_explanation','text':'No explanation found in the bounded search; this does not establish fabrication.'}]


def check(data, text, contract, actions=None, bits=4096, model_resolutions=None):
    validate(contract,data)
    contract=copy.deepcopy(contract)
    actions=actions or []
    effective=active_actions(actions)
    for action in effective:
        if action['kind']=='alias':
            col=next((c for c in contract['columns'] if c['column_id']==action.get('column')),None)
            if not col or not isinstance(action.get('alias'),str) or not action['alias'].strip():
                raise CheckError('invalid_alias_action')
            if action.get('value') is not None:
                value=action['value']
                if value not in {r['values'][col['name']] for r in data['rows']}:
                    raise CheckError('unknown_value_ref')
                col.setdefault('value_aliases',{}).setdefault(value,[]).append(action['alias'])
            else:
                col.setdefault('aliases',[]).append(action['alias'])
    extraction=extract(text,data,contract)
    claim_ids={c['claim_id'] for c in extraction['claims']}
    for action in effective:
        if set(action.get('claim_ids',[]))-claim_ids:
            raise CheckError('unknown_claim_action')
    started=time.monotonic()
    findings=[]
    for claim in extraction['claims']:
        resolution,missing=resolve(claim,data,contract)
        if missing and not claim.get('parse_reason') and claim['claim_id'] in (model_resolutions or {}):
            resolution=copy.deepcopy(model_resolutions[claim['claim_id']])
            resolution['source']='model'
            validate_resolution(resolution,data,contract)
            missing=[]
        approximation=None
        review=[]
        relevant=[a for a in effective if claim['claim_id'] in a.get('claim_ids',[])]
        for action in relevant:
            if action['kind']=='resolve':
                resolution=copy.deepcopy(action['resolution'])
                resolution['source']='user'
                missing=[]
            elif action['kind']=='approximate':
                # Single-claim overrides outrank grouped overrides regardless of insertion order.
                if approximation is None or len(action['claim_ids'])==1:
                    approximation=action
            elif action['kind'] in {'confirm','ignore'}:
                review.append({'action_id':action['action_id'],'kind':action['kind']})
        if claim.get('parse_reason'):
            finding=verify(claim,resolution,data,contract,approximation,bits)
        elif missing:
            finding={'claim_id':claim['claim_id'],'verdict':'unresolved','reason_code':'mapping_ambiguous',
                'missing_slots':missing,'warnings':[],'resolution':resolution,'steps':[],
                'clarification':{'slot':missing[0], 'method':'explicit_selection', 'max_choices':3,'allow_unknown':True}}
        elif time.monotonic()-started>180:
            finding={'claim_id':claim['claim_id'],'verdict':'unresolved','reason_code':'run_time_limit','warnings':[],'steps':[],'resolution':resolution}
        else:
            finding=verify(claim,resolution,data,contract,approximation,bits)
        finding['review_actions']=review
        finding['semantic_signature']=signature({'dataset':data['sha256'],'contract':contract,'claim':claim,'resolution':resolution,
            'approximation':approximation,'engine':__version__,'policy':POLICY,'bits':bits})
        findings.append(finding)
    counts={k:sum(f['verdict']==k for f in findings) for k in ['match','mismatch','unresolved']}
    incomplete=bool(counts['unresolved'] or extraction['uncovered_statements'] or extraction['unparsed_areas'] or not findings)
    result={'schema_version':'result-v1','engine_version':__version__,'capability_profile':contract.get('profile','local-review-v1.4'),
        'verification_policy':POLICY,'inputs':{'dataset_sha256':data['sha256'],'report_sha256':signature(text)},
        **extraction,'findings':findings,'actions':actions,
        'summary':{**counts,'claims':len(findings),'uncovered':len(extraction['uncovered_statements']),
            'overall':'incomplete' if incomplete else 'supported_scope_complete',
            'status':'partial' if incomplete else 'completed','reason':'no_target_claims' if not findings else None},
        'disclosure':{'mode':'local_rules','network_attempts':0,'model_calls':0,'source':'computed_local'}}
    result['value_matches']=value_matches_for(data,contract,result)
    assert len(findings)==sum(counts.values())
    return result


def exit_code(result):
    if result['summary']['mismatch']:
        return 1
    return 2 if result['summary']['overall']=='incomplete' else 0
