import { invoke, isTauri } from '@tauri-apps/api/core';

export interface UpdateCheckResult {
  available: boolean;
  version: string;
  current_version: string;
  notes?: string | null;
  date?: string | null;
}

export async function checkDesktopUpdate(): Promise<UpdateCheckResult> {
  if (!isTauri()) {
    throw new Error('仅桌面端支持检查更新');
  }
  return invoke<UpdateCheckResult>('check_update');
}

export async function getDesktopVersion(): Promise<string> {
  if (!isTauri()) {
    return '';
  }
  return invoke<string>('get_app_version');
}

export async function installDesktopUpdate(): Promise<string> {
  if (!isTauri()) {
    throw new Error('仅桌面端支持安装更新');
  }
  return invoke<string>('install_update');
}
