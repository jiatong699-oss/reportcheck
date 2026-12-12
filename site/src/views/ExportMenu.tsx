// The export button: a small menu of formats. The document is built only when a format is picked.
import { useEffect, useRef, useState } from 'react';
import { useLang, useT } from '../i18n';
import type { Doc } from '../lib/docwrite';
import { type Format, save } from '../lib/exports';

export function ExportMenu({ doc, label }: { doc: () => Doc | null; label?: string }) {
  const t = useT();
  const { lang } = useLang();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [open]);
  const pick = (format: Format) => {
    setOpen(false);
    const d = doc();
    if (d) save(d, format, lang);
  };
  const formats: [Format, string, string][] = [
    ['xlsx', 'Excel', t('.xlsx, one table per sheet', '.xlsx，每张表一个工作表')],
    ['docx', 'Word', t('.docx, with headings and tables', '.docx，带标题和表格')],
    ['pdf', 'PDF', t('opens the print dialog: choose “Save as PDF”', '打开打印窗口，选择“另存为 PDF”')],
  ];
  return (
    <div className="export-menu" ref={box}>
      <button className="ws-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
        {label ?? t('Export', '导出')} ↓
      </button>
      {open && (
        <div className="export-list" role="menu">
          {formats.map(([f, name, note]) => (
            <button key={f} role="menuitem" onClick={() => pick(f)}>
              <b>{name}</b>
              <small>{note}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
