import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import type { CreateFragmentInput, Fragment, UpdateFragmentInput } from '@grainever/core';

/**
 * 默认服务端地址：
 * - 可在打包时通过 EXPO_PUBLIC_API_BASE 指定
 * - 用户也可以在登录弹窗里修改，会持久化到 AsyncStorage
 */
declare const process: { env?: Record<string, string | undefined> } | undefined;
declare const __DEV__: boolean | undefined;
const envBase = typeof process !== 'undefined' && process?.env ? process.env.EXPO_PUBLIC_API_BASE : undefined;
const API_BASE_KEY = 'grainever-api-base';
const devBase = typeof __DEV__ !== 'undefined' && __DEV__ ? 'http://127.0.0.1:8080' : 'https://grainever.huggingbe.cn';
const DEFAULT_API_BASE = (envBase && /^https?:\/\//i.test(envBase) ? envBase : devBase).replace(/\/+$/, '');

let apiBase = DEFAULT_API_BASE;

export function getApiBase() {
  return apiBase;
}

/** 应用启动时读取已保存的服务器地址 */
export async function initApiBase() {
  try {
    const saved = await AsyncStorage.getItem(API_BASE_KEY);
    if (saved && /^https?:\/\//i.test(saved)) {
      apiBase = saved.replace(/\/+$/, '');
    }
  } catch {
    /* 忽略 */
  }
  return apiBase;
}

/** 支持粘贴完整邀请链接或邀请码 */
export function extractInviteToken(input: string): string {
  const raw = input.trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.indexOf('invite');
      return decodeURIComponent(parts[idx + 1] || parts[parts.length - 1] || '');
    } catch {
      return '';
    }
  }
  const parts = raw.split(/[/?#]/).filter(Boolean);
  return decodeURIComponent(parts[parts.length - 1] || raw);
}

export function normalizeApiBase(raw: string) {
  const v = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(v)) {
    throw new Error('服务器地址需要以 http:// 或 https:// 开头');
  }
  return v;
}

export async function setApiBase(raw: string) {
  const v = normalizeApiBase(raw);
  apiBase = v;
  try {
    await AsyncStorage.setItem(API_BASE_KEY, v);
  } catch {
    /* 忽略 */
  }
  return v;
}

/** 测试服务器连通性，不改变当前保存的地址 */
export async function testServer(raw: string) {
  const v = normalizeApiBase(raw);
  const res = await fetch(v + '/health');
  if (!res.ok) throw new Error(`服务器健康检查失败（${res.status}）`);
  return v;
}

function devicePlatform() {
  return Platform.OS === 'ios' ? 'ios' : 'android';
}

const TOKEN_KEY = 'grainever-token';
const DEVICE_KEY = 'grainever-device-id';

let tokenCache: string | null = null;
let deviceCache: string | null = null;

export async function loadToken() {
  tokenCache = await AsyncStorage.getItem(TOKEN_KEY);
  return tokenCache;
}

async function loadDeviceId(): Promise<string | undefined> {
  if (deviceCache) return deviceCache;
  try {
    deviceCache = await AsyncStorage.getItem(DEVICE_KEY);
  } catch {
    deviceCache = null;
  }
  return deviceCache ?? undefined;
}

async function saveDeviceId(id: string | undefined) {
  if (!id) return;
  deviceCache = id;
  try {
    await AsyncStorage.setItem(DEVICE_KEY, id);
  } catch {
    /* 忽略 */
  }
}

export async function setToken(token: string | null) {
  tokenCache = token;
  if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
  else await AsyncStorage.removeItem(TOKEN_KEY);
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(fn: UnauthorizedListener) {
  unauthorizedListeners.add(fn);
  return () => {
    unauthorizedListeners.delete(fn);
  };
}

function emitUnauthorized() {
  for (const fn of Array.from(unauthorizedListeners)) {
    try {
      fn();
    } catch {
      /* 忽略 */
    }
  }
}

function headers(): Record<string, string> {
  return tokenCache ? { Authorization: `Bearer ${tokenCache}` } : {};
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiBase + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers(), ...(init?.headers ?? {}) },
  });
  if (res.status === 401) {
    emitUnauthorized();
    throw new Error('登录状态已失效，请重新登录');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
}

export interface ReviewDigest {
  title?: string;
  summary?: string;
  points?: string[];
  questions?: string[];
  reason?: string;
  importance?: number;
  source?: string;
}

export interface ReviewItem {
  id: string;
  cat: string | null;
  topic: string | null;
  summary: string | null;
  content: string;
  created_at: string;
  position: number;
  feedback: string | null;
  carried_over?: boolean;
  review?: ReviewDigest | null;
}

export interface AskResponse {
  answer: string;
  answer_source: string;
  semantic: boolean;
  terms: string[];
  hits: Fragment[];
}

export interface LinkInfo {
  url: string;
  title: string;
  domain: string;
  summary: string;
}

export interface UploadResult {
  key: string;
  url: string;
}

export interface TextResult {
  text: string | null;
  configured: boolean;
}

export const api = {
  health() {
    return request<{ ok: boolean }>('/health');
  },
  authStatus() {
    return request<{ auth_required: boolean; email_otp_enabled: boolean; sms_otp_enabled: boolean }>(
      '/api/v1/auth/status',
    );
  },
  listFragments(): Promise<Fragment[]> {
    return request<Fragment[]>('/api/v1/fragments');
  },
  createFragment(input: CreateFragmentInput): Promise<Fragment> {
    return request<Fragment>('/api/v1/fragments', { method: 'POST', body: JSON.stringify(input) });
  },
  updateFragment(id: string, input: UpdateFragmentInput): Promise<Fragment> {
    return request<Fragment>(`/api/v1/fragments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  async uploadFile(uri: string, name: string, type: string): Promise<UploadResult> {
    const form = new FormData();
    // React Native 的 FormData 支持 { uri, name, type } 形式的文件
    form.append('file', { uri, name, type } as unknown as Blob);
    const res = await fetch(apiBase + '/api/v1/uploads', {
      method: 'POST',
      body: form,
      headers: headers(),
    });
    if (res.status === 401) {
      emitUnauthorized();
      throw new Error('登录状态已失效，请重新登录');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `上传失败 (${res.status})`);
    }
    return (await res.json()) as UploadResult;
  },
  ocrImage(key: string): Promise<TextResult> {
    return request<TextResult>('/api/v1/ocr', { method: 'POST', body: JSON.stringify({ key }) });
  },
  transcribeAudio(key: string): Promise<TextResult> {
    return request<TextResult>('/api/v1/transcribe', { method: 'POST', body: JSON.stringify({ key }) });
  },
  fetchLink(url: string): Promise<LinkInfo> {
    return request<LinkInfo>('/api/v1/links/fetch', { method: 'POST', body: JSON.stringify({ url }) });
  },
  reviewDaily(): Promise<{ day: string | null; items: ReviewItem[] }> {
    return request('/api/v1/review/daily');
  },
  reviewFeedback(id: string, action: 'later' | 'mastered') {
    return request<{ ok: boolean }>(`/api/v1/review/${id}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  },
  ask(q: string): Promise<AskResponse> {
    return request<AskResponse>('/api/v1/ask', { method: 'POST', body: JSON.stringify({ q }) });
  },
  requestOtp(target: string): Promise<{ ok: boolean; dev_code?: string }> {
    return request('/api/v1/auth/request-otp', { method: 'POST', body: JSON.stringify({ target }) });
  },
  async verifyOtp(target: string, code: string): Promise<{ token: string; user_id: string; device_id: string }> {
    const r = await request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/verify', {
      method: 'POST',
      body: JSON.stringify({
        target,
        code,
        device_name: '拾穗手机端',
        platform: devicePlatform(),
        device_id: await loadDeviceId(),
      }),
    });
    await saveDeviceId(r.device_id);
    return r;
  },
  async loginPassword(target: string, password: string): Promise<{ token: string; user_id: string; device_id: string }> {
    const r = await request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify({
        target,
        password,
        device_name: '拾穗手机端',
        platform: devicePlatform(),
        device_id: await loadDeviceId(),
      }),
    });
    await saveDeviceId(r.device_id);
    return r;
  },
  requestPasswordReset(target: string) {
    return request<{ ok: boolean; dev_code?: string }>('/api/v1/auth/password/reset/request', {
      method: 'POST',
      body: JSON.stringify({ target }),
    });
  },
  confirmPasswordReset(input: { target: string; code: string; new_password: string }) {
    return request<{ ok: boolean }>('/api/v1/auth/password/reset/confirm', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  async registerPassword(input: {
    target: string;
    password: string;
    display_name?: string;
    invite_token?: string;
  }): Promise<{ token: string; user_id: string; device_id: string }> {
    const r = await request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        ...input,
        device_name: '拾穗手机端',
        platform: devicePlatform(),
        device_id: await loadDeviceId(),
      }),
    });
    await saveDeviceId(r.device_id);
    return r;
  },
};

export function fileUrl(rel: string) {
  if (rel.startsWith('http')) return rel;
  const url = apiBase + rel;
  if (tokenCache && rel.startsWith('/api/v1/files/')) {
    return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(tokenCache);
  }
  return url;
}
