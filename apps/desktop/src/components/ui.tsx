import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CATS, hasMarkdownSyntax, type Category, type Fragment, type FragmentKind } from '@grainever/core';
import { Icon, type IconName } from './Icon';
import { fileUrl } from '../lib/api';
import { openExternalUrl } from '../lib/openUrl';
import MarkdownView from './MarkdownView';

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      style={{ flexShrink: 0, display: 'block' }}
      role="img"
      aria-label="拾穗 GrainEver"
    >
      <rect x="6" y="6" width="52" height="52" rx="14" fill="var(--pine, #2F6B5F)" />
      <path
        d="M32 34 C35 28.5 35 22 32 17 C29 22 29 28.5 32 34Z"
        fill="var(--on-accent, #FFFDF9)"
      />
      <path
        d="M21 44 C24.5 37 26 30 24 24.5 C18.5 29.5 18 37.5 21 44Z"
        fill="var(--on-accent, #FFFDF9)"
        opacity=".78"
      />
      <path
        d="M43 44 C39.5 37 38 30 40 24.5 C45.5 29.5 46 37.5 43 44Z"
        fill="var(--on-accent, #FFFDF9)"
        opacity=".78"
      />
      <path
        d="M32 54V34"
        stroke="var(--on-accent, #FFFDF9)"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity=".7"
      />
    </svg>
  );
}

export const catColorVar = (k: Category) => `var(--cat-${k})`;
export const catSoftVar = (k: Category) => `var(--cat-${k}-soft)`;

/** 签名元素：四色沉积层条，段宽 = 数量占比 */
export function StratBar({ counts, height = 10 }: { counts: number[]; height?: number }) {
  const total = counts.reduce((a, b) => a + b, 0);
  const colors = (Object.keys(CATS) as Category[]).map((k) => catColorVar(k));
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
    <span className={'cat-chip' + (lg ? ' lg' : '')} style={{ background: catSoftVar(cat), color: catColorVar(cat) }}>
      <i className="dot" style={{ background: catColorVar(cat) }}></i>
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
  file: { icon: 'file', label: '文件' },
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
  file: '文件',
};

/** 语音是否尚未转写完成（占位文本或处理中） */
export function isVoicePending(f: Fragment): boolean {
  if (f.kind !== 'voice') return false;
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  if (!meta.audio && !meta.audioKey) return false;
  if (f.status === 'processing') return true;
  return /待配置 ASR 转写|正在转写语音|语音已保存/.test(f.content || '');
}

function voicePendingLabel(f: Fragment): string {
  return f.status === 'processing' ? '转写中' : '待转写';
}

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

/** 归属选择器：自定义弹出菜单，替代原生 select（避免系统下拉框样式/暗色模式不一致） */
export function CatPicker({
  value,
  onChange,
  size = 'sm',
}: {
  value: Category | null;
  onChange: (cat: Category) => void;
  size?: 'sm' | 'md';
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const menuH = 4 * 32 + 12;
    const menuW = 128;
    const openUp = window.innerHeight - r.bottom < menuH + 8;
    setPos({
      left: Math.max(6, Math.min(r.left, window.innerWidth - menuW - 6)),
      top: openUp ? Math.max(6, r.top - menuH - 4) : r.bottom + 4,
    });
    setOpen(true);
  };

  const c = value ? CATS[value] : null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={'cat-picker-btn ' + size + (open ? ' open' : '')}
        title="修改归属"
        onClick={toggle}
      >
        {value ? (
          <>
            <i className="dot" style={{ background: `var(--cat-${value})` }} />
            {CATS[value].label}
          </>
        ) : (
          '未分类'
        )}
        <span className="chev">
          <Icon name="chev" size={10} sw={2.2} />
        </span>
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className="cat-picker-menu"
            style={{ left: pos.left, top: pos.top }}
            onClick={(e) => e.stopPropagation()}
          >
            {(Object.keys(CATS) as Category[]).map((k) => (
              <button
                key={k}
                type="button"
                className={'cat-picker-item' + (k === value ? ' on' : '')}
                onClick={() => {
                  onChange(k);
                  setOpen(false);
                }}
              >
                <i className="dot" style={{ background: `var(--cat-${k})` }} />
                <span>{CATS[k].label}</span>
                {k === value && (
                  <span className="check">
                    <Icon name="check" size={12} sw={2.2} />
                  </span>
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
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
  const renderMarkdown = !highlight && hasMarkdownSyntax(plainBody);

  return (
    <div
      className={
        'frag-card dk-frag kind-' + f.kind + (fresh ? ' fresh' : '') + (onOpen ? ' clickable' : '')
      }
      style={{ ['--strat-c' as string]: catColorVar(cat) }}
      data-fragment-id={f.id}
      onClick={onOpen}
    >
      <div className="top">
        {f.status === 'processing' && !pending && !isVoicePending(f) ? (
          <span className="processing-chip">
            <span className="spin" />
            AI 理解中…
          </span>
        ) : (
          <CatChip cat={cat} topic={f.topic} />
        )}
        {f.is_private && (
          <span className="private-chip">
            <Icon name="lock" size={10} sw={2} />
            私密
          </span>
        )}
        {pending && <span className="pending-badge">待同步</span>}
        {isVoicePending(f) && (
          <span className="pending-badge voice-pending">{voicePendingLabel(f)}</span>
        )}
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

      {(f.kind === 'link' || Boolean(link?.url)) && (
        <button
          type="button"
          className="dk-frag-link"
          data-link-url={link?.url || undefined}
          title={link?.url ? `打开原链接：${link.url}` : '查看链接详情'}
          onClick={(e) => {
            if (!link?.url) return;
            e.stopPropagation();
            openExternalUrl(link.url);
          }}
        >
          <span className="link-ic">
            <Icon name="link" size={14} />
          </span>
          <div className="link-meta">
            <div className="t">{link?.title || link?.domain || f.topic || '网页链接'}</div>
            <div className="d">{link?.url || link?.domain || '链接'}</div>
          </div>
          {link?.url && <Icon name="up" size={13} />}
        </button>
      )}

      <div className={'txt' + (renderMarkdown ? ' has-md' : '')}>
        {renderMarkdown ? <MarkdownView source={plainBody} /> : body}
      </div>

      <div className="foot">
        <span className="frag-tags">
          {f.tags.slice(0, 2).map((t) => (
            <span key={t} className="tag">
              #{t}
            </span>
          ))}
        </span>
        <span className="src" title={`${km.label}${f.source ? ' · ' + f.source : ''}`}>
          <Icon name={km.icon} size={12} sw={1.6} />
          <span className="src-text">
            {km.label}
            {f.source ? ' · ' + f.source : ''}
          </span>
        </span>
        {(onSetCat || onDelete) && (
          <span className="frag-ops" onClick={(e) => e.stopPropagation()}>
            {onSetCat && <CatPicker value={f.cat} onChange={onSetCat} />}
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

/** 时间线行式碎片（去框留线、悬停渐进披露操作，参考刊物式三列布局） */
export function FragmentRow({
  f,
  fresh,
  selectable,
  selected,
  onToggleSelect,
  onOpen,
  onSetCat,
  onDelete,
}: {
  f: Fragment;
  fresh?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onOpen?: () => void;
  onSetCat?: (cat: Category) => void;
  onDelete?: () => void;
}) {
  const [confirmDel, setConfirmDel] = useState(false);
  const cat = f.cat ?? 'think';
  const c = CATS[cat];
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const img = typeof meta.img === 'string' ? meta.img : '';
  const audio = typeof meta.audio === 'string' ? meta.audio : '';
  const dur = typeof meta.dur === 'string' ? meta.dur : '';
  const link = meta.link && typeof meta.link === 'object' ? (meta.link as MiniLink) : null;
  const pending = !!(meta.pending || meta.pendingUpdate);
  const text = f.summary || f.content || '（无内容）';

  return (
    <article
      className={
        'fragment-row' +
        (fresh ? ' fresh' : '') +
        (selectable ? ' selectable' : '') +
        (selected ? ' selected' : '')
      }
      data-fragment-id={f.id}
      onClick={() => {
        if (selectable) onToggleSelect?.();
        else onOpen?.();
      }}
    >
      {selectable && (
        <span className={'frag-select' + (selected ? ' on' : '')}>
          {selected && <Icon name="check" size={11} sw={2.4} />}
        </span>
      )}
      <div className="fragment-time num-mono">
        <span className="cat-dot" style={{ background: `var(--cat-${cat})` }} />
        <span>{fmtTime(f.created_at)}</span>
      </div>

      <div className="fragment-main">
        {f.is_private && (
          <span className="private-chip">
            <Icon name="lock" size={10} sw={2} />
            私密
          </span>
        )}
        {f.status === 'processing' && !pending && !isVoicePending(f) && (
          <span className="processing-chip">
            <span className="spin" />
            AI 理解中…
          </span>
        )}
        {pending && <span className="pending-badge">待同步</span>}
        {isVoicePending(f) && (
          <span className="pending-badge voice-pending">{voicePendingLabel(f)}</span>
        )}
        {(f.kind === 'link' || Boolean(link?.url)) && (
          <div className="row-link" data-link-url={link?.url || undefined}>
            <Icon name="link" size={11} sw={1.8} />
            {link?.domain || '链接'}
          </div>
        )}
        <div className="fragment-content">
          {f.kind === 'image' && img && <img className="row-thumb" src={fileUrl(img)} alt="图片碎片" />}
          {f.kind === 'voice' && audio && (
            <div className="row-voice" onClick={(e) => e.stopPropagation()}>
              <MiniAudio src={fileUrl(audio)} />
              {dur && <span className="voice-dur">{dur}</span>}
            </div>
          )}
          <p className="fragment-body">{text}</p>
        </div>
        {f.tags.length > 0 && (
          <div className="fragment-tags">
            {f.tags.slice(0, 4).map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </div>
        )}
      </div>

      {!selectable && (onSetCat || onDelete) && (
        <div className="row-actions" onClick={(e) => e.stopPropagation()}>
          {onSetCat && <CatPicker value={f.cat} onChange={onSetCat} />}
          {onDelete && (
            <button
              className={'row-act-del' + (confirmDel ? ' confirm' : '')}
              title={confirmDel ? '再次点击确认删除' : '删除这条碎片'}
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
        </div>
      )}
    </article>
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
