// Past checks live only in this browser (IndexedDB). Nothing is uploaded.
import type { Check, Sample } from '../types';
import samplesJson from '../samples/samples.json';

export const SAMPLES = (samplesJson as unknown as { samples: Sample[] }).samples;
export const ENGINE_VERSION = (samplesJson as unknown as { engine_version: string }).engine_version;

export function sampleCheck(s: Sample, lang: 'en' | 'zh'): Check {
  return {
    id: s.id,
    kind: 'sample',
    createdAt: 0,
    title: lang === 'zh' ? s.title_zh : s.title,
    subtitle: lang === 'zh' ? s.subtitle_zh : s.subtitle,
    csvName: s.csvName,
    csvSize: new TextEncoder().encode(s.csv).length,
    reportName: s.reportName,
    csv: s.csv,
    report: s.report,
    contract: s.contract,
    result: s.result,
    valueMatches: s.valueMatches,
  };
}

const DB = 'reportcheck';
const STORE = 'checks';
const memory = new Map<string, Check>();

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function saveCheck(c: Check) {
  memory.set(c.id, c);
  await tx('readwrite', (s) => s.put(c));
}

export async function getCheck(id: string): Promise<Check | undefined> {
  return memory.get(id) ?? (await tx<Check>('readonly', (s) => s.get(id)));
}

export async function listChecks(): Promise<Check[]> {
  const all = (await tx<Check[]>('readonly', (s) => s.getAll())) ?? [...memory.values()];
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteCheck(id: string) {
  memory.delete(id);
  await tx('readwrite', (s) => s.delete(id));
}

export async function clearChecks() {
  memory.clear();
  await tx('readwrite', (s) => s.clear());
}

export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return 'c-' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
