"""ADR0038: two more operations the agent may choose, computed by the program, never by the model.

sum    the total of one metric over several rows (e.g. "Central and Coastal together generated ...").
share  the parts' total divided by a total row (e.g. "South West accounted for 21% of England's output").

Same rules as reportcheck.engine.verify: confirmed column, exact Fraction arithmetic over the
selected cells, comparison at the precision the report writes (reportcheck.numeric.compare).
Lives in tools/: every reportcheck/*.py file stays pinned to v0.3.0.
"""
import re
import sys
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from reportcheck import POLICY  # noqa: E402
from reportcheck.common import CheckError, exact  # noqa: E402
from reportcheck.engine import selected  # noqa: E402
from reportcheck.numeric import compare, guard, parse_literal, source_value  # noqa: E402

AGGREGATES = ('sum', 'share')
MAX_PARTS = 20


def _cell(ref, cols, data):
    if not isinstance(ref, dict) or set(ref) != {'column', 'equals'}:
        raise CheckError('invalid_selector_ref')
    col = cols.get(ref['column'])
    if not col or col['role'] not in {'entity', 'time'} or not str(ref['equals']).startswith('val:'):
        raise CheckError('invalid_selector_ref')
    if ref['equals'][4:] not in {r['values'][col['name']] for r in data['rows']}:
        raise CheckError('unknown_value_ref')


def validate_aggregate(res, data, contract):
    """Shape and reference checks for an aggregate resolution (the counterpart of validate_resolution)."""
    allowed = {'source', 'operation', 'metric', 'filters', 'parts', 'total', 'period'}
    if not isinstance(res, dict) or set(res) - allowed or res.get('operation') not in AGGREGATES:
        raise CheckError('unsupported_operation')
    cols = {c['column_id']: c for c in contract['columns']}
    if res.get('metric') not in cols or cols[res['metric']]['role'] != 'metric':
        raise CheckError('invalid_metric_ref')
    parts = res.get('parts')
    if not isinstance(parts, list) or not parts or len(parts) > MAX_PARTS:
        raise CheckError('invalid_parts')
    if res['operation'] == 'sum' and len(parts) < 2:
        raise CheckError('invalid_parts')
    filters = res.get('filters', [])
    if not isinstance(filters, list) or len(filters) > 20:
        raise CheckError('invalid_filters')
    total = res.get('total')
    if res['operation'] == 'share' and total is None:
        raise CheckError('share_total_required')
    if res['operation'] == 'sum' and total is not None:
        raise CheckError('extra_operation_fields')
    period = res.get('period')
    for ref in filters + parts + ([total] if total else []) + ([period] if period else []):
        _cell(ref, cols, data)
    columns = {p['column'] for p in parts}
    if len(columns) != 1 or len({p['equals'] for p in parts}) != len(parts):
        raise CheckError('invalid_parts')
    if total and (total['column'] not in columns or total in parts):
        raise CheckError('invalid_share_total')
    fixed = [f['column'] for f in filters] + ([period['column']] if period else [])
    if len(set(fixed)) != len(fixed) or columns & set(fixed):
        raise CheckError('duplicate_filter')
    return res


def _unit_wrong(parsed, unit, claim):
    """The currency and unit checks of engine.verify, for a result in `unit`."""
    is_ratio = unit == 'ratio'
    wrong = parsed['unit'] in {'percent', 'pp'} and not is_ratio
    if parsed['unit'] == 'pp':
        wrong = True
    local_yuan = parsed['currency'] == 'yuan' and unit in {'CNY', 'RMB', 'HKD', 'MOP', 'TWD'}
    if parsed['currency'] and (is_ratio or (parsed['currency'] not in {'dollar', unit} and not local_yuan)):
        wrong = True
    if parsed['currency'] == 'dollar' and unit not in {'USD', 'AUD', 'CAD', 'NZD', 'SGD', 'HKD'}:
        wrong = True
    codes = set(re.findall(r'\b(?:USD|AUD|EUR|GBP|CAD|NZD|SGD|HKD)\b', (claim.get('clause') or claim['context'])))
    if codes and codes != {unit}:
        wrong = True
    return wrong


def verify_aggregate(claim, resolution, data, contract, bits=4096):
    """A finding with the same fields as engine.verify, for a sum or share resolution."""
    out = {'claim_id': claim['claim_id'], 'resolution': resolution, 'verdict': 'unresolved', 'warnings': [], 'steps': [],
           'policy': POLICY, 'dependency_refs': [], 'attribution': []}
    known_error = None
    try:
        if claim['parse_reason']:
            raise CheckError(claim['parse_reason'])
        validate_aggregate(resolution, data, contract)
        col = next(c for c in contract['columns'] if c['column_id'] == resolution['metric'])
        if not col.get('confirmed') or not col.get('unit') or not col.get('input_scale'):
            raise CheckError('unit_scale_unknown')
        if col.get('value_basis', 'stored_value') != 'stored_value' or col.get('uncertainty') or col.get('source_quantum'):
            raise CheckError('unsupported_source_uncertainty')
        if col['unit'] == 'ratio' or col.get('semantic_type') == 'rate':
            raise CheckError('aggregate_of_rate')
        parsed = parse_literal(claim['literal'])
        if parsed['magnitude'] == 'M' and col.get('semantic_type') not in {'amount', 'count'}:
            raise CheckError('ambiguous_numeric_scale')
        base = list(resolution.get('filters', [])) + ([resolution['period']] if resolution.get('period') else [])
        rows_used = set()

        def pick(ref):
            row = selected(data, contract, base + [ref])
            if row['row_id'] in rows_used:
                raise CheckError('duplicate_source_reference')
            rows_used.add(row['row_id'])
            value = guard(source_value(row['values'][col['name']], col), bits)
            out['steps'].append({'op': 'select', 'cell': row['row_id'] + '/' + col['column_id'], 'row_id': row['row_id'],
                                 'column_id': col['column_id'], 'raw': row['values'][col['name']],
                                 'source_lines': row['source_lines'], 'exact': exact(value), 'unit': col['unit']})
            out['dependency_refs'].append({'selection': base + [ref], 'unique': True, 'cell': row['row_id'] + '/' + col['column_id']})
            return value

        total_parts = sum((pick(p) for p in resolution['parts']), start=Fraction(0))
        out['steps'].append({'op': 'sum', 'exact': exact(total_parts)})
        if resolution['operation'] == 'sum':
            expected, unit, kind = total_parts, col['unit'], 'value'
        else:
            whole = pick(resolution['total'])
            if whole <= 0:
                raise CheckError('zero_base' if whole == 0 else 'negative_base')
            expected = guard(total_parts / whole, bits)
            out['steps'].append({'op': 'divide_by_total', 'exact': exact(expected)})
            unit, kind = 'ratio', 'share'
        out['expected'] = {'exact': exact(expected), 'unit': unit, 'quantity_kind': kind, 'display': str(expected)}
        unit_wrong = _unit_wrong(parsed, unit, claim)
        if unit == 'ratio' and parsed['unit'] is None:
            raise CheckError('report_rate_unit_unknown')
        known_error = 'unit_incompatible' if unit_wrong else None
        passed, warnings, precision = compare(expected, parsed, col, claim['comparator'], claim['approximation'], None)
        out['precision'] = precision
        out['reported'] = {'exact': exact(parsed['value']), 'unit': parsed['unit'] or col['unit'], 'literal': claim['literal']}
        out['warnings'] = warnings
        out['verdict'] = 'match' if passed and not unit_wrong else 'mismatch'
        out['reason_code'] = 'consistent' if out['verdict'] == 'match' else 'unit_incompatible' if unit_wrong else 'value_differs'
    except CheckError as exc:
        out['reason_code'] = known_error or exc.code
        if known_error:
            out['verdict'] = 'mismatch'
            out['unfinished_dimensions'] = [exc.code]
    return out
