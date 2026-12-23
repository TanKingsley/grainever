import { useEffect, useRef, useState } from 'react';

export function TimePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [hour, minute] = value.split(':');
  const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  const baseMinutes = ['00', '15', '30', '45'];
  const minutes = baseMinutes.includes(minute)
    ? baseMinutes
    : [...baseMinutes, minute].sort();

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
    window.setTimeout(() => {
      rootRef.current
        ?.querySelectorAll('.cal-time-opt.on')
        .forEach((el) => el.scrollIntoView({ block: 'center' }));
    }, 20);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="cal-time-picker" ref={rootRef}>
      <button
        type="button"
        className={'cal-time-trigger' + (open ? ' open' : '')}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {value}
        <span className="cal-time-chevron" />
      </button>
      {open && (
        <div className="cal-time-popover" role="listbox" aria-label="选择时间">
          <div className="cal-time-col">
            <div className="cal-time-col-h">时</div>
            {hours.map((h) => (
              <button
                type="button"
                key={h}
                className={'cal-time-opt' + (h === hour ? ' on' : '')}
                onClick={() => onChange(`${h}:${minute}`)}
              >
                {h}
              </button>
            ))}
          </div>
          <div className="cal-time-col">
            <div className="cal-time-col-h">分</div>
            {minutes.map((m) => (
              <button
                type="button"
                key={m}
                className={'cal-time-opt' + (m === minute ? ' on' : '')}
                onClick={() => {
                  onChange(`${hour}:${m}`);
                  setOpen(false);
                }}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
