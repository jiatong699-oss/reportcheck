"""ADR 0021: opaque per-request references; no I/O, credentials or gold access."""
from copy import deepcopy
import csv
import io
import re
from .common import CheckError, canonical, signature
from .protocol import validate_schema
from .sanitizer import letters
from .structured_output import project_schema, ROLES, LOCAL_ONLY

PROTOCOL = 'eval-anthropic-json-v2'
REFERENCE_PROTOCOL = 'dynamic-reference-enum-v1'
# Project admission limits, not published vendor enum limits.
MAX_ENUM_ENTRIES = 512
MAX_ENUM_BYTES = 16 * 1024
MAX_SCHEMA_BYTES = 64 * 1024
MAX_OPTIONAL = 24
MAX_UNIONS = 16


def configured_roles(config, provider):
    roles = config.get('reference_enum_roles', [])
    if (not isinstance(roles, list) or any(not isinstance(r,str) or r not in ROLES for r in roles)
            or len(set(roles)) != len(roles) or (roles and provider not in {'anthropic','fake'})):
        raise CheckError('reference_enum_roles_invalid')
    if provider == 'anthropic' and set(roles) - set(config.get('structured_output_roles', [])):
        raise CheckError('reference_enum_requires_structured_output')
    return roles


def schema_limits(schema):
    counts = {'enum_entries':0, 'enum_string_bytes':0, 'optional_parameters':0, 'union_parameters':0}
    def walk(node):
        if not isinstance(node,dict):
            return
        if 'enum' in node:
            counts['enum_entries'] += len(node['enum'])
            counts['enum_string_bytes'] += sum(len(v.encode('utf-8')) for v in node['enum'] if isinstance(v,str))
        if 'anyOf' in node:
            counts['union_parameters'] += 1
            for child in node['anyOf']: walk(child)
        if 'properties' in node:
            counts['optional_parameters'] += len(set(node['properties'])-set(node.get('required',[])))
            for child in node['properties'].values(): walk(child)
        if 'items' in node: walk(node['items'])
    walk(schema)
    counts['schema_bytes'] = len(canonical(schema))
    for field,maximum,code in [('enum_entries',MAX_ENUM_ENTRIES,'reference_enum_entry_limit'),
            ('enum_string_bytes',MAX_ENUM_BYTES,'reference_enum_byte_limit'),
            ('schema_bytes',MAX_SCHEMA_BYTES,'reference_enum_schema_size_limit'),
            ('optional_parameters',MAX_OPTIONAL,'reference_enum_optional_limit'),
            ('union_parameters',MAX_UNIONS,'reference_enum_union_limit')]:
        if counts[field] > maximum: raise CheckError(code)
    return counts


def _enum(values):
    if not values: raise CheckError('reference_enum_empty_domain')
    return {'type':'string','enum':sorted(values)}


def _resolver(payload):
    request=deepcopy(payload)
    candidates=request.get('candidates')
    if not isinstance(candidates,list) or any(not isinstance(c,dict) for c in candidates): raise CheckError('reference_enum_candidates_missing')
    metrics={}; entities={}; periods={}; rename={}; seen=set(); output=[]; column_count=0
    def remember(ref):
        if not isinstance(ref,str) or not ref or ref in seen: raise CheckError('reference_enum_candidates_invalid')
        seen.add(ref)
    # Sort existing refs, never names/answers, so input candidate reordering is stable.
    try: ordered=sorted(candidates,key=lambda c:c['ref'])
    except (KeyError,TypeError): raise CheckError('reference_enum_candidates_invalid') from None
    for candidate in ordered:
        if candidate.get('role') not in {'metric','entity','time'}: raise CheckError('reference_enum_candidates_invalid')
        old=candidate['ref'];remember(old);c=deepcopy(candidate)
        if c['role']=='metric':
            new='M_'+letters(len(metrics));metrics[new]=old
        else:
            new='C_'+letters(column_count);column_count+=1
        rename[old]=new;c['ref']=new
        values=c.get('values')
        if not isinstance(values,list) or (c['role']=='metric' and values): raise CheckError('reference_enum_candidates_invalid')
        try: values=sorted(values,key=lambda v:v['ref'])
        except (KeyError,TypeError): raise CheckError('reference_enum_candidates_invalid') from None
        c['values']=[]
        for option in values:
            old_value=option['ref'];remember(old_value)
            book=periods if c['role']=='time' else entities
            code=('T_' if c['role']=='time' else 'E_')+letters(len(book))
            book[code]=old_value;rename[old_value]=code
            c['values'].append({**option,'ref':code})
        output.append(c)
    # Candidate references also occur inside sanitized sentence placeholders.
    pattern=re.compile(r'(?<!\w)(?:'+'|'.join(re.escape(k) for k in sorted(rename,key=len,reverse=True))+r')(?!\w)') if rename else None
    def rewrite(s):return pattern.sub(lambda m:rename[m[0]],s) if pattern and isinstance(s,str) else s
    for name in ['sentence','adjacent_sentence']:
        if name in request: request[name]=rewrite(request[name])
    for c in output:
        c['label']=rewrite(c.get('label'))
        for option in c['values']: option['label']=rewrite(option.get('label'))
    request.update(candidates=output,schema_version='resolver-input-v3')
    return request,{'metrics':metrics,'entities':entities,'periods':periods}


def _baseline(payload):
    request=deepcopy(payload)
    contract=request.get('contract');raw=request.get('csv')
    if not isinstance(contract,dict) or not isinstance(raw,str): raise CheckError('reference_enum_candidates_missing')
    try:
        columns=sorted(contract['columns'],key=lambda c:c['column_id'])
        rows=list(csv.DictReader(io.StringIO(raw.lstrip('\ufeff'))))
        metrics={};entities={};periods={};catalog=[];seen=set()
        for col in columns:
            if col['column_id'] in seen: raise CheckError('reference_enum_candidates_invalid')
            seen.add(col['column_id'])
            if col['role']=='ignore': continue
            if col['role']=='metric':
                code='M_'+letters(len(metrics));metrics[code]=col['column_id']
                catalog.append({'ref':code,'role':'metric','column':col['column_id'],'name':col['name']})
            elif col['role'] in {'entity','time'}:
                book=periods if col['role']=='time' else entities
                for value in sorted({row[col['name']] for row in rows}):
                    if not isinstance(value,str): raise CheckError('reference_enum_candidates_invalid')
                    code=('T_' if col['role']=='time' else 'E_')+letters(len(book))
                    book[code]={'column':col['column_id'],'equals':'val:'+value}
                    catalog.append({'ref':code,'role':col['role'],**book[code]})
            else: raise CheckError('reference_enum_candidates_invalid')
    except (KeyError,TypeError,csv.Error): raise CheckError('reference_enum_candidates_invalid') from None
    request['reference_catalog']=catalog
    request['policy']=deepcopy(request.get('policy',{}))
    request['policy']['response']=('Use only reference_catalog codes. resolution.metric is an M_ code; '
        'filters is a list of E_/T_ codes, and base/end, when present, are E_/T_ codes. '
        'Return resolution=null for unresolved. Do your own arithmetic. Do not output col:/val: references.')
    return request,{'metrics':metrics,'entities':entities,'periods':periods}


def prepare(payload, schema, role, *, strict_operations=False):
    request,book=_resolver(payload) if role=='resolver' else _baseline(payload)
    wire=deepcopy(schema)
    if strict_operations:
        from .operation_contract import schema as operation_schema
        wire=operation_schema(role,book)
    elif role=='resolver':
        resolved,abstain=wire['anyOf']
        if not book['metrics']:
            wire=abstain
        else:
            props=resolved['properties'];props['metric']=_enum(book['metrics'])
            if book['entities']: props['entity']['items']=_enum(book['entities'])
            else:
                # Omit a field with an empty domain; reconstruct [] locally.
                props.pop('entity');resolved['required'].remove('entity')
            for field in ['period_a','period_b']:
                props[field]={'anyOf':[_enum(book['periods']),{'type':'null'}]} if book['periods'] else {'type':'null'}
    else:
        claim=wire if role=='judge' else wire['properties']['claims']['items']
        props=claim['properties'];resolution=props['resolution']['anyOf'][0]
        if not book['metrics']:
            props['resolution']={'type':'null'};props['verdict']={'enum':['unresolved']}
        else:
            fields=resolution['properties'];fields['metric']=_enum(book['metrics'])
            selectors={**book['entities'],**book['periods']}
            if selectors:
                fields['filters']['items']=_enum(selectors)
                fields['base']=_enum(selectors);fields['end']=_enum(selectors)
            else:
                fields.pop('filters');resolution['required'].remove('filters')
                fields.pop('base');fields.pop('end')
    projected=project_schema(wire)
    limits=schema_limits(projected)
    references='dynamic-reference-enum-v2' if strict_operations else REFERENCE_PROTOCOL
    request['reference_protocol']=references
    # Local codebook is not put in the API schema or system message.
    return request,wire,book,{'id':'eval-anthropic-json-v3' if strict_operations else PROTOCOL,'projection':'projection-v1',
        'references':references,'serialization':'enum-wire-v2' if strict_operations else 'enum-wire-v1','codebook_sha256':signature(book),
        'enum_schema_sha256':signature(projected),'schema_limits':limits}


def local_constraints(schema):
    """Only constraints omitted by the API projection, without repeating Schema."""
    found=[]
    def walk(node,path):
        limits={key:node[key] for key in sorted(LOCAL_ONLY) if key in node}
        if limits:found.append({'path':path,**limits})
        for name,child in node.get('properties',{}).items():walk(child,path+'/'+name)
        for i,child in enumerate(node.get('anyOf',[])):walk(child,path+'/anyOf/'+str(i))
        if 'items' in node:walk(node['items'],path+'/items')
    walk(schema,'')
    return found


def decode(answer,spec):
    """Validate wire shape, strict membership, then original local Schema.

    Membership failures remain reference failures; case is never coerced.
    Existing restore/validate_resolution/baseline_result checks still run later.
    """
    wire=spec['wire_schema'];book=spec['reference_codebook'];role=spec['reference_role']
    shape=deepcopy(wire)
    def loosen(node):
        values=node.get('enum',[])
        if values and all(isinstance(v,str) and re.fullmatch(r'[MET]_[A-Z]+',v) for v in values):node.pop('enum')
        for c in node.get('properties',{}).values():loosen(c)
        for c in node.get('anyOf',[]):loosen(c)
        if 'items' in node:loosen(node['items'])
    loosen(shape);validate_schema(answer,shape)
    result=deepcopy(answer)
    def lookup(code,options,error):
        if code not in options:raise CheckError(error)
        return deepcopy(options[code])
    def resolution(row):
        if row['resolution'] is None:return
        res=row['resolution'];res['metric']=lookup(res['metric'],book['metrics'],'invalid_metric_ref')
        selectors={**book['entities'],**book['periods']}
        res['filters']=[lookup(v,selectors,'invalid_selector_ref') for v in res.get('filters',[])]
        for field in ['base','end']:
            if field in res:res[field]=lookup(res[field],selectors,'invalid_period_refs')
    if role=='resolver':
        if result.get('unresolved') is not True:
            result['metric']=lookup(result['metric'],book['metrics'],'invalid_resolver_ref')
            result['entity']=[lookup(v,book['entities'],'invalid_resolver_ref') for v in result.get('entity',[])]
            for field in ['period_a','period_b']:
                if result[field] is not None:result[field]=lookup(result[field],book['periods'],'invalid_resolver_ref')
    elif role=='judge':resolution(result)
    else:
        for row in result['claims']:resolution(row)
    validate_schema(answer,wire)
    validate_schema(result,spec['schema'])
    return result
