"""ADR0033: one operation-shape definition for local, wire and API schemas."""
from copy import deepcopy
from .common import CheckError
from .protocol import REF,CELL_REF

VERSION='eval-anthropic-json-v3'
OPTION='operation_schema_version'


def enabled(config):
    value=config.get(OPTION)
    if value is not None and value!='v3':raise CheckError('operation_schema_version_invalid')
    roles=config.get('reference_enum_roles',[])
    if value=='v3' and (not isinstance(roles,list) or any(not isinstance(r,str) for r in roles)
                       or set(roles)!={'resolver','judge','report_judge'}):
        raise CheckError('operation_schema_requires_three_enum_roles')
    return value=='v3'


def obj(fields):
    return {'type':'object','additionalProperties':False,'required':list(fields),'properties':deepcopy(fields)}


def enum(values):return {'type':'string','enum':sorted(values)}


def union(branches):
    return branches[0] if len(branches)==1 else {'anyOf':branches}


def schema(role,book=None):
    """book=None produces local names/objects; a book produces opaque enum wire."""
    if role not in {'resolver','judge','report_judge'}:raise CheckError('invalid_model_role')
    wire=book is not None
    metrics=book['metrics'] if wire else None
    entities=book['entities'] if wire else None
    periods=book['periods'] if wire else None
    resolver=role=='resolver'
    metric=enum(metrics) if wire and metrics else (deepcopy(REF) if resolver else {'type':'string'})
    selectors={**entities,**periods} if wire else None
    selector=enum(selectors) if wire and selectors else deepcopy(CELL_REF)
    period=enum(periods) if wire and periods else deepcopy(REF)
    operations=[]
    for change in [False,True]:
        if wire and (not metrics or (change and not (periods if resolver else selectors))):continue
        fields={'operation':{'enum':['diff','pct_change'] if change else ['value']},'metric':metric}
        if resolver:
            if not wire or entities:fields['entity']={'type':'array','items':enum(entities) if wire else deepcopy(REF),'maxItems':20,'uniqueItems':True}
            fields['period_a']=period if change else (union([period,{'type':'null'}]) if not wire or periods else {'type':'null'})
            fields['period_b']=period if change else {'type':'null'}
        else:
            if not wire or selectors:fields['filters']={'type':'array','items':selector,'maxItems':20}
            if change:fields.update(base=selector,end=selector)
        operations.append(obj(fields))
    if resolver:
        return union(operations+[obj({'unresolved':{'type':'boolean','const':True},'reason':{'type':'string','minLength':1,'maxLength':200}})])
    states=[]
    if operations:states.append(obj({'verdict':{'enum':['match','mismatch']},'resolution':union(operations)}))
    states.append(obj({'verdict':{'enum':['unresolved']},'resolution':{'type':'null'}}))
    if role=='report_judge':
        from .full_report import CLAIM_SCHEMA
        extras={k:v for k,v in CLAIM_SCHEMA['properties'].items() if k not in {'verdict','resolution'}}
        for state in states:
            state['properties'].update(deepcopy(extras));state['required']+=list(extras)
        return obj({'claims':{'type':'array','items':union(states),'maxItems':1000}})
    return union(states)
