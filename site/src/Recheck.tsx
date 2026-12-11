// What the automatic re-check leaves behind for a number: a short status, and the readings it could not decide between.
import { useEffect, useState } from 'react';
import { useLang, useT } from './i18n';
import { relayAvailable } from './lib/claude';
import type { Item } from './lib/model';
import type { Episode } from './agent';
import { readingsOf, type Bucket } from './lib/review';

type T = (en: string, zh: string) => string;

/** Short status of a number in lists: why it is still open after the re-check, rather than why the rules stopped. */
export function shortOf(t: T, item: Item, bucket: Bucket | null): string {
  if (bucket === 'unclear') return t('Report does not say which', '报告没写清指哪项');
  if (bucket === 'notfound') return t('Not in this data', '数据里没找到对应');
  return item.short;
}

/** Whether a re-check can start without a key of the visitor's own (the site's relay); null until known. */
export function useRelayOn() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void relayAvailable().then((v) => {
      if (live) setOn(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** The readings the re-check found in the data for one number, shown as the reason no verdict was given. */
export function Readings({ ep }: { ep: Episode }) {
  const t = useT();
  const { lang } = useLang();
  const readings = readingsOf(ep, lang);
  if (!readings.length) return null;
  return (
    <div className="ws-choices">
      <p>
        {readings.length > 1
          ? t(
              'Each of these readings matches one data row, and the report does not say which one it means, so no verdict is given:',
              '数据里这几种读法都能对应到一行，报告没有写清楚指的是哪一种，所以不下结论：',
            )
          : t(
              'This reading matches one data row, but the sentence does not clearly say so, so no verdict is given:',
              '数据里这种读法能对应到一行，但句子没有说清楚，所以不下结论：',
            )}
      </p>
      <ul>
        {readings.map((r, k) => (
          <li key={k} className="ws-choice">
            <span>{r.text}</span>
            {r.agrees !== null && (
              <small className={r.agrees ? 'agrees' : 'differs'}>
                {r.agrees
                  ? t('the number matches under this reading', '按这种读法，数字一致')
                  : t('the number differs under this reading', '按这种读法，数字不一致')}
              </small>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
