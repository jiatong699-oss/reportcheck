// Text of a PowerPoint deck (.pptx): slides in order, each text paragraph (title, bullet) as a paragraph, table rows
// as tab-separated lines. Speaker notes are left out. Plain module: site/scripts/import-test.mjs imports it directly.
import { readEntry } from './zip.ts';
import { unescape } from './xlsx.ts';

const all = (text: string, re: RegExp) => Array.from(text.matchAll(re));
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const runs = (p: string) =>
  unescape(
    all(p.replace(/<a:br\b[^>]*\/>/g, '<a:t> </a:t>'), /<a:t\b[^>]*?(?:\/>|>([\s\S]*?)<\/a:t>)/g)
      .map((m) => m[1] ?? '')
      .join(''),
  );

export async function pptxToText(file: Uint8Array): Promise<string> {
  const text = async (name: string) => {
    const b = await readEntry(file, name);
    return b ? new TextDecoder().decode(b) : null;
  };
  const pres = await text('ppt/presentation.xml');
  const rels = await text('ppt/_rels/presentation.xml.rels');
  if (!pres || !rels) throw new Error('pptx_unreadable');
  const targets = new Map(all(rels, /<Relationship\b[^>]*>/g).map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')] as const));
  const out: string[] = [];
  for (const m of all(pres, /<p:sldId\b[^>]*>/g)) {
    const target = targets.get(/\sr:id="([^"]*)"/.exec(m[0])?.[1]);
    if (!target) continue;
    let xml = await text(target.startsWith('/') ? target.slice(1) : 'ppt/' + target);
    if (!xml) continue;
    xml = xml.replace(
      /<a:tr\b[\s\S]*?<\/a:tr>/g,
      (row) =>
        '<a:p><a:t>' +
        all(row, /<a:tc\b[\s\S]*?<\/a:tc>/g)
          .map((c) =>
            all(c[0], /<a:p\b[\s\S]*?<\/a:p>/g)
              .map((p) => runs(p[0]))
              .join(' ')
              .trim(),
          )
          .join('\t')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;') +
        '</a:t></a:p>',
    );
    for (const p of all(xml, /<a:p\b[\s\S]*?<\/a:p>/g)) {
      const line = runs(p[0]).trim();
      if (line) out.push(line);
    }
  }
  if (!out.length) throw new Error('pptx_unreadable');
  return out.join('\n\n') + '\n';
}
