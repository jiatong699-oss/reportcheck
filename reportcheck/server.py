"""Loopback-only bounded review server. No arbitrary file paths or model endpoints."""
import base64
import hashlib
import hmac
import json
import mimetypes
import secrets
import shutil
import tempfile
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from .common import CheckError, canonical, require_keys
from .contracts import draft, confirm
from .isolation import parse
from .storage import save_run
from .exports import csv_bytes, html_bytes


class ReviewServer(HTTPServer):
    def __init__(self, address, root=None):
        if address[0]!='127.0.0.1':
            raise CheckError('loopback_only')
        self.token=secrets.token_urlsafe(32)
        self.sessions={}
        self.runs={}
        self.idempotency={}
        self.work=Path(tempfile.mkdtemp(prefix='reportcheck-')) if root is None else Path(root)
        self.work.mkdir(parents=True,exist_ok=True)
        self.static=Path(__file__).with_name('static')
        super().__init__(address,Handler)
        self.origin=f'http://127.0.0.1:{self.server_port}'

    def server_close(self):
        super().server_close()
        self.sessions.clear(); self.runs.clear(); self.idempotency.clear()
        shutil.rmtree(self.work,ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    server_version='ReportCheck'
    sys_version=''
    timeout=10

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self,*args):
        pass  # Tokens, paths, file names and report content never enter access logs.

    def send(self,status,data,content_type='application/json; charset=utf-8'):
        if isinstance(data,(dict,list)):
            data=canonical(data)
        self.send_response(status)
        self.send_header('Content-Type',content_type)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.end_headers(); self.wfile.write(data)

    def authorized(self,api=False):
        if self.headers.get('Host')!=self.server.origin.removeprefix('http://'):
            self.send(403,{'error':'invalid_host'}); return False
        origin=self.headers.get('Origin')
        if origin is not None and origin!=self.server.origin:
            self.send(403,{'error':'invalid_origin'}); return False
        if api:
            supplied=self.headers.get('Authorization','')
            if not hmac.compare_digest(supplied,'Bearer '+self.server.token):
                self.send(404,{'error':'not_found'}); return False
            if self.command not in {'GET','HEAD'} and origin!=self.server.origin:
                self.send(403,{'error':'origin_required'}); return False
        return True

    def body(self):
        if self.headers.get('Content-Type','').split(';')[0]!='application/json' or self.headers.get('Transfer-Encoding'):
            raise CheckError('json_required')
        try:
            size=int(self.headers.get('Content-Length','-1'))
        except ValueError:
            raise CheckError('invalid_body_size') from None
        if not 0<size<=31*1024*1024:
            raise CheckError('invalid_body_size')
        data=self.rfile.read(size)
        if len(data)!=size:
            raise CheckError('incomplete_body')
        try:
            result=json.loads(data)
        except ValueError:
            raise CheckError('invalid_json') from None
        return result

    def do_GET(self):
        api=self.path.startswith('/api/')
        if not self.authorized(api):
            return
        try:
            if api:
                parts=self.path.split('/')
                if self.path=='/api/info':
                    return self.send(200,{'mode':'local_review','workdir':str(self.server.work),'network':'local_rules_no_external_requests','retention':'temporary_until_delete_or_server_exit','version':'0.2.0'})
                if len(parts)==4 and parts[2]=='runs' and parts[3] in self.server.runs:
                    return self.send(200,self.server.runs[parts[3]])
                if len(parts)==5 and parts[2]=='runs' and parts[3] in self.server.runs:
                    run=self.server.runs[parts[3]]
                    if parts[4]=='clarifications':
                        from .review import approximate_groups
                        return self.send(200,{'groups':approximate_groups(run['result'],run['contract'])})
                    if parts[4]=='csv':
                        return self.send(200,csv_bytes(run['result']),'text/csv; charset=utf-8')
                    if parts[4]=='html':
                        return self.send(200,html_bytes(run['result']),'text/html; charset=utf-8')
                    if parts[4]=='json':
                        return self.send(200,run['result'])
                return self.send(404,{'error':'not_found'})
            path=urlsplit(self.path).path
            if path=='/':
                file=self.server.static/'index.html'
            elif path.startswith('/assets/') and '..' not in path and '%' not in path and '\\' not in path:
                file=self.server.static/path.lstrip('/')
            else:
                return self.send(404,{'error':'not_found'})
            if not file.is_file() or not file.resolve().is_relative_to(self.server.static.resolve()):
                return self.send(404,{'error':'not_found'})
            return self.send(200,file.read_bytes(),mimetypes.guess_type(file)[0] or 'application/octet-stream')
        except (OSError,ValueError):
            self.send(500,{'error':'storage_error'})

    def do_POST(self):
        if not self.path.startswith('/api/'):
            return self.send(404,{'error':'not_found'})
        if not self.authorized(True):
            return
        try:
            payload=self.body()
            key=self.headers.get('Idempotency-Key')
            fingerprint=hashlib.sha256(canonical({'path':self.path,'body':payload})).hexdigest()
            if key:
                if len(key)>200:
                    raise CheckError('invalid_idempotency_key')
                old=self.server.idempotency.get(key)
                if old:
                    if old[0]!=fingerprint:
                        return self.send(409,{'error':'idempotency_conflict'})
                    return self.send(200,old[1])
            if self.path=='/api/inspect':
                require_keys(payload,{'csv_base64','report'}, {'csv_base64','report'})
                if len(self.server.sessions)>=20:
                    return self.send(429,{'error':'session_limit'})
                if not isinstance(payload['report'],str) or len(payload['csv_base64'])>28*1024*1024:
                    raise CheckError('invalid_input')
                raw=base64.b64decode(payload['csv_base64'],validate=True)
                data=parse(raw,'dataset'); text=parse(payload['report'].encode(),'report')
                sid=secrets.token_urlsafe(24)
                self.server.sessions[sid]={'raw':raw,'text':text,'data':data,'actions':[]}
                response={'session_id':sid,'dataset':data,'contract':draft(data),'report':text}
            elif self.path=='/api/check':
                require_keys(payload,{'session_id','contract','explicit_confirm'}, {'session_id','contract','explicit_confirm'})
                session=self.server.sessions.get(payload['session_id'])
                if not session:
                    return self.send(404,{'error':'not_found'})
                if payload['explicit_confirm'] is not True:
                    raise CheckError('explicit_confirmation_required')
                contract=confirm(payload['contract'],session['data'])
                rid=secrets.token_urlsafe(24)
                saved=save_run(self.server.work/rid,session['raw'],session['text'].encode(),contract)
                saved['session_id']=payload['session_id']; saved['id']=rid
                self.server.runs[rid]=saved
                response=saved
            elif self.path=='/api/actions':
                require_keys(payload,{'run_id','actions'}, {'run_id','actions'})
                old=self.server.runs.get(payload['run_id'])
                if not old:
                    return self.send(404,{'error':'not_found'})
                session=self.server.sessions.get(old['session_id'])
                if not session:
                    return self.send(404,{'error':'not_found'})
                if not isinstance(payload['actions'],list) or len(payload['actions'])>100:
                    raise CheckError('invalid_action_batch')
                rid=secrets.token_urlsafe(24)
                saved=save_run(self.server.work/rid,session['raw'],session['text'].encode(),old['contract'],
                    old['result']['actions']+payload['actions'],parent=old['run']['run_id'])
                saved['session_id']=old['session_id']; saved['id']=rid
                self.server.runs[rid]=saved; response=saved
            else:
                return self.send(404,{'error':'not_found'})
            if key:
                self.server.idempotency[key]=(fingerprint,response)
            self.send(200,response)
        except CheckError as exc:
            self.send(400,exc.payload())
        except (ValueError,KeyError,TypeError):
            self.send(400,{'error':'invalid_request'})
        except OSError:
            self.send(500,{'error':'storage_error'})

    def do_DELETE(self):
        if not self.path.startswith('/api/sessions/'):
            return self.send(404,{'error':'not_found'})
        if not self.authorized(True):
            return
        sid=self.path.split('/')[-1]
        session=self.server.sessions.pop(sid,None)
        if not session:
            return self.send(404,{'error':'not_found'})
        for rid,run in list(self.server.runs.items()):
            if run['session_id']==sid:
                del self.server.runs[rid]
                shutil.rmtree(self.server.work/rid)
        # Idempotent response snapshots can contain original data; delete them too.
        self.server.idempotency.clear()
        self.send(200,{'deleted':True})


def serve(bind='127.0.0.1',port=8765,open_browser=True):
    server=ReviewServer((bind,port))
    url=server.origin+'/#token='+server.token
    print('ReportCheck temporary local review. Data deleted when server exits.')
    print(url,flush=True)
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever(poll_interval=.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
