"""Type references sent to a Resolver; raw data and the codebook stay local."""
import re
from .common import CheckError
from .extractor import NUMBER, contains


def letters(index):
    value=''
    while True:
        value=chr(65+index%26)+value
        index=index//26-1
        if index<0:
            return value


def sanitize(claim,data,contract,mode):
    if mode not in {'standard','strict'}:
        raise CheckError('invalid_privacy_mode')
    texts=[claim['context'],claim.get('neighbor_sentence','')]
    book={}; candidates=[]; replacements=[]
    for col_index,col in enumerate(contract['columns']):
        if col['role']=='ignore':
            continue
        cref='M_'+letters(col_index) if col['role']=='metric' else 'C_'+letters(col_index)
        book[cref]={'column':col['column_id']}
        label=col['name'] if mode=='standard' else cref
        if mode=='strict':
            for name in [col['name']]+col.get('aliases',[]):
                if name:
                    replacements.append((name,'<'+cref+'>'))
        options=[]
        if col['role'] in {'entity','time'}:
            values=list(dict.fromkeys(r['values'][col['name']] for r in data['rows']))
            # Never send an entire large table's entity list. Fail instead of truncating.
            if len(values)>20:
                raise CheckError('candidate_limit_requires_clarification')
            for i,value in enumerate(values):
                vref=('T_' if col['role']=='time' else 'E_')+letters(col_index)+'_'+letters(i)
                book[vref]={'column':col['column_id'],'equals':'val:'+value}
                hidden=mode=='strict' or col['role']=='time' or bool(re.search(r'\d',value))
                options.append({'ref':vref,'label':vref if hidden else value})
                if hidden:
                    for name in [value]+col.get('value_aliases',{}).get(value,[]):
                        replacements.append((name,'<'+vref+'>'))
        candidates.append({'ref':cref,'role':col['role'],'label':label,'values':options})
    # Longest complete spans first; prevent raw suffixes/period digits from surviving.
    replacements.sort(key=lambda item:len(item[0]),reverse=True)
    if replacements:
        lookup={name.casefold():ref for name,ref in replacements}
        pattern=re.compile(r'(?<!\w)(?:'+'|'.join(re.escape(name) for name,_ in replacements)+r')(?!\w)',re.I)
        texts=[pattern.sub(lambda m:lookup[m[0].casefold()],text) for text in texts]
    numeric=[]
    def mask(match):
        ref='V_'+letters(len(numeric));numeric.append(match[0]);book[ref]={'literal':match[0]}
        return '<'+ref+':number>'
    texts=[NUMBER.sub(mask,text) for text in texts]
    def clean_label(label):
        return re.sub(r'\d+',lambda _: '<PARAM>',label)
    for candidate in candidates:
        candidate['label']=clean_label(candidate['label'])
        for option in candidate['values']:
            option['label']=clean_label(option['label'])
    # Unrecognized numeric syntax fails closed, including source-specific period/model labels.
    if any(re.search(r'\d',text) for text in texts):
        raise CheckError('sanitization_incomplete')
    request={'schema_version':'resolver-input-v2','mode':mode,'sentence':texts[0],'adjacent_sentence':texts[1],'candidates':candidates,
             'operations':['value','diff','pct_change'],'instruction':'Map semantics only. Never compute values or decide fidelity. Return unresolved if ambiguous.'}
    return request,book


def restore(response,book):
    from .common import require_keys
    if isinstance(response,dict) and ('entity' in response or 'reason' in response):
        from .protocol import resolver_response
        response=resolver_response(response)
    require_keys(response,{'operation','metric','filters','base','end','unresolved'},())
    if 'unresolved' in response and response.get('unresolved') is not True:
        raise CheckError('invalid_resolver_response')
    if response.get('unresolved') is True:
        if set(response)!={'unresolved'}:
            raise CheckError('invalid_resolver_response')
        raise CheckError('resolver_unresolved')
    if not isinstance(response.get('operation'),str) or response.get('operation') not in {'value','diff','pct_change'}:
        raise CheckError('invalid_resolver_operation')
    if not isinstance(response.get('metric'),str):
        raise CheckError('invalid_resolver_ref')
    metric=book.get(response.get('metric'),{})
    if not metric.get('column') or not response.get('metric','').startswith('M_'):
        raise CheckError('invalid_resolver_ref')
    refs=response.get('filters')
    if not isinstance(refs,list) or len(refs)>20:
        raise CheckError('invalid_resolver_filters')
    def ref(key):
        value=book.get(key,{}) if isinstance(key,str) else {}
        if set(value)!={'column','equals'}:
            raise CheckError('invalid_resolver_ref')
        return value.copy()
    out={'source':'model','operation':response['operation'],'metric':metric['column'],'filters':[ref(k) for k in refs]}
    if out['operation']!='value':
        out['base']=ref(response.get('base'));out['end']=ref(response.get('end'))
    elif 'base' in response or 'end' in response:
        raise CheckError('invalid_resolver_fields')
    return out
