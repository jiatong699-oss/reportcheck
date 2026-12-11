"""Conservative Chinese (simplified and traditional) grammar. Same claim schema as the English extractor;
unrecognized semantics remain unresolved. Verification itself is language independent."""
import re
from .common import utf16

# Number + optional Chinese magnitude + optional percent / percentage points + optional currency word.
ZH_NUMBER = re.compile(
    r'(?<![\d.,])[+\-−]?(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+(?=\s*[^\s\d])|\d+)(?:\.\d+)?'
    r'(?:\s*(?:萬億|万亿|千億|千亿|億|亿|千萬|千万|百萬|百万|萬|万))?'
    r'(?:\s*(?:個百分點|个百分点|百分點|百分点|%|％))?'
    r'(?:\s*(?:美元|港元|港幣|港币|人民幣|人民币|歐元|欧元|英鎊|英镑|日圓|日元|澳門元|澳门元|元))?')
SENTENCE = re.compile(r'[^。！？!?\n]+[。！？!?]?')
CLAUSE_BREAK = re.compile(r'[，,；;：:]')
CHANGE = re.compile(r'上升|上漲|上涨|增長|增长|增加|提高|回升|擴大|扩大|攀升|下降|下跌|減少|减少|回落|降低|收窄|縮小|缩小|微升|微跌|微降|升幅|跌幅|增幅|降幅|增速')
NEGATIVE = re.compile(r'下降|下跌|減少|减少|回落|降低|收窄|縮小|缩小|微跌|微降|跌幅|降幅')
# Immediately before a number these make it a level ("为", "达到", "升至", "六月的").
VALUE_MARKER = re.compile(r'(?:為|为|達到|达到|達|达|是|錄得|录得|升至|降至|增至|減至|减至|至|到|的|約為|约为)\s*$')
FROM_MARKER = re.compile(r'(?:由|從|从)\s*$')
PERIOD_AFTER = re.compile(r'\s*(?:年|月|日|號|号|季|週|周|時|时|歲|岁|點|点(?!\d))')
DURATION_AFTER = re.compile(r'\s*(?:個月|个月|年來|年来|年間|年间|天|小時|小时)')
REFERENCE_BEFORE = re.compile(r'(?:第|表|圖|图|附表|附錄|附录|圖表|图表)\s*$')
QUAL_BEFORE = [('大約', 'approx'), ('大约', 'approx'), ('約為', 'approx'), ('约为', 'approx'), ('約', 'approx'), ('约', 'approx'),
               ('將近', 'unsupported'), ('将近', 'unsupported'), ('接近', 'unsupported'), ('近', 'unsupported'),
               ('超過', 'gt'), ('超过', 'gt'), ('逾', 'gt'), ('多於', 'gt'), ('多于', 'gt'), ('高於', 'gt'), ('高于', 'gt'),
               ('不足', 'lt'), ('少於', 'lt'), ('少于', 'lt'), ('低於', 'lt'), ('低于', 'lt'), ('至少', 'gte'), ('最多', 'lte')]
QUAL_AFTER = [('左右', 'approx'), ('上下', 'approx'), ('以上', 'gte'), ('以下', 'lte'), ('多', 'unsupported')]
RANGE_AFTER = re.compile(r'\s*(?:至|到|－|—|–|~|～|-)\s*[+\-−]?\d')
UNSUPPORTED = re.compile(r'倍|翻番|翻一番|最高|最低|平均|合計|合计|總計|总计|排名|佔|占比|比重|首[一二三四五六七八九十]+個?个?月')
NEGATION = re.compile(r'並非|并非|不是|沒有|没有|未有')

LIMITATIONS = ['Chinese finite grammar (simplified and traditional); unknown phrasing may be missed.',
               'Only value, diff and pct_change; relative periods (同比, 上年同期, 同期) are left unresolved.']


def is_chinese(text):
    cjk = len(re.findall(r'[一-鿿]', text))
    latin = len(re.findall(r'[A-Za-z]', text))
    return cjk >= 10 and cjk > 0.5 * latin


def find_all(term, text):
    """Positions of a selector name; CJK names have no word boundaries."""
    if re.search(r'[一-鿿]', term):
        return [m.start() for m in re.finditer(re.escape(term), text)]
    return [m.start() for m in re.finditer(r'(?<![A-Za-z0-9])' + re.escape(term) + r'(?![A-Za-z0-9])', text, re.I)]


def _clause(raw, a, b):
    start, end = 0, len(raw)
    for m in CLAUSE_BREAK.finditer(raw):
        if m.end() <= a:
            start = m.end()
        elif m.start() >= b:
            end = m.start()
            break
    return start, end


def _segments(text):
    fence = None
    for line in re.finditer(r'[^\n]*(?:\n|$)', text):
        raw = line[0]
        if not raw:
            continue
        if re.match(r'\s*(`{3,}|~{3,})', raw):
            fence = None if fence else 'code'
            yield {'text': raw, 'start': line.start(), 'skip': 'code_block'}
            continue
        if fence or ('|' in raw and re.match(r'^\s*\|?.+\|', raw)):
            yield {'text': raw, 'start': line.start(), 'skip': 'code_block' if fence else 'markdown_table'}
            continue
        for s in SENTENCE.finditer(raw):
            if s[0].strip():
                yield {'text': s[0], 'start': line.start() + s.start()}


def extract_zh(text, data, contract):
    candidates, claims, uncovered, excluded, unparsed = [], [], [], [], []
    selectors = [(c, v) for c in contract['columns'] if c['role'] in {'entity', 'time'}
                 for v in dict.fromkeys(r['values'][c['name']] for r in data['rows'])]
    parts = list(_segments(text))
    for group, seg in enumerate(parts, 1):
        raw, start = seg['text'], seg['start']
        loc = lambda a, b: {'start': utf16(text, start + a), 'end': utf16(text, start + b), 'unit': 'utf16'}
        if seg.get('skip'):
            excluded.append({'reason': seg['skip'], 'start': utf16(text, start), 'end': utf16(text, start + len(raw))})
            continue
        unsupported = UNSUPPORTED.search(raw)
        if unsupported:
            uncovered.append({'id': f'u{len(uncovered)+1}', 'text': raw.strip(), 'family': 'multiple' if re.search('倍|翻', unsupported[0]) else 'aggregate',
                              'reason': 'unsupported_operation', 'location': {'start': utf16(text, start), 'end': utf16(text, start + len(raw))}})
        known = []
        for col, value in selectors:
            for name in [value] + col.get('value_aliases', {}).get(value, []):
                known += [(p, p + len(name), col['role']) for p in find_all(name, raw)]
        numeric = list(ZH_NUMBER.finditer(raw))
        ranges = []
        for left, right in zip(numeric, numeric[1:]):
            prefix = raw[:left.start()].rstrip()
            between = raw[left.end():right.start()]
            if re.fullmatch(r'\s*(?:至|到|－|—|–|~|～|-)\s*', between) and not FROM_MARKER.search(prefix) and not re.search('(?:'+CHANGE.pattern+r')\s*$',prefix):
                ranges.append((left.start(),right.end()))
        for m in numeric:
            a, b = m.span()
            literal = m[0].strip()
            b = a + len(m[0].rstrip())
            cid = f'n{len(candidates)+1}'
            cand = {'candidate_id': cid, 'literal': literal, 'location': loc(a, b), 'claim_ids': []}
            candidates.append(cand)
            role = next((r for x, y, r in known if x <= a and b <= y), None)
            before, after = raw[:a], raw[b:]
            if role:
                cand.update(disposition='excluded', reason=role); continue
            if re.fullmatch(r'\d+', literal) and PERIOD_AFTER.match(after):
                cand.update(disposition='excluded', reason='period_or_identifier'); continue
            if re.fullmatch(r'\d+', literal) and DURATION_AFTER.match(after):
                cand.update(disposition='excluded', reason='duration'); continue
            if REFERENCE_BEFORE.search(before):
                cand.update(disposition='excluded', reason='reference'); continue
            if unsupported:
                cand.update(disposition='uncovered', uncovered_id=uncovered[-1]['id']); continue
            cs, ce = _clause(raw, a, b)
            clause, clause_prefix = raw[cs:ce], raw[cs:a].lstrip()
            qualifier = next(((w, k) for w, k in QUAL_BEFORE if before.rstrip().endswith(w)), None) \
                or next(((w, k) for w, k in QUAL_AFTER if after.lstrip().startswith(w)), ('', 'eq'))
            operation, direction = 'value', None
            if CHANGE.search(clause) and not VALUE_MARKER.search(clause_prefix.rstrip()) and not FROM_MARKER.search(clause_prefix.rstrip()):
                operation = 'pct_change' if re.search(r'%|％', literal) else 'diff'
                direction = 'decrease' if NEGATIVE.search(clause) else 'increase'
            claim = {'claim_id': f'c{len(claims)+1}', 'group_id': f'g{group}', 'candidate_id': cid, 'literal': literal,
                     'location': cand['location'], 'sentence': raw.strip(), 'context': raw.strip(), 'clause': clause.strip(),
                     'clause_prefix': clause_prefix, 'local_prefix': before.rstrip(), 'lang': 'zh',
                     'operation_hint': operation, 'direction': direction,
                     'comparator': qualifier[1] if qualifier[1] in {'gt', 'gte', 'lt', 'lte'} else 'eq',
                     'approximation': 'approx' if qualifier[1] == 'approx' else 'none',
                     'parse_reason': 'unsupported_qualifier' if qualifier[1] == 'unsupported' else None}
            if NEGATION.search(clause):
                claim['parse_reason'] = 'unsupported_negation_scope'
            # "微升0.1個百分點至3.9%" is a change "by X to Y", not a range (like English "by 0.1ppt to 4.7%").
            if RANGE_AFTER.match(after) and not FROM_MARKER.search(clause_prefix.rstrip()) \
                    and not re.search('(?:' + CHANGE.pattern + r')\s*$', clause_prefix.rstrip()):
                claim['parse_reason'] = 'unsupported_range_scope'
            if re.search(r'\d\s*(?:至|到|－|—|–|~|～)\s*$', before) and not re.search(r'(?:由|從|从)[^，。]*\d[^，。]*(?:至|到)\s*$', before):
                claim['parse_reason'] = 'unsupported_range_scope'
            if any(x<=a and b<=y for x,y in ranges):
                claim['parse_reason']='unsupported_range_scope'
            neighbors = [p for p in reversed(parts[:group-1]) if not p.get('skip') and p['text'].strip()] or \
                        [p for p in parts[group:] if not p.get('skip') and p['text'].strip()]
            claim['neighbor_sentence'] = neighbors[0]['text'].strip() if neighbors else ''
            cand.update(disposition='claim', claim_ids=[claim['claim_id']])
            claims.append(claim)
    return {'candidates': candidates, 'claims': claims, 'uncovered_statements': uncovered, 'excluded_regions': excluded,
            'unparsed_areas': unparsed, 'limitations': LIMITATIONS}
