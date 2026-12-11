"""Human-only, resumable annotation. Never call a verifier or show draft answers."""
import csv
import io
import json
import sys
from pathlib import Path

from .common import CheckError, atomic_write
from .gold_review import FIELDS, load_reviews, material, validate_packet
from .resolver import validate_resolution


class StopReview(Exception):
    pass


class SkipReview(Exception):
    pass


def display(value):
    # Source text is untrusted, including terminal escape sequences.
    return json.dumps(str(value), ensure_ascii=False)[1:-1]


class Prompts:
    def __init__(self, input_fn, output):
        self.input = input_fn
        self.output = output

    def show(self, text):
        print(text, file=self.output)

    def ask(self, prompt):
        self.show(prompt)
        try:
            value = self.input('> ').strip()
        except (EOFError, KeyboardInterrupt):
            raise StopReview() from None
        if value.lower() in {':quit', '退出'}:
            raise StopReview()
        if value.lower() in {':skip', '跳过'}:
            raise SkipReview()
        return value

    def required(self, prompt, default=''):
        while True:
            value = self.ask(prompt) or default
            if value:
                return value
            self.show('不能为空，请重新输入。')

    def notes(self, prompt):
        while True:
            value = self.required(prompt)
            if len(value) >= 10:
                return value
            self.show('notes 少于 10 个字符，仅提醒确认，不评价内容。')
            answer = self.ask('回车确认保留；输入 edit 重新填写：')
            if answer.lower() != 'edit':
                return value

    def choose(self, title, choices, optional=False, disabled=None):
        if not choices:
            raise CheckError('review_no_candidate_options')
        disabled = set(disabled or ())
        while True:
            self.show(title)
            for index, (label, _) in enumerate(choices, 1):
                self.show(f'{index}. {display(label)}')
            if optional:
                self.show('0. 不添加此筛选条件')
            answer = self.ask('输入编号（:skip 跳过本条，:quit 退出）：')
            if optional and answer == '0':
                return None
            if not answer.isascii() or not answer.isdigit():
                self.show('请输入编号，例如 1')
                continue
            index = int(answer)
            if index in disabled:
                self.show('该项已选为 base，不能同时作为 end。请重新选择。')
                continue
            if 1 <= index <= len(choices):
                return choices[index - 1][1]
            self.show('无效编号，请重新选择。')


def show_material(ui, case, data, contract):
    ui.show('\n编号：' + display(case['id']))
    ui.show('原句：' + display(case['report']))
    ui.show('相邻句：' + display(case.get('adjacent_sentence', case.get('neighbor_sentence', '（未提供）'))))
    ui.show('源数据（完整表，未筛选）：')
    matrix = [[display(c) for c in data['headers']]]
    matrix += [[display(row['values'][c]) for c in data['headers']] for row in data['rows']]
    widths = [max(len(row[i]) for row in matrix) for i in range(len(data['headers']))]
    for index, row in enumerate(matrix):
        ui.show(' | '.join(value.ljust(width) for value, width in zip(row, widths)))
        if index == 0:
            ui.show('-+-'.join('-' * width for width in widths))
    ui.show('列契约：')
    for col in contract['columns']:
        ui.show(f"{display(col['name'])}: role={display(col['role'])}, "
                f"unit={display(col.get('unit', '未声明'))}, "
                f"scale={display(col.get('input_scale', col.get('scale', '未声明')))}, "
                f"rounding={display(col.get('rounding_convention', '未声明'))}")


def selector(ui, column, data, title, optional=False, exclude=None):
    values = list(dict.fromkeys(row['values'][column['name']] for row in data['rows']))
    choices = [(v + ('（已选为 base）' if v == exclude else ''),
                {'column': column['column_id'], 'equals': 'val:' + v}) for v in values]
    disabled = {i for i, v in enumerate(values, 1) if v == exclude}
    return ui.choose(title + ' / ' + display(column['name']), choices, optional, disabled)


def build_resolution(ui, data, contract):
    columns = contract['columns']
    operation = ui.choose('运算：', [(v, v) for v in ('value', 'diff', 'pct_change')])
    metric = ui.choose('指标列：', [(c['name'], c['column_id']) for c in columns if c['role'] == 'metric'])
    result = {'operation': operation, 'metric': metric, 'filters': []}
    for col in columns:
        if col['role'] == 'entity':
            ref = selector(ui, col, data, '实体筛选（多个列条件为 AND）', optional=True)
            if ref:
                result['filters'].append(ref)
    times = [c for c in columns if c['role'] == 'time']
    change_column = None
    if operation != 'value':
        if len(times) == 1:
            change_column = times[0]
            ui.show('变化所用期间列只有一个选项，自动选择：' + display(change_column['name']))
        else:
            change_column = ui.choose('变化所用期间列：', [(c['name'], c) for c in times])
        result['base'] = selector(ui, change_column, data, '起始期间 base')
        result['end'] = selector(ui, change_column, data, '结束期间 end', exclude=result['base']['equals'][4:])
    for col in times:
        if col != change_column:
            ref = selector(ui, col, data, '期间筛选', optional=True)
            if ref:
                result['filters'].append(ref)
    validate_resolution(result, data, contract)
    # Only check that the chosen references identify source records; no arithmetic
    # or prediction is used to suggest or correct a human's label.
    by_id = {c['column_id']: c['name'] for c in columns}
    for extra in ([[]] if operation == 'value' else [[result['base']], [result['end']]]):
        refs = result['filters'] + extra
        count = sum(all(row['values'][by_id[r['column']]] == r['equals'][4:] for r in refs) for row in data['rows'])
        if count != 1:
            raise CheckError('review_selection_not_unique')
    return result


def interactive(packet, redo=None, input_fn=None, output=None):
    packet = Path(packet)
    ui = Prompts(input_fn or input, output or sys.stderr)
    status, reviewed, manifest, _ = load_reviews(packet)
    _, _, plans = material(packet / 'source' / 'manifest.json')
    cases = {c['id']: c for c in manifest['cases']}
    if redo is not None and redo not in cases:
        raise CheckError('review_target_unknown')
    path = packet / 'annotation.csv'
    snapshot = path.read_bytes()
    rows = list(csv.DictReader(io.StringIO(snapshot.decode('utf-8-sig'), newline='')))
    completed = {r['target_id'] for r in reviewed}
    previous = {r['reviewer'] for r in reviewed}
    default_reviewer = next(iter(previous)) if len(previous) == 1 else ''
    reviewer = None
    saved = 0
    ui.show('独立人工复核；不会展示建议答案。每条保存后可退出续做。:skip 跳过，:quit 退出。')
    try:
        for row in rows:
            key = row['target_id']
            if (redo is not None and key != redo) or (redo is None and key in completed):
                continue
            try:
                data, contract = plans[key]
                show_material(ui, cases[key], data, contract)
                while True:
                    label = ui.ask('标签：1 match / 2 mismatch / 3 unresolved / 4 跳过 / 5 退出')
                    label = {'1': 'match', '2': 'mismatch', '3': 'unresolved', '4': 'skip', '5': 'quit'}.get(label, label)
                    if label in {'skip', 's'}:
                        raise SkipReview()
                    if label in {'quit', 'q'}:
                        raise StopReview()
                    if label not in {'match', 'mismatch', 'unresolved'}:
                        ui.show('无效标签，请重新输入。')
                        continue
                    try:
                        resolution = None if label == 'unresolved' else build_resolution(ui, data, contract)
                    except CheckError as exc:
                        ui.show('所选对应不能唯一定位数据：' + exc.code + '。请重新选择标签/对应，或标 unresolved。')
                        continue
                    break
                notes = ui.notes('notes：填写独立计算过程或歧义理由（必填）：')
                if reviewer is None:
                    suffix = f'（回车沿用 {display(default_reviewer)}）' if default_reviewer else ''
                    reviewer = ui.required('reviewer：实际复核者名字或稳定代号' + suffix, default_reviewer)
                if path.read_bytes() != snapshot:
                    raise CheckError('annotation_changed_during_review')
                # Verify source integrity again before committing one completed row.
                load_reviews(packet)
                updated = {**row, 'reviewed_label': label,
                           'reviewed_resolution': json.dumps(resolution, ensure_ascii=False, separators=(',', ':')),
                           'reviewer': reviewer, 'notes': notes}
                new_rows = [updated if r['target_id'] == key else r for r in rows]
                stream = io.StringIO(newline='')
                writer = csv.DictWriter(stream, fieldnames=FIELDS, lineterminator='\n')
                writer.writeheader()
                writer.writerows(new_rows)
                snapshot = stream.getvalue().encode('utf-8')
                atomic_write(path, snapshot)
                row.update(updated)
                saved += 1
                ui.show('已保存：' + display(key))
            except SkipReview:
                ui.show('本条未改动。')
    except StopReview:
        ui.show('已退出；当前未完成条目未写入，之前保存的条目已保留。')
    return {**validate_packet(packet), 'saved_this_session': saved}
