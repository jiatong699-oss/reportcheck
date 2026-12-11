// Turns a non-2xx reply from the Anthropic API (or the site's relay in front of it) into one error code, keeping
// the API's own message for the cases that have no specific code. Plain module: site/scripts/apierror-test.mjs
// imports it directly.

/** Refusals the relay itself returns (site/worker/index.js) before anything reaches Anthropic. */
const RELAY_SHAPE = new Set([
  'method',
  'too_large',
  'not_json',
  'not_an_object',
  'unexpected_field',
  'model',
  'max_tokens',
  'messages',
  'format',
  'effort',
  'not_allowed',
]);

/** Codes that stop a whole run: every later request would fail the same way. */
export const FATAL = new Set([
  'invalid_key',
  'key_no_access',
  'region_blocked',
  'usage_limit',
  'no_credit',
  'relay_limit',
  'relay_unavailable',
  'rate_limited',
  'overloaded',
  'network',
  'cancelled',
]);

export type ApiError = { code: string; detail?: string };

export function classify(status: number, error: { type?: unknown; message?: unknown } | null | undefined, viaRelay: boolean): ApiError {
  const type = typeof error?.type === 'string' ? error.type : '';
  const message = typeof error?.message === 'string' ? error.message.slice(0, 200) : '';
  const text = type + ' ' + message;
  if (viaRelay) {
    if (type === 'relay_limit') return { code: 'relay_limit' };
    if (type === 'relay_off') return { code: 'relay_unavailable' };
    if (RELAY_SHAPE.has(type)) return { code: 'relay_refused' };
    // The site's own key or account: nothing the visitor did, and nothing a retry fixes.
    if (status === 401 || status === 403 || /usage limit|credit|balance|billing/i.test(text)) return { code: 'relay_unavailable' };
  }
  if (status === 401) return { code: 'invalid_key' };
  // Anthropic answers requests from regions it does not serve with 403 {type: "forbidden"}.
  if (type === 'forbidden') return { code: 'region_blocked' };
  if (status === 403 || status === 404) return { code: 'key_no_access' };
  if (status === 429) return { code: 'rate_limited' };
  if (/usage limit/i.test(text)) return { code: 'usage_limit' };
  if (/credit|balance|billing/i.test(text)) return { code: 'no_credit' };
  if (status === 413) return { code: 'too_large' };
  if (status === 529 || status >= 500) return { code: 'overloaded' };
  return message ? { code: 'request_rejected', detail: message } : { code: 'request_rejected' };
}

/** Error strings carry an optional detail after a newline: "code\ndetail". */
export const joinError = (e: ApiError) => (e.detail ? e.code + '\n' + e.detail : e.code);
export const errorCode = (s: string) => s.split('\n', 1)[0];
