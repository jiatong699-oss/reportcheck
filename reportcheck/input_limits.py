"""One reviewed v3 admission policy shared by dev and formal requests."""
from .common import CheckError

V3_INPUTS = {'resolver': 16000, 'judge': 16000, 'report_judge': 20000}


def limit(config, role):
    roles = config.get('input_tokens_by_role')
    if roles is not None:
        if (config.get('operation_schema_version') != 'v3' or roles != V3_INPUTS
                or any(type(v) is not int for v in roles.values())):
            raise CheckError('v3_fixed_input_limits_required')
        return roles.get(role, config.get('max_input_tokens', 16000))
    return config.get('max_input_tokens', 16000)
