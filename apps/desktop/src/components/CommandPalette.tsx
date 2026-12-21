import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from './Icon';

export interface PaletteAction {
  id: string;
  icon: IconName;
  label: string;
  hint?: string;
  run: () => void;
}

/**
 * 命令面板（⌘K / Ctrl+K）：搜索、跳转页面、快捷操作
 */
export default function CommandPalette({
  actions,
  onSearch,
  onClose,
}: {
  actions: PaletteAction[];
  onSearch: (q: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const items: PaletteAction[] = useMemo(() => {
    const query = q.trim();
    const filtered = actions.filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));
    const list: PaletteAction[] = [];
    if (query) {
      list.push({
        id: 'search',
        icon: 'search',
        label: `搜索「${query}」`,
        hint: '问过去的自己',
        run: () => onSearch(query),
      });
    }
    return [...list, ...filtered].slice(0, 10);
  }, [q, actions, onSearch]);

  useEffect(() => {
    setActive(0);
  }, [q]);

  const exec = (a?: PaletteAction) => {
    if (!a) return;
    onClose();
    a.run();
  };

  return (
    <div className="cmd-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmd-panel" role="dialog" aria-label="命令面板">
        <div className="cmd-input-row">
          <Icon name="search" size={17} color="var(--ink-3)" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索碎片，或输入命令…"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                exec(items[active]);
              }
            }}
          />
          <span className="kbd-hint">ESC</span>
        </div>
        <div className="cmd-list">
          {items.length === 0 && <div className="cmd-empty">没有匹配的命令</div>}
          {items.map((a, i) => (
            <button
              key={a.id}
              className={'cmd-item' + (i === active ? ' on' : '')}
              onMouseEnter={() => setActive(i)}
              onClick={() => exec(a)}
            >
              <Icon name={a.icon} size={15} sw={1.7} />
              <span className="cmd-label">{a.label}</span>
              {a.hint && <span className="cmd-hint">{a.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
