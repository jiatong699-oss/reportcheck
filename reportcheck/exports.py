import csv
import html
import io
from pathlib import Path
from .common import atomic_write, canonical


def safe_csv(value):
    text=str(value)
    return "'"+text if text.lstrip().startswith(('=','+','-','@','\t','\r','\n')) else text


def csv_bytes(result):
    buffer=io.StringIO(newline='')
    writer=csv.writer(buffer)
    writer.writerow(['claim_id','reported_literal','verdict','reason','expected_numerator','expected_denominator','warnings'])
    claims={c['claim_id']:c for c in result['claims']}
    for f in result['findings']:
        expected=f.get('expected',{}).get('exact',{})
        writer.writerow([safe_csv(v) for v in [f['claim_id'],claims[f['claim_id']]['literal'],f['verdict'],f['reason_code'],
            expected.get('numerator',''),expected.get('denominator',''),'; '.join(f['warnings'])]])
    return b'\xef\xbb\xbf'+buffer.getvalue().encode('utf-8')


def html_bytes(result):
    esc=lambda x:html.escape(str(x),quote=True)
    claims={c['claim_id']:c for c in result['claims']}
    rows=[]
    for f in result['findings']:
        c=claims[f['claim_id']]
        expected=f.get('expected',{})
        rows.append('<tr>'+''.join('<td>'+esc(x)+'</td>' for x in [c['claim_id'],c['literal'],f['verdict'],f['reason_code'],
            expected.get('display','—'),expected.get('unit','—'),'; '.join(f['warnings'])])+'</tr>')
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">
<title>ReportCheck · 核验证据</title><style>body{font:16px/1.6 system-ui;max-width:1100px;margin:40px auto;padding:20px;color:#202827}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:12px;border-bottom:1px solid #ddd;overflow-wrap:anywhere}th{font-weight:500}code{white-space:pre-wrap}</style>
<h1>ReportCheck · 核验证据</h1><p>本机规则核验；仅核对指定数据与支持范围。此导出不包含完整报告。</p><p>'''+esc(result['summary'])+'''</p><table><thead><tr><th>说法</th><th>报告值</th><th>结论</th><th>原因</th><th>精确期望</th><th>单位</th><th>警告</th></tr></thead><tbody>'''+''.join(rows)+'</tbody></table></html>'
    return page.encode('utf-8')


def export_files(path,result):
    atomic_write(Path(path)/'findings.csv',csv_bytes(result))
    atomic_write(Path(path)/'evidence.html',html_bytes(result))
