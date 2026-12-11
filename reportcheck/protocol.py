"""The small, closed JSON Schema vocabulary used at the model boundary.

This validator keeps cached replay dependency-free. Pydantic validates the same
wire contract in the optional model extra; neither validator coerces values.
"""
import re
from .common import CheckError

REF = {'type':'string','pattern':r'^[A-Z]+_[A-Z]+(?:_[A-Z]+)?$','maxLength':60}
PERIOD = {'anyOf':[REF,{'type':'null'}]}
RESOLVER_SCHEMA = {'anyOf':[
    {'type':'object','additionalProperties':False,
     'required':['operation','metric','entity','period_a','period_b'],
     'properties':{'operation':{'enum':['value','diff','pct_change']},'metric':REF,
        'entity':{'type':'array','items':REF,'maxItems':20,'uniqueItems':True},
        'period_a':PERIOD,'period_b':PERIOD}},
    {'type':'object','additionalProperties':False,'required':['unresolved','reason'],
     'properties':{'unresolved':{'type':'boolean','const':True},
        'reason':{'type':'string','minLength':1,'maxLength':200}}}
]}
CELL_REF={'type':'object','additionalProperties':False,'required':['column','equals'],
          'properties':{'column':{'type':'string'},'equals':{'type':'string'}}}
RESOLUTION_SCHEMA={'type':'object','additionalProperties':False,'required':['operation','metric','filters'],
    'properties':{'operation':{'enum':['value','diff','pct_change']},'metric':{'type':'string'},
        'filters':{'type':'array','items':CELL_REF,'maxItems':20},'base':CELL_REF,'end':CELL_REF}}
BASELINE_SCHEMA={'type':'object','additionalProperties':False,'required':['verdict','resolution'],
    'properties':{'verdict':{'enum':['match','mismatch','unresolved']},
        'resolution':{'anyOf':[RESOLUTION_SCHEMA,{'type':'null'}]}}}

def validate_schema(value, schema):
    """Validate only our explicit vocabulary; unknown keywords fail closed."""
    supported={'anyOf','type','enum','const','required','properties','additionalProperties',
               'items','maxItems','uniqueItems','minLength','maxLength','pattern'}
    if set(schema)-supported:raise CheckError('unsupported_schema_keyword')
    if 'anyOf' in schema:
        for branch in schema['anyOf']:
            try:validate_schema(value,branch);return
            except CheckError:pass
        raise CheckError('invalid_model_response_schema')
    types={'object':dict,'array':list,'string':str,'boolean':bool,'null':type(None),'integer':int}
    if 'type' in schema and type(value) is not types[schema['type']]:raise CheckError('invalid_model_response_schema')
    if 'const' in schema and (type(value) is not type(schema['const']) or value!=schema['const']):raise CheckError('invalid_model_response_schema')
    if 'enum' in schema and not any(type(value) is type(v) and value==v for v in schema['enum']):raise CheckError('invalid_model_response_schema')
    if isinstance(value,dict):
        if set(schema.get('required',[]))-set(value):raise CheckError('invalid_model_response_schema')
        props=schema.get('properties',{})
        if schema.get('additionalProperties') is False and set(value)-set(props):raise CheckError('invalid_model_response_schema')
        for k,v in value.items():
            if k in props:validate_schema(v,props[k])
    if isinstance(value,list):
        if len(value)>schema.get('maxItems',10000):raise CheckError('invalid_model_response_schema')
        if schema.get('uniqueItems') and any(v in value[:i] for i,v in enumerate(value)):raise CheckError('invalid_model_response_schema')
        for v in value:validate_schema(v,schema['items'])
    if isinstance(value,str):
        if not schema.get('minLength',0)<=len(value)<=schema.get('maxLength',100000):raise CheckError('invalid_model_response_schema')
        if 'pattern' in schema and re.search(schema['pattern'],value) is None:raise CheckError('invalid_model_response_schema')

def resolver_response(value):
    validate_schema(value,RESOLVER_SCHEMA)
    if value.get('unresolved') is True:return {'unresolved':True}
    op=value['operation'];a=value['period_a'];b=value['period_b']
    if not value['metric'].startswith('M_') or any(not e.startswith('E_') for e in value['entity']):raise CheckError('invalid_resolver_ref')
    if any(p is not None and not p.startswith('T_') for p in [a,b]):raise CheckError('invalid_resolver_ref')
    if (op=='value' and b is not None) or (op!='value' and (a is None or b is None or a==b)):raise CheckError('invalid_resolver_periods')
    result={'operation':op,'metric':value['metric'],'filters':value['entity'].copy()}
    if op=='value':
        if a is not None:result['filters'].append(a)
    else:result.update(base=a,end=b)
    return result
