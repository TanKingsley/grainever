import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

export function MiniSelect({
  value,
  options,
  onChange,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="cal-select" ref={rootRef}>
      <button
        type="button"
        className={'cal-select-trigger' + (open ? ' open' : '')}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span>{current?.label ?? value}</span>
        <span className="cal-time-chevron" />
      </button>
      {open && (
        <div className="cal-select-popover" role="listbox">
          {options.map((o) => (
            <button
              type="button"
              key={o.value}
              className={'cal-select-opt' + (o.value === value ? ' on' : '')}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span>{o.label}</span>
              {o.value === value && <Icon name="check" size={12} sw={2.2} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
