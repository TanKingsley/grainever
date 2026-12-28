import { invoke, isTauri } from '@tauri-apps/api/core';

const HANDLED_KEY = 'grainever:clipboard-handled';

/** 对剪贴板内容做轻量摘要，只保存哈希，不在本地留下剪贴板原文 */
function digest(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(36)}:${text.length}`;
}

/** 读取系统剪贴板纯文本（桌面端走 Rust NSPasteboard，浏览器预览回退 Web Clipboard API） */
export async function readSystemClipboard(): Promise<string | null> {
  try {
    if (isTauri()) {
      const text = await invoke<string | null>('read_clipboard_text');
      return text && text.trim() ? text : null;
    }
    if (!navigator.clipboard?.readText) return null;
    const text = await navigator.clipboard.readText();
    return text && text.trim() ? text : null;
  } catch {
    return null;
  }
}

export function isClipboardHandled(text: string): boolean {
  try {
    return localStorage.getItem(HANDLED_KEY) === digest(text);
  } catch {
    return false;
  }
}

export function markClipboardHandled(text: string) {
  try {
    localStorage.setItem(HANDLED_KEY, digest(text));
  } catch {
    /* 忽略 */
  }
}

/** 剪贴板文本是否适合自动填入输入框 */
export function isUsableClipboardText(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 20000;
}

/** 从粘贴事件的数据里取出剪贴板图片（截图/复制的图片） */
export function clipboardImageFile(data: DataTransfer | null): File | null {
  if (!data) return null;
  const items = Array.from(data.items ?? []);
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  const files = Array.from(data.files ?? []);
  return files.find((f) => f.type.startsWith('image/')) ?? null;
}
