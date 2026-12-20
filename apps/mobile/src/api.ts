import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CreateFragmentInput, Fragment, UpdateFragmentInput } from '@grainever/core';

/** 真机调试时改成电脑局域网 IP，例如 http://192.168.1.10:8080（服务端 BIND_ADDR 需为 0.0.0.0:8080） */
export const API_BASE = 'http://127.0.0.1:8080';

const TOKEN_KEY = 'grainever-token';

let tokenCache: string | null = null;

export async function loadToken() {
  tokenCache = await AsyncStorage.getItem(TOKEN_KEY);
  return tokenCache;
}

export async function setToken(token: string | null) {
  tokenCache = token;
  if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
  else await AsyncStorage.removeItem(TOKEN_KEY);
}

function headers(): Record<string, string> {
  return tokenCache ? { Authorization: `Bearer ${tokenCache}` } : {};
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers(), ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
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
    const res = await fetch(API_BASE + '/api/v1/uploads', {
      method: 'POST',
      body: form,
      headers: headers(),
    });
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
  ask(q: string): Promise<AskResponse> {
    return request<AskResponse>('/api/v1/ask', { method: 'POST', body: JSON.stringify({ q }) });
  },
  requestOtp(target: string): Promise<{ ok: boolean; dev_code?: string }> {
    return request('/api/v1/auth/request-otp', { method: 'POST', body: JSON.stringify({ target }) });
  },
  verifyOtp(target: string, code: string): Promise<{ token: string; user_id: string; device_id: string }> {
    return request('/api/v1/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ target, code, device_name: '拾穗手机端', platform: 'ios' }),
    });
  },
};

export function fileUrl(rel: string) {
  return rel.startsWith('http') ? rel : API_BASE + rel;
}
