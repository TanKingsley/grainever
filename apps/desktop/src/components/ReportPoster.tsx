import { useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import type { WeeklyReport } from '../lib/api';
import { fmtDate, fmtTime } from './ui';
import { Icon } from './Icon';

function weekOf(d: string) {
  const dt = new Date(`${d}T00:00:00`);
  const t = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((Number(t) - Number(yearStart)) / 86400000 + 1) / 7);
}

/** 纯文本净化：剥离 HTML 标签 / 代码围栏 / 多余空白，前端全程以文本节点渲染，不走 innerHTML */
function cleanText(v: unknown): string {
  return String(v ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/```(?:html)?/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** 用 html-to-image 把报告刊物节点渲染为 2x 高清 PNG dataURL */
async function renderReportPng(el: HTMLElement): Promise<string> {
  await document.fonts.ready;
  return toPng(el, {
    cacheBust: true,
    pixelRatio: 2,
    backgroundColor: '#F6F2E9',
  });
}

/** 收集当前页面样式并拼出可独立打印成 PDF 的完整 HTML（只包含刊物本体） */
function buildPrintHtml(el: HTMLElement): string {
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        css += rule.cssText + '\n';
      }
    } catch {
      /* 跨域样式表跳过，下面有兜底打印样式 */
    }
  }
  const rootStyle = document.documentElement.getAttribute('style') || '';
  const printCss = `
@page { size: A4; margin: 12mm 11mm; }
html, body { margin: 0 !important; padding: 0 !important; background: #ffffff !important;
  -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
body { color: #1f2421; font-family: 'PingFang SC', 'Inter', -apple-system, sans-serif; }
.report-monograph { width: 100% !important; max-width: none !important; margin: 0 !important;
  box-shadow: none !important; border: 1px solid rgba(31,36,33,.16) !important;
  border-radius: 2px !important; padding: 10mm 9mm !important; background: #f6f2e9 !important;
  box-sizing: border-box !important; }
.monograph-grid { grid-template-columns: 34mm minmax(0, 1fr) !important; gap: 9mm !important; }
.monograph-kpi, .monograph-actions li, .monograph-forgot, .monograph-tags > span {
  break-inside: avoid; page-break-inside: avoid; }
.monograph-footer { break-inside: avoid; page-break-inside: avoid; }
.report-actions, .report-foot { display: none !important; }
`;
  const styleBlock = rootStyle ? `:root { ${rootStyle} }\n` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>拾穗 · 沉淀报告</title><style>${styleBlock}${css}\n${printCss}</style></head><body>${el.outerHTML}</body></html>`;
}

type Digest = { lead?: string; paragraphs?: string[]; actions?: string[] };
type CitationMap = { lead?: number[]; paragraphs?: number[][]; actions?: number[][] };
type SourceRef = {
  ref?: number;
  id?: string;
  cat?: string | null;
  topic?: string | null;
  summary?: string;
  created_at?: string;
};
type ThemeItem = { topic?: string; name?: string; count?: number; cat?: string };
type TodoItem = { content?: string; done?: boolean; due_label?: string | null };
type ForgotItem = { content?: string; created_at?: string };

const CATS: { key: 'proj' | 'think' | 'know' | 'todo'; label: string }[] = [
  { key: 'proj', label: '项目' },
  { key: 'think', label: '随想' },
  { key: 'know', label: '知识' },
  { key: 'todo', label: '待办' },
];

type RhythmBucket = {
  label?: string;
  count?: number;
  proj?: number;
  think?: number;
  know?: number;
  todo?: number;
};

type HighlightItem = {
  ref?: number;
  id?: string;
  kind?: string;
  cat?: string | null;
  topic?: string | null;
  text?: string;
  summary?: string;
  created_at?: string;
};

type ReportStats = {
  active_days?: number;
  continuous_days?: number;
  active_day?: { label?: string; date?: string; count?: number } | null;
  peak_hour?: { hour?: number; label?: string; count?: number } | null;
  top_tags?: Array<{ tag?: string; count?: number }>;
};

const REPORT_CAT_COLORS: Record<string, string> = {
  项目: '#4C5E9C',
  随想: '#A8752C',
  知识: '#2F7A68',
  待办: '#BF5B3F',
};

function reportCatColor(cat?: string | null): string {
  return (cat && REPORT_CAT_COLORS[cat]) || '#8A918C';
}

/** 封面生成式 SVG 插画：按分类构成绘制沉积层，无外部图片依赖 */
function ReportCoverArt({
  total,
  comp,
  themeCount,
}: {
  total: number;
  comp: { proj: number; think: number; know: number; todo: number };
  themeCount: number;
}) {
  const layers = [
    { key: 'proj', color: '#4C5E9C', value: comp.proj },
    { key: 'think', color: '#A8752C', value: comp.think },
    { key: 'know', color: '#2F7A68', value: comp.know },
    { key: 'todo', color: '#BF5B3F', value: comp.todo },
  ];
  const sum = layers.reduce((n, l) => n + l.value, 0);
  const denom = Math.max(1, sum);
  let acc = 0;
  const bands = layers.map((l, i) => {
    const frac = sum > 0 ? l.value / denom : 0.25;
    const h = Math.max(8, frac * 88);
    const y = 178 - acc - h;
    acc += h;
    const wave = (i % 2 === 0 ? 1 : -1) * (4 + ((i * 3) % 5));
    return {
      ...l,
      d: `M0 ${y + 6} C 72 ${y - wave}, 150 ${y + wave}, 320 ${y + 4} L 320 ${y + h + 4} C 220 ${y + h - wave}, 90 ${y + h + wave}, 0 ${y + h} Z`,
    };
  });
  const seed = (total + themeCount * 3) % 9;
  return (
    <svg
      className="monograph-cover-art"
      viewBox="0 0 320 200"
      role="img"
      aria-label="本期沉积层插画"
    >
      <defs>
        <pattern id="mono-grain-dots" width="7" height="7" patternUnits="userSpaceOnUse">
          <circle cx="1.2" cy="1.2" r=".65" fill="#1F2421" opacity=".09" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="320" height="200" rx="4" fill="#EFE8D9" />
      <rect x="0" y="0" width="320" height="200" rx="4" fill="url(#mono-grain-dots)" />
      <circle cx="252" cy="50" r="34" fill="#E7D6B8" stroke="#1F2421" strokeWidth="1" opacity=".9" />
      <path d="M52 48 Q 135 8 226 43" fill="none" stroke="#1F2421" strokeWidth="1" opacity=".35" />
      <g stroke="#1F2421" strokeWidth="1" fill="none" opacity=".58">
        <line x1="42" y1="138" x2="42" y2="34" />
        <path d={`M42 ${54 + seed} C 30 ${48 + seed}, 25 ${38 + seed}, 34 ${31 + seed}`} />
        <path d={`M42 ${66 + seed} C 56 ${60 + seed}, 60 ${49 + seed}, 50 ${43 + seed}`} />
        <path d={`M42 ${78 + seed} C 29 ${72 + seed}, 24 ${62 + seed}, 33 ${56 + seed}`} />
        <path d={`M42 ${92 + seed} C 57 ${86 + seed}, 61 ${74 + seed}, 52 ${68 + seed}`} />
      </g>
      {bands.map((b) => (
        <path
          key={b.key}
          d={b.d}
          fill={b.color}
          opacity=".86"
          stroke="#1F2421"
          strokeWidth=".8"
        />
      ))}
      <line x1="0" y1="192" x2="320" y2="192" stroke="#1F2421" strokeWidth="1" />
      <text
        x="12"
        y="187"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize="8"
        letterSpacing="1.4"
        fill="#1F2421"
      >
        DEPOSIT · {String(total).padStart(2, '0')}
      </text>
      <text
        x="308"
        y="187"
        textAnchor="end"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize="8"
        letterSpacing="1.2"
        fill="#1F2421"
      >
        THEMES {themeCount}
      </text>
    </svg>
  );
}

function RhythmChart({ buckets, daily }: { buckets: RhythmBucket[]; daily: boolean }) {
  const total = buckets.reduce((n, b) => n + Number(b.count ?? 0), 0);
  if (!buckets.length || total === 0) return null;
  const max = Math.max(1, ...buckets.map((b) => Number(b.count ?? 0)));
  const cats = [
    { key: 'proj' as const, color: '#4C5E9C' },
    { key: 'think' as const, color: '#A8752C' },
    { key: 'know' as const, color: '#2F7A68' },
    { key: 'todo' as const, color: '#BF5B3F' },
  ];
  return (
    <section className="monograph-rhythm-section">
      <div className="monograph-section-kicker">
        <span>{daily ? '一天沉积节奏' : '一周沉积节奏'}</span>
        <span>DEPOSIT RHYTHM</span>
      </div>
      <div className="monograph-rhythm-chart">
        {buckets.map((b, i) => {
          const count = Number(b.count ?? 0);
          const h = count ? Math.max(5, Math.round((count / max) * 94)) : 2;
          return (
            <div
              className="rhythm-col"
              key={`${b.label ?? i}-${i}`}
              title={`${b.label ?? ''} · ${count} 条`}
            >
              <div className="rhythm-count">{count > 0 ? count : ''}</div>
              <div className="rhythm-bar" style={{ height: h, opacity: count ? 1 : 0.35 }}>
                {cats.map((c) => {
                  const n = Number(b[c.key] ?? 0);
                  if (!count || !n) return null;
                  return <span key={c.key} style={{ flexGrow: n, background: c.color }} />;
                })}
              </div>
              <div className="rhythm-label">{b.label ?? ''}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 估算书脊标题的纵向长度：中日韩字符按 1 个字宽，英文/数字按 0.56 个字宽（混排竖排时英文整体旋转） */
function shelfTitleMetrics(topic: string) {
  const units = Array.from(topic).reduce((n, ch) => {
    const code = ch.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef);
    return n + (wide ? 1 : 0.56);
  }, 0);
  const fontSize = units > 10 ? 9 : 10.5;
  return { fontSize, textPx: Math.ceil(units * (fontSize + 1)) };
}

function ThemeShelf({ themes }: { themes: ThemeItem[] }) {
  const visible = themes.slice(0, 10);
  if (!visible.length) return null;
  const max = Math.max(1, ...visible.map((t) => Number(t.count ?? 1)));
  return (
    <section className="monograph-shelf-section">
      <div className="monograph-section-kicker">
        <span>主题书架</span>
        <span>THEME SHELF</span>
      </div>
      <div className="monograph-bookshelf">
        {visible.map((t, i) => {
          const topic = String(t.topic ?? '').trim();
          const count = Math.max(1, Number(t.count ?? 1));
          const baseH = Math.round(62 + (count / max) * 42 + ((i * 7) % 9));
          const { fontSize, textPx } = shelfTitleMetrics(topic);
          // 书脊高度至少容纳完整标题 + 底部计数，不截断专有名词
          const h = Math.max(baseH, textPx + 34);
          const w = Math.max(Math.round(32 + (count / max) * 22), Math.ceil(fontSize + 18));
          return (
            <div
              className="shelf-book"
              key={`${t.topic}-${i}`}
              title={`${topic} × ${count}`}
              style={{ height: h, width: w, background: reportCatColor(t.cat) }}
            >
              <span className="shelf-book-title" style={{ fontSize: `${fontSize}px` }}>
                {topic}
              </span>
              <em>{count}</em>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function HighlightsSection({
  items,
  onOpenFragment,
}: {
  items: HighlightItem[];
  onOpenFragment?: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="monograph-highlights-section">
      <div className="monograph-section-kicker">
        <span>本期高光</span>
        <span>SELECTED FRAGMENTS</span>
      </div>
      <div className="monograph-highlights-grid">
        {items.map((h, i) => {
          const id = typeof h.id === 'string' ? h.id : '';
          const text = String(h.text || h.summary || '').trim();
          if (!text) return null;
          const inner = (
            <>
              <span className="hl-bar" style={{ background: reportCatColor(h.cat) }} />
              <div className="hl-meta">
                <span>
                  {h.cat || '碎片'}
                  {h.topic ? ` · #${h.topic}` : ''}
                </span>
                <em>REF {String(h.ref ?? i + 1).padStart(2, '0')}</em>
              </div>
              <p className="hl-text">「{text}」</p>
              <div className="hl-foot">
                <span>{h.created_at ? fmtDate(h.created_at) : ''}</span>
                {id && onOpenFragment ? <span>点击查看原文 ›</span> : null}
              </div>
            </>
          );
          return id && onOpenFragment ? (
            <button
              key={`${id}-${i}`}
              type="button"
              className="hl-card"
              onClick={() => onOpenFragment(id)}
            >
              {inner}
            </button>
          ) : (
            <div key={`${id}-${i}`} className="hl-card">
              {inner}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ReportStatsStrip({ stats, daily }: { stats: ReportStats | null; daily: boolean }) {
  if (!stats) return null;
  const cells: Array<{ value: string; label: string }> = [];
  if ((stats.active_days ?? 0) > 0) {
    cells.push({ value: `${stats.active_days}`, label: '活跃天数' });
  }
  if ((stats.continuous_days ?? 0) > 0) {
    cells.push({ value: `${stats.continuous_days}`, label: '最长连续沉积（天）' });
  }
  if (!daily && stats.active_day?.label) {
    cells.push({
      value: stats.active_day.label,
      label: `最活跃日${stats.active_day.date ? ` · ${stats.active_day.date}` : ''}${
        stats.active_day.count ? ` · ${stats.active_day.count} 条` : ''
      }`,
    });
  }
  if (stats.peak_hour?.label) {
    cells.push({
      value: stats.peak_hour.label,
      label: `最集中时段${stats.peak_hour.count ? ` · ${stats.peak_hour.count} 条` : ''}`,
    });
  }
  const tags = (stats.top_tags ?? []).filter((t) => String(t.tag ?? '').trim());
  if (!cells.length && !tags.length) return null;
  return (
    <>
      {cells.length > 0 && (
        <div className="monograph-stats-strip">
          {cells.map((c, i) => (
            <div className="monograph-stat-cell" key={`${c.label}-${i}`}>
              <b className="num-mono">{c.value}</b>
              <span>{c.label}</span>
            </div>
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <div className="monograph-top-tags">
          <span className="monograph-footer-label">高频标签</span>
          {tags.map((t, i) => (
            <em key={`${t.tag}-${i}`}>
              #{t.tag}
              {t.count && t.count > 1 ? ` ×${t.count}` : ''}
            </em>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * 档案刊物样式报告：只渲染唯一一份 .report-monograph
 * 数据来自后端结构化 summary（total / delta / composition / themes / digest），不再直接渲染裸 HTML。
 */
export default function ReportPoster({
  report,
  onOpenFragment,
}: {
  report: WeeklyReport;
  onOpenFragment?: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const isDaily = (report.period_type ?? 'weekly') === 'daily';
  const sum = (report.summary ?? {}) as Record<string, unknown>;

  const archiveNo = isDaily
    ? `NO. ${report.week_start}`
    : `NO. ${report.week_start.slice(0, 4)}-W${String(weekOf(report.week_start)).padStart(2, '0')}`;
  const issueNo =
    typeof sum.issue_no === 'string' && sum.issue_no
      ? sum.issue_no
      : isDaily
        ? report.week_start
        : `${report.week_start.slice(0, 4)}-W${String(weekOf(report.week_start)).padStart(2, '0')}`;
  const periodLabel = isDaily ? report.week_start : `${report.week_start} — ${report.week_end}`;

  const total = Number(sum.total ?? 0);
  const deltaLabel = cleanText(sum.delta_label);

  const compRaw = (sum.composition ?? sum.by_category ?? {}) as Record<string, unknown>;
  const comp = {
    proj: Number(compRaw.proj ?? 0) || 0,
    think: Number(compRaw.think ?? 0) || 0,
    know: Number(compRaw.know ?? 0) || 0,
    todo: Number(compRaw.todo ?? 0) || 0,
  };
  const compTotal = CATS.reduce((n, c) => n + comp[c.key], 0);

  const themeList: ThemeItem[] = Array.isArray(sum.themes) ? (sum.themes as ThemeItem[]) : [];
  const themes = themeList
    .map((t) => ({
      topic: cleanText(typeof t === 'string' ? t : t?.topic ?? t?.name ?? ''),
      count: Number(typeof t === 'string' ? 0 : t?.count ?? 0) || 0,
    }))
    .filter((t) => t.topic);

  const todos: TodoItem[] = Array.isArray(sum.todos) ? (sum.todos as TodoItem[]) : [];
  const forgot =
    sum.forgot && typeof sum.forgot === 'object' ? (sum.forgot as ForgotItem) : null;

  const digest =
    sum.digest && typeof sum.digest === 'object' ? (sum.digest as Digest) : null;
  const citations =
    digest && 'citations' in digest && digest.citations && typeof digest.citations === 'object'
      ? (digest.citations as CitationMap)
      : null;
  const sources: SourceRef[] = Array.isArray(sum.sources)
    ? (sum.sources as SourceRef[]).filter((s) => s && typeof s.ref === 'number' && typeof s.id === 'string')
    : [];
  const sourceById = new Map<number, { id: string; title: string }>();
  for (const s of sources) {
    if (typeof s.ref === 'number' && typeof s.id === 'string') {
      sourceById.set(s.ref, {
        id: s.id,
        title: cleanText(s.summary || s.topic || '来源碎片'),
      });
    }
  }
  const renderCitations = (refs: unknown, keyPrefix: string) => {
    if (!Array.isArray(refs)) return null;
    const nums = refs.filter(
      (n): n is number => typeof n === 'number' && sourceById.has(n),
    );
    if (!nums.length) return null;
    return (
      <span className="mono-cites">
        {nums.map((n, i) => {
          const src = sourceById.get(n)!;
          const title = `来源 ${n}：${src.title}`;
          return onOpenFragment ? (
            <button
              key={`${keyPrefix}-${n}-${i}`}
              type="button"
              className="mono-cite"
              title={title}
              onClick={() => onOpenFragment(src.id)}
            >
              {n}
            </button>
          ) : (
            <span key={`${keyPrefix}-${n}-${i}`} className="mono-cite" title={title}>
              {n}
            </span>
          );
        })}
      </span>
    );
  };
  const rhythmRaw =
    sum.rhythm && typeof sum.rhythm === 'object'
      ? (sum.rhythm as { unit?: string; buckets?: RhythmBucket[] })
      : null;
  const rhythmBuckets: RhythmBucket[] = Array.isArray(rhythmRaw?.buckets)
    ? (rhythmRaw!.buckets as RhythmBucket[])
    : [];
  const statsRaw =
    sum.stats && typeof sum.stats === 'object' ? (sum.stats as ReportStats) : null;
  const highlightsRaw: HighlightItem[] = Array.isArray(sum.highlights)
    ? (sum.highlights as HighlightItem[])
    : [];
  const highlightItems: HighlightItem[] = (
    highlightsRaw.length
      ? highlightsRaw
      : sources.slice(0, 4).map((s) => ({
          ref: s.ref,
          id: s.id,
          cat: s.cat,
          topic: s.topic,
          text: s.summary,
          summary: s.summary,
          created_at: s.created_at,
        }))
  ).filter((h) => String(h.text || h.summary || '').trim().length > 0);

  const lead = cleanText(digest?.lead) || cleanText(sum.summary);
  const paragraphs = (Array.isArray(digest?.paragraphs) ? digest!.paragraphs! : [])
    .map(cleanText)
    .filter(Boolean);
  const digestActions = (Array.isArray(digest?.actions) ? digest!.actions! : [])
    .map(cleanText)
    .filter(Boolean);
  const actions = digestActions.length
    ? digestActions
    : todos
        .filter((t) => !t.done)
        .map((t) => cleanText(t.content))
        .filter(Boolean)
        .slice(0, 3);
  const forgotText = forgot ? cleanText(forgot.content) : '';

  const fileBase = `拾穗报告_${isDaily ? report.week_start : `${report.week_start}_${report.week_end}`}`;

  const downloadInBrowser = (dataUrl: string, filename: string) => {
    const link = document.createElement('a');
    link.download = filename;
    link.href = dataUrl;
    link.click();
  };

  const onExport = async () => {
    if (!ref.current || exporting) return;
    setExporting(true);
    setErr('');
    setMsg('');
    try {
      const dataUrl = await renderReportPng(ref.current);
      if (isTauri()) {
        const target = await save({
          defaultPath: `${fileBase}.png`,
          filters: [{ name: 'PNG 图片', extensions: ['png'] }],
        });
        if (!target) return;
        const finalPath = target.toLowerCase().endsWith('.png') ? target : `${target}.png`;
        await invoke<string>('save_png_file', { path: finalPath, data: dataUrl });
        setMsg(`已导出 PNG：${finalPath}`);
      } else {
        downloadInBrowser(dataUrl, `${fileBase}.png`);
      }
    } catch (e) {
      setErr('导出 PNG 失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExporting(false);
    }
  };

  const onExportPdf = async () => {
    if (!ref.current || exportingPdf) return;
    setExportingPdf(true);
    setErr('');
    setMsg('');
    try {
      if (!isTauri()) {
        throw new Error('PDF 导出需在桌面应用中使用');
      }
      const target = await save({
        defaultPath: `${fileBase}.pdf`,
        filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
      });
      if (!target) return;
      const finalPath = target.toLowerCase().endsWith('.pdf') ? target : `${target}.pdf`;
      const html = buildPrintHtml(ref.current);
      await invoke<string>('export_report_pdf', { path: finalPath, html });
      setMsg(`已导出 PDF：${finalPath}`);
    } catch (e) {
      setErr('导出 PDF 失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className="report-poster-wrap">
      <div ref={ref} className="report-monograph">
        <header className="monograph-masthead">
          <div>
            <div className="num-mono monograph-kicker">GRAINEVER ARCHIVE · {archiveNo}</div>
            <h1 className="monograph-title">拾穗 · {isDaily ? '每日' : '每周'}沉淀报告</h1>
          </div>
          <div className="monograph-masthead-right">
            <span className="num-mono monograph-period">{periodLabel}</span>
            <span className="monograph-seal" aria-hidden>
              拾穗
            </span>
          </div>
        </header>

        <div className="monograph-grid">
          <aside className="monograph-kpi">
            <div className="monograph-stat num-mono">{String(total).padStart(2, '0')}</div>
            <div className="monograph-stat-label">
              {isDaily ? '当日新增碎片' : '本周新增碎片'}
            </div>
            {deltaLabel && <div className="monograph-delta">{deltaLabel}</div>}
            <ReportCoverArt total={total} comp={comp} themeCount={themes.length} />
          </aside>

          <div className="monograph-body">
            {lead && (
              <p className="monograph-lead">
                {lead}
                {renderCitations(citations?.lead, 'lead')}
              </p>
            )}
            {paragraphs.map((p, i) => (
              <p className="monograph-para" key={i}>
                {p}
                {renderCitations(citations?.paragraphs?.[i], `p-${i}`)}
              </p>
            ))}
            {!lead && !paragraphs.length && (
              <p className="monograph-para">本期暂无摘要</p>
            )}
            {actions.length > 0 && (
              <div className="monograph-actions">
                <h3>脉络与动作</h3>
                <ul>
                  {actions.map((a, i) => (
                    <li key={i}>
                      {a}
                      {renderCitations(citations?.actions?.[i], `a-${i}`)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {forgotText && (
              <blockquote className="monograph-forgot">
                「{forgotText}」
                <cite>
                  你可能忘了 · {forgot?.created_at ? fmtDate(forgot.created_at) : ''}
                </cite>
              </blockquote>
            )}
          </div>
        </div>

        <ReportStatsStrip stats={statsRaw} daily={isDaily} />
        <RhythmChart buckets={rhythmBuckets} daily={isDaily} />
        <ThemeShelf themes={themes} />
        <HighlightsSection items={highlightItems} onOpenFragment={onOpenFragment} />

        <footer className="monograph-footer">
          <div className="monograph-comp">
            <div className="monograph-footer-label">沉积构成</div>
            <div className="monograph-bar" aria-hidden>
              {CATS.map((c) =>
                comp[c.key] > 0 ? (
                  <span
                    key={c.key}
                    className={'monograph-bar-seg seg-' + c.key}
                    style={{ flexGrow: comp[c.key] }}
                  />
                ) : null,
              )}
            </div>
            <div className="monograph-legend">
              {CATS.map((c) => (
                <span key={c.key}>
                  <i className={'monograph-swatch sw-' + c.key} />
                  {c.label} <b className="num-mono">{comp[c.key]}</b>
                </span>
              ))}
              {compTotal === 0 && <em>本期暂无分类数据</em>}
            </div>
          </div>

          <div className="monograph-themes">
            <div className="monograph-footer-label">主题索引</div>
            <div className="monograph-tags">
              {themes.length ? (
                themes.map((t, i) => (
                  <span key={i} className="num-mono">
                    #{t.topic}
                    <em>×{t.count}</em>
                  </span>
                ))
              ) : (
                <em className="monograph-empty">尚未聚合出主题</em>
              )}
            </div>
          </div>

          <div className="mono-foot monograph-archival">
            <span>GRAINEVER ARCHIVE</span>
            <span>VOL. {issueNo}</span>
            <span>
              {fmtDate(report.generated_at)} {fmtTime(report.generated_at)} 生成
            </span>
          </div>
        </footer>
      </div>
      <div className="report-actions">
        <button className="dk-btn ghost" disabled={exporting || exportingPdf} onClick={() => void onExport()}>
          <Icon name="image" size={13} sw={1.8} />
          {exporting ? '导出中…' : '导出高清海报 PNG'}
        </button>
        <button className="dk-btn ghost" disabled={exportingPdf || exporting} onClick={() => void onExportPdf()}>
          <Icon name="book" size={13} sw={1.8} />
          {exportingPdf ? '生成 PDF…' : '导出 PDF'}
        </button>
        {msg && <span className="report-export-msg">{msg}</span>}
        {err && <span className="st-test-err">{err}</span>}
      </div>
    </div>
  );
}
