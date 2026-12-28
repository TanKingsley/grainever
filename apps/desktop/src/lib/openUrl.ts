import { invoke, isTauri } from '@tauri-apps/api/core';

/** 用系统默认浏览器打开外部 http/https 链接 */
export function openExternalUrl(url: string) {
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) return;
  if (isTauri()) {
    void invoke('open_external_url', { url: u }).catch(() => {
      window.open(u, '_blank', 'noopener,noreferrer');
    });
  } else {
    window.open(u, '_blank', 'noopener,noreferrer');
  }
}
