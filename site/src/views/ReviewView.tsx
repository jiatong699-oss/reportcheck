import { useEffect, useRef, useState } from 'react';
import { type Filter, type Rail } from '../App';
import { shortOf } from '../Recheck';
import { useAgent } from '../agent';
import { Answer, Composer, explainLocal, useAsk } from '../ask';
import { useLang, useT } from '../i18n';
import { checkDoc } from '../lib/exports';
import { ExportMenu } from './ExportMenu';
import { colLetter, csvLine, type Item } from '../lib/model';
import { bucketOf, groupRepeats } from '../lib/review';
import { BOOK_CAP } from '../lib/book';
import { ownCounts } from '../lib/owntables';
import { isClipped } from '../lib/pdftext';
import { fillNote } from '../lib/printed';
import { Conflicts } from './Conflicts';
import { Evidence } from './Evidence';
import { Paper, type PaperTools } from './Paper';
import { ReportSummary } from './ReportSummary';
import { Subtotals } from '../BookViews';
import { labelOf, type WithModel } from './shared';
import { listedOf, needsOutside, OUTSIDE_KINDS, outsideApart, shownOf, stripCounts } from './outside';

export function ReviewView(p: WithModel) {
  const t = useT();
  const { lang } = useLang();
  const { model, route } = p;
  const agent = useAgent();
  useEffect(() => {
    if (!route.locate?.startsWith('claim:')) return;
    const el = document.querySelector<HTMLElement>(`.paper [data-claim="${route.locate.slice(6)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    const id = setTimeout(() => el.classList.remove('flash'), 2400);
    return () => clearTimeout(id);
  }, [route.locate]);
  const items = model.items;
  const cur = items.find((i) => i.id === route.claim) ?? items[0];
  const isSample = model.check.kind === 'sample';
  const agentEps = agent.episodes(model.check);
  // With a summary, the page is about its key numbers (and any number found wrong); the rest are one click away.
  const sum = agent.summary(model.check);
  const summ = sum && typeof sum === 'object' ? sum : null;
  const [everything, setEverything] = useState(false);
  useEffect(() => setEverything(false), [model.check.id]);
  const keyIds = new Set(summ?.key.map((k) => k.id) ?? []);
  const picked = items.filter((i) => keyIds.has(i.id) || i.verdict === 'mismatch');
  // When every number is a key number there is nothing more to show.
  const narrows = !!summ && picked.length < items.length;
  const focused = narrows && !everything;
  const visible = focused ? picked : items;
  // A workbook check counts every number it checked, as its list does; the key numbers are only shown first. Numbers
  // that need outside data are counted apart from 待确认.
  const counts = stripCounts(items, visible, !!model.check.book);
  const shown = listedOf(items, visible, !!model.check.book, route.filter);
  const rail = route.rail ?? 'evidence';
  const setRail = (r: Rail) => p.replace({ rail: r });
  const [pop, setPop] = useState<string | null>(null);
  const [explain, setExplain] = useState<string | null>(null);
  const [about, setAbout] = useState(true);
  useEffect(() => {
    setPop(null);
    setExplain(null);
  }, [model.check.id]);

  const startTask = (ids: string[]) => {
    agent.run(model.check, ids);
  };
  const asker = useAsk(model, cur, p.go, startTask, p.locals);
  const logRef = useRef<HTMLDivElement>(null);
  const lastTurn = asker.turns[asker.turns.length - 1];
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [asker.turns.length, lastTurn?.status, lastTurn?.trail.length, rail]);

  // A question handed over from the overview.
  useEffect(() => {
    if (!route.ask) return;
    const q = route.ask;
    p.replace({ ask: null, rail: 'ask' });
    asker.ask(q, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.ask]);

  const select = (id: string, el?: HTMLElement | null) => {
    const mobile = innerWidth <= 650;
    if (mobile)
      p.replace({
        claim: id,
        mobile: true,
        rail: 'evidence',
        readScroll: scrollY,
        focus: el?.dataset.claim ? `${el.closest('.claim-list') ? '.claim-list' : '.paper'} [data-claim="${id}"]` : null,
      });
    else p.replace({ claim: id, rail });
    if (mobile)
      requestAnimationFrame(() => {
        window.scrollTo(0, 0);
        document.querySelector<HTMLElement>('.back-link, .ws-crumb .ws-link')?.focus();
      });
  };
  const nextAttention = () => {
    // A number that needs outside data cannot be settled from these files: not one to review.
    const att = visible.filter((i) => i.verdict !== 'match' && !needsOutside(i));
    if (!att.length) return;
    const k = att.findIndex((i) => i.id === cur?.id);
    const n = att[(k + 1) % att.length];
    if (route.list) p.replace({ claim: n.id });
    else select(n.id);
    requestAnimationFrame(() =>
      document
        .querySelector(`.paper [data-claim="${n.id}"], .claim-list [data-claim="${n.id}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    );
  };
  const openAsk = () => {
    if (innerWidth <= 650) p.replace({ mobile: true, rail: 'ask', readScroll: scrollY });
    else setRail('ask');
    setAbout(true);
  };
  const trace = (i: Item) => {
    if (model.check.book) {
      p.go('source', { claim: i.id, locate: i.finding.book?.add ? 'term:add:0' : null });
      return;
    }
    const c = i.rowsAreCandidates ? undefined : i.cells[0];
    p.go('source', { claim: i.id, locate: c ? colLetter(c.col) + csvLine(c.row) : null });
  };

  const tools: PaperTools = {
    pop,
    explain,
    onPick: (id) => setPop((x) => (x === id ? null : id)),
    actions: (i) => (
      <>
        <button
          onClick={() => {
            setExplain((x) => (x === i.id ? null : i.id));
            setPop(null);
          }}
        >
          <span className="ws-spark" aria-hidden="true">
            ✦
          </span>
          {t('Explain', '解释数字')}
        </button>
        <button
          onClick={() => {
            setPop(null);
            trace(i);
          }}
        >
          {t('Trace source', '追溯来源')} ↗
        </button>
      </>
    ),
    explanation: (i) => (
      <div className="ws-explain" role="note">
        <div className="ws-explain-head">
          <b>{t(`About ${i.reported}`, `关于 ${i.reported}`)}</b>
          <button onClick={() => setExplain(null)}>{t('Close', '收起')} ⌃</button>
        </div>
        <p>{explainLocal(i)}</p>
        <div className="ws-explain-links">
          <button
            className="ws-link"
            onClick={() => {
              setRail('evidence');
              requestAnimationFrame(() =>
                document.querySelector('.ws-rail .calculation')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
              );
            }}
          >
            {t('See the calculation', '查看计算依据')} ↗
          </button>
          <span aria-hidden="true">·</span>
          <button className="ws-link" onClick={openAsk}>
            {t('Ask a follow-up', '继续追问')} →
          </button>
        </div>
      </div>
    ),
  };

  const railBody = () => {
    if (rail === 'ask')
      return (
        <div className="ws-askrail">
          <div className="ws-askrail-log" ref={logRef}>
            {!asker.turns.length && (
              <div className="ws-rail-empty">
                <b>{t('Ask about this report', '问这份报告')}</b>
                <p>{t('For example: which numbers are wrong, or where a number comes from.', '比如：哪些数字不对，某个数字出自哪里。')}</p>
              </div>
            )}
            {asker.turns.map((m, i) => (
              <Answer key={i} turn={m} select={(id) => select(id)} compact={i < asker.turns.length - 1} />
            ))}
          </div>
          <div className="ws-askrail-foot">
            <div className="ws-chips small">
              {asker.suggestions(about ? cur : undefined).map((s) => (
                <button
                  key={s}
                  className="chip-q"
                  disabled={asker.busy || agent.progress?.checkId === model.check.id}
                  onClick={() => asker.ask(s, false, about ? cur : undefined)}
                >
                  {s}
                </button>
              ))}
            </div>
            <Composer
              placeholder={
                about && cur
                  ? t(`Ask about ${cur.reported} or the whole report…`, `问 ${cur.reported}，或整份报告……`)
                  : t('Ask about this report…', '问这份报告……')
              }
              busy={asker.busy}
              onSubmit={(q) => asker.ask(q, true, about ? cur : undefined)}
              left={
                about && cur ? (
                  <span className="ws-ctx chip">
                    {t('About', '关于')} {cur.reported}
                    <button type="button" aria-label={t('Ask about the whole report', '改为问整份报告')} onClick={() => setAbout(false)}>
                      ×
                    </button>
                  </span>
                ) : (
                  <span className="ws-ctx">{t('Whole report', '整份报告')}</span>
                )
              }
            />
          </div>
        </div>
      );
    if (!cur && model.check.book && sum !== 'failed')
      return (
        <div className="ev-body">
          <p className="calc-note">
            {t('The key numbers appear here once the report has been read.', '读完报告后，重点数字会显示在这里。')}
          </p>
        </div>
      );
    return cur ? (
      <Evidence {...p} item={cur} onAsk={openAsk} />
    ) : (
      <div className="ev-body">
        <p className="calc-note">{t('This report has no checkable numbers.', '这份报告没有可核验的数字。')}</p>
      </div>
    );
  };

  // A report checked against itself: how many of its numbers it can settle, and how many need last year's data.
  // Counted over all of the report's own numbers, the same base as the start page: not its tables' cells, not dates or
  // codes, not the few the rules leave out.
  const own = model.check.own ? ownCounts(model.check) : null;
  // The tables written in the report; the last table of the check is the report's own numbers.
  const ownTables = Math.max(0, (model.check.book?.length ?? 1) - 1);
  // Of those checked, the numbers with no verdict, by cause: figures the report gives with nothing to work them out
  // from, and numbers whose checking numbers a printed page cut off.
  const ownOutsideZh = !own?.outside
    ? ''
    : `（其中 ${[own.raw ? `${own.raw} 个是报告给出的原始数据，只能对照原始来源` : '', own.cut ? `${own.cut} 个用来核对的数在打印网页时被截掉了` : ''].filter(Boolean).join('，')}）`;
  const ownOutsideEn = !own?.outside
    ? ''
    : ` (${[own.raw ? `${own.raw} are figures the report gives, to be checked against their source` : '', own.cut ? `${own.cut} lost the numbers that would check them where the printed page was cut` : ''].filter(Boolean).join('; ')})`;
  const ownLine = !own
    ? ''
    : t(
        ` ${own.lastYear * 2 > own.total ? 'Most numbers of this report compare with last year. ' : ''}Of its ${own.total} numbers, ${own.lastYear} compare with last year and need last year's data, so they are not checked; of the other ${own.total - own.lastYear}, ${own.checked} were checked${ownOutsideEn}${own.quota ? `, ${own.quota} were not reached because requests did not go through (today's free allowance, say)` : ''}${own.waiting ? `, ${own.waiting} were not checked this time (at most ${BOOK_CAP} a time)` : ''}.`,
        `${own.lastYear * 2 > own.total ? '这份报告的数字大多是和上年的比较。' : ''}报告里共 ${own.total} 个数：${own.lastYear} 个是和上年的比较，需要上年数据，不核对；其余 ${own.total - own.lastYear} 个里，核对了 ${own.checked} 个${ownOutsideZh}${own.quota ? `，${own.quota} 个因请求没有成功（例如今天的免费额度用完）没有核对` : ''}${own.waiting ? `，${own.waiting} 个这次没有核对（每次最多核 ${BOOK_CAP} 个）` : ''}。`,
      );
  // Data with no report: what it is, its own total rows, and questions. Nothing else was checked.
  const alone = model.check.alone;
  if (alone) {
    const cut = alone.filter((k) => k.kept < k.rows);
    const subs = model.check.subtotals ?? [];
    return (
      <section id="review" className="view ws-page">
        <div className="ws-crumb">
          <span>
            <button className="ws-link back-link" data-focus="back" onClick={p.back}>
              ‹ {t('Back to overview', '返回概览')}
            </button>
            <span>
              {model.check.title} / {t('your files', '你的文件')}
            </span>
          </span>
        </div>
        <div className="ws-title-row">
          <div>
            <h1>{t('The data on its own', '数据概览')}</h1>
            <p className="ws-sub">
              {t(
                'There is no report, so only the tables’ own total rows were checked. Ask about the data below.',
                '没有报告，所以只核对了表内的合计行和小计行。可以在下面就这份数据提问。',
              )}
            </p>
          </div>
        </div>
        <div className="ws-strip">
          <button onClick={() => p.go('source')}>
            <em>{t('Data', '数据')}</em>
            {model.check.csvName}
            {t(` · ${model.check.book?.length ?? 0} tables`, ` · ${model.check.book?.length ?? 0} 张数据表`)} ↗
          </button>
        </div>
        <ReportSummary model={model} sum={sum} select={(id) => select(id)} />
        {cut.length > 0 && (
          <p className="calc-note">
            {cut
              .map((k) =>
                t(`"${k.name}" is large: only its first ${k.kept} of ${k.rows} rows were read.`, `「${k.name}」很大，只读入了前 ${k.kept} 行（共 ${k.rows} 行）。`),
              )
              .join(' ')}
          </p>
        )}
        {subs.length ? (
          <Subtotals checks={subs} />
        ) : (
          <p className="calc-note">{t('The tables have no total rows to check.', '表格里没有合计行或小计行可以核对。')}</p>
        )}
        <section className="panel ws-alone-ask" aria-label={t('Questions', '问答')}>
          <div className="ws-askrail-log" ref={logRef}>
            {!asker.turns.length && (
              <div className="ws-rail-empty">
                <b>{t('Ask about this data', '问这份数据')}</b>
                <p>{t('For example: what a column means, or how many rows match something.', '比如：某一列是什么意思，符合某个条件的有多少行。')}</p>
              </div>
            )}
            {asker.turns.map((m, i) => (
              <Answer key={i} turn={m} select={(id) => select(id)} compact={i < asker.turns.length - 1} />
            ))}
          </div>
          <div className="ws-askrail-foot">
            <div className="ws-chips small">
              {asker.suggestions().map((s) => (
                <button key={s} className="chip-q" disabled={asker.busy} onClick={() => asker.ask(s, false)}>
                  {s}
                </button>
              ))}
            </div>
            <Composer placeholder={t('Ask about this data…', '问这份数据……')} busy={asker.busy} onSubmit={(q) => asker.ask(q, true)} />
          </div>
        </section>
      </section>
    );
  }

  return (
    <section id="review" className="view ws-page">
      <div className="ws-crumb">
        <span>
          <button className="ws-link back-link" data-focus="back" onClick={p.back}>
            ‹ {route.mobile ? t('Back to report', '返回报告') : t('Back to overview', '返回概览')}
          </button>
          <span>
            {model.check.title} / {isSample ? t('example', '示例') : t('your files', '你的文件')}
          </span>
        </span>
      </div>
      <div className="ws-title-row">
        <div>
          <h1>{t('Verification results', '核验结果')}</h1>
          <p className="ws-sub">
            {model.check.own
              ? t(
                  `There is no data file, so the report is checked against itself: its parts against its totals, its shares${ownTables ? `, and the ${ownTables} tables it contains` : ''}. A number the report cannot work out says why.`,
                  `没有数据表，所以用报告自己的数${ownTables ? `和它自带的 ${ownTables} 张表` : ''}核对报告内部是否自洽：分项和总数、占比、同一个数前后是否一致。算不出的数会写明原因。`,
                ) + ownLine
              : t('Select a number to see its calculation and source data.', '选择数字，查看计算和源数据。')}
          </p>
        </div>
        <div className="ws-title-actions">
          <ExportMenu doc={() => outsideApart(checkDoc(model, sum && typeof sum === 'object' ? sum : null, lang), model.items, lang)} />
          <button className="ws-btn primary" onClick={nextAttention} disabled={!visible.some((i) => i.verdict !== 'match' && !needsOutside(i))}>
            {t('Next to review', '下一条需关注')} →
          </button>
        </div>
      </div>
      <div className="ws-strip">
        <span>
          <em>{t('Report', '报告')}</em>
          {model.check.reportName}
        </span>
        <button onClick={() => p.go('source')}>
          <em>{t('Data', '数据')}</em>
          {model.check.own
            ? t(
                `The report's own numbers and ${model.check.book!.length - 1} tables in it`,
                `报告里的数和报告自带的 ${model.check.book!.length - 1} 张表`,
              )
            : model.check.csvName}
          {model.check.book && !model.check.own ? t(` · ${model.check.book.length} tables`, ` · ${model.check.book.length} 张数据表`) : ''} ↗
        </button>
      </div>
      <ReportSummary model={model} sum={sum} select={(id) => select(id)} />
      {(isClipped(model.check.report) || model.check.reportFill) && (
        <section className="ws-card ws-clipped">
          {model.check.reportFill && <p>{fillNote(model.check.reportFill, lang)}</p>}
          {isClipped(model.check.report) && (
            <p>
              {t(
                'The ends of this PDF’s lines were cut off when the page was printed (marked ⟨…⟩): that text is not in the file, and numbers cut there are not checked. Download the original file, save the page’s text, or enter the page’s address on the start page, and check that instead.',
                '这份 PDF 的行尾在打印网页时被截掉了（文中标 ⟨…⟩ 处），这部分文字不在文件里，被截断的数字不核对。建议下载原文件、另存网页正文，或在开始页输入网页的网址再核对。',
              )}
            </p>
          )}
        </section>
      )}
      <Conflicts model={model} select={(id) => select(id)} />
      {model.check.subtotals?.length ? <Subtotals checks={model.check.subtotals} /> : null}
      <div className="summary" aria-label={t('Check counts', '核验项统计')}>
        {(
          [
            [
              'all',
              model.check.bookIds || model.check.book ? t('Numbers checked', '核对的数字') : focused ? t('Key numbers', '重点数字') : t('Checks', '核验项'),
              counts.all,
            ],
            ['mismatch', labelOf(t, 'mismatch'), counts.mismatch],
            ['unresolved', labelOf(t, 'unresolved'), counts.unresolved],
            // Each cause of a missing verdict has a box of its own, shown when it counts any number.
            ...OUTSIDE_KINDS.filter((k) => counts[k]).map((k) => [k, labelOf(t, k), counts[k]] as const),
            ['match', labelOf(t, 'match'), counts.match],
          ] as const
        ).map(([k, label, n]) => (
          <button
            key={k}
            className={`metric m-${k}`}
            aria-pressed={route.filter === k}
            onClick={() => {
              // A workbook check's boxes count every number it checked: the list under a box shows them all too.
              if (model.check.book) setEverything(true);
              p.replace({ filter: k as Filter, list: k === 'all' ? route.list : true });
            }}
          >
            <strong>{n}</strong>
            <span>{label}</span>
          </button>
        ))}
      </div>
      <button className="ws-mobile-ask" onClick={openAsk}>
        <span className="ws-spark" aria-hidden="true">
          ✦
        </span>
        {t('Ask about this report', '问这份报告')}
      </button>
      <div className="work-grid">
        <section className={'document panel' + (route.mobile ? ' mobile-hidden' : '')}>
          <div className="panel-head">
            <div className="tabs">
              <button className={route.list ? '' : 'active'} aria-pressed={!route.list} onClick={() => p.replace({ list: false })}>
                {t('Report', '报告原文')}
              </button>
              <button className={route.list ? 'active' : ''} aria-pressed={route.list} onClick={() => p.replace({ list: true })}>
                {t('Checks', '核验项')}
              </button>
            </div>
            {narrows ? (
              <button className="ws-link" aria-pressed={everything} onClick={() => setEverything((x) => !x)}>
                {everything
                  ? t('Key numbers only', '只看重点数字')
                  : t(`Show all numbers (${items.length})`, `显示全部数字（${items.length}）`)}
              </button>
            ) : (
              cur && (
                <span className="file">
                  {cur.index + 1} / {items.length}
                </span>
              )
            )}
          </div>
          {!route.list ? (
            <Paper
              model={model}
              current={cur?.id}
              onSelect={select}
              tools={tools}
              only={focused ? new Set([...visible.map((i) => i.id), ...(cur ? [cur.id] : [])]) : undefined}
            />
          ) : (
            <>
              <div className="claim-list">
                {groupRepeats(shown, (i) => `${i.line}|${i.reported}|${shownOf(i)}|${shortOf(t, i, bucketOf(i, agentEps[i.id], lang))}`).map(
                  ({ lead: i, repeats }) => (
                    <button
                      key={i.id}
                      data-claim={i.id}
                      className={i.id === cur?.id || repeats.some((r) => r.id === cur?.id) ? 'selected' : ''}
                      aria-pressed={i.id === cur?.id}
                      onClick={(e) => select(i.id, e.currentTarget)}
                    >
                      <span className="claim-list-top">
                        <b>{i.reported}</b>
                        <span className={`tag ${shownOf(i)}`}>{labelOf(t, shownOf(i))}</span>
                      </span>
                      <small lang="en">{i.claim.sentence}</small>
                      <span className="claim-list-reason">
                        {shortOf(t, i, bucketOf(i, agentEps[i.id], lang))}
                        {repeats.length
                          ? t(` · ${repeats.length + 1} places in this paragraph`, ` · 本段出现 ${repeats.length + 1} 处`)
                          : ''}{' '}
                        <span aria-hidden="true">→</span>
                      </span>
                    </button>
                  ),
                )}
              </div>
              {!shown.length && (
                <div className="list-empty">
                  {t('No checks match this filter.', '没有符合条件的核验项。')}{' '}
                  <button className="text-button" onClick={() => p.replace({ filter: 'all' })}>
                    {t('Show all', '显示全部')}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        <aside
          className={'evidence panel ws-rail' + (rail === 'ask' ? ' is-ask' : '') + (route.mobile ? ' mobile-open' : '')}
          aria-label={t('Side panel', '侧栏')}
        >
          <div className="panel-head">
            <div className="tabs" role="tablist">
              <button
                role="tab"
                aria-selected={rail === 'evidence'}
                className={rail === 'evidence' ? 'active' : ''}
                onClick={() => setRail('evidence')}
              >
                {t('Evidence', '核验证据')}
              </button>
              <button
                role="tab"
                aria-selected={rail === 'ask'}
                className={rail === 'ask' ? 'active' : ''}
                onClick={() => {
                  setRail('ask');
                  setAbout(true);
                }}
              >
                {t('Ask', '问答')}
                {asker.busy && <span className="ws-pulse" aria-hidden="true" />}
              </button>
            </div>
            {rail === 'evidence' && cur && (
              <span className="file">
                {cur.index + 1} / {items.length}
              </span>
            )}
          </div>
          <div className="ws-rail-body" aria-live="polite">
            {railBody()}
          </div>
        </aside>
      </div>
    </section>
  );
}
