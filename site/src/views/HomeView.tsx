import { useEffect, useRef, useState } from 'react';
import { useAgent } from '../agent';
import { warmEngine } from '../engine/client';
import { useLang, useT } from '../i18n';
import { errorText } from '../lib/errors';
import { pageSearch } from '../lib/claude';
import { readDropped } from '../lib/materials';
import { buildModel, type Model } from '../lib/model';
import { sampleCheck, SAMPLES } from '../lib/store';
import { labelOf, type Props } from './shared';
import { OUTSIDE_KINDS, shownCounts } from './outside';

export function HomeView(p: Props) {
  const t = useT();
  const { lang } = useLang();
  const agent = useAgent();
  const all = [...p.locals, ...SAMPLES.map((s) => sampleCheck(s, lang))];
  const models = all.map((c) => buildModel(agent.apply(c), lang));
  const count = (m: Model, v: string) => m.items.filter((i) => i.verdict === v).length;
  const [text, setText] = useState('');
  const [attached, setAttached] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const target = models.find((m) => m.check.id === attached) ?? models[0];
  const withMismatch = models.find((m) => count(m, 'mismatch') > 0);
  const shown = showAll ? models : models.slice(0, 3);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest?.('.hm-attach')) setMenu(false);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [menu]);

  const submit = () => {
    const q = text.trim();
    if (!q) return;
    p.go('review', { check: target.check.id, ask: q, rail: 'ask', claim: null, list: false });
  };
  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setErr(null);
    try {
      const mat = await readDropped(Array.from(files), { search: pageSearch(p.apiKey.trim()) });
      p.setMaterials({ ...mat, sampleId: undefined, base: undefined, rows: undefined });
      warmEngine();
      p.go('start');
    } catch (e) {
      setErr(errorText((e as Error).message, lang));
    }
  };
  const status = (m: Model) => {
    const c = shownCounts(m.items);
    const { mismatch: mm, unresolved: ur } = c;
    const rest = OUTSIDE_KINDS.filter((k) => c[k]);
    const tone = mm ? 'mismatch' : ur ? 'unresolved' : rest.length ? rest[0] : 'match';
    const parts = [
      mm ? t(`${mm} mismatch`, `${mm} 不一致`) : '',
      ur ? t(`${ur} need review`, `${ur} 待确认`) : '',
      ...rest.map((k) => (k === 'outside' ? t(`${c[k]} need outside data`, `${c[k]} 需外部数据`) : `${c[k]} ${labelOf(t, k)}`)),
    ].filter(Boolean);
    return (
      <span className="hm-status">
        <i className={tone} aria-hidden="true" />
        {parts.length ? parts.join(' · ') : t('All match', '全部一致')}
      </span>
    );
  };

  return (
    <section id="home" className="view hm">
      <div className="hm-hero">
        <h1>{t('Start a check', '开始一次核验')}</h1>
        <p className="hm-sub">{t('Every number in a report, traceable to its data.', '让报告中的每一个数字，都有据可查。')}</p>
        <form
          className="hm-box"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {attached && (
            <div className="hm-chips">
              <span className="hm-file">
                <span className="hm-file-icon" aria-hidden="true" />
                {target.check.reportName}
                <button type="button" aria-label={t('Remove', '移除')} onClick={() => setAttached(null)}>
                  ×
                </button>
              </span>
            </div>
          )}
          <textarea
            rows={2}
            value={text}
            maxLength={300}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={t('Add a report, or describe what to check…', '添加报告，或描述想核验的内容…')}
            aria-label={t('Add a report, or describe what to check', '添加报告，或描述想核验的内容')}
          />
          <div className="hm-bar">
            <div className="hm-attach">
              <button type="button" className="hm-tool" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((x) => !x)}>
                <span className="hm-plus" aria-hidden="true">
                  ＋
                </span>
                {t('Add files', '添加文件')}
              </button>
              {menu && (
                <div className="hm-menu" role="menu">
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      fileInput.current?.click();
                    }}
                  >
                    {t('Upload a report or data…', '上传报告或数据…')}
                    <small>{t('Word, PDF, PowerPoint, web page, text · Excel, CSV', 'Word、PDF、PPT、网页、文本 · Excel、CSV')}</small>
                  </button>
                  <div className="hm-menu-label">{t('Use an existing report', '使用已有报告')}</div>
                  {models.map((m) => (
                    <button
                      key={m.check.id}
                      role="menuitem"
                      type="button"
                      onClick={() => {
                        setAttached(m.check.id);
                        setMenu(false);
                      }}
                    >
                      {m.check.reportName}
                      <small>{m.check.csvName}</small>
                    </button>
                  ))}
                </div>
              )}
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                accept=".docx,.docm,.doc,.wps,.rtf,.odt,.pdf,.pptx,.htm,.html,.txt,.md,.markdown,text/*,application/pdf,.xlsx,.xlsm,.xls,.et,.ods,.csv,.tsv,.txt,.htm,.html,text/csv"
                onChange={(e) => {
                  void onFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
            <button className="ws-send" type="submit" disabled={!text.trim()} aria-label={t('Send', '发送')}>
              ↑
            </button>
          </div>
        </form>
        {err && (
          <p className="form-error" role="alert">
            {err}
          </p>
        )}
        <nav className="hm-quick" aria-label={t('Quick start', '快速开始')}>
          <button
            onClick={() => {
              warmEngine();
              p.go('start');
            }}
          >
            {t('Check a report', '核验报告')}
          </button>
          {withMismatch && (
            <>
              <span aria-hidden="true">·</span>
              <button
                onClick={() =>
                  p.go('review', {
                    check: withMismatch.check.id,
                    ask: t('Which numbers are wrong?', '哪些数字不对？'),
                    rail: 'ask',
                    claim: null,
                    list: false,
                  })
                }
              >
                {t('Explain mismatches', '解释不一致')}
              </button>
            </>
          )}
        </nav>
      </div>
      <section className="hm-recent" aria-labelledby="recentTitle">
        <div className="hm-recent-head">
          <h2 id="recentTitle">{t('Recent reports', '最近报告')}</h2>
          {models.length > 3 && (
            <button className="ws-link" onClick={() => setShowAll((x) => !x)}>
              {showAll ? t('Show less', '收起') : t(`View all ${models.length}`, `查看全部 ${models.length} 份`)} ›
            </button>
          )}
        </div>
        <ul className="hm-list">
          {shown.map((m) => (
            <li key={m.check.id}>
              <button onClick={() => p.go('review', { check: m.check.id, claim: null, list: false })}>
                <span className="hm-doc" aria-hidden="true" />
                <span className="hm-name">
                  <b>{m.check.reportName}</b>
                  <small>
                    {m.check.csvName} · {t(`${m.items.length} checks`, `${m.items.length} 个核验项`)}
                    {m.check.kind === 'sample' ? t(' · example', ' · 示例') : ''}
                  </small>
                </span>
                {status(m)}
                <span className="hm-chev" aria-hidden="true">
                  ›
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <footer className="hm-foot">
        <button className="ws-link" onClick={() => p.go('plan')}>
          {t('How it works', '了解核验方式')}
        </button>
        <span aria-hidden="true">·</span>
        <button className="ws-link" onClick={() => p.go('results')}>
          {t('Formal evaluation', '正式评测结果')}
        </button>
      </footer>
    </section>
  );
}
