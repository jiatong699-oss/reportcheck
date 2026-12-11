"""Explicit denominators; small samples describe, never certify quality."""
import math


def wilson(hits,total):
    if not total:
        return None
    z=1.959963984540054
    p=hits/total
    denominator=1+z*z/total
    center=(p+z*z/(2*total))/denominator
    margin=z*math.sqrt(p*(1-p)/total+z*z/(4*total*total))/denominator
    return [max(0,center-margin),min(1,center+margin)]


def metric(hits,total,clusters):
    return {'numerator':hits,'denominator':total,'point':hits/total if total else None,
        'wilson95':wilson(hits,total),'descriptive_only':total<50 or clusters<5,
        'source_clusters':clusters,'cluster_interval':None,'cluster_interval_reason':'not_implemented_do_not_infer_independence'}


def evaluate(gold,predictions):
    """Gold and predictions have explicit span/semantic IDs, never nearest-number matching."""
    index={g['target_id']:g for g in gold}
    if len(index)!=len(gold):
        raise ValueError('duplicate_gold_target')
    matched=set(); tp=fp=unknown_accusations=covered=0
    for p in predictions:
        target=p.get('target_id')
        g=index.get(target)
        duplicate=target in matched
        if g and not duplicate:
            matched.add(target)
            if p['verdict'] in {'match','mismatch'}:
                covered+=1
        if p['verdict']=='mismatch':
            mapping_ok=g and p.get('resolution')==g.get('resolution') and p.get('semantics')==g.get('semantics')
            if not duplicate and g and g['label']=='mismatch' and mapping_ok:
                tp+=1
            else:
                fp+=1
                if g and g['label']=='unresolved':
                    unknown_accusations+=1
    wrong=sum(g['label']=='mismatch' for g in gold)
    clusters=len({g['source_group'] for g in gold})
    return {'precision':metric(tp,tp+fp,clusters),'recall':metric(tp,wrong,clusters),
        'coverage':metric(covered,len(gold),clusters), 'tp':tp,'fp':fp,'fn':wrong-tp,
        'unknown_false_accusations':unknown_accusations,'annotation_level':'single_annotator_provisional','kappa':None}
