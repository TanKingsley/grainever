import { invoke } from '@tauri-apps/api/core';
import { CATS, type Fragment } from '@grainever/core';

const DIR_KEY = 'grainever-storage-dir';
const AUTO_KEY = 'grainever-auto-export';
const EXPORT_PRIVATE_KEY = 'grainever-export-private';
const EXPORTED_KEY = 'grainever-exported-ids';

export function getStorageDir(): string {
  try {
    return localStorage.getItem(DIR_KEY) || '';
  } catch {
    return '';
  }
}

export function setStorageDir(dir: string) {
  try {
    if (dir) localStorage.setItem(DIR_KEY, dir);
    else localStorage.removeItem(DIR_KEY);
  } catch {
    /* 忽略 */
  }
}

export function getAutoExport(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setAutoExport(on: boolean) {
  try {
    localStorage.setItem(AUTO_KEY, on ? 'true' : 'false');
  } catch {
    /* 忽略 */
  }
}

/** 导出 Markdown 时是否同时包含私密碎片（默认关闭） */
export function getExportPrivate(): boolean {
  try {
    return localStorage.getItem(EXPORT_PRIVATE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setExportPrivate(on: boolean) {
  try {
    localStorage.setItem(EXPORT_PRIVATE_KEY, on ? 'true' : 'false');
  } catch {
    /* 忽略 */
  }
}

export function notifyStorageChanged() {
  try {
    window.dispatchEvent(new Event('grainever-storage-changed'));
  } catch {
    /* 忽略 */
  }
}

export function loadExportedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPORTED_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as string[];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

export function saveExportedIds(set: Set<string>) {
  try {
    const arr = Array.from(set).slice(-5000);
    localStorage.setItem(EXPORTED_KEY, JSON.stringify(arr));
  } catch {
    /* 忽略 */
  }
}

export async function getDefaultStorageDir(): Promise<string> {
  try {
    return await invoke<string>('default_storage_dir');
  } catch {
    return '';
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 把一条碎片转成带 frontmatter 的 Markdown */
export function buildMarkdownNote(f: Fragment): string {
  const cat = f.cat ? CATS[f.cat] : null;
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const link = meta.link && typeof meta.link === 'object' ? (meta.link as { url?: string }) : null;
  const lines: string[] = [
    '---',
    `id: ${f.id}`,
    `created: ${f.created_at}`,
    `cat: ${cat?.label ?? '未分类'}`,
    `topic: ${f.topic ?? ''}`,
    `tags: [${(f.tags ?? []).join(', ')}]`,
    `source: ${f.source}`,
    `kind: ${f.kind}`,
  ];
  if (f.due_label) lines.push(`due: ${f.due_label}`);
  if (f.done) lines.push('done: true');
  lines.push('---', '', `# ${f.topic ?? cat?.label ?? '随记'}`, '');
  if (f.summary) lines.push(`> ${f.summary}`, '');
  lines.push(f.raw_text || f.content || '', '');
  if (link?.url) lines.push(`链接：${link.url}`, '');
  if (f.entities?.length) lines.push(`实体：${f.entities.join('、')}`, '');
  if (f.content && f.content !== (f.raw_text || '')) {
    lines.push('## 整理后的正文', '', f.content, '');
  }
  return lines.join('\n');
}

export function noteFilename(f: Fragment): string {
  const d = new Date(f.created_at);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `${date}_${f.id.slice(0, 8)}.md`;
}

export async function writeNoteToDir(dir: string, f: Fragment): Promise<string> {
  return invoke<string>('write_note_markdown', {
    dir,
    filename: noteFilename(f),
    content: buildMarkdownNote(f),
  });
}

import type { Diary, WeeklyReport } from './api';

export async function writeExportFile(
  dir: string,
  relativePath: string,
  content: string,
): Promise<string> {
  return invoke<string>('write_export_file', { dir, relativePath, content });
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

export function diaryFilename(day: string): string {
  return `日记/${day}.md`;
}

export function buildDiaryMarkdown(d: Diary): string {
  const date = new Date(`${d.day}T00:00:00`);
  const weekday = Number.isNaN(date.getTime()) ? '' : `周${WEEKDAYS[date.getDay()]}`;
  const lines: string[] = [
    '---',
    `type: diary`,
    `day: ${d.day}`,
    `title: ${d.title}`,
    ...(d.mood ? [`mood: ${d.mood}`] : []),
    ...(d.tags?.length ? [`tags: [${d.tags.join(', ')}]`] : []),
    `created: ${d.created_at}`,
    `updated: ${d.updated_at}`,
    '---',
    '',
    `# ${d.title || `${d.day}${weekday ? ' · ' + weekday : ''}`}`,
    '',
  ];
  if (d.mood) lines.push(`> 心情：${d.mood}`, '');
  lines.push(d.content || '', '');
  return lines.join('\n');
}

export function reportFilename(r: WeeklyReport): string {
  const weekly = r.period_type === 'weekly';
  if (weekly) return `报告/周报_${r.week_start}_${r.week_end}.md`;
  return `报告/日报_${r.week_start}.md`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<\/(p|div|li|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanText(s: unknown): string {
  return typeof s === 'string' ? s.trim() : '';
}

export function buildReportMarkdown(r: WeeklyReport): string {
  const weekly = r.period_type === 'weekly';
  const title = weekly ? '每周沉淀报告' : '每日沉淀报告';
  const period = weekly ? `${r.week_start} ~ ${r.week_end}` : r.week_start;
  const s = r.summary ?? {};
  const digest = s.digest && typeof s.digest === 'object' ? s.digest : null;
  const lines: string[] = [
    '---',
    `type: ${weekly ? 'weekly_report' : 'daily_report'}`,
    `period_start: ${r.week_start}`,
    ...(weekly ? [`period_end: ${r.week_end}`] : []),
    `generated_at: ${r.generated_at}`,
    '---',
    '',
    `# ${title} · ${period}`,
    '',
  ];
  if (digest) {
    const lead = cleanText(digest.lead);
    const paragraphs = Array.isArray(digest.paragraphs) ? digest.paragraphs : [];
    const actions = Array.isArray(digest.actions) ? digest.actions : [];
    if (lead) lines.push(`> ${lead}`, '');
    if (paragraphs.length) {
      lines.push('## 综述', '');
      for (const p of paragraphs) lines.push(String(p), '');
    }
    if (actions.length) {
      lines.push('## 下一步', '');
      for (const a of actions) lines.push(`- ${a}`);
      lines.push('');
    }
  } else if (cleanText(s.summary)) {
    lines.push(cleanText(s.summary), '');
  }
  const themes = Array.isArray(s.themes) ? s.themes : [];
  if (themes.length) {
    lines.push('## 主题', '');
    for (const t of themes) {
      if (typeof t === 'string') lines.push(`- #${t}`);
      else lines.push(`- #${t.topic ?? t.name ?? ''}${t.count != null ? ` ×${t.count}` : ''}`);
    }
    lines.push('');
  }
  const todos = Array.isArray(s.todos) ? s.todos : [];
  if (todos.length) {
    lines.push('## 待办', '');
    for (const t of todos) {
      lines.push(`- [${t.done ? 'x' : ' '}] ${t.content ?? ''}${t.due_label ? `（${t.due_label}）` : ''}`);
    }
    lines.push('');
  }
  if (!digest && !cleanText(s.summary) && cleanText(s.html)) {
    lines.push(stripHtml(cleanText(s.html)), '');
  }
  return lines.join('\n');
}
