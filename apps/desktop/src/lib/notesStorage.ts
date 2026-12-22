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
