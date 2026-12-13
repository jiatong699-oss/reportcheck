"""The tables to search and the labelled numbers to search for.

Tables: the 5 made-up tables of bench/mvp-reports, the 11 official releases of bench/realworld and the 4 public
tables of bench/natural, 20 in all. Each number knows the table it came from and the rows it needs:
- bench/mvp-reports: the 45 numbers whose label has a resolution (table, column and filters labelled by hand);
- bench/realworld: the 17 anchors (the table is the release's own; the rows are the cells the engine reads);
- the 44 changed copies of those anchors in bench/realworld/mutations.json: same sentence, a different number.
Standard library only, so the checks can run without the experiment's packages.
"""

import csv
import io
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BENCH = ROOT / 'bench'
TOY = ['sales', 'service', 'energy', 'education', 'operations']
NATURAL = ['co2', 'ch4', 'n2o', 'bls-labor']
VALUES_SHOWN = 30  # distinct values of a label column put on a table's card


@dataclass
class Table:
    id: str
    title: str
    about: str
    headers: list[str]
    rows: list[list[str]]
    columns: dict[str, str] = field(default_factory=dict)  # name -> role, unit and other names

    def card(self) -> str:
        """What a reader needs to tell this table apart: what it is, its columns, and the labels its rows carry."""
        lines = [f'Table {self.id}: {self.title}']
        if self.about:
            lines.append(self.about)
        for i, h in enumerate(self.headers):
            text = f'- {h}' + (f' ({self.columns[h]})' if self.columns.get(h) else '')
            if 'metric' not in self.columns.get(h, ''):
                seen = list(dict.fromkeys(r[i] for r in self.rows if i < len(r)))
                more = len(seen) - VALUES_SHOWN
                text += ': ' + ', '.join(seen[:VALUES_SHOWN]) + (f' and {more} more' if more > 0 else '')
            lines.append(text)
        return '\n'.join(lines)

    def row_text(self, k: int) -> str:
        """One row with the table's title in front, so a row still says where it comes from."""
        return f'{self.title} | ' + '; '.join(f'{h}: {v}' for h, v in zip(self.headers, self.rows[k]))


@dataclass
class Question:
    id: str
    source: str  # toy, real or changed
    language: str
    sentence: str
    number: str
    table: str
    rows: list[int]  # row indexes the number needs; empty when only the table is known
    label: str  # match or mismatch: whether the number in the sentence is the one in the data
    resolution: dict | None = None  # metric column and filters, where known


def _read(path: Path) -> tuple[list[str], list[list[str]]]:
    rows = list(csv.reader(io.StringIO(path.read_text('utf-8-sig'))))
    return rows[0], [r for r in rows[1:] if any(c.strip() for c in r)]


def _describe(col: dict) -> str:
    bits = [col.get('role', '')]
    if col.get('unit') and col['unit'] != '1':
        bits.append(col['unit'])
    names = [a for a in col.get('aliases', []) if a != col.get('name')]
    if names:
        bits.append('also: ' + ', '.join(names))
    return '; '.join(b for b in bits if b)


def _natural_notes() -> dict[str, str]:
    notes = {}
    for line in (BENCH / 'natural/README.md').read_text('utf-8').splitlines():
        m = re.match(r'\|\s*`([\w-]+)\.csv`\s*\|\s*([^|]+)\|', line)
        if m:
            notes[m.group(1)] = m.group(2).strip()
    return notes


def tables() -> list[Table]:
    out = []
    for name in TOY:
        headers, rows = _read(BENCH / f'mvp-reports/{name}.csv')
        contract = json.loads((BENCH / f'mvp-reports/{name}.contract.json').read_text('utf-8'))
        cols = {c['name']: _describe(c) for c in contract['columns']}
        out.append(Table(f'mvp/{name}', f'{name} by region and quarter (made up)', '', headers, rows, cols))
    manifest = json.loads((BENCH / 'realworld/manifest.json').read_text('utf-8'))
    for case in manifest['cases']:
        folder = BENCH / 'realworld' / case['id']
        meta = json.loads((folder / 'meta.json').read_text('utf-8'))
        headers, rows = _read(folder / 'data.csv')
        cols = {h: _describe({'name': h, **meta['columns'].get(h, {})}) for h in headers}
        out.append(Table(f'realworld/{case["id"]}', meta['source'], meta.get('data_note', ''), headers, rows, cols))
    notes = _natural_notes()
    for name in NATURAL:
        headers, rows = _read(BENCH / f'natural/{name}.csv')
        contract = json.loads((BENCH / f'natural/{name}.contract.json').read_text('utf-8'))
        cols = {c['name']: _describe(c) for c in contract['columns']}
        out.append(Table(f'natural/{name}', notes.get(name, name), '', headers, rows, cols))
    return out


_SENTENCE_END = re.compile(r'(?<=[.!?。！？；;])\s+|(?<=[。！？；])')


def sentence_at(text: str, start: int, end: int) -> str:
    """The sentence holding text[start:end]: its line, cut at sentence ends when the line is long."""
    a = text.rfind('\n', 0, start) + 1
    b = text.find('\n', end)
    line = text[a : b if b >= 0 else len(text)]
    pos = 0
    for part in _SENTENCE_END.split(line):
        at = line.find(part, pos)
        if at <= start - a < at + len(part) + 1:
            return part.strip(' -*#\t')
        pos = at + len(part)
    return line.strip(' -*#\t')


def _plain(ref: str) -> str:
    return ref.split(':', 1)[1] if ':' in ref else ref


def _matching(table: Table, conditions: list[dict]) -> list[int]:
    cols = [(table.headers.index(_plain(c['column'])), _plain(c['equals'])) for c in conditions]
    return [k for k, r in enumerate(table.rows) if all(r[i] == v for i, v in cols)]


def _toy(by_id: dict[str, Table]) -> list[Question]:
    out = []
    for g in json.loads((BENCH / 'mvp-reports/gold.draft.json').read_text('utf-8')):
        res = g.get('resolution')
        if not res:
            continue
        table = by_id[f'mvp/{g["source_group"]}']
        text = (BENCH / f'mvp-reports/{g["report_id"]}.md').read_text('utf-8')
        rows = sorted(
            {k for part in ('base', 'end') if part in res for k in _matching(table, res['filters'] + [res[part]])}
            if 'base' in res
            else set(_matching(table, res['filters']))
        )
        out.append(
            Question(
                f'{g["report_id"]}/{g["target_id"]}',
                'toy',
                'en',
                sentence_at(text, g['span']['start'], g['span']['end']),
                g['literal'],
                table.id,
                rows,
                'match' if g['label'] == 'match' else 'mismatch',
                res,
            )
        )
    return out


def _utf16(text: str, start: int, end: int) -> tuple[int, int]:
    """Locations in bench/realworld count UTF-16 code units; these are the Python string positions."""
    raw = text.encode('utf-16-le')
    return len(raw[: 2 * start].decode('utf-16-le')), len(raw[: 2 * end].decode('utf-16-le'))


def _real(by_id: dict[str, Table]) -> list[Question]:
    import sys

    sys.path.insert(0, str(ROOT))
    from reportcheck.engine import check
    from reportcheck.realworld import aligned_finding, read_case

    root = BENCH / 'realworld'
    anchors = json.loads((root / 'anchors.json').read_text('utf-8'))['anchors']
    changes = json.loads((root / 'mutations.json').read_text('utf-8'))['mutations']
    manifest = {c['id']: c for c in json.loads((root / 'manifest.json').read_text('utf-8'))['cases']}
    found = {}
    for case in sorted({a['case'] for a in anchors}):
        data, text, contract = read_case(root, case)
        result = check(data, text, contract)
        for a in (a for a in anchors if a['case'] == case):
            f = aligned_finding(result, a['location'], a['literal'])
            rows = sorted({s['source_lines'][0] - 2 for s in f['steps'] if s.get('source_lines')})
            res = {k: v for k, v in f['resolution'].items() if k != 'source'}
            found[a['id']] = (text, rows, res)
    out = []
    for a in anchors:
        text, rows, res = found[a['id']]
        start, end = _utf16(text, a['location']['start'], a['location']['end'])
        lang = manifest[a['case']]['language']
        out.append(
            Question(a['id'], 'real', lang, sentence_at(text, start, end), a['literal'], f'realworld/{a["case"]}', rows, 'match', res)
        )
        for m in (m for m in changes if m['anchor'] == a['id']):
            s = sentence_at(text, start, end).replace(m['original'], m['replacement'], 1)
            out.append(Question(m['id'], 'changed', lang, s, m['replacement'], f'realworld/{a["case"]}', rows, 'mismatch', res))
    return out


def questions(all_tables: list[Table] | None = None) -> list[Question]:
    by_id = {t.id: t for t in all_tables or tables()}
    return _toy(by_id) + _real(by_id)


if __name__ == '__main__':
    ts = tables()
    qs = questions(ts)
    print(len(ts), 'tables,', sum(len(t.rows) for t in ts), 'rows')
    from collections import Counter

    print(Counter((q.source, q.language, q.label) for q in qs))
    for q in qs[:2] + [q for q in qs if q.language != 'en'][:2] + [q for q in qs if q.source == 'changed'][:1]:
        print(q.id, '|', q.sentence, '|', q.number, '|', q.table, q.rows)
