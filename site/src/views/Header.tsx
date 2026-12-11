import { type View } from '../App';
import { warmEngine } from '../engine/client';
import { useLang, useT } from '../i18n';
import { type Props } from './shared';

export function Header(p: Props & { onAppearance: () => void }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const cur = p.route.view;
  const navTo = (v: View) => p.go(v, v === 'home' ? {} : {});
  return (
    <header className="top">
      <a
        className="brand"
        href="#home"
        onClick={(e) => {
          e.preventDefault();
          navTo('home');
        }}
        aria-label={t('ReportCheck overview', 'ReportCheck 概览')}
      >
        <img src="/logo.png" width="48" height="46" alt="" />
        <span>ReportCheck</span>
      </a>
      <nav className="toolbar" aria-label={t('Main navigation', '主导航')}>
        {(
          [
            ['home', t('Overview', '概览')],
            ['review', t('Report', '报告')],
            ['source', t('Source data', '数据源')],
            ['results', t('Results', '评测结果')],
          ] as const
        ).map(([v, label]) => (
          <button key={v} aria-current={cur === v || (v === 'review' && cur === 'detail') ? 'page' : undefined} onClick={() => navTo(v)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="header-actions">
        <button
          id="languageToggle"
          lang={lang === 'zh' ? 'en' : 'zh-CN'}
          aria-label={lang === 'zh' ? 'Switch to English' : '切换到中文'}
          onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
        >
          {lang === 'zh' ? 'EN' : '中文'}
        </button>
        <button id="appearanceToggle" aria-haspopup="dialog" onClick={p.onAppearance}>
          {t('Settings', '设置')}
        </button>
        <button
          className="new-check"
          onClick={() => {
            warmEngine();
            p.go('start');
          }}
        >
          {t('New check', '新建核验')} <span aria-hidden="true">＋</span>
        </button>
      </div>
    </header>
  );
}
