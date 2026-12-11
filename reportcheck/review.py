import re
from .numeric import parse_literal
from .common import signature


def finite_text(value):
    n,d=value.numerator,value.denominator
    digits=0
    while d>1 and digits<228:
        if d%2==0:d//=2
        elif d%5==0:d//=5
        else:raise ValueError('non_decimal')
        digits+=1
    if not digits:return str(n)
    scale=10**digits
    integer=value*scale
    if integer.denominator!=1:raise ValueError('non_decimal')
    sign='-' if integer<0 else ''
    s=str(abs(integer.numerator)).rjust(digits+1,'0')
    return sign+s[:-digits]+'.'+s[-digits:]


def approximate_groups(result,contract):
    claims={c['claim_id']:c for c in result['claims']};columns={c['column_id']:c for c in contract['columns']};groups={}
    for finding in result['findings']:
        if finding['reason_code']!='ambiguous_precision':continue
        claim=claims[finding['claim_id']];parsed=parse_literal(claim['literal'])
        if not parsed['integer'] or not parsed['value']:continue
        digits=parsed['number'].replace(',','').lstrip('+-');trailing=len(digits)-len(digits.rstrip('0'))
        q=parsed['factor']*10**trailing
        metric=finding['resolution']['metric'];col=columns[metric]
        key=(metric,col['unit'],parsed['magnitude'],'integer_trailing_zeros',claim['approximation'])
        group=groups.setdefault(key,{'group_id':'approx-'+signature(key)[:10],'metric':metric,'unit':col['unit'],'policy':'explicit_significant_figures','claims':[]})
        group['claims'].append({'claim_id':claim['claim_id'],'literal':claim['literal'],'quantum':finite_text(q),'predicate':'quantized_eq'})
    return list(groups.values())
