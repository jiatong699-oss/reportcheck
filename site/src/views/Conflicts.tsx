import { useT } from '../i18n';
import { type Item, type Model } from '../lib/model';
import { labelOf } from './shared';

/** Figures the report gives differently in different places, with the value the data gives. */
export function Conflicts({ model, select }: { model: Model; select: (id: string) => void }) {
  const t = useT();
  if (!model.conflicts.length) return null;
  const computed = (places: Item[]) => places.find((i) => i.computed)?.computed;
  return (
    <section className="ws-card ws-conflicts">
      <h2>{t('Stated differently in the report', '报告前后说法不同')}</h2>
      <ul>
        {model.conflicts.map((places) => (
          <li key={places[0].id}>
            {places.map((i) => (
              <button key={i.id} className="ws-conflict" onClick={() => select(i.id)}>
                <b>{i.reported}</b>
                <small>{t(`line ${i.line}`, `第 ${i.line} 行`)}</small>
                <span className={'tag ' + i.verdict}>{labelOf(t, i.verdict)}</span>
              </button>
            ))}
            {computed(places) && (
              <span className="ws-conflict-data">{t(`The data gives ${computed(places)}.`, `按数据是 ${computed(places)}。`)}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
