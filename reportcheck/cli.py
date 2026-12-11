import argparse
import json
import os
import sys
import uuid
from pathlib import Path
from . import __version__
from .common import CheckError, canonical, atomic_write, read_json
from .isolation import parse
from .contracts import draft, confirm
from .engine import exit_code
from .storage import save_run, replay, load_run


def parser():
    p=argparse.ArgumentParser(prog='reportcheck',description='Local CSV/report numeric fidelity review. No external requests by default.')
    p.add_argument('--version',action='version',version=__version__)
    sub=p.add_subparsers(dest='command',required=True)
    init=sub.add_parser('init',help='Inspect CSV and create an UNCONFIRMED column contract')
    init.add_argument('data'); init.add_argument('--out'); init.add_argument('--profile',choices=['mvp-v0.1','v1.4'],default='mvp-v0.1')
    contract=sub.add_parser('contract').add_subparsers(dest='contract_command',required=True)
    con=contract.add_parser('confirm',help='Explicitly review and confirm a contract')
    con.add_argument('contract'); con.add_argument('--data',required=True); con.add_argument('--out',required=True)
    con.add_argument('--interactive',action='store_true'); con.add_argument('--accept-reviewed',action='store_true',help='Explicit attestation that the edited contract was reviewed')
    ch=sub.add_parser('check')
    ch.add_argument('data'); ch.add_argument('report'); ch.add_argument('--contract'); ch.add_argument('--out')
    ch.add_argument('--mode',choices=['local_rules','rules_model'],default='local_rules'); ch.add_argument('--actions')
    ch.add_argument('--cache',default='bench/cache');ch.add_argument('--budget',default='0.05');ch.add_argument('--max-calls',type=int,default=20)
    rep=sub.add_parser('replay'); rep.add_argument('run'); rep.add_argument('--out',required=True)
    rev=sub.add_parser('review'); rev.add_argument('--bind',default='127.0.0.1'); rev.add_argument('--port',type=int,default=8765); rev.add_argument('--no-browser',action='store_true')
    revise=sub.add_parser('revise',help='Create a new immutable run from saved actions')
    revise.add_argument('run'); revise.add_argument('--actions',required=True); revise.add_argument('--out',required=True)
    demo=sub.add_parser('demo'); demo.add_argument('demo_command',nargs='?',choices=['refresh','build','list'],default='list')
    demo.add_argument('--case',default='local-case-01'); demo.add_argument('--out'); demo.add_argument('--mode',choices=['standard','strict'],default='standard')
    demo.add_argument('--replay',action='store_true'); demo.add_argument('--manifest'); demo.add_argument('--live',action='store_true')
    behavior=sub.add_parser('test-behavior'); behavior.add_argument('run'); behavior.add_argument('--out',required=True)
    bench=sub.add_parser('bench').add_subparsers(dest='bench_command',required=True)
    br=bench.add_parser('run'); br.add_argument('manifest'); br.add_argument('--out',required=True); br.add_argument('--live',action='store_true')
    comparison=sub.add_parser('compare',help='Same-sample rules / rules+model / direct-model experiment')
    comparison.add_argument('manifest'); comparison.add_argument('--out',required=True); comparison.add_argument('--split',choices=['all','dev','test'],default='all'); comparison.add_argument('--provider'); comparison.add_argument('--live',action='store_true')
    comparison.add_argument('--cache',default='bench/cache');comparison.add_argument('--budget',default='0.05');comparison.add_argument('--max-calls',type=int,default=20);comparison.add_argument('--rules-only',action='store_true')
    reports=sub.add_parser('evaluate-reports',help='Full-report extraction recall with exact gold spans')
    reports.add_argument('manifest');reports.add_argument('--out',required=True);reports.add_argument('--split',choices=['all','dev','test'],default='all')
    reports.add_argument('--models',action='store_true');reports.add_argument('--provider');reports.add_argument('--live',action='store_true');reports.add_argument('--cache',default='bench/cache');reports.add_argument('--budget',default='0.05');reports.add_argument('--max-calls',type=int,default=20)
    for runner in (comparison,reports):
        runner.add_argument('--experiment-id',help='Stable ID shared across both experiment protocols and restarts')
        runner.add_argument('--experiment-budget',help='Persistent batch ceiling, at most $4; required for live evaluation')
    metrics=sub.add_parser('evaluate'); metrics.add_argument('gold'); metrics.add_argument('predictions'); metrics.add_argument('--out')
    gold=sub.add_parser('gold-review',help='Prepare, validate and freeze human annotations').add_subparsers(dest='gold_command',required=True)
    gp=gold.add_parser('prepare');gp.add_argument('manifest');gp.add_argument('--out',required=True)
    gv=gold.add_parser('validate');gv.add_argument('packet')
    gi=gold.add_parser('interactive',help='Review one item at a time without proposed answers');gi.add_argument('packet');gi.add_argument('--redo',metavar='ID')
    ga=gold.add_parser('annotate-report');ga.add_argument('packet');ga.add_argument('--redo',metavar='ID')
    gr=gold.add_parser('prepare-report');gr.add_argument('data');gr.add_argument('report');gr.add_argument('--contract',required=True);gr.add_argument('--out',required=True);gr.add_argument('--id',default='report');gr.add_argument('--source-group',default='unassigned')
    gf=gold.add_parser('freeze');gf.add_argument('packet');gf.add_argument('--out',required=True)
    return p


def write(path,obj):
    if path:
        if Path(path).exists():
            raise CheckError('output_exists')
        atomic_write(path,canonical(obj))
    else:
        sys.stdout.buffer.write(canonical(obj))


def interactive_input_available():
    if sys.stdin is None or not sys.stdin.isatty():return False
    if sys.platform=='win32':
        # Windows reports NUL as a character device/isatty, but it is not a
        # console. Reading it immediately raises EOFError (formerly exit 1).
        import ctypes
        import msvcrt
        mode=ctypes.c_ulong()
        handle=ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
        return bool(ctypes.WinDLL('kernel32',use_last_error=True).GetConsoleMode(handle,ctypes.byref(mode)))
    return True


def contract_input(prompt):
    try:return input(prompt)
    except EOFError:raise CheckError('contract_confirmation_cancelled') from None


def interactive_contract(contract):
    if not interactive_input_available():
        raise CheckError('interactive_tty_required')
    for column in contract['columns']:
        print(json.dumps(column,ensure_ascii=False),file=sys.stderr)
        role=contract_input(f"{column['name']} role [{column['role']}]: ").strip()
        if role:
            column['role']=role
        if column['role']=='metric':
            column['semantic_type']=contract_input(f"semantic type [{column.get('semantic_type','count')}]: ").strip() or column.get('semantic_type','count')
            if 'scale' in column:column['input_scale']=column.pop('scale')
            column['unit']=contract_input(f"unit [{column.get('unit') or 'unknown'}]: ").strip() or column.get('unit')
            column['input_scale']=contract_input(f"input scale [{column.get('input_scale') or 'unknown'}]: ").strip() or column.get('input_scale')
    if contract_input('Confirm these declarations? Type CONFIRM: ').strip()!='CONFIRM':
        raise CheckError('contract_confirmation_cancelled')
    return contract


def execute(args):
    if args.command=='gold-review':
        from . import gold_review
        if args.gold_command in {'prepare-report','annotate-report'}:
            from . import report_annotation
            if args.gold_command=='prepare-report':
                result=report_annotation.prepare(args.data,args.report,args.contract,args.out,args.id,args.source_group)
            else:result=report_annotation.annotate(args.packet,args.redo)
            write(None,result);return 0 if result['complete'] else 2
        if args.gold_command=='prepare':result=gold_review.prepare(args.manifest,args.out)
        elif args.gold_command=='freeze':result=gold_review.freeze(args.packet,args.out)
        else:
            if args.gold_command=='interactive':
                from .interactive_review import interactive
                result=interactive(args.packet,args.redo)
            else:result=gold_review.validate_packet(args.packet)
            write(None,result)
            return 3 if result['errors'] else 0 if result['complete'] else 2
        write(None,result);return 0
    if args.command=='init':
        write(args.out,draft(parse(Path(args.data).read_bytes(),'dataset'),args.profile)); return 0
    if args.command=='contract':
        data=parse(Path(args.data).read_bytes(),'dataset'); contract=read_json(args.contract)
        if args.interactive:
            contract=interactive_contract(contract)
        elif not args.accept_reviewed:
            raise CheckError('explicit_confirmation_required')
        write(args.out,confirm(contract,data)); return 0
    if args.command=='check':
        if not args.contract:
            adjacent=Path(args.data).resolve().parent/'contract.json'
            if adjacent.is_file():args.contract=str(adjacent)
        if not args.out:args.out=str(Path.cwd()/'reportcheck-runs'/uuid.uuid4().hex)
        raw=Path(args.data).read_bytes()
        if not args.contract:
            if not interactive_input_available():
                raise CheckError('contract_required')
            contract=confirm(interactive_contract(draft(parse(raw,'dataset'),'mvp-v0.1')),parse(raw,'dataset'))
        else:
            contract=read_json(args.contract)
        resolver=None
        if args.mode=='rules_model':
            from .model_resolver import AdapterResolver
            from .model_adapter import adapter,ReportBudget
            resolver=AdapterResolver(adapter(args.cache,budget=ReportBudget(args.budget,args.max_calls)))
        saved=save_run(args.out,raw,Path(args.report).read_bytes(),contract,read_json(args.actions) if args.actions else [],resolver=resolver)
        sys.stdout.buffer.write(canonical(saved['result']['summary'])); print(json.dumps({'output_directory':args.out}),file=sys.stderr); return exit_code(saved['result'])
    if args.command=='replay':
        saved=replay(args.run,args.out); sys.stdout.buffer.write(canonical({'replay':'identical','summary':saved['result']['summary']})); return exit_code(saved['result'])
    if args.command=='revise':
        run,spec,_=load_run(args.run)
        saved=save_run(args.out,(Path(args.run)/'data.csv').read_bytes(),(Path(args.run)/'report.md').read_bytes(),
            spec['contract'],spec['actions']+read_json(args.actions),parent=run['run_id'],model_state=spec.get('model_state'))
        sys.stdout.buffer.write(canonical(saved['result']['summary'])); return exit_code(saved['result'])
    if args.command=='review':
        from .server import serve
        serve(args.bind,args.port,not args.no_browser); return 0
    if args.command=='demo':
        from .demo import command
        return command(args)
    if args.command=='test-behavior':
        from .behavior import row_permutation
        run,spec,_=load_run(args.run)
        result=row_permutation(parse((Path(args.run)/'data.csv').read_bytes(),'dataset'),parse((Path(args.run)/'report.md').read_bytes(),'report'),spec['contract'])
        write(args.out,result); return 0 if result['passed'] else 1
    if args.command=='bench':
        from .demo import bench_run
        return bench_run(args.manifest,args.out,args.live)
    if args.command=='compare':
        from .comparison import run
        return run(args.manifest,args.out,args.provider,args.live,args.split,args.cache,args.budget,args.max_calls,not args.rules_only,
                   experiment_id=args.experiment_id,experiment_budget=args.experiment_budget)
    if args.command=='evaluate-reports':
        from .report_eval import run
        return run(args.manifest,args.out,args.split,args.models,args.provider,args.live,args.cache,args.budget,args.max_calls,
                   experiment_id=args.experiment_id,experiment_budget=args.experiment_budget)
    if args.command=='evaluate':
        from .metrics import evaluate
        write(args.out,evaluate(read_json(args.gold),read_json(args.predictions))); return 0


def main(argv=None):
    try:
        args=parser().parse_args(argv)
        code=execute(args)
    except CheckError as exc:
        print(json.dumps(exc.payload()),file=sys.stderr); code=exc.exit_code
    except (OSError,ValueError,KeyError,TypeError) as exc:
        # Do not print file contents, paths, provider payloads or stack traces.
        print(json.dumps({'error':'input_or_storage_error','type':type(exc).__name__}),file=sys.stderr); code=4
    except KeyboardInterrupt:
        code=130
    except Exception as exc:
        print(json.dumps({'error':'internal_error','type':type(exc).__name__}),file=sys.stderr); code=4
    raise SystemExit(code)
