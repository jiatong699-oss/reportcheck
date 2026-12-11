"""Complete-report model protocol. No gold or extractor targets in the payload."""
from .common import CheckError
from .protocol import BASELINE_SCHEMA, validate_schema
from .comparison import baseline_payload, baseline_result
from .report_annotation import literal_at

SPAN_SCHEMA = {'type':'object','additionalProperties':False,'required':['start','end'],
               'properties':{'start':{'type':'integer'},'end':{'type':'integer'}}}
CLAIM_SCHEMA = {'type':'object','additionalProperties':False,
    'required':['literal','sentence','span','sentence_span','verdict','resolution'],
    'properties':{**BASELINE_SCHEMA['properties'], 'literal':{'type':'string','minLength':1,'maxLength':1000},
                  'sentence':{'type':'string','minLength':1,'maxLength':20000},
                  'span':SPAN_SCHEMA,'sentence_span':SPAN_SCHEMA}}
REPORT_SCHEMA = {'type':'object','additionalProperties':False,'required':['claims'],
                 'properties':{'claims':{'type':'array','items':CLAIM_SCHEMA,'maxItems':1000}}}


def payload(text, raw, contract):
    result = baseline_payload({'report':text},raw,contract)
    result['task'] = ('Extract every atomic numeric claim from the COMPLETE report, then independently judge it. '
        'Include unsupported/ambiguous claims as unresolved. Exclude standalone dates/identifiers. '
        'Each numeric literal is a separate target. Preserve literal and containing sentence exactly. '
        'span and sentence_span are absolute [start,end) UTF-16 code-unit offsets in report, including whitespace. '
        'No supplied target list; do not use tools. Return {claims:[{literal,sentence,span,sentence_span,verdict,resolution}]}.')
    result['policy']['response'] = 'Follow the full-report JSON Schema. For unresolved use resolution=null.'
    return result


def aligned_claims(answer, text, data, contract, report_id):
    validate_schema(answer,REPORT_SCHEMA)
    predictions = []
    for row in answer['claims']:
        prediction = {**row,'report_id':report_id}
        try:
            baseline_result({k:row[k] for k in ('verdict','resolution')},data,contract)
        except CheckError as exc:
            prediction['reference_error'] = exc.code
        # Position validation is independent of reference validity.
        try:
            if literal_at(text,row['span']) != row['literal'] or literal_at(text,row['sentence_span']) != row['sentence']:
                raise CheckError('model_span_text_mismatch')
            if not row['sentence_span']['start'] <= row['span']['start'] < row['span']['end'] <= row['sentence_span']['end']:
                raise CheckError('model_span_outside_sentence')
        except CheckError as exc:
            # Keep the emission and original answer for unchanged scoring.
            prediction['alignment_error'] = exc.code
        errors = {layer: prediction[field] for layer, field in
                  [('reference', 'reference_error'), ('alignment', 'alignment_error')] if field in prediction}
        if errors: prediction['validation_errors'] = errors
        predictions.append(prediction)
    return predictions
