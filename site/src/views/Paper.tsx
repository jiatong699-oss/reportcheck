import { Fragment, type ReactNode, useEffect } from 'react';
import { useT } from '../i18n';
import { type Item, type Model } from '../lib/model';
import { labelOf } from './shared';
import { shownOf } from './outside';

export type PaperTools = {
  pop: string | null;
  explain: string | null;
  onPick: (id: string) => void;
  actions: (i: Item) => ReactNode;
  explanation: (i: Item) => ReactNode;
};

type Block = { kind: 'h1' | 'h2' | 'p'; start: number; end: number };

export function splitBlocks(text: string): Block[] {
  const out: Block[] = [];
  let i = 0;
  let para: { start: number; end: number } | null = null;
  const flush = () => {
    if (para) {
      out.push({ kind: 'p', ...para });
      para = null;
    }
  };
  while (i <= text.length) {
    const nl = text.indexOf('\n', i);
    const end = nl === -1 ? text.length : nl;
    const line = text.slice(i, end);
    const lineEnd = line.endsWith('\r') ? end - 1 : end;
    const h = /^(#{1,6})\s+/.exec(line);
    if (!line.trim()) flush();
    else if (h) {
      flush();
      out.push({ kind: h[1].length === 1 ? 'h1' : 'h2', start: i + h[0].length, end: lineEnd });
    } else if (para) para.end = lineEnd;
    else para = { start: i + (/^\s*[-*]\s+/.exec(line)?.[0].length ?? 0), end: lineEnd };
    if (nl === -1) break;
    i = nl + 1;
  }
  flush();
  return out;
}

export function Paper({
  model,
  current,
  onSelect,
  tools,
  only,
}: {
  model: Model;
  current?: string;
  onSelect: (id: string, el: HTMLElement) => void;
  tools?: PaperTools;
  only?: Set<string>;
}) {
  const t = useT();
  const text = model.check.report;
  const blocks = splitBlocks(text);
  const titleIdx = blocks.findIndex((b) => b.kind === 'h1');
  useEffect(() => {
    if (!tools?.pop) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest?.('.lit-wrap')) tools.onPick(tools.pop!);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [tools?.pop]);
  const inBlock = (i: Item, s: number, e: number) => i.claim.location.start >= s && i.claim.location.end <= e;
  const render = (s: number, e: number): ReactNode[] => {
    const marks = model.items
      .filter((i) => inBlock(i, s, e) && (!only || only.has(i.id)))
      .sort((a, b) => a.claim.location.start - b.claim.location.start);
    const out: ReactNode[] = [];
    let pos = s;
    for (const i of marks) {
      if (i.claim.location.start < pos) continue;
      out.push(text.slice(pos, i.claim.location.start));
      out.push(
        <span key={i.id} className="lit-wrap">
          <button
            className={`literal ${shownOf(i)}${current === i.id ? ' selected' : ''}`}
            data-claim={i.id}
            aria-pressed={current === i.id}
            aria-label={t(
              `View evidence for ${i.reported}: ${labelOf(t, shownOf(i))}`,
              `查看 ${i.reported} 的证据：${labelOf(t, shownOf(i))}`,
            )}
            aria-haspopup={tools ? 'menu' : undefined}
            aria-expanded={tools ? tools.pop === i.id : undefined}
            onClick={(ev) => {
              onSelect(i.id, ev.currentTarget);
              tools?.onPick(i.id);
            }}
          >
            {text.slice(i.claim.location.start, i.claim.location.end)}
          </button>
          {tools && tools.pop === i.id && (
            <span className="ws-pop" role="menu" lang={undefined}>
              {tools.actions(i)}
            </span>
          )}
        </span>,
      );
      pos = i.claim.location.end;
    }
    out.push(text.slice(pos, e));
    return out;
  };
  // A worksheet read as the report: one paragraph per row, title lines without tabs.
  const sheet = !!model.check.book && text.includes('\t');
  const explained = tools?.explain ? model.items.find((i) => i.id === tools.explain) : undefined;
  return (
    <div className={'paper' + (sheet ? ' sheet' : '')} lang={sheet ? undefined : 'en'}>
      <div className="paper-meta" lang={undefined}>
        {model.check.reportName}
      </div>
      <h2>{titleIdx >= 0 ? text.slice(blocks[titleIdx].start, blocks[titleIdx].end) : model.check.title}</h2>
      <div className="paper-byline">
        {model.check.subtitle ?? model.check.csvName}
        <span>·</span>
        {model.check.kind === 'sample' ? 'Example' : model.check.csvName}
      </div>
      {blocks.map((b, k) => {
        if (k === titleIdx) return null;
        if (b.kind !== 'p') return <h3 key={k}>{render(b.start, b.end)}</h3>;
        return (
          <Fragment key={k}>
            <p className={sheet && !text.slice(b.start, b.end).includes('\t') ? 'sheet-title' : undefined}>{render(b.start, b.end)}</p>
            {explained && inBlock(explained, b.start, b.end) && <div lang={undefined}>{tools!.explanation(explained)}</div>}
          </Fragment>
        );
      })}
      <div className="paper-end" lang={undefined}>
        {model.check.kind === 'sample' ? t('Example report.', '示例报告。') : t('Original text, unchanged.', '原文，未作修改。')}
      </div>
    </div>
  );
}
