// Sends one request body (built by the engine worker) to the Anthropic Messages API: with the visitor's own key
// directly, otherwise through the site's relay (/api/claude), which accepts only this site's request shapes and
// has a daily cap. The visitor's key lives only in page memory.
import { classify, errorCode, joinError } from './apierror';
import { attempt, type Reply } from './attempt';
import { errorText } from './errors';
import { candidates, searchBody } from './findpage';
import { type Search } from './printed';

const PRICE_IN = 4; // USD per million input tokens, claude-opus-5-5
const PRICE_OUT = 20;

export const costOf = (u?: { input_tokens: number; output_tokens: number }) =>
  u ? (u.input_tokens * PRICE_IN + u.output_tokens * PRICE_OUT) / 1e6 : 0;

let relay: Promise<boolean> | null = null;
/** Whether the site's relay is on (it answers GET /api/claude with {enabled: true} once its key works). */
export function relayAvailable(): Promise<boolean> {
  relay ??= fetch('/api/claude', { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => !!d?.enabled)
    .catch(() => false);
  return relay;
}
/** After the relay reported its own key or account unusable, ask for the visitor's key instead of retrying it. */
const markRelayDown = () => {
  relay = Promise.resolve(false);
};

/** One request with a time limit, retried a little when the connection or the service fails for a moment. */
export const callClaude = (body: string, key: string, timeout: number, signal?: AbortSignal) =>
  attempt((s) => once(body, key, s), { timeout, signal });

/** The same for a conversation with tools: the answer is the whole reply (thinking, text and tool calls), which goes
 *  back unchanged with the results. */
export const callWithTools = (body: string, key: string, timeout: number, signal?: AbortSignal) =>
  attempt((s) => once(body, key, s, true), { timeout, signal });

async function once(body: string, key: string, signal: AbortSignal, tools = false): Promise<Reply> {
  let res: Response;
  try {
    res = key
      ? await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          body,
          signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2026-10-21',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        })
      : await fetch('/api/claude', { method: 'POST', body, signal, credentials: 'omit', headers: { 'content-type': 'application/json' } });
  } catch {
    return { error: signal.aborted ? 'cancelled' : 'network' };
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    return { error: res.ok ? 'bad_response' : joinError(classify(res.status, null, !key)) };
  }
  if (!res.ok) {
    const e = classify(res.status, data?.error, !key);
    console.warn('Anthropic request failed', res.status, data?.error?.type, data?.error?.message);
    if (e.code === 'relay_unavailable') markRelayDown();
    return { error: joinError(e), wait: Number(res.headers.get('retry-after')) || undefined };
  }
  const usage =
    data?.usage && typeof data.usage.input_tokens === 'number'
      ? { input_tokens: data.usage.input_tokens, output_tokens: data.usage.output_tokens }
      : undefined;
  const stop = data?.stop_reason;
  // A turn of the web search tool may pause after its searches; what it found is in the reply.
  if (stop !== 'end_turn' && !(tools && (stop === 'tool_use' || stop === 'pause_turn'))) return { error: stop === 'refusal' ? 'refused' : 'incomplete', usage };
  const content = Array.isArray(data.content) ? data.content : [];
  if (tools) return content.length ? { answer: content, usage } : { error: 'incomplete', usage };
  const text = content
    .filter((b: any) => b?.type === 'text')
    .map((b: any) => b.text)
    .join('');
  try {
    return { answer: JSON.parse(text), usage };
  } catch {
    return { error: 'invalid_json', usage };
  }
}

/** Looks for the page a printed PDF came from with the model's web search: with the visitor's key, otherwise through
 *  the relay (its cost counts against the visitor's daily share). Throws when neither can be used. */
export const pageSearch =
  (key: string): Search =>
  async (q) => {
    if (!key && !(await relayAvailable())) throw new Error('relay_unavailable');
    const r = await callWithTools(searchBody(q), key, SEARCH_MS);
    if (r.error !== undefined) throw new Error(r.error);
    return candidates(r.answer);
  };
const SEARCH_MS = 90000;

export function claudeError(error: string, lang: 'en' | 'zh'): string {
  const code = errorCode(error);
  const detail = error.slice(code.length + 1);
  const m: Record<string, [string, string]> = {
    invalid_key: ['The API key was rejected.', 'API 密钥无效。'],
    key_no_access: ['This API key cannot use the model the check needs.', '这个密钥无法使用核验所需的模型。'],
    region_blocked: [
      'Anthropic does not accept requests from the network region this page is using. Try again from another network.',
      'Anthropic 不接受来自当前网络所在地区的请求，请换一个网络后再试。',
    ],
    usage_limit: ['The account behind this key has reached its usage limit.', '这个密钥所在账户已达到用量上限。'],
    relay_unavailable: [
      'Checking without a key is unavailable right now. Add your own key in Settings to continue.',
      '免密钥复核暂时不可用。可以在“设置”里填入自己的密钥后继续。',
    ],
    relay_refused: [
      'This request is outside what checking without a key supports. Add your own key in Settings to continue.',
      '这次请求超出了免密钥复核的范围。可以在“设置”里填入自己的密钥后继续。',
    ],
    too_large: ['This request is too large.', '这次请求的内容太长。'],
    some_failed: [
      'Some numbers could not be re-checked this time; reloading the page tries them again.',
      '有些数字这次没能复核，刷新页面后会自动再试。',
    ],
    rate_limited: ['Too many requests; wait a moment and try again.', '请求太频繁，请稍后再试。'],
    no_credit: ['The account behind this key has no credit left.', '这个密钥所在账户余额不足。'],
    overloaded: ['The model is busy; try again shortly.', '模型暂时繁忙，请稍后再试。'],
    request_rejected: ['The request was rejected.', '请求被拒绝。'],
    timeout: ['The model took too long to answer.', '模型太久没有回复。'],
    request_limit: ['This report has used all the requests one check may make.', '这份报告的请求次数已用完。'],
    network: ['Could not reach the Anthropic API.', '无法连接 Anthropic API。'],
    cancelled: ['Stopped.', '已停止。'],
    refused: ['The model declined this request.', '模型拒绝了这个请求。'],
    incomplete: ['The model reply was cut off.', '模型回复不完整。'],
    invalid_json: ['The model reply was not valid JSON.', '模型回复格式不正确。'],
    bad_response: ['Unexpected reply from the API.', 'API 返回了无法识别的内容。'],
    invalid_model_response_schema: ['The model reply did not match the schema.', '模型回复不符合约定的格式。'],
    book_too_large: [
      'This workbook has too many columns to check in one go. Choose one worksheet as the data instead.',
      '这个工作簿的列太多，没法一次核对。可以改选一张工作表作数据。',
    ],
    relay_limit: [
      'Today’s free checks are used up. Try again tomorrow, or add your own key in Settings.',
      '今天的免费次数已用完。明天再试，或在“设置”里填入自己的密钥。',
    ],
  };
  // A code of the engine or the page has its message there; any other is logged, never shown as a code.
  if (!m[code]) return errorText(code, lang);
  const v = m[code];
  const text = lang === 'zh' ? v[1] : v[0];
  if (!detail) return text;
  if (code === 'some_failed') return text + (lang === 'zh' ? '原因：' : ' Reason: ') + claudeError(detail, lang);
  return text + (lang === 'zh' ? `（${detail}）` : ` (${detail})`);
}
