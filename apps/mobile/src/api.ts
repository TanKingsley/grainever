import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { Platform } from 'react-native';
import type { CreateFragmentInput, Fragment, UpdateFragmentInput } from '@grainever/core';

/**
 * 默认服务端地址：
 * - 可在打包时通过 EXPO_PUBLIC_API_BASE 指定
 * - 用户也可以在登录弹窗里修改，会持久化到 AsyncStorage
 */
declare const process: { env?: Record<string, string | undefined> } | undefined;
declare const __DEV__: boolean | undefined;
const envBase =
  typeof process !== 'undefined' && process?.env ? process.env.EXPO_PUBLIC_API_BASE : undefined;
const API_BASE_KEY = 'grainever-api-base';
const devBase =
  typeof __DEV__ !== 'undefined' && __DEV__
    ? 'http://127.0.0.1:8080'
    : 'https://grainever.huggingbe.cn';
const DEFAULT_API_BASE = (envBase && /^https?:\/\//i.test(envBase) ? envBase : devBase).replace(
  /\/+$/,
  '',
);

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

export interface MobileSyncMessage {
  type: 'fragment' | 'calendar_event' | 'reload';
  action?: 'upsert' | 'delete' | 'reload';
  fragment?: Fragment;
  id?: string | null;
}

/**
 * 移动端 WebSocket 实时同步：断线自动重连；重连后通过 onStatus(true) 通知调用方补拉数据。
 */
export function connectRealtimeSync(
  onMessage: (msg: MobileSyncMessage) => void,
  onStatus?: (ok: boolean) => void,
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const clearTimers = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const schedule = () => {
    if (closed || timer) return;
    retry = Math.min(retry + 1, 6);
    timer = setTimeout(
      () => {
        timer = null;
        void open();
      },
      Math.min(1000 * 2 ** (retry - 1), 15000),
    );
  };

  const open = async () => {
    if (closed) return;
    try {
      const token = await loadToken();
      if (closed) return;
      const base = getApiBase().replace(/^http/i, 'ws');
      ws = new WebSocket(`${base}/api/v1/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`);
      ws.onopen = () => {
        retry = 0;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          try {
            if (ws && ws.readyState === 1) ws.send('ping');
          } catch {
            /* 忽略 */
          }
        }, 20000);
        onStatus?.(true);
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as MobileSyncMessage;
          if (
            msg &&
            (msg.type === 'fragment' || msg.type === 'calendar_event' || msg.type === 'reload')
          ) {
            onMessage(msg);
          }
        } catch {
          /* 忽略非 JSON 消息 */
        }
      };
      ws.onclose = () => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        ws = null;
        onStatus?.(false);
        schedule();
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          /* 忽略 */
        }
      };
    } catch {
      schedule();
    }
  };

  void open();
  return () => {
    closed = true;
    clearTimers();
    try {
      ws?.close();
    } catch {
      /* 忽略 */
    }
  };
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
const USER_ID_KEY = 'grainever-user-id';

let tokenCache: string | null = null;
let deviceCache: string | null = null;
let userIdCache: string | null = null;
let privacyTokenCache: string | null = null;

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

export async function loadUserId() {
  if (userIdCache) return userIdCache;
  try {
    userIdCache = await AsyncStorage.getItem(USER_ID_KEY);
  } catch {
    userIdCache = null;
  }
  return userIdCache;
}

async function saveUserId(id: string | undefined) {
  if (!id) return;
  userIdCache = id;
  try {
    await AsyncStorage.setItem(USER_ID_KEY, id);
  } catch {
    /* 忽略 */
  }
}

export async function clearUserId() {
  userIdCache = null;
  try {
    await AsyncStorage.removeItem(USER_ID_KEY);
  } catch {
    /* 忽略 */
  }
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
  if (!token) privacyTokenCache = null;
  if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
  else await AsyncStorage.removeItem(TOKEN_KEY);
}

/** 隐私令牌仅保存在内存中，离开隐私页或退出登录即清除 */
export function setPrivacyToken(token: string | null) {
  privacyTokenCache = token;
}

export function clearPrivacyToken() {
  privacyTokenCache = null;
}

/** 判断是否为网络不可达类错误（fetch 抛 TypeError；HTTP 错误为普通 Error） */
export function isOfflineError(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /Failed to fetch|Load failed|NetworkError|network request failed|fetch failed|请求超时|timed out/i.test(
    msg,
  );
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
  const h: Record<string, string> = {};
  if (tokenCache) h.Authorization = `Bearer ${tokenCache}`;
  if (privacyTokenCache) h['X-Privacy-Token'] = privacyTokenCache;
  return h;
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
    const err = new Error(
      (body as { error?: string }).error ?? `请求失败 (${res.status})`,
    ) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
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

export interface ReportDigest {
  lead?: string;
  paragraphs?: string[];
  actions?: string[];
  citations?: { lead?: number[]; paragraphs?: number[][]; actions?: number[][] };
}

export interface ReportSource {
  ref: number;
  id: string;
  cat?: string | null;
  topic?: string | null;
  summary?: string;
  created_at?: string;
}

export interface WeeklyReport {
  id: string;
  period_type?: 'daily' | 'weekly';
  week_start: string;
  week_end: string;
  summary: {
    total?: number;
    delta_label?: string;
    summary?: string;
    digest?: ReportDigest | null;
    digest_source?: string;
    themes?: Array<{ topic?: string; name?: string; count?: number } | string>;
    todos?: Array<{ content?: string; done?: boolean; due_label?: string | null }>;
    sources?: ReportSource[];
    [key: string]: unknown;
  };
  generated_at: string;
}

export interface AskResponse {
  answer: string;
  answer_source: string;
  semantic: boolean;
  search_mode?: string;
  terms: string[];
  hits: Fragment[];
}

export interface EmbeddingStatus {
  configured: boolean;
  model: string | null;
  total: number;
  embedded: number;
  stale: number;
  pending: number;
  backend?: 'pgvector' | 'array' | string;
}

export interface BackfillResult {
  total: number;
  embedded: number;
  failed: number;
  remaining: number;
  stale: number;
  model: string;
}

export interface LinkInfo {
  url: string;
  title: string;
  domain: string;
  summary: string;
}

export type AiCap = 'chat' | 'embed' | 'asr' | 'vision';

export interface ProviderSettings {
  base: string;
  api_key_masked: string;
  api_key_set: boolean;
  model: string;
}

export interface AiSettings {
  providers: Record<AiCap, ProviderSettings>;
  active: { llm: boolean; embedding: boolean; asr: boolean; vision: boolean };
}

export interface SaveProviderInput {
  base: string;
  api_key?: string;
  model: string;
}

export type SaveAiSettingsInput = Record<AiCap, SaveProviderInput>;

export interface CapTestResult {
  ok: boolean;
  skipped?: boolean;
  detail?: string;
  ms?: number;
}

export interface Diary {
  id: string;
  day: string;
  title: string;
  content: string;
  mood: string;
  tags: string[];
  is_private: boolean;
  created_at: string;
  updated_at: string;
}

export interface DiaryInput {
  title?: string;
  content?: string;
  mood?: string;
  tags?: string[];
  is_private?: boolean;
}

export interface DiaryDraft {
  day: string;
  content: string;
  generated_by: string;
  context?: { fragments: number; events: number; todos: number };
}

export interface DiaryAssistInput {
  action: 'title' | 'organize' | 'continue' | 'question';
  day?: string;
  title?: string;
  content?: string;
}

export interface DiaryAssistResult {
  text?: string;
  options?: string[];
}

export interface ProjectSummaryContent {
  generated_by: string;
  overview: string;
  progress: string[];
  open_questions: string[];
  next_steps: string[];
}

export interface ProjectChatRecord {
  id: string;
  role: 'user' | 'assistant' | string;
  content: string;
  sources?: Fragment[];
  answer_source?: string;
  created_at?: string;
}

export interface ProjectSummary {
  project_id: string;
  summary: ProjectSummaryContent;
  generated_at: string;
  stale: boolean;
}

export interface CalendarEventOccurrence {
  id: string;
  calendar_id: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  base_start_at?: string;
  base_end_at?: string;
  all_day: boolean;
  recurrence: string;
  recurrence_until: string | null;
  reminder_minutes: number;
  source_fragment_id: string | null;
  color: string | null;
  is_recurring?: boolean;
  occurrence_start?: string;
  occurrence_end?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CalendarEventInput {
  calendar_id?: string;
  title: string;
  description?: string;
  location?: string;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  recurrence?: string;
  recurrence_until?: string | null;
  reminder_minutes?: number;
  source_fragment_id?: string | null;
  color?: string | null;
}

export interface Project {
  id: string;
  name: string;
  aliases?: string[];
  color?: string;
  description?: string;
  archived_at?: string | null;
  fragment_count?: number;
}

export interface UploadResult {
  key: string;
  url: string;
}

export interface TextResult {
  text: string | null;
  configured: boolean;
}

export interface MeDevice {
  id: string;
  name: string;
  platform: string;
  last_seen_at: string;
}

export interface MeUser {
  id: string;
  email?: string | null;
  phone?: string | null;
  username?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
}

export interface MeResponse {
  user: MeUser;
  has_password: boolean;
  devices: MeDevice[];
  auth_required: boolean;
}

export interface AuthStatus {
  auth_required: boolean;
  email_otp_enabled: boolean;
  sms_otp_enabled: boolean;
  dev_mode?: boolean;
}

export const api = {
  health() {
    return request<{ ok: boolean }>('/health');
  },
  authStatus(): Promise<AuthStatus> {
    return request<AuthStatus>('/api/v1/auth/status');
  },
  getMe(): Promise<MeResponse> {
    return request<MeResponse>('/api/v1/me');
  },
  updateProfile(input: { display_name?: string; avatar_url?: string }): Promise<MeResponse> {
    return request<MeResponse>('/api/v1/me', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  changePassword(input: {
    current_password?: string;
    new_password: string;
  }): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/v1/me/password', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  listFragments(opts?: {
    before?: string;
    limit?: number;
    projectId?: string;
    from?: string;
    to?: string;
  }): Promise<Fragment[]> {
    const q: string[] = [];
    if (opts?.before) q.push(`before=${encodeURIComponent(opts.before)}`);
    if (opts?.limit) q.push(`limit=${opts.limit}`);
    if (opts?.projectId) q.push(`project_id=${encodeURIComponent(opts.projectId)}`);
    if (opts?.from) q.push(`from=${encodeURIComponent(opts.from)}`);
    if (opts?.to) q.push(`to=${encodeURIComponent(opts.to)}`);
    return request<Fragment[]>(`/api/v1/fragments${q.length ? `?${q.join('&')}` : ''}`);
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
  getFragment(id: string): Promise<Fragment> {
    return request<Fragment>(`/api/v1/fragments/${encodeURIComponent(id)}`);
  },
  deleteFragment(id: string): Promise<Fragment> {
    return request<Fragment>(`/api/v1/fragments/${id}`, { method: 'DELETE' });
  },
  listProjects(includeArchived = false): Promise<Project[]> {
    return request<Project[]>(`/api/v1/projects${includeArchived ? '?include_archived=1' : ''}`);
  },
  createProject(input: { name: string; description?: string; color?: string }): Promise<Project> {
    return request<Project>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateProject(
    id: string,
    input: {
      name?: string;
      description?: string;
      aliases?: string[];
      color?: string;
      archived?: boolean;
    },
  ): Promise<Project> {
    return request<Project>(`/api/v1/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  listProjectChat(projectId: string): Promise<ProjectChatRecord[]> {
    return request<ProjectChatRecord[]>(`/api/v1/projects/${encodeURIComponent(projectId)}/chat`);
  },
  clearProjectChat(projectId: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/chat`, {
      method: 'DELETE',
    });
  },
  getProjectSummary(id: string, refresh = false): Promise<ProjectSummary> {
    return request<ProjectSummary>(
      `/api/v1/projects/${encodeURIComponent(id)}/summary${refresh ? '?refresh=1' : ''}`,
    );
  },
  listEvents(from: string, to: string): Promise<CalendarEventOccurrence[]> {
    return request<CalendarEventOccurrence[]>(
      `/api/v1/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    );
  },
  createEvent(input: CalendarEventInput): Promise<CalendarEventOccurrence> {
    return request<CalendarEventOccurrence>('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateEvent(id: string, input: CalendarEventInput): Promise<CalendarEventOccurrence> {
    return request<CalendarEventOccurrence>(`/api/v1/events/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteEvent(id: string): Promise<{ ok?: boolean }> {
    return request<{ ok?: boolean }>(`/api/v1/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  listDiaries(from?: string, to?: string): Promise<Diary[]> {
    const q: string[] = [];
    if (from) q.push(`from=${encodeURIComponent(from)}`);
    if (to) q.push(`to=${encodeURIComponent(to)}`);
    return request<Diary[]>(`/api/v1/diaries${q.length ? `?${q.join('&')}` : ''}`);
  },
  saveDiary(day: string, input: DiaryInput): Promise<Diary> {
    return request<Diary>(`/api/v1/diaries/${encodeURIComponent(day)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  deleteDiary(day: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/api/v1/diaries/${encodeURIComponent(day)}`, {
      method: 'DELETE',
    });
  },
  generateDiaryDraft(day: string): Promise<DiaryDraft> {
    return request<DiaryDraft>(`/api/v1/diaries/${encodeURIComponent(day)}/generate-draft`, {
      method: 'POST',
    });
  },
  registerPushToken(
    token: string,
    platform: 'android' | 'ios',
    device_name?: string,
  ): Promise<{ ok: boolean }> {
    return request('/api/v1/push/register', {
      method: 'POST',
      body: JSON.stringify({ token, platform, device_name }),
    });
  },
  unregisterPushToken(token: string): Promise<{ ok: boolean }> {
    return request('/api/v1/push/unregister', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },
  embeddingsStatus(): Promise<EmbeddingStatus> {
    return request<EmbeddingStatus>('/api/v1/embeddings/status');
  },
  backfillEmbeddings(limit = 100): Promise<BackfillResult> {
    return request<BackfillResult>('/api/v1/embeddings/backfill', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    });
  },
  retranscribeVoice(): Promise<{ queued: number }> {
    return request<{ queued: number }>('/api/v1/fragments/retranscribe-voice', {
      method: 'POST',
    });
  },
  retranscribeVoiceOne(id: string): Promise<{ queued: number }> {
    return request<{ queued: number }>('/api/v1/fragments/retranscribe-voice', {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
  },
  assistDiary(input: DiaryAssistInput): Promise<DiaryAssistResult> {
    return request<DiaryAssistResult>('/api/v1/diary-assist', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  getAiSettings(): Promise<AiSettings> {
    return request<AiSettings>('/api/v1/settings/ai');
  },
  saveAiSettings(input: SaveAiSettingsInput): Promise<AiSettings> {
    return request<AiSettings>('/api/v1/settings/ai', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  testAiSettings(
    input: SaveAiSettingsInput & { targets?: AiCap[] },
  ): Promise<{ results: Partial<Record<AiCap, CapTestResult>> }> {
    return request('/api/v1/settings/ai/test', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  privacyLockStatus(): Promise<{ configured: boolean }> {
    return request('/api/v1/privacy/lock');
  },
  setupPrivacyLock(input: {
    current_password?: string;
    new_password: string;
  }): Promise<{ ok: boolean; privacy_token?: string }> {
    return request('/api/v1/privacy/lock', { method: 'PUT', body: JSON.stringify(input) });
  },
  verifyPrivacyLock(password: string): Promise<{ ok: boolean; privacy_token?: string }> {
    return request('/api/v1/privacy/lock/verify', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },
  async uploadFile(uri: string, name: string, type: string): Promise<UploadResult> {
    const url = apiBase + '/api/v1/uploads';
    let status = 0;
    let bodyText = '';
    try {
      if (Platform.OS === 'web') {
        const form = new FormData();
        form.append('file', { uri, name, type } as unknown as Blob);
        const res = await fetch(url, { method: 'POST', body: form, headers: headers() });
        status = res.status;
        bodyText = await res.text();
      } else {
        // 原生端使用 expo-file-system 的 multipart 上传，兼容 Android content:// 与 file:// URI
        const res = await FileSystem.uploadAsync(url, uri, {
          httpMethod: 'POST',
          uploadType: FileSystem.FileSystemUploadType.MULTIPART,
          fieldName: 'file',
          mimeType: type || 'application/octet-stream',
          headers: headers(),
        });
        status = res.status;
        bodyText = res.body;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/network|failed|timeout|unable to upload|connection/i.test(msg)) {
        throw new TypeError(`Network request failed: ${msg}`);
      }
      throw e;
    }
    if (status === 401) {
      emitUnauthorized();
      throw new Error('登录状态已失效，请重新登录');
    }
    if (status < 200 || status >= 300) {
      if (status === 413) {
        throw new Error('文件过大或服务端上传限制不足：请确认 Nginx client_max_body_size 至少 30m');
      }
      let message = `上传失败 (${status})`;
      try {
        const parsed = JSON.parse(bodyText) as { error?: string };
        if (parsed.error) message = parsed.error;
      } catch {
        /* 非 JSON 响应 */
      }
      throw new Error(message);
    }
    try {
      return JSON.parse(bodyText) as UploadResult;
    } catch {
      throw new Error('上传响应解析失败');
    }
  },
  ocrImage(key: string): Promise<TextResult> {
    return request<TextResult>('/api/v1/ocr', { method: 'POST', body: JSON.stringify({ key }) });
  },
  transcribeAudio(key: string): Promise<TextResult> {
    return request<TextResult>('/api/v1/transcribe', {
      method: 'POST',
      body: JSON.stringify({ key }),
    });
  },
  fetchLink(url: string): Promise<LinkInfo> {
    return request<LinkInfo>('/api/v1/links/fetch', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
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
  listReports(type: 'daily' | 'weekly'): Promise<WeeklyReport[]> {
    return request(`/api/v1/reports?type=${type}`);
  },
  generateReport(type: 'daily' | 'weekly', date?: string) {
    return request<{
      period_type: string;
      week_start: string;
      week_end: string;
      summary?: WeeklyReport['summary'];
      skipped?: boolean;
      message?: string;
    }>('/api/v1/reports/generate', {
      method: 'POST',
      body: JSON.stringify(date ? { type, date } : { type }),
    });
  },
  ask(q: string, projectId?: string): Promise<AskResponse> {
    return request<AskResponse>('/api/v1/ask', {
      method: 'POST',
      body: JSON.stringify(projectId ? { q, project_id: projectId } : { q }),
    });
  },
  requestOtp(target: string): Promise<{ ok: boolean; dev_code?: string }> {
    return request('/api/v1/auth/request-otp', {
      method: 'POST',
      body: JSON.stringify({ target }),
    });
  },
  async verifyOtp(
    target: string,
    code: string,
  ): Promise<{ token: string; user_id: string; device_id: string }> {
    const r = await request<{ token: string; user_id: string; device_id: string }>(
      '/api/v1/auth/verify',
      {
        method: 'POST',
        body: JSON.stringify({
          target,
          code,
          device_name: '拾穗手机端',
          platform: devicePlatform(),
          device_id: await loadDeviceId(),
        }),
      },
    );
    await saveDeviceId(r.device_id);
    await saveUserId(r.user_id);
    return r;
  },
  async loginPassword(
    target: string,
    password: string,
  ): Promise<{ token: string; user_id: string; device_id: string }> {
    const r = await request<{ token: string; user_id: string; device_id: string }>(
      '/api/v1/auth/password',
      {
        method: 'POST',
        body: JSON.stringify({
          target,
          password,
          device_name: '拾穗手机端',
          platform: devicePlatform(),
          device_id: await loadDeviceId(),
        }),
      },
    );
    await saveDeviceId(r.device_id);
    await saveUserId(r.user_id);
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
    const r = await request<{ token: string; user_id: string; device_id: string }>(
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: JSON.stringify({
          ...input,
          device_name: '拾穗手机端',
          platform: devicePlatform(),
          device_id: await loadDeviceId(),
        }),
      },
    );
    await saveDeviceId(r.device_id);
    await saveUserId(r.user_id);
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
