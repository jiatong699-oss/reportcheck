"""Offline: how often each search finds the right table and every row a number needs. No model calls.

Writes results/retrieval.json and prints the tables of experiments/rag/README.md.
"""

import json
import random
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from corpus import Question, Table, questions, tables  # noqa: E402
from retrieval import METHODS, Search  # noqa: E402

OUT = Path(__file__).resolve().parent / 'results'
TOP_TABLES = 3  # tables the model is shown in the retrieval arm of the model step
TOP_ROWS = 10


def groups(q: Question) -> list[str]:
    return [
        'all',
        {'toy': 'made-up tables', 'real': 'real releases, number as published', 'changed': 'real releases, number changed'}[q.source],
    ] + (['Chinese sentences'] if q.language != 'en' else [])


def score(search: Search, qs: list[Question]) -> dict:
    tally: dict = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    for q in qs:
        for m in METHODS:
            ranked = search.tables(m, q.sentence)
            top = ranked[:TOP_TABLES]
            hits = {
                'table first': ranked[0] == q.table,
                f'table in top {TOP_TABLES}': q.table in top,
                f'all rows in top {TOP_ROWS}, any table': set((q.table, r) for r in q.rows) <= set(search.rows(m, q.sentence)[:TOP_ROWS]),
                f'all rows in top {TOP_ROWS} of the top {TOP_TABLES} tables': set((q.table, r) for r in q.rows)
                <= set(search.rows(m, q.sentence, within=top)[:TOP_ROWS]),
            }
            for g in groups(q):
                for name, ok in hits.items():
                    cell = tally[g][f'{m}: {name}']
                    cell[0] += ok
                    cell[1] += 1
    return {g: {k: {'hit': v[0], 'of': v[1]} for k, v in t.items()} for g, t in tally.items()}


# ---- a sum needs every row it adds up: does top-k retrieval bring them back?

PLACES = ['洛杉矶', '纽约', '芝加哥', '休斯顿', '西雅图', '迈阿密', '达拉斯', '亚特兰大']
CARRIERS = ['甲物流', '乙快运', '丙货代']


def shipments(seed: int = 7) -> Table:
    """A made-up table of shipment lines, 12 months by 8 destinations by 3 carriers, like the raw data of a monthly summary."""
    rnd = random.Random(seed)
    rows = [
        [f'2026-{m:02d}', p, c, str(rnd.randint(1, 30)), f'{rnd.randint(200, 9000)}.{rnd.randint(0, 99):02d}']
        for m in range(1, 13)
        for p in PLACES
        for c in CARRIERS
    ]
    return Table(
        'demo/shipments', '发货明细（编造）', '', ['月份', '目的地', '承运商', '票数', '运费'], rows, {'票数': 'metric', '运费': 'metric'}
    )


def sums(table: Table) -> list[tuple[str, list[int]]]:
    def where(month=None, place=None):
        return [k for k, r in enumerate(table.rows) if (month is None or r[0] == month) and (place is None or r[1] == place)]

    total = lambda ks: f'{sum(float(table.rows[k][4]) for k in ks):,.2f}'  # noqa: E731
    asks = [
        ('2026-12 运费合计为 {} 元。', where(month='2026-12')),
        ('洛杉矶 2026-11 的运费一共 {} 元。', where(month='2026-11', place='洛杉矶')),
        ('纽约全年运费合计 {} 元。', where(place='纽约')),
    ]
    return [(text.format(total(ks)), ks) for text, ks in asks]


def aggregation(embeddings=None) -> list[dict]:
    table = shipments()
    search = Search([table], embeddings)
    out = []
    for sentence, needed in sums(table):
        row = {'sentence': sentence, 'rows needed': len(needed)}
        for m in METHODS:
            found = [r for _, r in search.rows(m, sentence)]
            for k in (10, 50):
                row[f'{m}: needed rows in top {k}'] = len(set(found[:k]) & set(needed))
        out.append(row)
    return out


def main():
    ts = tables()
    qs = questions(ts)
    search = Search(ts)
    result = {
        'tables': len(ts),
        'rows': sum(len(t.rows) for t in ts),
        'questions': len(qs),
        'retrieval': score(search, qs),
        'sums': aggregation(),
    }
    OUT.mkdir(exist_ok=True)
    (OUT / 'retrieval.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(f'{result["tables"]} tables, {result["rows"]} rows, {result["questions"]} numbers')
    for g, t in result['retrieval'].items():
        print(f'\n{g} ({next(iter(t.values()))["of"]})')
        for k, v in t.items():
            print(f'  {k}: {v["hit"]}/{v["of"]}')
    print()
    for s in result['sums']:
        print(s)


if __name__ == '__main__':
    main()
