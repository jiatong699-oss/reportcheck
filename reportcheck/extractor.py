"""Conservative English grammar; unrecognized semantics remain unresolved."""
import re
from .common import utf16

NUMBER = re.compile(r'(?<![\w.])\(?(?:[$€£]\s*)?[+\-−]?(?:\d{1,3}(?:,\d{3})+|\d+|\.\d+)(?:\.\d+)?(?:[eE][+\-]?\d+)?(?:\s*(?:thousand|million|billion|bn|[kKMbmB万亿]))?(?:\s*(?:percentage points?|percent(?:age)? points?|percent|pp|%))?\)?(?!\w|\.\d)')
CHANGE = re.compile(r'\b(increas\w*|decreas\w*|grew|grow\w*|rose|ris\w*|fell|fall\w*|declin\w*|up|down|gain\w*|reduc\w*)\b', re.I)
NEGATIVE = re.compile(r'\b(decreas\w*|fell|fall\w*|declin\w*|down|reduc\w*)\b', re.I)
QUALIFIERS = [('just under','unsupported'), ('just over','unsupported'), ('no less than','gte'),
 ('no more than','lte'), ('more than','gt'), ('less than','lt'), ('at least','gte'), ('at most','lte'),
 ('approximately','approx'), ('roughly','approx'), ('around','approx'), ('about','approx'),
 ('circa','unsupported'), ('approximately equal to','unsupported'), ('nearly','unsupported'), ('almost','unsupported'), ('over','gt'), ('above','gt'), ('under','lt'), ('below','lt'), ('~','approx')]
CLAUSE_BREAK = re.compile(r',\s+|;\s*|\s+(?:while|whereas)\s+', re.I)
VALUE_MARKER = re.compile(r'\b(?:from|to|reach\w*|stood at|total(?:l?ed|l?ing))\s*$', re.I)


def clause_span(raw, a, b):
    """Return the original-text clause containing this numeric occurrence."""
    start, end = 0, len(raw)
    for boundary in CLAUSE_BREAK.finditer(raw):
        if boundary.end() <= a:
            start = boundary.end()
        elif boundary.start() >= b:
            end = boundary.start()
            break
    return start, end


def range_spans(raw):
    """Conservative 'X to Y' ranges, excluding explicit endpoints and years."""
    pattern = r'(?<![\w.,])[$€£]?[+\-−]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|percent))?\s+to\s+[$€£]?[+\-−]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|percent))?'
    for m in re.finditer(pattern, raw, re.I):
        if re.search(r'\b(?:from|by)\s*$', raw[:m.start()], re.I):
            continue
        left = re.match(r'\d+', m[0])
        if left and re.fullmatch(r'(?:19|20)\d{2}', left[0]) and re.match(r'\d{4}\s+to', m[0]):
            continue
        yield m.span()


UNSUPPORTED = re.compile(r'\b(doubled|twice|tripled|\d+(?:\.\d+)?\s*(?:x\b|times\b)|highest|lowest|average|total|sum|share|ranked)\b', re.I)


def contains(text, term):
    if term and re.search(r'[\u4e00-\u9fff]',term):
        return term in text
    return bool(term and re.search(r'(?<!\w)' + re.escape(term) + r'(?!\w)', text, re.I))


def segments(text, skip_tables=False):
    """Keep offsets in the full original, including CRLF; fenced code is excluded."""
    lines = list(re.finditer(r'[^\n]*(?:\n|$)', text))
    fence, table_headers = None, None
    for index, line in enumerate(lines):
        raw = line[0]
        if not raw:
            continue
        marker = re.match(r'\s*(`{3,}|~{3,})', raw)
        if marker:
            if fence is None:
                fence = marker[1][0]
            elif fence == marker[1][0]:
                fence = None
            yield {'text': raw, 'start': line.start(), 'skip': 'code_block'}
            continue
        if fence:
            yield {'text': raw, 'start': line.start(), 'skip': 'code_block'}
            continue
        if '|' in raw and re.match(r'^\s*\|?.+\|', raw):
            if skip_tables:
                yield {'text':raw,'start':line.start(),'skip':'markdown_table'}
                continue
            cells = list(re.finditer(r'[^|\n]+', raw))
            if all(re.fullmatch(r'\s*:?-+:?\s*', c[0]) for c in cells):
                continue
            if index + 1 < len(lines) and re.fullmatch(r'[\s|:\-]+', lines[index + 1][0]):
                table_headers = [c[0].strip() for c in cells]
                continue
            if table_headers and len(cells) == len(table_headers):
                for i, cell in enumerate(cells):
                    # Other numeric cells cannot supply a selector for this cell.
                    row_label = cells[0][0] if i else ''
                    yield {'text': cell[0], 'start': line.start() + cell.start(),
                           'context': row_label + ' ' + table_headers[i], 'table': True}
                continue
        else:
            table_headers = None
        # Sentence boundaries exclude decimal points and retain sentence-final numbers.
        last = 0
        for boundary in re.finditer(r'(?<=[.!?])\s+(?=[A-Z])', raw):
            yield {'text': raw[last:boundary.start()], 'start': line.start() + last}
            last = boundary.end()
        yield {'text': raw[last:], 'start': line.start() + last}


def extract(text, data, contract):
    from .extractor_zh import is_chinese, extract_zh
    if is_chinese(text):
        return extract_zh(text, data, contract)
    candidates, claims, uncovered, excluded, unparsed = [], [], [], [], []
    selectors = [(c, v) for c in contract['columns'] if c['role'] in {'entity','time'}
                 for v in dict.fromkeys(r['values'][c['name']] for r in data['rows'])]
    mvp=contract.get('profile')=='mvp-v0.1'
    parts=list(segments(text,skip_tables=mvp))
    for group, segment in enumerate(parts, 1):
        raw, start = segment['text'], segment['start']
        if segment.get('skip'):
            excluded.append({'reason': segment['skip'], 'start': utf16(text, start), 'end': utf16(text,start+len(raw))})
            if mvp:
                location={'start':utf16(text,start),'end':utf16(text,start+len(raw))}
                if uncovered and uncovered[-1]['family']==segment['skip'] and uncovered[-1]['location']['end']==location['start']:
                    uncovered[-1]['text']+=raw;uncovered[-1]['location']['end']=location['end']
                else:
                    uncovered.append({'id':f'u{len(uncovered)+1}','text':raw,'family':segment['skip'],'reason':'excluded_scope','location':location})
            continue
        context = segment.get('context', '') + ' ' + raw
        unsupported = UNSUPPORTED.search(context)
        if unsupported:
            uncovered.append({'id': f'u{len(uncovered)+1}', 'text': raw.strip(), 'family': 'multiple' if re.search(r'doubled|twice|tripled|times|\dx', unsupported[0],re.I) else 'aggregate',
                              'reason': 'unsupported_operation', 'location': {'start':utf16(text,start),'end':utf16(text,start+len(raw))}})
        known_spans = []
        for col, value in selectors:
            for match in re.finditer(r'(?<!\w)' + re.escape(value) + r'(?!\w)', raw, re.I):
                known_spans.append((match.start(),match.end(), col['role']))
        numeric = list(NUMBER.finditer(raw))
        if mvp and unsupported and not numeric:
            word=UNSUPPORTED.search(raw)
            if word:numeric=[word]
        if CHANGE.search(raw) and not numeric and not unsupported:
            uncovered.append({'id':f'u{len(uncovered)+1}', 'text':raw.strip(), 'family':'direction', 'reason':'unsupported_operation',
                              'location':{'start':utf16(text,start),'end':utf16(text,start+len(raw))}})
        # Account for digit runs the supported numeric grammar did not consume.
        for fallback in re.finditer(r'\d+',raw):
            if any(m.start()<=fallback.start() and fallback.end()<=m.end() for m in numeric):
                continue
            role=next((role for x,y,role in known_spans if x<=fallback.start() and fallback.end()<=y),None)
            location={'start':utf16(text,start+fallback.start()),'end':utf16(text,start+fallback.end()),'unit':'utf16'}
            candidate={'candidate_id':f'n{len(candidates)+1}','literal':fallback[0],'location':location,'claim_ids':[]}
            if role:
                candidate.update(disposition='excluded',reason=role)
            elif unsupported:
                candidate.update(disposition='uncovered',uncovered_id=uncovered[-1]['id'])
            elif re.search(r'(?:version|model|\bv)\s*$',raw[:fallback.start()],re.I):
                candidate.update(disposition='excluded',reason='identifier')
            else:
                candidate.update(disposition='unparsed',reason='unsupported_numeric_syntax')
                unparsed.append({'location':location,'reason':'unsupported_numeric_syntax'})
            candidates.append(candidate)
        for match in numeric:
            a, b = match.span()
            literal = match[0].strip()
            b = a + len(match[0].rstrip())
            cid = f'n{len(candidates)+1}'
            candidate = {'candidate_id':cid, 'literal':literal, 'location':{'start':utf16(text,start+a),'end':utf16(text,start+b),'unit':'utf16'}, 'claim_ids':[]}
            candidates.append(candidate)
            role = next((role for x,y,role in known_spans if x<=a and b<=y),None)
            if role or re.search(r'(?:version|model|#)\s*$',raw[max(0,a-12):a],re.I):
                candidate.update(disposition='excluded', reason=role or 'period_or_identifier')
                continue
            if re.fullmatch(r'\d+', literal) and re.match(r'[\s-]*(?:months?|years?|weeks?|days?|quarters?)\b', raw[b:], re.I):
                candidate.update(disposition='excluded', reason='duration')
                continue
            if re.search(r'\b(?:Figure|Fig\.|Table|Chart|Section|Annex|Appendix)\s*\(?$', raw[max(0,a-20):a], re.I):
                candidate.update(disposition='excluded', reason='reference')
                continue
            if unsupported and not mvp:
                candidate.update(disposition='uncovered', uncovered_id=uncovered[-1]['id'])
                continue
            before = raw[:a].rstrip().lower()
            qualifier = next(((word, kind) for word,kind in QUALIFIERS if before.endswith(word)), ('','eq'))
            if mvp and qualifier[0] and qualifier[0] not in {'about','around','roughly','approximately'}:
                qualifier=(qualifier[0],'unsupported')
            operation = 'value'
            direction = None
            cs, ce = (0, len(raw)) if segment.get('table') else clause_span(raw, a, b)
            clause = context if segment.get('table') else raw[cs:ce]
            if CHANGE.search(clause):
                operation = 'pct_change' if '%' in literal or re.search(r'\bpercent\b', literal) else 'diff'
                direction = 'decrease' if NEGATIVE.search(clause) else 'increase'
                # Endpoints in "from 100 to 120" are value claims, not changes.
                if VALUE_MARKER.search(before):
                    operation, direction = 'value', None
            claim = {'claim_id':f'c{len(claims)+1}', 'group_id':f'g{group}', 'candidate_id':cid,
                'literal':literal, 'location':candidate['location'], 'sentence':raw.strip(), 'context':context.strip(),
                'local_prefix':before, 'clause':clause.strip(), 'operation_hint':operation, 'direction':direction,
                'comparator':qualifier[1] if qualifier[1] in {'gt','gte','lt','lte'} else 'eq',
                'approximation':'approx' if qualifier[1]=='approx' else 'none',
                'parse_reason':'unsupported_qualifier' if qualifier[1]=='unsupported' else None}
            if re.search(r'\b(not|never|neither|except)\b',context,re.I):
                claim['parse_reason']='unsupported_negation_scope'
            if re.search(r'\b(?:between|ranged? from)\b|\d\s*[–—/]\s*\d',context,re.I):
                claim['parse_reason']='unsupported_range_scope'
            if any(x <= a and b <= y for x,y in range_spans(raw)):
                claim['parse_reason']='unsupported_range_scope'
            if re.search(r'\d(?:[kKM]|\s+(?:thousand|million|billion|bn))\s*(?:[kKM]|thousand|million|billion|bn)\b',raw):
                claim['parse_reason']='unsupported_numeric_scale'
            if mvp and unsupported:
                claim['parse_reason']='unsupported_operation'
            neighbors=[part for part in reversed(parts[:group-1]) if not part.get('skip') and part['text'].strip()]
            if not neighbors:neighbors=[part for part in parts[group:] if not part.get('skip') and part['text'].strip()]
            claim['neighbor_sentence']=neighbors[0]['text'].strip() if neighbors else ''
            candidate.update(disposition='claim',claim_ids=[claim['claim_id']])
            claims.append(claim)
    return {'candidates':candidates, 'claims':claims, 'uncovered_statements':uncovered, 'excluded_regions':excluded,
            'unparsed_areas':unparsed, 'limitations':['English finite grammar; unknown phrasing may be missed.',
            'Only value, diff and pct_change; no full-document factual verification.']}
