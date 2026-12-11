import copy
import re
from .numeric import decimal, parse_literal
from .common import CheckError, require_keys, signature

SCHEMA = 'contract-v1'
COLUMN_KEYS = {'column_id', 'name', 'role', 'semantic_type', 'unit', 'input_scale', 'value_basis',
    'rounding_convention', 'approx_trailing_zero_policy', 'rate_change_interpretation', 'aliases',
    'value_aliases', 'order', 'missing_values', 'source_quantum', 'source_rounding', 'uncertainty',
    'higher_is_better', 'additive', 'confirmed', 'scale'}


def draft(data, profile="v1.4"):
    columns = []
    for name in data['headers']:
        values = [r['values'][name] for r in data['rows'] if r['values'][name] != '']
        is_number = bool(values)
        for value in values[:100]:
            try:
                parse_literal(value)
            except CheckError:
                is_number = False
                break
        time = bool(re.search(r'(quarter|period|year|month|week|term|date|季度|年份|年度|月份|期間|期间|日期|時期|时期)', name, re.I))
        role = 'time' if time else 'metric' if is_number else 'entity'
        column = {'column_id': 'col:' + name, 'name': name, 'role': role,
                  'aliases': list(dict.fromkeys([name, name.replace('_', ' '), re.sub(r'_(?:usd|aud|eur|gbp)$', '', name, flags=re.I).replace('_', ' ')])),
                  'confirmed': False}
        if role == 'metric':
            currency = re.search(r'(USD|AUD|EUR|GBP)', name, re.I)
            column.update(semantic_type='amount' if currency else 'count',
                unit=currency[0].upper() if currency else None, input_scale=None,
                value_basis='stored_value', rounding_convention='midpoint_compatible',
                approx_trailing_zero_policy='unresolved', rate_change_interpretation='require_confirmation',
                missing_values=[''])
        if role == 'time':
            column['order'] = list(dict.fromkeys(values))
        columns.append(column)
    result = {'schema_version': SCHEMA, 'status': 'draft', 'dataset_sha256': data['sha256'], 'columns': columns}
    if profile == 'mvp-v0.1':
        result['profile'] = profile
        for col in columns:
            if col['role']=='metric':
                col['scale'] = col.pop('input_scale')
                col['approx_trailing_zero_policy'] = 'last_digit'
    elif profile != 'v1.4':
        raise CheckError('invalid_profile')
    return result


def validate(contract, data, confirmed=True):
    require_keys(contract, {'schema_version', 'status', 'dataset_sha256', 'columns', 'confirmation', 'profile'},
                 {'schema_version', 'status', 'dataset_sha256', 'columns'})
    if contract.get('profile','v1.4') not in {'v1.4','mvp-v0.1'}:
        raise CheckError('invalid_profile')
    if contract['schema_version'] != SCHEMA:
        raise CheckError('unsupported_contract_version')
    if confirmed and (contract['status'] != 'confirmed' or not contract.get('confirmation', {}).get('explicit')):
        raise CheckError('contract_not_confirmed')
    if contract['dataset_sha256'] != data['sha256']:
        hint='line_endings_changed' if data.get('lf_sha256') and contract['dataset_sha256']==data['lf_sha256'] else None
        raise CheckError('contract_dataset_mismatch',hint=hint)
    if not isinstance(contract['columns'], list) or len(contract['columns']) != len(data['headers']):
        raise CheckError('contract_columns_mismatch')
    if [c.get('name') for c in contract['columns']] != data['headers']:
        raise CheckError('contract_columns_mismatch')
    ids = set()
    for col in contract['columns']:
        require_keys(col, COLUMN_KEYS, {'column_id', 'name', 'role'})
        if col['column_id'] != 'col:' + col['name'] or col['column_id'] in ids:
            raise CheckError('invalid_column_id')
        ids.add(col['column_id'])
        if col['role'] not in {'entity', 'time', 'metric', 'ignore'}:
            raise CheckError('invalid_column_role')
        for key in ['aliases', 'order', 'missing_values']:
            if key in col and (not isinstance(col[key], list) or len(col[key]) > 5000 or
                    any(not isinstance(x, str) or len(x) > 65536 for x in col[key])):
                raise CheckError('invalid_contract_list')
        if col.get('value_aliases') is not None:
            if not isinstance(col['value_aliases'], dict) or any(not isinstance(k, str) or not isinstance(v, list) or
                    any(not isinstance(a, str) for a in v) for k, v in col['value_aliases'].items()):
                raise CheckError('invalid_aliases')
        if col['role'] == 'metric':
            if col.get('semantic_type') not in {'amount', 'count', 'rate', 'score'}:
                raise CheckError('invalid_semantic_type')
            if col.get('input_scale') is not None and decimal(col['input_scale'])[0] <= 0:
                raise CheckError('invalid_scale')
            if col.get('rounding_convention', 'midpoint_compatible') not in {'midpoint_compatible', 'half_up', 'half_even'}:
                raise CheckError('invalid_rounding_convention')
            if col.get('approx_trailing_zero_policy', 'unresolved') not in {'unresolved', 'significant_figures', 'last_digit'}:
                raise CheckError('invalid_approximation_policy')
            if col.get('rate_change_interpretation', 'require_confirmation') not in {'require_confirmation', 'pct_change', 'diff'}:
                raise CheckError('invalid_rate_policy')
            if col.get('unit') is not None and (not isinstance(col['unit'], str) or len(col['unit']) > 80):
                raise CheckError('invalid_unit')
    return contract


def confirm(contract, data):
    contract=copy.deepcopy(contract)
    for col in contract.get('columns',[]):
        if 'scale' in col:
            if col.get('input_scale') is not None and col['input_scale'] != col['scale']:
                raise CheckError('conflicting_scale_fields')
            col['input_scale']=col.pop('scale')
    validate(contract, data, confirmed=False)
    out = copy.deepcopy(contract)
    out['status'] = 'confirmed'
    out['confirmation'] = {'explicit': True, 'method': 'reviewed_contract', 'content_sha256': signature(contract)}
    for column in out['columns']:
        column['confirmed'] = True
    return out
