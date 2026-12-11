"""Bounded, string-preserving parser. All input is data, never executable."""
import csv
import io
import re
from .common import CheckError, digest


def dataset(data):
    if len(data) > 20 * 1024 * 1024:
        raise CheckError('csv_too_large')
    try:
        text = data.decode('utf-8-sig')
    except UnicodeError:
        raise CheckError('invalid_utf8') from None
    if '\x00' in text:
        raise CheckError('invalid_csv_character')
    csv.field_size_limit(65536)
    reader = csv.reader(io.StringIO(text, newline=''), strict=True)
    try:
        headers = next(reader)
        if not headers or any(not x.strip() for x in headers):
            raise CheckError('empty_column_name')
        if len(set(headers)) != len(headers):
            raise CheckError('duplicate_column_name')
        if len(headers) > 50:
            raise CheckError('too_many_columns')
        last = reader.line_num
        rows = []
        for index, values in enumerate(reader, 1):
            if index > 5000:
                raise CheckError('too_many_rows')
            if len(values) != len(headers):
                raise CheckError('damaged_record')
            rows.append({'row_id': f'row:{index}', 'record_number': index,
                         'source_lines': [last + 1, reader.line_num],
                         'values': dict(zip(headers, values))})
            last = reader.line_num
    except StopIteration:
        raise CheckError('empty_csv') from None
    except csv.Error:
        raise CheckError('damaged_record') from None
    if not rows:
        raise CheckError('empty_dataset')
    result={'sha256': digest(data), 'headers': headers, 'rows': rows}
    if b'\r\n' in data:result['lf_sha256']=digest(data.replace(b'\r\n',b'\n'))
    return result


def report(data):
    if len(data) > 2 * 1024 * 1024:
        raise CheckError('report_too_large')
    try:
        text = data.decode('utf-8-sig')
    except UnicodeError:
        raise CheckError('invalid_utf8') from None
    if '\x00' in text or len(re.findall(r'\b\w+\b', text)) > 20000:
        raise CheckError('report_domain_exceeded')
    return text
