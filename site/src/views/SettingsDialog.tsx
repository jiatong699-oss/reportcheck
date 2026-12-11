import { useEffect, useRef, useState } from 'react';
import { useAgent } from '../agent';
import { useT } from '../i18n';

export function AppearanceDialog({ theme, setTheme, onClose }: { theme: string; setTheme: (t: string) => void; onClose: () => void }) {
  const t = useT();
  const agent = useAgent();
  const ref = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState('');
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const has = !!agent.apiKey.trim();
  return (
    <dialog
      ref={ref}
      aria-labelledby="appearanceTitle"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="cell-dialog-head">
        <h2 id="appearanceTitle">{t('Settings', '设置')}</h2>
        <button onClick={onClose}>{t('Done', '完成')}</button>
      </div>
      <fieldset className="theme-options">
        <legend>{t('Background', '背景颜色')}</legend>
        {(
          [
            ['paper', t('Paper', '纸白'), t('Bright and paper-like', '明亮、接近纸张')],
            ['mist', t('Mist', '雾灰'), t('Quiet and neutral', '中性、弱化边界')],
            ['ice', t('Ice blue', '冰蓝'), t('Cool, with a hint of blue', '清冷、呼应标志')],
          ] as const
        ).map(([v, b, s]) => (
          <label key={v}>
            <input type="radio" name="theme" value={v} checked={theme === v} onChange={() => setTheme(v)} />
            <span className={`swatch swatch-${v}`} />
            <b>{b}</b>
            <small>{s}</small>
          </label>
        ))}
      </fieldset>
      <div className="settings-key">
        <div className="settings-key-head">
          <b>{t('Anthropic API key', 'Anthropic API 密钥')}</b>
          <span>{has ? t('Set', '已设置') : t('Not set', '未设置')}</span>
        </div>
        {has ? (
          <button className="text-button" onClick={() => agent.setApiKey('')}>
            {t('Remove key', '清除密钥')}
          </button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim()) {
                agent.setApiKey(key.trim());
                setKey('');
              }
            }}
          >
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="sk-ant-…"
              aria-label={t('Anthropic API key', 'Anthropic API 密钥')}
            />
            <button className="primary" type="submit" disabled={!key.trim()}>
              {t('Save', '保存')}
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
}
