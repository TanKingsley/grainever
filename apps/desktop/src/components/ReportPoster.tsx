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
