import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Fragment } from '@grainever/core';

const CACHE_KEY = 'grainever.mobile.fragments.v1';
const QUEUE_KEY = 'grainever.mobile.pending.v1';
const DRAFT_KEY = 'grainever.mobile.draft.v1';
const SEARCH_KEY = 'grainever.mobile.search-history.v1';
const PUSH_TOKEN_KEY = 'grainever.mobile.push-token.v1';
const PUSH_ENABLED_KEY = 'grainever.mobile.push-enabled.v1';

let storageScope = 'local';

/** 按「服务器 + 账号」隔离本地缓存、草稿、队列、搜索历史与推送令牌 */
export function setStorageScope(scope: string) {
  const clean = scope.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(-120);
  storageScope = clean || 'local';
}

export function getStorageScope() {
  return storageScope;
}

function scoped(key: string) {
  return `${key}:${storageScope}`;
}

export interface PendingOverride {
  cat?: string;
  topic?: string;
  project?: string;
}

export type PendingKind = 'text' | 'image' | 'voice' | 'file' | 'link';

export interface PendingTextItem {
  id: string;
  content: string;
  created_at: string;
  kind?: PendingKind;
  raw_text?: string;
  override?: PendingOverride;
  is_private?: boolean;
  /** 离线图片/语音的本地文件 URI（重启后可能失效） */
  uri?: string;
  name?: string;
  mime?: string;
  size?: number;
  due_at?: string;
  last_error?: string;
  failed_at?: string;
}

export async function loadCachedFragments(): Promise<Fragment[]> {
  try {
    const raw = await AsyncStorage.getItem(scoped(CACHE_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Fragment[]) : [];
  } catch {
    return [];
  }
}

export async function saveCachedFragments(list: Fragment[]) {
  try {
    const safe = list.filter((f) => !f.is_private).slice(0, 200);
    await AsyncStorage.setItem(scoped(CACHE_KEY), JSON.stringify(safe));
  } catch {
    /* 忽略缓存写入失败 */
  }
}

export async function clearCachedFragments() {
  try {
    await AsyncStorage.removeItem(scoped(CACHE_KEY));
  } catch {
    /* 忽略 */
  }
}

export async function loadPendingQueue(): Promise<PendingTextItem[]> {
  try {
    const raw = await AsyncStorage.getItem(scoped(QUEUE_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingTextItem[]) : [];
  } catch {
    return [];
  }
}

export async function savePendingQueue(items: PendingTextItem[]) {
  try {
    await AsyncStorage.setItem(scoped(QUEUE_KEY), JSON.stringify(items));
  } catch {
    /* 忽略队列写入失败 */
  }
}

export async function clearPendingQueue() {
  try {
    await AsyncStorage.removeItem(scoped(QUEUE_KEY));
  } catch {
    /* 忽略 */
  }
}

export async function loadDraft(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(scoped(DRAFT_KEY))) ?? '';
  } catch {
    return '';
  }
}

export async function saveDraft(text: string) {
  try {
    await AsyncStorage.setItem(scoped(DRAFT_KEY), text);
  } catch {
    /* 忽略 */
  }
}

export async function clearDraft() {
  try {
    await AsyncStorage.removeItem(scoped(DRAFT_KEY));
  } catch {
    /* 忽略 */
  }
}

export async function loadSearchHistory(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(scoped(SEARCH_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed.filter((x) => typeof x === 'string') as string[]) : [];
  } catch {
    return [];
  }
}

export async function saveSearchHistory(items: string[]) {
  try {
    await AsyncStorage.setItem(scoped(SEARCH_KEY), JSON.stringify(items.slice(0, 10)));
  } catch {
    /* 忽略 */
  }
}

export async function clearSearchHistory() {
  try {
    await AsyncStorage.removeItem(scoped(SEARCH_KEY));
  } catch {
    /* 忽略 */
  }
}

export async function loadPushToken(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(scoped(PUSH_TOKEN_KEY))) ?? '';
  } catch {
    return '';
  }
}

export async function savePushToken(token: string) {
  try {
    await AsyncStorage.setItem(scoped(PUSH_TOKEN_KEY), token);
  } catch {
    /* 忽略 */
  }
}

export async function clearPushToken() {
  try {
    await AsyncStorage.removeItem(scoped(PUSH_TOKEN_KEY));
  } catch {
    /* 忽略 */
  }
}

export async function loadPushEnabled(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(scoped(PUSH_ENABLED_KEY))) === '1';
  } catch {
    return false;
  }
}

export async function savePushEnabled(enabled: boolean) {
  try {
    if (enabled) await AsyncStorage.setItem(scoped(PUSH_ENABLED_KEY), '1');
    else await AsyncStorage.removeItem(scoped(PUSH_ENABLED_KEY));
  } catch {
    /* 忽略 */
  }
}
