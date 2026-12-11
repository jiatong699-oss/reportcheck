import re
from .extractor import contains
from .common import CheckError, require_keys

RELATIVE_TIME = re.compile(r'\b(?:previous|prior|preceding|last|same|this)\s+(?:month|quarter|year|period|week)\b|\b(?:a|one)\s+(?:month|quarter|year|week)\s+(?:ago|earlier)\b|\byear[- ]ago\b|\bearlier\b', re.I)
PERIOD_WORD = re.compile(r'\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Q[1-4]|H[12]|FY\s?\d{2,4})\b', re.I)
YEAR_REF = re.compile(r'\b(?:in|by|of|to|from|than|since|during|until|on)\s+((?:19|20)\d{2})\b', re.I)
BASE_MARKER = re.compile(r'\b(?:from|since|on|over|than|compared (?:with|to)|versus|vs\.?)\s*$', re.I)

RELATIVE_TIME_ZH = re.compile(r'上月|上個月|上个月|上年|去年|同月|同期|同比|環比|环比|上季|上一季|上一個|上一个|前一季|此前|較早前|较早前|一年前')
PERIOD_WORD_ZH = re.compile(r'(?:\d{4}|[〇零一二三四五六七八九]{4})年|(?:\d{1,2}|[一二三四五六七八九十]{1,3})月|第?[一二三四1-4]季|[上下]半年')
SERIES_QUALIFIER = re.compile(r'剔除|撇除|扣除|不包括|不計|不计|經季節性調整|经季节性调整|季節性調整|季节性调整|基本通脹|基本通胀|核心|\b(?:excluding|excl\.|core|underlying|non-seasonally adjusted|seasonally adjusted)\b', re.I)
BASE_MARKER = re.compile(BASE_MARKER.pattern + r'|(?:比|較|较|與|与|由|從|从|自)\s*$', re.I)


def unconfirmed_qualifier(context, contract, data):
    covered = []
    for col in contract['columns']:
        if not col.get('confirmed'):
            continue
        names = [col['name']] + col.get('aliases',[])
        if col['role'] in {'entity','time'}:
            for value in dict.fromkeys(r['values'][col['name']] for r in data['rows']):
                names += [value] + col.get('value_aliases',{}).get(value,[])
        covered += [span for name in names for span in positions(name,context)]
    return any(not any(a<=m.start() and m.end()<=b for a,b in covered) for m in SERIES_QUALIFIER.finditer(context))


def matches(text, names):
    return any(contains(text, n) for n in names)


def positions(name, text):
    if not name:
        return []
    if re.search(r'[\u4e00-\u9fff]', name):
        return [m.span() for m in re.finditer(re.escape(name), text)]
    return [m.span() for m in re.finditer(r'(?<!\w)'+re.escape(name)+r'(?!\w)', text, re.I)]


def unmatched_time(clause, spans):
    if RELATIVE_TIME.search(clause) or RELATIVE_TIME_ZH.search(clause):
        return True
    words = [m.span() for m in PERIOD_WORD.finditer(clause)] + [m.span(1) for m in YEAR_REF.finditer(clause)]
    words += [m.span() for m in PERIOD_WORD_ZH.finditer(clause)]
    return any(not any(a <= s and e <= b for a,b in spans) for s,e in words)


def resolve(claim, data, contract):
    context = claim['context']
    clause = claim.get('clause') or context
    metrics = [c for c in contract['columns'] if c['role']=='metric' and matches(clause,c.get('aliases',[c['name']]))]
    if len(metrics)!=1:
        metrics = [c for c in contract['columns'] if c['role']=='metric' and matches(context,c.get('aliases',[c['name']]))]
    filters, times, local_times, time_spans, missing = [], [], [], [], []
    for col in contract['columns']:
        if col['role'] not in {'entity','time'}:
            continue
        values = list(dict.fromkeys(r['values'][col['name']] for r in data['rows']))
        def find(text):
            found = []
            for value in values:
                names = [value] + col.get('value_aliases',{}).get(value,[])
                spans = [span for name in names for span in positions(name,text)]
                if spans:
                    found.append((min(a for a,b in spans),value,spans))
            return sorted(found)
        whole, local = find(context), find(clause)
        if col['role']=='entity':
            found = local if len(local)==1 else whole
            if len(found)==1:
                filters.append({'column':col['column_id'],'equals':'val:'+found[0][1]})
            elif len(values)>1:
                missing.append('entity')
        else:
            times += [(p,{'column':col['column_id'],'equals':'val:'+v}, bool(BASE_MARKER.search(context[:p]))) for p,v,_ in whole]
            local_times += [(p,{'column':col['column_id'],'equals':'val:'+v}, bool(BASE_MARKER.search(clause[:p]))) for p,v,_ in local]
            time_spans += [span for _,_,spans in local for span in spans]
    if len(metrics)!=1:
        missing.append('metric')
    operation = claim['operation_hint']
    resolution = {'source':'rule','operation':operation,'metric':metrics[0]['column_id'] if len(metrics)==1 else None,'filters':filters}
    times.sort(key=lambda t:t[0]); local_times.sort(key=lambda t:t[0])
    if unconfirmed_qualifier(context,contract,data):
        missing.append('series')
    invalid_time = any(c['role']=='time' for c in contract['columns']) and unmatched_time(clause,time_spans)
    if invalid_time:
        missing.append('period' if operation=='value' else 'base_end')
    pool = local_times if ((operation=='value' and len(local_times)==1) or (operation!='value' and len(local_times)==2)) else times
    if invalid_time:
        pool = []
    refs = [ref for _,ref,_ in pool]
    marked = [ref for _,ref,base in pool if base]
    reverse_by_marker = operation!='value' and len(refs)==2 and len(marked)==1
    if reverse_by_marker:
        refs = [marked[0],next(r for r in refs if r is not marked[0])]
    cp=(claim.get('clause_prefix') or '').rstrip()
    attached=[]
    if claim.get('lang')=='zh':
        for col in contract['columns']:
            if col['role']!='time':continue
            for value in dict.fromkeys(r['values'][col['name']] for r in data['rows']):
                for name in [value]+col.get('value_aliases',{}).get(value,[]):
                    attached += [(end,{'column':col['column_id'],'equals':'val:'+value}) for _,end in positions(name,cp)]
    joined=[ref for end,ref in attached if cp.endswith('的') and end==len(cp)-1]
    if operation=='value' and joined and not invalid_time:
        if len({(ref['column'],ref['equals']) for ref in joined})==1:
            resolution['filters'].append(joined[0])
        else:missing.append('period')
    elif operation=='value' and claim.get('lang')=='zh' and len(refs)==1 and not local_times and (
            re.search(r'(?:由|從|从)\s*$',cp) or (re.search(r'(?:至|到)\s*$',cp) and re.search(r'(?:由|從|从)\s*[+\-−]?\d',clause))):
        missing.append('period')
    elif operation=='value':
        if not local_times and len(refs)==2 and len(marked)==1 and refs[0]['column']==refs[1]['column'] and re.search(r'\b(?:reach\w*|stood at|total(?:l?ed|l?ing))\s*$',claim['local_prefix'],re.I):
            resolution['filters'].append(next(r for r in refs if r is not marked[0]))
        elif len(refs)==1 and not local_times and (re.search(r'\bfrom\s*$',claim['local_prefix'],re.I) or (re.search(r'\bto\s*$',claim['local_prefix'],re.I) and re.search(r'\bfrom\s+[$€£]?[+\-−]?\d',clause,re.I))):
            missing.append('period')
        elif len(refs)==1:
            resolution['filters'] += refs
        elif len(refs)==2 and re.search(r'\b(from|to)\s*$',claim['local_prefix'],re.I):
            resolution['filters'].append(refs[0 if re.search(r'\bfrom\s*$',claim['local_prefix'],re.I) else 1])
        elif any(c['role']=='time' for c in contract['columns']):
            missing.append('period')
    elif len(refs)!=2 or refs[0]['column']!=refs[1]['column']:
        missing.append('base_end')
    else:
        if not reverse_by_marker and re.search(r'compared (?:with|to)|versus|\bvs\.?',context,re.I):
            refs = refs[::-1]
        resolution['base'],resolution['end']=refs
    return resolution, list(dict.fromkeys(missing))


def validate_resolution(res, data, contract):
    require_keys(res,{'source','operation','metric','filters','base','end'}, {'operation','metric','filters'})
    if not isinstance(res['operation'],str) or res['operation'] not in {'value','diff','pct_change'}:
        raise CheckError('unsupported_operation')
    cols={c['column_id']:c for c in contract['columns']}
    if not isinstance(res['metric'],str) or res['metric'] not in cols or cols[res['metric']]['role']!='metric':
        raise CheckError('invalid_metric_ref')
    if not isinstance(res['filters'],list) or len(res['filters'])>50:
        raise CheckError('invalid_filters')
    refs=list(res['filters'])
    if res['operation']!='value':
        if 'base' not in res or 'end' not in res:
            raise CheckError('missing_base_end')
        require_keys(res['base'],{'column','equals'},{'column','equals'})
        require_keys(res['end'],{'column','equals'},{'column','equals'})
        refs += [res['base'],res['end']]
        if res['base']==res['end']:
            raise CheckError('duplicate_source_reference')
        if res['base'].get('column')!=res['end'].get('column'):
            raise CheckError('invalid_period_refs')
    elif 'base' in res or 'end' in res:
        raise CheckError('extra_operation_fields')
    seen=[]
    for ref in refs:
        require_keys(ref,{'column','equals'},{'column','equals'})
        if not isinstance(ref['column'],str):
            raise CheckError('invalid_selector_ref')
        col=cols.get(ref['column'])
        if not col or col['role'] not in {'entity','time'} or not isinstance(ref['equals'],str) or not ref['equals'].startswith('val:'):
            raise CheckError('invalid_selector_ref')
        if ref['equals'][4:] not in {r['values'][col['name']] for r in data['rows']}:
            raise CheckError('unknown_value_ref')
    for ref in res['filters']:
        if ref['column'] in seen:
            raise CheckError('duplicate_filter')
        seen.append(ref['column'])
    return res
