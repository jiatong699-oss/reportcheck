import copy
import csv
import io
from .contracts import confirm
from .engine import check
from .parser import dataset


def semantic_view(result):
    return [(f['verdict'],f['reason_code'],f.get('expected')) for f in result['findings']]


def row_permutation(data,text,contract):
    original=check(data,text,contract)
    buf=io.StringIO(newline='')
    writer=csv.writer(buf); writer.writerow(data['headers'])
    for row in reversed(data['rows']):
        writer.writerow([row['values'][name] for name in data['headers']])
    other=dataset(buf.getvalue().encode())
    rebound=copy.deepcopy(contract); rebound['dataset_sha256']=other['sha256']
    result=check(other,text,rebound)
    return {'test':'row_permutation','precondition':'All enabled operations are order independent; selectors remain unique.',
        'expected':'same semantic verdicts and values; evidence source locations may differ',
        'passed':semantic_view(result)==semantic_view(original),'claims':len(original['claims'])}
