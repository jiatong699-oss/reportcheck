// Checks how API replies become error codes (site/src/lib/apierror.ts). No network.
//   node --experimental-strip-types site/scripts/apierror-test.mjs
import { classify, errorCode, joinError } from '../src/lib/apierror.ts';
import { FATAL, TRANSIENT } from '../src/lib/attempt.ts';

const cases = [
  // [name, status, error body, via relay, expected code, expected detail]
  ['relay daily cap', 429, { type: 'relay_limit' }, true, 'relay_limit'],
  ['relay without key configured', 503, { type: 'relay_off' }, true, 'relay_unavailable'],
  ['relay paused after the site account hit its usage limit', 503, { type: 'relay_off' }, true, 'relay_unavailable'],
  ['relay refuses the shape', 403, { type: 'not_allowed' }, true, 'relay_refused'],
  ['relay refuses a large body', 413, { type: 'too_large' }, true, 'relay_refused'],
  ['site key expired', 401, { type: 'authentication_error', message: 'invalid x-api-key' }, true, 'relay_unavailable'],
  [
    'site account at its usage limit',
    400,
    {
      type: 'invalid_request_error',
      message: 'You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.',
    },
    true,
    'relay_unavailable',
  ],
  [
    'site account without credit',
    400,
    { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' },
    true,
    'relay_unavailable',
  ],
  ['own key rejected', 401, { type: 'authentication_error', message: 'invalid x-api-key' }, false, 'invalid_key'],
  ['own key without the model', 404, { type: 'not_found_error', message: 'model: claude-opus-5-5' }, false, 'key_no_access'],
  ['own key not permitted', 403, { type: 'permission_error', message: 'no access' }, false, 'key_no_access'],
  ['own key from a region Anthropic refuses', 403, { type: 'forbidden', message: 'Request not allowed' }, false, 'region_blocked'],
  ['relay egress in a region Anthropic refuses', 403, { type: 'forbidden', message: 'Request not allowed' }, true, 'relay_unavailable'],
  [
    'own account at its usage limit',
    400,
    { type: 'invalid_request_error', message: 'You have reached your specified API usage limits.' },
    false,
    'usage_limit',
  ],
  ['own account without credit', 400, { type: 'invalid_request_error', message: 'Your credit balance is too low.' }, false, 'no_credit'],
  ['rate limited', 429, { type: 'rate_limit_error', message: 'slow down' }, false, 'rate_limited'],
  ['overloaded', 529, { type: 'overloaded_error', message: 'Overloaded' }, true, 'overloaded'],
  ['too large upstream', 413, { type: 'request_too_large', message: 'Request exceeds the maximum size' }, false, 'too_large'],
  [
    'other refusal keeps its reason',
    400,
    { type: 'invalid_request_error', message: 'messages.0.content: text must be non-empty' },
    true,
    'request_rejected',
    'messages.0.content: text must be non-empty',
  ],
  ['refusal without a body', 400, null, false, 'request_rejected'],
];

const results = [];
for (const [name, status, body, viaRelay, code, detail] of cases) {
  const got = classify(status, body, viaRelay);
  const ok = got.code === code && got.detail === detail;
  results.push(ok);
  if (!ok) console.log('FAIL', name, JSON.stringify(got));
}
const joined = joinError({ code: 'request_rejected', detail: 'why' });
results.push(joined === 'request_rejected\nwhy' && errorCode(joined) === 'request_rejected' && errorCode('invalid_key') === 'invalid_key');
results.push(
  ['relay_unavailable', 'invalid_key', 'usage_limit', 'region_blocked'].every((c) => FATAL.has(c)) &&
    !FATAL.has('request_rejected') &&
    !FATAL.has('too_large'),
);
const ok = results.every(Boolean);
console.log(ok ? 'APIERROR_TEST_OK' : 'APIERROR_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
