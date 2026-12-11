"""Value lookup candidates, never semantic proof and never a verdict input."""
from .common import CheckError
from .numeric import parse_literal, source_value, quantize


def value_matches_for(data, contract, result, limit=8):
    """Find at most limit cells per claim at its written precision.

    Opposite-sign values preserve the old display lookup behavior, but are
    explicitly labelled sign_mirrored. Callers must present all hits as candidates.
    Row is the zero-based data index; source_lines are physical CSV lines.
    """
    if not isinstance(limit,int) or isinstance(limit,bool) or not 0<=limit<=100:
        raise CheckError('invalid_provenance_limit')
    metrics=[c for c in contract['columns'] if c['role']=='metric' and c.get('confirmed') and c.get('unit') and c.get('input_scale')]
    out={}
    for claim in result['claims']:
        hits=[];out[claim['claim_id']]=hits
        if not limit:continue
        try:
            parsed=parse_literal(claim['literal'])
        except CheckError:
            continue
        for col in metrics:
            unit=col['unit']
            if (parsed['unit'] in {'percent','pp'}) != (unit=='ratio'):
                continue
            currency=parsed['currency']
            if currency=='dollar' and unit not in {'USD','AUD','CAD','NZD','SGD','HKD'}:continue
            if currency=='yuan' and unit not in {'CNY','RMB','HKD','MOP','TWD'}:continue
            if currency not in {None,'dollar','yuan',unit}:continue
            conventions=['half_up','half_even'] if col.get('rounding_convention','midpoint_compatible')=='midpoint_compatible' else [col['rounding_convention']]
            for index,row in enumerate(data['rows']):
                try:
                    value=source_value(row['values'][col['name']],col)
                except CheckError:
                    continue
                accepted={quantize(value,parsed['q'],c) for c in conventions}
                if parsed['value'] in accepted or -parsed['value'] in accepted:
                    hits.append({'row':index,'column':col['name'],'row_id':row['row_id'],'column_id':col['column_id'],
                                 'cell':row['row_id']+'/'+col['column_id'],'source_lines':row['source_lines'],
                                 'match_kind':'reported_precision' if parsed['value'] in accepted else 'sign_mirrored','candidate_only':True})
                    if len(hits)>=limit:break
            if len(hits)>=limit:break
    return out
