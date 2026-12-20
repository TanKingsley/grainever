import { useRef, useState, type ReactNode } from 'react';
import { CATS, type Category, type Fragment, type FragmentKind } from '@grainever/core';
import { Icon, type IconName } from './Icon';
import { fileUrl } from '../lib/api';

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" style={{ flexShrink: 0, display: 'block' }}>
      <rect x="1" y="1" width="30" height="30" rx="9" fill="#33604F" />
      <rect x="8" y="9" width="16" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".95" />
      <rect x="10" y="14.4" width="12" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".7" />
      <rect x="12.5" y="19.8" width="7" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".45" />
    </svg>
  );
}

/** 签名元素：四色沉积层条，段宽 = 数量占比 */
export function StratBar({ counts, height = 10 }: { counts: number[]; height?: number }) {
  const total = counts.reduce((a, b) => a + b, 0);
  const colors = (Object.keys(CATS) as Category[]).map((k) => CATS[k].color);
  return (
    <div className="strat" style={{ height }}>
      {counts.map((n, i) => (
        <i
          key={i}
          style={{
            flexGrow: total > 0 ? Math.max(n, 0.0001) : 1,
            background: total > 0 ? colors[i] : 'var(--line)',
            height,
          }}
        />
      ))}
    </div>
  );
}

export function CatChip({ cat, topic, lg = false }: { cat: Category; topic?: string | null; lg?: boolean }) {
  const c = CATS[cat];
  return (
    <span className={'cat-chip' + (lg ? ' lg' : '')} style={{ background: c.soft, color: c.color }}>
      <i className="dot" style={{ background: c.color }}></i>
      {c.label}
      {topic ? ' · #' + topic : ''}
    </span>
  );
}

const KIND_META: Record<FragmentKind, { icon: IconName; label: string }> = {
  voice: { icon: 'mic', label: '语音' },
  text: { icon: 'pen', label: '文字' },
  image: { icon: 'scan', label: '图片' },
  link: { icon: 'link', label: '链接' },
};

export function kindMeta(f: Fragment): { icon: IconName; label: string } {
  const m = KIND_META[f.kind] ?? KIND_META.text;
  const src = typeof f.meta?.src === 'string' ? f.meta.src : '';
  const dur = typeof f.meta?.dur === 'string' ? f.meta.dur : '';
  return { icon: m.icon, label: src || (dur ? `${m.label} ${dur}` : m.label) };
}

export function fmtTime(iso: string) {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

/** 今天 / 昨天 / 具体日期分组标签 */
export function dayBucket(iso: string): { key: string; label: string } {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays <= 0) return { key: 'today', label: `今天 · ${fmtDate(iso)}` };
  if (diffDays === 1) return { key: 'yesterday', label: `昨天 · ${fmtDate(iso)}` };
  if (diffDays <= 7) return { key: `d${diffDays}`, label: `${diffDays} 天前 · ${fmtDate(iso)}` };
  return { key: fmtDate(iso), label: fmtDate(iso) };
}

const KIND_LABEL: Record<string, string> = {
  voice: '语音',
  text: '文字',
  image: '图片',
  link: '链接',
};

interface MiniLink {
  title?: string;
  domain?: string;
  url?: string;
}

/** 卡片内的迷你语音播放器（不依赖原生 audio 控件外观） */
function MiniAudio({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pct, setPct] = useState(0);

  const toggle = () => {
    const el = ref.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      void el.play().then(() => setPlaying(true)).catch(() => undefined);
    }
  };

  return (
    <div className="mini-audio" onClick={(e) => e.stopPropagation()}>
      <button className="mini-audio-btn" title={playing ? '暂停' : '播放语音'} onClick={toggle}>
        <Icon name={playing ? 'pause' : 'play'} size={12} fill color="currentColor" />
      </button>
      <div className="mini-audio-bar">
        <i style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
      <audio
        ref={ref}
        src={src}
        preload="none"
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          if (el.duration && Number.isFinite(el.duration)) setPct((el.currentTime / el.duration) * 100);
        }}
        onEnded={() => {
          setPlaying(false);
          setPct(0);
        }}
      />
    </div>
  );
}

export function FragCard({
  f,
  fresh,
  highlight,
  onSetCat,
  onDelete,
  onOpen,
}: {
  f: Fragment;
  fresh?: boolean;
  highlight?: string;
  onSetCat?: (cat: Category) => void;
  onDelete?: () => void;
  onOpen?: () => void;
}) {
  const [confirmDel, setConfirmDel] = useState(false);
  const cat = f.cat ?? 'think';
  const c = CATS[cat];
  const km = kindMeta(f);
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const img = typeof meta.img === 'string' ? meta.img : '';
  const audio = typeof meta.audio === 'string' ? meta.audio : '';
  const dur = typeof meta.dur === 'string' ? meta.dur : '';
  const link = meta.link && typeof meta.link === 'object' ? (meta.link as MiniLink) : null;
  const pending = !!(meta.pending || meta.pendingUpdate);

  const hasSummary = !!f.summary && f.summary !== f.content;
  const plainBody = hasSummary ? f.summary! : f.content;
  const body = highlight ? highlightText(f.content, highlight) : plainBody;

  return (
    <div
      className={
        'frag-card dk-frag kind-' + f.kind + (fresh ? ' fresh' : '') + (onOpen ? ' clickable' : '')
      }
      style={{ ['--strat-c' as string]: c.color }}
      onClick={onOpen}
    >
      <div className="top">
        <CatChip cat={cat} topic={f.topic} />
        {pending && <span className="pending-badge">待同步</span>}
        <span className={'kind-pill kind-' + f.kind}>
          <Icon name={km.icon} size={10} sw={2} />
          {KIND_LABEL[f.kind] ?? km.label}
        </span>
        <span className="time">{fmtTime(f.created_at)}</span>
      </div>

      {f.kind === 'image' && img && (
        <div className="dk-frag-media">
          <img src={fileUrl(img)} alt="图片碎片" />
          <span className="media-badge">
            <Icon name="image" size={10} sw={2} />
            图片
          </span>
        </div>
      )}

      {f.kind === 'voice' && audio && (
        <div className="dk-frag-voice">
          <MiniAudio src={fileUrl(audio)} />
          {dur && <span className="voice-dur">{dur}</span>}
        </div>
      )}

      {f.kind === 'link' && (
        <div className="dk-frag-link">
          <span className="link-ic">
            <Icon name="link" size={14} />
          </span>
          <div className="link-meta">
            <div className="t">{link?.title || f.topic || '网页链接'}</div>
            <div className="d">{link?.domain || '链接'}</div>
          </div>
        </div>
      )}

      <div className="txt">{body}</div>

      <div className="foot">
        {f.tags.slice(0, 3).map((t) => (
          <span key={t} className="tag">
            #{t}
          </span>
        ))}
        <span className="src">
          <Icon name={km.icon} size={12} sw={1.6} />
          {km.label}
          {f.source ? ' · ' + f.source : ''}
        </span>
        {(onSetCat || onDelete) && (
          <span className="frag-ops" onClick={(e) => e.stopPropagation()}>
            {onSetCat && (
              <select
                className="frag-cat-select"
                value={f.cat ?? ''}
                title="修改归属"
                onChange={(e) => {
                  const v = e.target.value as Category;
                  if (v) onSetCat(v);
                }}
              >
                {!f.cat && (
                  <option value="" disabled>
                    未分类
                  </option>
                )}
                {(Object.keys(CATS) as Category[]).map((k) => (
                  <option key={k} value={k}>
                    {CATS[k].label}
                  </option>
                ))}
              </select>
            )}
            {onDelete && (
              <button
                className={'frag-del' + (confirmDel ? ' confirm' : '')}
                title={confirmDel ? '再次点击确认删除' : '删除这条碎片（需二次确认）'}
                onClick={() => {
                  if (!confirmDel) {
                    setConfirmDel(true);
                    window.setTimeout(() => setConfirmDel(false), 3000);
                  } else {
                    setConfirmDel(false);
                    onDelete();
                  }
                }}
                onMouseLeave={() => setConfirmDel(false)}
              >
                {confirmDel ? '确认删除？' : '删除'}
              </button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** 关键词高亮（支持多个词） */
export function highlightText(text: string, query: string): ReactNode {
  const terms = query
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);
  if (!terms.length) return text;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(re);
  const lower = terms.map((t) => t.toLowerCase());
  return parts.map((p, i) =>
    lower.includes(p.toLowerCase()) ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>,
  );
}
