// Picks the page for the current route, with the header and the dialogs around it.
import { useState } from 'react';
import { PARENT, type View } from '../App';
import { BookSource } from '../BookViews';
import { useT } from '../i18n';
import { ContractView } from './ContractView';
import { DetailView } from './DetailView';
import { PlanView } from './GuideView';
import { Header } from './Header';
import { HomeView } from './HomeView';
import { ResultsView } from './ResultsView';
import { ReviewView } from './ReviewView';
import { AppearanceDialog } from './SettingsDialog';
import { CellDialog, SourceView } from './SourceView';
import { StartView } from './StartView';
import { type Props } from './shared';

const WITH_MODEL: View[] = ['review', 'detail', 'source'];

const OWN_CRUMB: View[] = ['home', 'review', 'source'];

export function Views(p: Props) {
  const t = useT();
  const { route, model } = p;
  const [cell, setCell] = useState<{ row: number; col: number; origin: HTMLElement | null } | null>(null);
  const [appearance, setAppearance] = useState(false);
  const backNames: Record<View, string> = {
    home: t('Back to overview', '返回概览'),
    review: t('Back to report', '返回报告'),
    detail: t('Back to evidence details', '返回证据详情'),
    source: t('Back to source data', '返回数据源'),
    start: t('Back to materials', '返回材料'),
    contract: t('Back to column settings', '返回列设置'),
    plan: t('Back to guide', '返回使用说明'),
    results: t('Back to results', '返回评测结果'),
  };
  const parent: View = route.view === 'review' && route.mobile ? 'review' : (p.trail.at(-1)?.view ?? PARENT[route.view]);

  return (
    <>
      <a className="skip" href="#main">
        {t('Skip to main content', '跳到主要内容')}
      </a>
      <div className="shell">
        <div className="app">
          <Header {...p} onAppearance={() => setAppearance(true)} />
          <main id="main">
            {!OWN_CRUMB.includes(route.view) && (
              <>
                {route.view !== 'home' && (
                  <div className="route-bar">
                    <button className="back-link" onClick={p.back} data-focus="back">
                      <span aria-hidden="true">‹</span> {backNames[parent]}
                    </button>
                  </div>
                )}
              </>
            )}
            {WITH_MODEL.includes(route.view) && !model ? (
              <section className="view">
                <div className="title-row">
                  <div>
                    <h1>{p.loading ? t('Loading…', '加载中……') : t('Check not found', '找不到这次核验')}</h1>
                    {!p.loading && (
                      <p className="subtitle">
                        {t('Checks you run are stored only in the browser where you ran them.', '你运行的核验只保存在运行它的浏览器中。')}
                      </p>
                    )}
                  </div>
                </div>
              </section>
            ) : (
              <>
                {route.view === 'home' && <HomeView {...p} />}
                {route.view === 'review' && model && (
                  <ReviewView {...p} model={model} openCell={(row, col, el) => setCell({ row, col, origin: el })} />
                )}
                {route.view === 'detail' && model?.check.book && <ReviewView {...p} model={model} openCell={() => {}} />}
                {route.view === 'detail' && model && !model.check.book && (
                  <DetailView {...p} model={model} openCell={(row, col, el) => setCell({ row, col, origin: el })} />
                )}
                {route.view === 'source' && model?.check.book && (
                  <BookSource
                    model={model}
                    item={model.items.find((i) => i.id === route.claim)}
                    locate={route.locate}
                    back={p.back}
                    toReport={() => p.go('review', { locate: 'claim:' + route.claim, list: false })}
                  />
                )}
                {route.view === 'source' && model && !model.check.book && (
                  <SourceView {...p} model={model} openCell={(row, col, el) => setCell({ row, col, origin: el })} />
                )}
                {route.view === 'start' && <StartView {...p} />}
                {route.view === 'contract' && <ContractView {...p} />}
                {route.view === 'plan' && <PlanView />}
                {route.view === 'results' && <ResultsView />}
              </>
            )}
          </main>
        </div>
      </div>
      {cell && model && (
        <CellDialog
          model={model}
          row={cell.row}
          col={cell.col}
          closeLabel={backNames[route.view]}
          onClose={() => {
            setCell(null);
            cell.origin?.focus();
          }}
          onPick={(id) => {
            setCell(null);
            p.go('detail', { claim: id });
          }}
        />
      )}
      {appearance && (
        <AppearanceDialog
          theme={p.theme}
          setTheme={p.setTheme}
          onClose={() => {
            setAppearance(false);
            document.getElementById('appearanceToggle')?.focus();
          }}
        />
      )}
    </>
  );
}
