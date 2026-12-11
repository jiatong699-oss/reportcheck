import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LangContext, initialLang, saveLang, type Lang } from './i18n';
import type { Check, Contract } from './types';
import { SAMPLES, getCheck, listChecks, sampleCheck } from './lib/store';
import { buildModel, type Model } from './lib/model';
import type { Materials } from './lib/materials';
import { Views } from './views';
import { AgentContext, useAgentRunner } from './agent';
import { AskProvider } from './ask';

export type View = 'home' | 'review' | 'detail' | 'source' | 'start' | 'contract' | 'plan' | 'results';
export type Filter = 'all' | 'match' | 'mismatch' | 'unresolved';
export type Route = {
  view: View;
  check: string;
  claim: string | null;
  filter: Filter;
  list: boolean;
  scroll: number;
  mobile: boolean;
  readScroll: number;
  focus: string | null;
  locate?: string | null;
  ask?: string | null;
  rail?: Rail;
};
export type Rail = 'evidence' | 'ask';

const VIEWS: View[] = ['home', 'review', 'detail', 'source', 'start', 'contract', 'plan', 'results'];
const WITH_CLAIM: View[] = ['review', 'detail', 'source'];
export const PARENT: Record<View, View> = {
  home: 'home',
  review: 'home',
  start: 'home',
  plan: 'home',
  results: 'home',
  contract: 'start',
  detail: 'review',
  source: 'review',
};

const hashOf = (r: Route) => '#' + r.view + (WITH_CLAIM.includes(r.view) ? `/${r.check}${r.claim ? '/' + r.claim : ''}` : '');

function parseHash(): Partial<Route> {
  const [v, check, claim] = location.hash.slice(1).split('/');
  const view = VIEWS.includes(v as View) ? (v as View) : 'home';
  return { view, ...(check ? { check } : {}), ...(claim ? { claim } : {}) };
}

const BASE: Route = {
  view: 'home',
  check: SAMPLES[0].id,
  claim: null,
  filter: 'all',
  list: false,
  scroll: 0,
  mobile: false,
  readScroll: 0,
  focus: null,
};

function readTheme(): string {
  try {
    const t = localStorage.getItem('reportcheck-theme');
    if (t === 'paper' || t === 'mist' || t === 'ice') return t;
  } catch {
    /* ignore */
  }
  return 'paper';
}

export function App() {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = (l: Lang) => {
    setLangState(l);
    saveLang(l);
  };
  const [theme, setThemeState] = useState(readTheme);
  const setTheme = (t: string) => {
    setThemeState(t);
    try {
      localStorage.setItem('reportcheck-theme', t);
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.title = lang === 'zh' ? 'ReportCheck · 核验报告中的数字' : 'ReportCheck · Check the numbers in your report';
  }, [lang]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // ---- routing with a return trail kept in history.state ----
  const boot = useMemo(() => {
    const saved = history.state?.rc as { trail: Route[]; current: Route } | undefined;
    if (saved && hashOf(saved.current) === location.hash) return saved;
    return { trail: [] as Route[], current: { ...BASE, ...parseHash() } };
  }, []);
  const [route, setRoute] = useState<Route>(boot.current);
  const [trail, setTrail] = useState<Route[]>(boot.trail);
  const restoring = useRef<'restore' | 'new' | null>('restore');
  const routeRef = useRef(route);
  routeRef.current = route;
  const trailRef = useRef(trail);
  trailRef.current = trail;

  useEffect(() => {
    history.replaceState({ rc: { trail: boot.trail, current: boot.current } }, '', hashOf(boot.current));
  }, [boot]);

  const go = useCallback((view: View, patch: Partial<Route> = {}) => {
    const cur = { ...routeRef.current, scroll: scrollY, focus: focusKey() };
    const next: Route = { ...cur, locate: null, ask: null, view, ...patch, scroll: 0, mobile: false, focus: null };
    if (view === cur.view && (patch.check ?? cur.check) === cur.check) {
      replace({ ...patch });
      return;
    }
    const t = [...trailRef.current, cur];
    history.replaceState({ rc: { trail: trailRef.current, current: cur } }, '', hashOf(cur));
    history.pushState({ rc: { trail: t, current: next } }, '', hashOf(next));
    restoring.current = 'new';
    setTrail(t);
    setRoute(next);
  }, []);

  const replace = useCallback((patch: Partial<Route>) => {
    const next = { ...routeRef.current, ...patch };
    history.replaceState({ rc: { trail: trailRef.current, current: next } }, '', hashOf(next));
    setRoute(next);
  }, []);

  const back = useCallback(() => {
    const cur = routeRef.current;
    if (cur.view === 'review' && cur.mobile) {
      restoring.current = 'restore';
      replace({ mobile: false, scroll: cur.readScroll, focus: cur.claim ? `.paper [data-claim="${cur.claim}"]` : null });
      return;
    }
    if (trailRef.current.length) {
      history.back();
      return;
    }
    restoring.current = 'new';
    replace({ view: PARENT[cur.view], scroll: 0, mobile: false });
  }, [replace]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const saved = e.state?.rc as { trail: Route[]; current: Route } | undefined;
      restoring.current = 'restore';
      if (saved) {
        setTrail(saved.trail);
        setRoute(saved.current);
      } else {
        const r = { ...BASE, ...parseHash() };
        setTrail([]);
        setRoute(r);
        history.replaceState({ rc: { trail: [], current: r } }, '', hashOf(r));
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // ---- current check ----
  const [checks, setChecks] = useState<Record<string, Check | null>>({});
  const [locals, setLocals] = useState<Check[]>([]);
  const refreshLocals = useCallback(() => {
    listChecks().then(setLocals);
  }, []);
  useEffect(refreshLocals, [refreshLocals]);
  const sample = SAMPLES.find((s) => s.id === route.check);
  useEffect(() => {
    if (sample || route.check in checks) return;
    getCheck(route.check).then((c) => setChecks((m) => ({ ...m, [route.check]: c ?? null })));
  }, [route.check, sample, checks]);
  const { api: agent, keyDialog } = useAgentRunner((c) => {
    setChecks((m) => ({ ...m, [c.id]: c }));
  });
  const base: Check | null | undefined = useMemo(
    () => (sample ? sampleCheck(sample, lang) : checks[route.check]),
    [sample, lang, checks, route.check],
  );
  const check = useMemo(() => (base ? agent.apply(base) : base), [base, agent.apply]);
  const model: Model | null = useMemo(() => (check ? buildModel(check, lang) : null), [check, lang]);
  const addCheck = (c: Check) => {
    setChecks((m) => ({ ...m, [c.id]: c }));
    refreshLocals();
  };

  // Recorded runs (examples) first; then re-check what is left, without asking.
  useEffect(() => {
    if (!base || !['review', 'detail'].includes(route.view)) return;
    agent.ensure(base);
    agent.auto(base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base?.id, route.view, agent.apiKey]);

  // keep a valid selected claim
  useEffect(() => {
    if (!model || !WITH_CLAIM.includes(route.view)) return;
    if (!route.claim || !model.items.some((i) => i.id === route.claim)) {
      const first = model.items.find((i) => i.verdict !== 'match') ?? model.items[0];
      if (first) replace({ claim: first.id });
    }
  }, [model, route.view, route.claim, replace]);

  // ---- scroll & focus after view changes ----
  useLayoutEffect(() => {
    const mode = restoring.current;
    restoring.current = null;
    if (!mode) return;
    requestAnimationFrame(() => {
      const target =
        (mode === 'restore' && route.focus ? document.querySelector<HTMLElement>(route.focus) : null) ??
        document.querySelector<HTMLElement>(`#${route.view} h1`);
      if (target && target.getClientRects().length) {
        if (target.tagName === 'H1') target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      window.scrollTo(0, mode === 'restore' ? route.scroll : 0);
    });
  }, [route]);

  // ---- materials for a new check (memory only) ----
  const [materials, setMaterials] = useState<Materials | null>(null);

  return (
    <LangContext.Provider value={{ lang, setLang }}>
      <AgentContext.Provider value={agent}>
        <AskProvider>
          <Views
            route={route}
            trail={trail}
            go={go}
            replace={replace}
            back={back}
            model={model}
            loading={check === undefined}
            locals={locals}
            addCheck={addCheck}
            materials={materials}
            setMaterials={setMaterials}
            theme={theme}
            setTheme={setTheme}
            markRestore={() => {
              restoring.current = 'restore';
            }}
            apiKey={agent.apiKey}
            setApiKey={agent.setApiKey}
          />
          {keyDialog}
        </AskProvider>
      </AgentContext.Provider>
    </LangContext.Provider>
  );
}

function focusKey(): string | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return null;
  if (el.dataset.claim) return (el.closest('.claim-list') ? '.claim-list ' : '.paper ') + `[data-claim="${el.dataset.claim}"]`;
  if (el.dataset.cell) return `[data-cell="${el.dataset.cell}"]`;
  if (el.dataset.focus) return `[data-focus="${el.dataset.focus}"]`;
  return null;
}

export type { Contract };
