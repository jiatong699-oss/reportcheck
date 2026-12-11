"""Independent human enumeration of whole reports. No extractor or model imports."""
import re
import sys
from pathlib import Path

from .common import CheckError, atomic_write, canonical, digest, read_json, utf16, codepoint
from .contracts import validate
from .parser import dataset
from .interactive_review import Prompts, StopReview, SkipReview, display, show_material, build_resolution
from .resolver import validate_resolution

# Intentionally broad: years and digits inside names remain human decisions.
NUMBER = re.compile(r'(?:\([−+\-]?\s*[$€£¥]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+\-]?\d+)?\s*(?:bn|million|billion|thousand|[kKM])?\s*%?\)|(?<![\d])[+\-−]?[$€£¥]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+\-]?\d+)?(?:\s*(?:bn|million|billion|thousand|[kKM]))?\s*%?|\d+(?:\.\d+)?)')
REASONS = [('年份/期间', 'period'), ('编号', 'identifier'), ('名称的一部分', 'name_part'), ('其他', 'other')]


def sentences(text):
    """Display segmentation only. Never filter sentences by numeric predictions."""
    result = []
    start = 0
    for match in re.finditer(r'[.!?。！？](?=\s|$)|\n+', text):
        end = match.end()
        if text[start:end].strip():
            result.append((start, end))
        start = end
    if text[start:].strip():
        result.append((start, len(text)))
    return result


def literal_at(text, span):
    if not isinstance(span, dict) or set(span) != {'start', 'end'}:
        raise CheckError('annotation_span_invalid')
    a, b = span['start'], span['end']
    if type(a) is not int or type(b) is not int or not 0 <= a < b <= utf16(text, len(text)):
        raise CheckError('annotation_span_invalid')
    return text[codepoint(text, a):codepoint(text, b)]


def item(text, a, b, sentence, manual=False):
    span = {'start': utf16(text, a), 'end': utf16(text, b)}
    literal = text[a:b]
    if literal_at(text, span) != literal:
        raise CheckError('annotation_slice_mismatch')
    return {'id': f's{sentence+1}-{span["start"]}-{span["end"]}', 'sentence': sentence,
            'literal': literal, 'span': span, 'manual': manual, 'decision': None}


def candidates(text):
    result = []
    for i, (start, end) in enumerate(sentences(text)):
        for match in NUMBER.finditer(text[start:end]):
            a, b = start + match.start(), start + match.end()
            while b > a and text[b-1].isspace():
                b -= 1
            result.append(item(text, a, b, i))
    return result


def prepare(data_path, report_path, contract_path, out, report_id='report', source_group='unassigned'):
    out = Path(out)
    if out.exists():
        raise CheckError('output_exists')
    raw = Path(data_path).read_bytes()
    contract = read_json(contract_path)
    validate(contract, dataset(raw))
    report = Path(report_path).read_bytes()
    text = report.decode('utf-8-sig')
    if not text.strip() or len(report) > 2*1024*1024:
        raise CheckError('report_size_invalid')
    files = {'data.csv': raw, 'report.md': report, 'contract.json': canonical(contract)}
    out.mkdir(parents=True)
    for name, content in files.items():
        atomic_write(out/name, content)
    atomic_write(out/'report-source.json', canonical({'schema_version': 'report-annotation-v1',
        'report_id': report_id, 'source_group': source_group,
        'files': {name: digest(content) for name, content in files.items()}}))
    atomic_write(out/'annotations.json', canonical({'items': candidates(text), 'sentences_done': []}))
    return status(out)


def load(packet):
    packet = Path(packet)
    lock = read_json(packet/'report-source.json')
    if lock.get('schema_version') != 'report-annotation-v1' or set(lock['files']) != {'data.csv', 'report.md', 'contract.json'}:
        raise CheckError('report_annotation_manifest_invalid')
    for name, sha in lock['files'].items():
        if digest((packet/name).read_bytes()) != sha:
            raise CheckError('report_annotation_source_changed')
    text = (packet/'report.md').read_bytes().decode('utf-8-sig')
    data, contract = dataset((packet/'data.csv').read_bytes()), read_json(packet/'contract.json')
    validate(contract, data)
    state = read_json(packet/'annotations.json')
    spans, ids = set(), set()
    sents = sentences(text)
    original = {v['id']: v for v in candidates(text)}
    for row in state['items']:
        if row['id'] in ids or (row['span']['start'], row['span']['end']) in spans:
            raise CheckError('annotation_duplicate_span')
        ids.add(row['id']); spans.add((row['span']['start'], row['span']['end']))
        if literal_at(text, row['span']) != row['literal'] or not 0 <= row['sentence'] < len(sents):
            raise CheckError('annotation_slice_mismatch')
        a, b = sents[row['sentence']]
        if not utf16(text,a) <= row['span']['start'] < row['span']['end'] <= utf16(text,b):
            raise CheckError('annotation_sentence_mismatch')
        if not row['manual'] and any(row[k] != original.get(row['id'], {}).get(k) for k in ('span','literal','sentence')):
            raise CheckError('annotation_candidates_changed')
        if row['decision'] is None:
            continue
        if not row.get('notes', '').strip() or not row.get('reviewer', '').strip():
            raise CheckError('annotation_incomplete')
        if row['decision'] == 'exclude':
            if row.get('reason') not in {v for _, v in REASONS}:
                raise CheckError('annotation_exclusion_reason_required')
        elif row['decision'] == 'claim':
            if row.get('label') not in {'match','mismatch','unresolved'}:
                raise CheckError('annotation_label_invalid')
            if row['label'] == 'unresolved':
                if row.get('resolution') is not None:
                    raise CheckError('unresolved_resolution_must_be_null')
            else:
                validate_resolution(row['resolution'], data, contract)
        else:
            raise CheckError('annotation_decision_invalid')
    if not set(original) <= ids:
        raise CheckError('annotation_candidates_missing')
    done = state['sentences_done']
    if len(done) != len(set(done)) or any(type(i) is not int or not 0 <= i < len(sents) for i in done):
        raise CheckError('annotation_sentence_invalid')
    if any(r['decision'] is None and r['sentence'] in done for r in state['items']):
        raise CheckError('annotation_sentence_incomplete')
    return lock, text, data, contract, state


def status(packet):
    _, text, _, _, state = load(packet)
    return {'total':len(state['items']), 'reviewed':sum(r['decision'] is not None for r in state['items']),
            'pending':[r['id'] for r in state['items'] if r['decision'] is None], 'errors':[],
            'sentences_done':len(state['sentences_done']), 'sentences_total':len(sentences(text)),
            'complete':len(state['sentences_done']) == len(sentences(text)), 'kappa':None}


def annotate(packet, redo=None, input_fn=None, output=None):
    packet = Path(packet)
    lock, text, data, contract, state = load(packet)
    ui = Prompts(input_fn or input, output or sys.stderr)
    path = packet/'annotations.json'
    snapshot = path.read_bytes()
    source_snapshot = (packet/'report-source.json').read_bytes()
    if redo is not None and redo not in {r['id'] for r in state['items']}:
        raise CheckError('review_target_unknown')
    reviewers = {r['reviewer'] for r in state['items'] if r.get('reviewer')}
    default = next(iter(reviewers)) if len(reviewers) == 1 else ''
    reviewer = None
    saved = 0

    def save():
        nonlocal snapshot, saved
        if path.read_bytes() != snapshot or (packet/'report-source.json').read_bytes() != source_snapshot:
            raise CheckError('annotation_changed_during_review')
        load(packet)  # Source hashes and prior state checked again, no prediction.
        snapshot = canonical(state)
        atomic_write(path, snapshot)
        saved += 1

    def review(row):
        nonlocal reviewer
        ui.show('目标：' + display(row['id']) + ' ' + display(row['literal']) + ' ' + str(row['span']))
        choice = ui.choose('这是数字说法还是应排除的数字？', [('说法', 'claim'), ('排除', 'exclude')])
        answer = {k:row[k] for k in ('id','literal','span','sentence','manual')}
        answer['decision'] = choice
        if choice == 'exclude':
            answer['reason'] = ui.choose('排除理由类别（无默认值）：', REASONS)
        else:
            while True:
                answer['label'] = ui.choose('标签（由你独立判断）：', [(v,v) for v in ('match','mismatch','unresolved')])
                try:
                    answer['resolution'] = None if answer['label'] == 'unresolved' else build_resolution(ui,data,contract)
                    break
                except CheckError as exc:
                    ui.show('对应不唯一或非法，请重新选择：' + exc.code)
        answer['notes'] = ui.notes('notes：独立计算/歧义理由，或排除的文字说明（必填）：')
        if reviewer is None:
            reviewer = ui.required('reviewer：' + (f'回车沿用 {display(default)}' if default else '实际复核者'),default)
        answer['reviewer'] = reviewer
        return answer

    sents = sentences(text)
    ui.show('逐句人工枚举；没有草稿或工具预测。n 确认本句检查完成，m 手动补漏，:quit 退出。')
    try:
        for number, (a,b) in enumerate(sents):
            if redo is None and number in state['sentences_done']:
                continue
            if redo and not any(r['id'] == redo and r['sentence'] == number for r in state['items']):
                continue
            previous = text[slice(*sents[number-1])] if number else '（无）'
            after = text[slice(*sents[number+1])] if number+1 < len(sents) else '（无）'
            show_material(ui, {'id':f's{number+1}','report':text[a:b], 'adjacent_sentence':previous},data,contract)
            ui.show('下一句：' + display(after))
            while True:
                rows = [r for r in state['items'] if r['sentence'] == number]
                for i,r in enumerate(rows,1):
                    # Never expose even previously saved labels/resolutions/notes.
                    ui.show(f'{i}. {display(r["literal"])} [{r["span"]["start"]},{r["span"]["end"]}) ID={r["id"]} ' + ('已填写' if r['decision'] else '待填写'))
                try:
                    command = str(next(i for i,r in enumerate(rows,1) if r['id'] == redo)) if redo else ui.ask('选数字编号 / m 手动补漏 / n 本句完成：')
                    if command == 'n':
                        if any(r['decision'] is None for r in rows):
                            ui.show('仍有待填写数字。'); continue
                        state['sentences_done'].append(number); save(); break
                    if command == 'm':
                        literal = ui.required('输入本句中漏掉的字面量：')
                        offsets = [m.start() for m in re.finditer('(?='+re.escape(literal)+')',text[a:b])]
                        if not offsets:
                            ui.show('原句未找到该字面量。'); continue
                        start = ui.choose('选择第几次出现（按原文位置）：', [(f'{i+1}: UTF-16 {utf16(text,a+x)}',a+x) for i,x in enumerate(offsets)])
                        row = item(text,start,start+len(literal),number,True)
                        if any(r['span'] == row['span'] for r in state['items']):
                            ui.show('此位置已在列表中，请选择原编号。'); continue
                        state['items'].append(review(row)); save(); continue
                    if not command.isascii() or not command.isdigit() or not 1 <= int(command) <= len(rows):
                        ui.show('无效编号，请重试。'); continue
                    row = rows[int(command)-1]
                    if row['decision'] is not None and not redo:
                        ui.show('已填写项请退出后用 --redo ID 重做。'); continue
                    answer = review(row)
                    state['items'] = [answer if r['id'] == row['id'] else r for r in state['items']]
                    save()
                    if redo:
                        break
                except SkipReview:
                    ui.show('本条未改动。')
                    if redo:
                        break
    except StopReview:
        ui.show('已退出；完整条目已保存，未完成回答未写入。')
    return {**status(packet), 'saved_this_session':saved}


def freeze(packet,out):
    packet,out = Path(packet),Path(out)
    if not status(packet)['complete']:
        raise CheckError('human_review_incomplete')
    lock,text,_,_,state = load(packet)
    if out.exists():
        raise CheckError('output_exists')
    gold = []
    for row in state['items']:
        if row['decision'] != 'claim':
            continue
        gold.append({'target_id':lock['report_id']+':'+row['id'],'report_id':lock['report_id'],'span':row['span'],'literal':row['literal'],
                     'label':row['label'],'resolution':row['resolution'],
                     'semantics':row['resolution']['operation'] if row['resolution'] else None,
                     'source_group':lock['source_group'],'review_status':'human_reviewed',
                     'reviewer':row['reviewer'],'rationale':row['notes']})
    out.mkdir(parents=True)
    for name in (*lock['files'],'annotations.json','report-source.json'):
        atomic_write(out/name,(packet/name).read_bytes())
    atomic_write(out/'gold.json',canonical(gold))
    from .reproducibility import engine_identity
    manifest = {'engine':engine_identity(),'schema_version':'report-evaluation-v1','gold':'gold.json','annotation_level':'single_annotator_provisional',
                'author_visible_test':True,'natural_ai_reports':0,'provenance':'human_attested_source_provenance_requires_registration',
                'public_api_approved':False,'baseline_full_data_approved':False,'pii_reviewed':False,
                'cases':[{'id':lock['report_id'],'data':'data.csv','report':'report.md','contract':'contract.json','split':'test','source_group':lock['source_group']}],
                'files':{p.name:digest(p.read_bytes()) for p in out.iterdir() if p.is_file()}}
    atomic_write(out/'manifest.json',canonical(manifest))
    return {'manifest':str(out/'manifest.json'),'reviewed':len(gold),'status':'frozen_human_attestation'}
