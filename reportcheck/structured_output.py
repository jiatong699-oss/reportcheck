"""Approved API schema projection; the original local schema stays authoritative."""
from copy import deepcopy
from .common import CheckError

PROTOCOL = 'eval-anthropic-json-v1'
PROJECTION = 'projection-v1'
ROLES = {'resolver', 'judge', 'report_judge'}
LOCAL_ONLY = {'minLength', 'maxLength', 'maxItems', 'uniqueItems', 'pattern'}
API_KEYS = {'type', 'enum', 'const', 'anyOf', 'properties', 'required',
            'additionalProperties', 'items'}


def configured_roles(config, provider):
    roles = config.get('structured_output_roles', [])
    if (not isinstance(roles, list) or any(not isinstance(r, str) or r not in ROLES for r in roles)
            or len(set(roles)) != len(roles) or (roles and provider != 'anthropic')):
        raise CheckError('structured_output_roles_invalid')
    return roles


def project_schema(schema):
    if not isinstance(schema, dict) or set(schema) - API_KEYS - LOCAL_ONLY:
        raise CheckError('unsupported_api_schema_keyword')
    result = {}
    for key, value in schema.items():
        if key in LOCAL_ONLY:
            continue
        if key == 'properties':
            result[key] = {name: project_schema(child) for name, child in value.items()}
        elif key == 'anyOf':
            result[key] = [project_schema(child) for child in value]
        elif key == 'items':
            result[key] = project_schema(value)
        else:
            result[key] = deepcopy(value)
    if 'enum' in result and 'type' not in result:
        types = {type(value) for value in result['enum']}
        names = {str: 'string', int: 'integer', bool: 'boolean', type(None): 'null'}
        if len(types) != 1 or next(iter(types)) not in names:
            raise CheckError('unsupported_api_schema_enum')
        result['type'] = names[next(iter(types))]
    if result.get('type') == 'object' and result.get('additionalProperties') is not False:
        raise CheckError('api_schema_object_must_be_closed')
    return result


def failure_category(code):
    if code in {'provider_invalid_json', 'provider_empty_text', 'provider_unexpected_content'}:
        return 'json_parse'
    if code == 'invalid_model_response_schema' or code in {
            'reference_enum_entry_limit','reference_enum_byte_limit','reference_enum_schema_size_limit',
            'reference_enum_optional_limit','reference_enum_union_limit'}:
        return 'schema'
    if 'span' in code or 'alignment' in code or code == 'split_surrogate_pair':
        return 'alignment'
    reference_errors = {'invalid_metric_ref', 'invalid_selector_ref', 'unknown_value_ref',
                        'invalid_period_refs', 'missing_base_end', 'invalid_filters',
                        'duplicate_filter', 'extra_operation_fields'}
    if code in reference_errors or any(part in code for part in
                                      ('resolver_ref', 'resolver_period', 'resolution', 'candidate', 'reference')):
        return 'reference'
    if any(part in code for part in ('budget', 'limit', 'cost', 'usage', 'reconciliation')):
        return 'budget_or_accounting'
    return 'transport_or_completion'


def failure_counts(records, predictions=()):
    """Technical diagnostics only; no filtering of evaluation populations."""
    from collections import Counter
    counts = Counter()
    for record in records:
        codes = record.get('validation_errors')
        if isinstance(codes, dict): codes = list(codes.values())
        if not codes:
            code = record.get('error') or record.get('validation_error')
            codes = [code] if code else []
        for category in {failure_category(code) for code in codes if code and code != 'resolver_unresolved'}:
            counts[category] += 1
    for prediction in predictions:
        codes = prediction.get('validation_errors')
        if isinstance(codes, dict): codes = list(codes.values())
        if codes:
            categories = {failure_category(code) for code in codes if code}
        else:
            categories = set()
            if prediction.get('reference_error'):
                categories.add('reference')
            alignment = prediction.get('alignment_error')
            if alignment:
                # Legacy position fields may contain arbitrary error codes or
                # old reference errors; preserve their provenance and dedup.
                categories.add('reference' if failure_category(alignment) == 'reference'
                               else 'alignment')
        counts.update(categories)
    return dict(sorted(counts.items()))
