// The request that looks for the web page a printed PDF came from when its footer has no whole address: the model
// searches the web (its web search tool, through the relay or with the visitor's key) and names the pages it thinks
// are that document. The site does not take its word: each candidate is read through /api/page and used only when it
// is the same document (printed.ts). Plain module: site/scripts/regression-test.mjs imports it directly.
import spec from './findpage.json' with { type: 'json' };
import type { Hints } from './printed.ts';

/** The request body: the fixed system prompt and tools the relay allows, and what is known of the PDF. */
export function searchBody(q: Hints & { lines: string }): string {
  const known = { name: q.name, title: q.title, site: q.site, lines: q.lines };
  return JSON.stringify({
    model: 'claude-opus-5-5',
    max_tokens: spec.max_tokens,
    system: spec.system,
    tools: spec.tools,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: JSON.stringify(known) }],
  });
}

const ADDRESS = /https?:\/\/[^\s<>"'`，。、；）)\]]+/gi;

/** The addresses a reply names, the model's picks first, then the search results in the order found. */
export function candidates(content: unknown): string[] {
  const blocks = Array.isArray(content) ? (content as { type?: string; text?: unknown; content?: unknown }[]) : [];
  const picked = blocks.flatMap((b) => (b?.type === 'text' && typeof b.text === 'string' ? (b.text.match(ADDRESS) ?? []) : []));
  const results = blocks.flatMap((b) =>
    b?.type === 'web_search_tool_result' && Array.isArray(b.content)
      ? (b.content as { type?: string; url?: unknown }[])
          .filter((r) => r?.type === 'web_search_result' && typeof r.url === 'string')
          .map((r) => r.url as string)
      : [],
  );
  return [...new Set([...picked.map((a) => a.replace(/[.,:;!?]+$/, '')), ...results])].filter((a) => /^https?:\/\//i.test(a));
}
