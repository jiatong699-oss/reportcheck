"""One explicitly scoped role exception. All ordinary ceilings remain 4096."""
from .common import CheckError

CAPACITY_SCOPE = 'enum-dev-8192-2026-11-08'
FORMAL_SCOPE = 'natural-opus-main-2026-11-03'


def limits(config, provider, model):
    scope = config.get('output_limit_scope')
    values = config.get('output_tokens_by_role', {})
    if scope is not None and (scope not in {CAPACITY_SCOPE, FORMAL_SCOPE} or provider not in {'anthropic', 'fake'}
            or model != 'claude-opus-5-5' or config.get('effort') != 'low'
            or not isinstance(values, dict) or values.get('report_judge') != (16000 if scope == FORMAL_SCOPE else 8192)):
        raise CheckError('output_limit_scope_invalid')
    if not isinstance(values, dict) or set(values)-{'resolver', 'judge', 'writer', 'report_judge'}:
        raise CheckError('role_output_limits_invalid')
    if scope == FORMAL_SCOPE and (values != {'resolver':1024,'judge':1024,'report_judge':16000}
            or set(config.get('reference_enum_roles',[])) != {'resolver','judge','report_judge'}
            or set(config.get('structured_output_roles',[])) != {'resolver','judge','report_judge'}):
        raise CheckError('formal_fixed_role_limits_required')
    for role, value in values.items():
        ceiling = (16000 if scope == FORMAL_SCOPE else 8192) if scope in {CAPACITY_SCOPE,FORMAL_SCOPE} and role == 'report_judge' else 4096
        if type(value) is not int or not 1 <= value <= ceiling:
            raise CheckError('role_output_limits_invalid')
    return values


def ceiling(config, role):
    scope = config.get('output_limit_scope')
    return (16000 if scope == FORMAL_SCOPE else 8192) if scope in {CAPACITY_SCOPE,FORMAL_SCOPE} and role == 'report_judge' else 4096
