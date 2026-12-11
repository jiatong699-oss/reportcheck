"""Pre-registered relations only; all other technical failures stop by default."""


def relation(code,res,data=None,contract=None):
    if code not in {'duplicate_source_reference','invalid_resolver_periods','invalid_period_refs','duplicate_filter'} or not isinstance(res,dict):return False
    if code=='invalid_resolver_periods':
        return (res.get('operation') in {'diff','pct_change'} and isinstance(res.get('period_a'),str)
                and res.get('period_a')==res.get('period_b'))
    if data is not None and contract is not None:
        cols={c['column_id']:c for c in contract['columns']}
        if not isinstance(res.get('metric'),str) or cols.get(res['metric'],{}).get('role')!='metric':return False
        refs=res.get('filters',[])
        if not isinstance(refs,list):return False
        refs=refs+([res.get('base'),res.get('end')] if res.get('operation') in {'diff','pct_change'} else [])
        for ref in refs:
            if not isinstance(ref,dict) or set(ref)!={'column','equals'}:return False
            if not isinstance(ref['column'],str):return False
            col=cols.get(ref['column'])
            if (not col or col['role'] not in {'entity','time'} or not isinstance(ref['equals'],str)
                    or not ref['equals'].startswith('val:') or ref['equals'][4:] not in {r['values'][col['name']] for r in data['rows']}):return False
    if code=='duplicate_filter':
        filters=res.get('filters')
        if not isinstance(filters,list) or not all(isinstance(x,dict) and 'column' in x for x in filters):return False
        names=[x['column'] for x in filters];return len(names)!=len(set(names))
    a,b=res.get('base'),res.get('end')
    if res.get('operation') not in {'diff','pct_change'} or not all(isinstance(v,dict) and set(v)=={'column','equals'} for v in [a,b]):return False
    if code=='duplicate_source_reference':return a==b
    if code=='invalid_period_refs':return a['column']!=b['column']
    return False


def failed_finding(finding,code):
    return {**finding,'verdict':'unresolved','resolution':None,'reason_code':code,'technical_failure':code}


def breakdown(events):
    groups={kind:{method:{'stop':{},'record_continue':{},'preflight_or_abstain':{}} for method in ('rules','rules_model','direct_model')} for kind in ('single','full')}
    for row in events:
        if not row.get('error'):continue
        kind=row.get('experiment','single' if '.single-' in row.get('job_id','') else 'full')
        method=row.get('method','rules_model' if row.get('role')=='resolver' else 'direct_model')
        action=row.get('action','stop')
        if action not in {'stop','record_continue','preflight_or_abstain'}:continue
        target=groups[kind][method][action];code=row['error'];target[code]=target.get(code,0)+1
    return groups

