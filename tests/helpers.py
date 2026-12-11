"""Scripted API replies shared by the transport tests."""

import json


def response(answer=None, **changes):
    """One Messages API reply, with the parts under test replaced."""
    value = {
        'model': 'claude-opus-5-5',
        'id': 'msg_unit_only',
        'stop_reason': 'end_turn',
        'usage': {'input_tokens': 100, 'output_tokens': 50},
        'content': [
            {'type': 'thinking', 'thinking': 'private-unit-thinking'},
            {'type': 'text', 'text': json.dumps(answer or {'unresolved': True, 'reason': 'unit ambiguity'})},
        ],
    }
    return {**value, **changes}
