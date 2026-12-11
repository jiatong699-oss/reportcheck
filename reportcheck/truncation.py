"""Counts only; never return or persist answer text or thinking content."""
import json


def complete_items(text):
    """Count complete JSON values in root array / root object's claims array.

    Missing array => unknown (None). A partial final value is never counted.
    Strings, escapes and nesting are handled by the JSON decoder, not brace regex.
    This is syntax progress only, never a successful model validation.
    """
    def reject(value):
        raise ValueError()
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError()
            result[key] = value
        return result
    decoder = json.JSONDecoder(object_pairs_hook=unique, parse_constant=reject)
    def skip(i):
        while i < len(text) and text[i] in ' \t\r\n':
            i += 1
        return i
    i = skip(0)
    if i == len(text):
        return None
    try:
        if text[i] == '{':
            i = skip(i+1)
            while i < len(text) and text[i] != '}':
                key, i = decoder.raw_decode(text, i)
                i = skip(i)
                if not isinstance(key, str) or i == len(text) or text[i] != ':':
                    return None
                i = skip(i+1)
                if key == 'claims':
                    break
                _, i = decoder.raw_decode(text, i)
                i = skip(i)
                if i == len(text) or text[i] != ',':
                    return None
                i = skip(i+1)
        if i == len(text) or text[i] != '[':
            return None
    except (ValueError, RecursionError):
        return None
    count = 0
    i = skip(i+1)
    while i < len(text) and text[i] != ']':
        try:
            value, end = decoder.raw_decode(text, i)
        except (ValueError, RecursionError):
            return count
        after = skip(end)
        if after == len(text):
            # A closed container/string is unambiguous; a numeric prefix is not.
            return count+int(isinstance(value, (dict, list, str)))
        if text[after] not in ',]':
            return count
        count += 1
        if text[after] == ']':
            return count
        i = skip(after+1)
    return count


def counts(blocks):
    if not isinstance(blocks, list) or any(not isinstance(b, dict) or
            (b.get('type') == 'text' and not isinstance(b.get('text'), str)) for b in blocks):
        return {'text_characters': None, 'text_utf8_bytes': None, 'complete_top_level_items': None}
    text = ''.join(b['text'] for b in blocks if b.get('type') == 'text')
    try:
        size = len(text.encode('utf-8'))
    except UnicodeError:
        size = None
    return {'text_characters': len(text), 'text_utf8_bytes': size,
            'complete_top_level_items': complete_items(text)}
