"""With Claude: given a sentence and its number, name the table, the column and the rows the number comes from.

Two arms, the same question each time:
- all: the descriptions of all 20 tables, kept in a cached system prompt (what ReportCheck does for a workbook today);
- retrieved: only the 3 tables the hybrid search ranks first.
The answer is scored by the program: right table, right column, and conditions that pick exactly the rows needed.

    python resolve.py --rehearse      # no key, no cost: a stand-in model, to test everything around it
    python resolve.py                 # real model; ANTHROPIC_API_KEY in the environment; stops at --cap dollars
"""

import argparse
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.runnables import RunnableLambda
from pydantic import BaseModel, Field

sys.path.insert(0, str(Path(__file__).resolve().parent))
from corpus import Question, Table, questions, tables  # noqa: E402
from evaluate import TOP_TABLES  # noqa: E402
from retrieval import Search  # noqa: E402

MODEL = 'claude-opus-5-5'
PRICE = {'input': 4e-6, 'output': 20e-6, 'cache_read': 0.2e-6, 'cache_write': 5e-6}  # dollars per token, 5-minute cache
MAX_TOKENS = 4000
OUT = Path(__file__).resolve().parent / 'results'

INSTRUCTIONS = """You find where a number in a report comes from.
You are given descriptions of data tables: each table's id, what it holds, its columns, and the labels its rows carry.
For the number in the sentence, answer with:
- table: the id of the table it comes from;
- column: the column that holds the value it is read or calculated from;
- rows: the rows it uses, each named by its label columns and their values exactly as listed. A change between two
  periods uses two rows.
Only locate the number: the number in the sentence may differ from the data; do not judge whether it is right.
If none of the tables holds it, give table "none" and no rows."""


class Condition(BaseModel):
    column: str
    value: str


class Row(BaseModel):
    conditions: list[Condition] = Field(description='label columns and values that pick out this one row')


class Pick(BaseModel):
    table: str
    column: str
    rows: list[Row]


def system(cards: list[str], cache: bool) -> SystemMessage:
    block = {'type': 'text', 'text': INSTRUCTIONS + '\n\nTables:\n\n' + '\n\n'.join(cards)}
    if cache:
        block['cache_control'] = {'type': 'ephemeral'}
    return SystemMessage([block])


def ask(q: Question) -> HumanMessage:
    return HumanMessage(f'Sentence: {q.sentence}\nNumber: {q.number}')


def correct(pick: Pick | None, q: Question, by_id: dict[str, Table]) -> dict:
    """Table, column and rows, each checked against the label; rows by matching the conditions against the data."""
    if pick is None or pick.table != q.table:
        return {'table': False, 'column': False, 'rows': False}
    t = by_id[q.table]
    metric = (q.resolution or {}).get('metric', '').split(':', 1)[-1]
    chosen = set()
    for r in pick.rows:
        cols = [(t.headers.index(c.column), c.value) for c in r.conditions if c.column in t.headers]
        match = [k for k, row in enumerate(t.rows) if cols and all(row[i] == v for i, v in cols)]
        chosen |= set(match) if len(match) == 1 else {-1}  # a row that is not one row is wrong
    return {'table': True, 'column': pick.column == metric, 'rows': chosen == set(q.rows)}


def cost(usage: dict) -> float:
    details = usage.get('input_token_details') or {}
    read, write = details.get('cache_read') or 0, details.get('cache_creation') or 0
    write += sum(details.get(k) or 0 for k in ('ephemeral_5m_input_tokens', 'ephemeral_1h_input_tokens'))
    plain = usage['input_tokens'] - read - write
    return plain * PRICE['input'] + read * PRICE['cache_read'] + write * PRICE['cache_write'] + usage['output_tokens'] * PRICE['output']


def stand_in(messages) -> dict:
    """The rehearsal's model: always the first table listed, with made-up usage."""
    text = messages[0].content[0]['text']
    first = text.split('Table ', 1)[1].split(':', 1)[0]
    usage = {'input_tokens': len(text) // 3, 'output_tokens': 300, 'input_token_details': {}}
    return {'parsed': Pick(table=first, column='value', rows=[]), 'raw': type('R', (), {'usage_metadata': usage})()}


def model(rehearse: bool):
    if rehearse:
        return RunnableLambda(stand_in)
    # Requests from Windows take the system proxy; the SDK only reads proxy settings from the environment.
    for scheme, url in urllib.request.getproxies().items():
        os.environ.setdefault(f'{scheme.upper()}_PROXY', url)
    from langchain_anthropic import ChatAnthropic

    chat = ChatAnthropic(model=MODEL, max_tokens=MAX_TOKENS, effort='low', max_retries=3, timeout=120)
    return chat.with_structured_output(Pick, method='json_schema', include_raw=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--rehearse', action='store_true')
    p.add_argument('--cap', type=float, default=3.0)
    p.add_argument('--limit', type=int, help='only the first N questions')
    a = p.parse_args()
    ts = tables()
    by_id = {t.id: t for t in ts}
    # The made-up tables come in pairs with the same columns and the same row labels, so neither arm can tell from a
    # sentence which of a pair it came from; only the real releases go to the model.
    qs = [q for q in questions(ts) if q.source != 'toy'][: a.limit]
    search = Search(ts)
    chat = model(a.rehearse)
    every = system([t.card() for t in ts], cache=True)
    spent, rows, worst = 0.0, [], 0.0
    started = time.time()
    for n, q in enumerate(qs, 1):
        top = search.tables('hybrid', q.sentence)[:TOP_TABLES]
        arms = {'all': every, 'retrieved': system([by_id[t].card() for t in top], cache=False)}
        line = {'id': q.id, 'source': q.source, 'language': q.language, 'shown': top}
        for arm, sys_msg in arms.items():
            worst = len(sys_msg.content[0]['text']) / 2 * PRICE['input'] + MAX_TOKENS * PRICE['output']
            if spent + worst > a.cap:
                break
            try:
                out = chat.invoke([sys_msg, ask(q)])
                pick, usage = out['parsed'], out['raw'].usage_metadata
                line[arm] = {'pick': pick.model_dump() if pick else None, 'usage': dict(usage), **correct(pick, q, by_id)}
                spent += cost(usage)
            except Exception as e:  # noqa: BLE001 - a failed question is recorded and counted as wrong
                line[arm] = {'error': f'{type(e).__name__}: {str(e)[:200]}', 'table': False, 'column': False, 'rows': False}
        else:
            rows.append(line)
            print(f'{n}/{len(qs)} ${spent:.3f}', {k: line[k].get('rows') for k in arms}, flush=True)
            continue
        print(f'stopped before question {n}: the next call could pass the ${a.cap} cap')
        break
    OUT.mkdir(exist_ok=True)
    name = 'model-rehearsal.json' if a.rehearse else 'model.json'
    summary = {}
    for arm in ('all', 'retrieved'):
        for group in ('all', 'real', 'changed', 'zh-Hant'):
            sel = [r for r in rows if group == 'all' or group in (r['source'], r['language'])]
            if not sel:
                continue
            summary[f'{arm} / {group}'] = {
                'questions': len(sel),
                **{k: sum(r[arm][k] for r in sel) for k in ('table', 'column', 'rows')},
                'input tokens': sum(r[arm].get('usage', {}).get('input_tokens', 0) for r in sel),
                'cache read tokens': sum((r[arm].get('usage', {}).get('input_token_details') or {}).get('cache_read') or 0 for r in sel),
                'output tokens': sum(r[arm].get('usage', {}).get('output_tokens', 0) for r in sel),
                'dollars': round(sum(cost(r[arm]['usage']) for r in sel if 'usage' in r[arm]), 4),
                'errors': sum('error' in r[arm] for r in sel),
            }
    result = {'model': MODEL, 'effort': 'low', 'rehearsal': a.rehearse, 'seconds': round(time.time() - started), 'spent': round(spent, 4)}
    (OUT / name).write_text(
        json.dumps({**result, 'summary': summary, 'questions': rows}, ensure_ascii=False, indent=2) + '\n', 'utf-8', newline='\n'
    )
    print(json.dumps({**result, 'summary': summary}, ensure_ascii=False, indent=2))
    print(
        'RAG_MODEL_OK'
        if rows and len(rows) == len(qs) and not any('error' in r[k] for r in rows for k in ('all', 'retrieved'))
        else 'RAG_MODEL_CHECK'
    )


if __name__ == '__main__':
    main()
