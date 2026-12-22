// Props and small helpers every page uses.
import { type Route, type View } from '../App';
import { useT } from '../i18n';
import { type Materials } from '../lib/materials';
import { type Model } from '../lib/model';
import { type Check } from '../types';
import { SHOWN } from './outside';

export type Props = {
  route: Route;
  trail: Route[];
  go: (v: View, p?: Partial<Route>) => void;
  replace: (p: Partial<Route>) => void;
  back: () => void;
  model: Model | null;
  loading: boolean;
  locals: Check[];
  addCheck: (c: Check) => void;
  materials: Materials | null;
  setMaterials: (m: Materials | null) => void;
  theme: string;
  setTheme: (t: string) => void;
  markRestore: () => void;
  apiKey: string;
  setApiKey: (k: string) => void;
};

export type WithModel = Props & { model: Model; openCell: (row: number, col: number, el: HTMLElement) => void };

/** The tag of a number as the page shows it (views/outside.ts shownOf): match, mismatch, unresolved or outside. */
export function labelOf(t: ReturnType<typeof useT>, v: string) {
  return t(...(SHOWN[v] ?? SHOWN.unresolved));
}

export function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
