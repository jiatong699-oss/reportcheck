"""One provided target per frozen human span, independent of extraction coverage."""
from pathlib import Path
from .common import CheckError, utf16, codepoint, read_json
from .report_annotation import literal_at, sentences


def prepare(manifest_path):
    from .report_eval import prepare as report_prepare
    from .engine import check
    from .comparison import normalized
    manifest, gold, reports = report_prepare(manifest_path)
    registered_gold = read_json(Path(manifest_path).resolve().parent / manifest['gold'])
    if not gold or len(registered_gold) != len(gold):
        raise CheckError('natural_target_population_invalid')
    if manifest.get('annotation_level') != 'single_annotator_provisional' or not all(
        row.get('review_status') == 'human_reviewed' and row.get('reviewer') for row in gold
    ):
        raise CheckError('frozen_human_targets_required')
    planned = []
    for case, raw, text, data, contract in reports:
        rule = check(data, text, contract)
        indexed = {}
        for claim, finding in zip(rule['claims'], rule['findings']):
            indexed.setdefault((claim['location']['start'], claim['location']['end']), []).append((claim, finding))
        parts = sentences(text)
        for target in gold:
            if target['report_id'] != case['id']:
                continue
            span = target['span']
            literal = literal_at(text, span)
            # Context is derived from original text, never from human rationale or resolution.
            containing = [(i, a, b) for i, (a, b) in enumerate(parts)
                          if utf16(text, a) <= span['start'] and span['end'] <= utf16(text, b)]
            if containing:
                i, a, b = containing[0]
                previous = text[slice(*parts[i-1])] if i else ''
                following = text[slice(*parts[i+1])] if i+1 < len(parts) else ''
            else:
                # A manually selected cross-sentence span is retained, never silently dropped.
                a, b, previous, following = 0, len(text), '', ''
            context = {'literal': literal, 'span': dict(span), 'sentence': text[a:b],
                       'sentence_span': {'start': utf16(text, a), 'end': utf16(text, b)},
                       'previous_sentence': previous, 'next_sentence': following}
            item = {**case, 'id': target['target_id'], 'report_id': case['id'],
                    'report': text[a:b], 'provided_target': context}
            found = indexed.get((span['start'], span['end']), [])
            if len(found) == 1:
                claim, finding = found[0]
                start, end = codepoint(text, span['start']), codepoint(text, span['end'])
                claim = {**claim, 'context': text[a:start] + '<target>' + literal + '</target>' + text[end:b],
                         'neighbor_sentence': previous or following}
            else:
                claim = None
                finding = {'verdict': 'unresolved', 'resolution': None,
                           'reason_code': 'provided_target_not_extracted' if not found else 'provided_target_not_unique'}
            planned.append((item, raw, data, contract, claim, finding))
    if len(planned) != len(gold):
        raise CheckError('natural_target_count_changed')
    gold = [{**row, 'resolution': normalized(row['resolution'])} for row in gold]
    manifest = {**manifest, 'benchmark_kind': 'natural_human_provided_targets',
                'target_policy': 'all_frozen_human_spans_v1'}
    return manifest, Path(manifest_path).resolve().parent, gold, planned
