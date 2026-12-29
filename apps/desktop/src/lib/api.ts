import type { CreateFragmentInput, Fragment, UpdateFragmentInput } from '@grainever/core';

const API_BASE_KEY = 'grainever-api-base';

/** 支持直接粘贴完整邀请链接或邀请码 */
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
export const DEFAULT_API_BASE = (
  import.meta.env.VITE_API_BASE ??
  (import.meta.env.PROD ? 'https://grainever.huggingbe.cn' : 'http://127.0.0.1:8080')
).replace(/\/+$/, '');

const TOKEN_KEY = 'grainever-token';
const DEVICE_KEY = 'grainever-device-id';

// 隐私会话令牌：仅保存在内存中，离开隐私区域或重启应用即失效
let privacyToken: string | null = null;

export function setPrivacyToken(token: string | null) {
  privacyToken = token;
}

export function clearPrivacyToken() {
  privacyToken = null;
}

function readApiBase(): string {
  try {
    const saved = localStorage.getItem(API_BASE_KEY);
    if (saved && /^https?:\/\//i.test(saved)) return saved.replace(/\/+$/, '');
  } catch {
    /* 忽略 */
  }
  return DEFAULT_API_BASE;
}

/** 当前连接的服务器地址（用户可在登录弹窗中修改，保存在本机 localStorage） */
export function getApiBase(): string {
  return readApiBase();
}

/** 规范化并保存服务器地址；返回规范化后的地址 */
export function setApiBase(raw: string): string {
  const v = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(v)) {
    throw new Error('服务器地址需要以 http:// 或 https:// 开头');
  }
  try {
    localStorage.setItem(API_BASE_KEY, v);
  } catch {
    /* 忽略 */
  }
  return v;
}

export function detectPlatform(): 'macos' | 'windows' | 'linux' | 'web' {
  const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('windows') || ua.includes('win32')) return 'windows';
  if (ua.includes('linux')) return 'linux';
  return 'web';
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 忽略 */
  }
}

export function getDeviceId(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

export function setDeviceId(id: string | null) {
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    /* 忽略 */
  }
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const t = getToken();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (privacyToken) headers['X-Privacy-Token'] = privacyToken;
  return headers;
}

export function fileUrl(relPath: string): string {
  if (relPath.startsWith('http')) return relPath;
  const url = readApiBase() + relPath;
  // 图片/音频标签无法附加 Authorization 请求头，文件路由通过 ?token= 携带登录态
  if (relPath.startsWith('/api/v1/files/')) {
    const t = getToken();
    if (t) return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(t);
  }
  return url;
}

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super((body.error as string) ?? `请求失败 (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function performRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  let res: Response;
  try {
    res = await fetch(readApiBase() + path, {
      ...init,
      signal: init?.signal ?? ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(init?.headers ?? {}) },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error('请求超时，请检查网络后重试');
    }
    throw new Error('无法连接服务器，请检查网络或服务器地址');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    try {
      window.dispatchEvent(new CustomEvent('grainever-unauthorized'));
    } catch {
      /* 忽略 */
    }
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body as Record<string, unknown>);
  }
  return res.json() as Promise<T>;
}

/** 并发 GET 去重：同一个接口在同一账号/服务器/隐私令牌下同时只发一次请求 */
const inflightGets = new Map<string, Promise<unknown>>();

function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' || init?.signal) {
    return performRequest<T>(path, init);
  }
  const key = `${readApiBase()}|${getToken() ?? ''}|${privacyToken ?? ''}|${path}`;
  const existing = inflightGets.get(key);
  if (existing) return existing as Promise<T>;
  const pending = performRequest<T>(path, init);
  inflightGets.set(key, pending);
  const cleanup = () => {
    if (inflightGets.get(key) === pending) inflightGets.delete(key);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

export interface UploadResult {
  key: string;
  url: string;
}

export interface LinkInfo {
  url: string;
  title: string;
  domain: string;
  summary: string;
  excerpt?: string;
  ai_summarized?: boolean;
  rendered?: boolean;
  body_chars?: number;
}

export interface TextResult {
  text: string | null;
  configured: boolean;
}

export interface AskResponse {
  answer: string;
  answer_source: 'llm' | 'template';
  semantic: boolean;
  search_mode?: 'hybrid' | 'keyword_no_embedding' | 'keyword_no_vectors' | 'keyword';
  terms: string[];
  hits: Fragment[];
  memories_used?: number;
  projects?: ProjectSearchHit[];
  events?: CalendarEventSearchHit[];
}

export interface ProjectSearchHit {
  id: string;
  name: string;
  color: string;
  description: string;
  aliases: string[];
  fragment_count: number;
}

export interface CalendarEventSearchHit {
  id: string;
  calendar_id: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
}

export type MemoryKind = 'preference' | 'project' | 'convention' | 'fact';

export interface Memory {
  id: string;
  kind: MemoryKind;
  content: string;
  updated_at: string;
}

export interface AiStatus {
  llm: boolean;
  embedding: boolean;
  embedding_model?: string | null;
  embedding_total?: number;
  embedding_vectors?: number;
  embedding_stale?: number;
  embedding_ready?: boolean;
  asr: boolean;
  vision: boolean;
  storage: boolean;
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

export interface WeeklyReport {
  id: string;
  period_type?: 'daily' | 'weekly';
  week_start: string;
  week_end: string;
  summary: {
    html?: string;
    html_source?: string;
    summary?: string;
    summary_source?: string;
    issue_no?: string;
    period?: string;
    total?: number;
    delta?: number;
    delta_label?: string;
    composition?: { proj?: number; think?: number; know?: number; todo?: number };
    by_category?: { proj?: number; think?: number; know?: number; todo?: number };
    themes?: Array<{ topic?: string; name?: string; count?: number; cat?: string } | string>;
    todos?: Array<{ content?: string; done?: boolean; due_label?: string | null }>;
    forgot?: { content?: string; created_at?: string } | null;
    digest?: {
      lead?: string;
      paragraphs?: string[];
      actions?: string[];
      citations?: {
        lead?: number[];
        paragraphs?: number[][];
        actions?: number[][];
      };
    } | null;
    digest_source?: string;
    sources?: Array<{
      ref: number;
      id: string;
      cat?: string | null;
      topic?: string | null;
      summary?: string;
      created_at?: string;
    }>;
    [key: string]: unknown;
  };
  generated_at: string;
}

export type PushChannel = 'feishu' | 'dingtalk' | 'wecom' | 'email';

export interface PushSettings {
  auto: boolean;
  daily_time: string;
  weekly_day: string;
  weekly_time: string;
  push_daily_time?: string;
  push_weekly_time?: string;
  review_time?: string;
  briefing_time?: string;
  feishu: { webhook: string; enabled: boolean; secret_set: boolean; secret_masked: string };
  dingtalk: { webhook: string; enabled: boolean; secret_set: boolean; secret_masked: string };
  wecom: { webhook: string; enabled: boolean };
  email: { enabled: boolean; host: string; port: string; user: string; pass_set: boolean; pass_masked: string; from: string; to: string };
}

export interface SavePushInput {
  auto?: boolean;
  daily_time?: string;
  weekly_day?: string;
  weekly_time?: string;
  push_daily_time?: string;
  push_weekly_time?: string;
  review_time?: string;
  briefing_time?: string;
  feishu?: { webhook?: string; secret?: string; enabled?: boolean };
  dingtalk?: { webhook?: string; secret?: string; enabled?: boolean };
  wecom?: { webhook?: string; enabled?: boolean };
  email?: { enabled?: boolean; host?: string; port?: string; user?: string; pass?: string; from?: string; to?: string };
}

export interface TopicSummary {
  topic: string;
  summary: string;
  updated_at: string;
}

export interface PushResult {
  channel: PushChannel | string;
  ok: boolean;
  detail: string;
}

export interface WechatBinding {
  id: string;
  openid_masked: string;
  created_at: string;
}

export interface WechatChannelSettings {
  enabled: boolean;
  is_owner?: boolean;
  app_id: string;
  app_secret_set: boolean;
  app_secret_masked: string;
  token: string;
  allow_active_push: boolean;
  bind_user_id?: string | null;
  bindings?: WechatBinding[];
  routing_mode?: 'legacy' | 'bindings' | string;
  callback_url: string;
}

export interface WechatSettings {
  sandbox: WechatChannelSettings;
  subscription: WechatChannelSettings;
}

export interface WechatBindCode {
  code: string;
  display_code: string;
  expires_at: string;
  instruction: string;
}

export interface SaveWechatChannel {
  enabled: boolean;
  app_id: string;
  app_secret?: string;
  token: string;
  allow_active_push: boolean;
}

export interface ReviewDigest {
  title?: string;
  summary?: string;
  points?: string[];
  questions?: string[];
  reason?: string;
  importance?: number;
  source?: 'llm' | 'rule' | string;
}

export interface ReviewItem {
  id: string;
  cat: string | null;
  topic: string | null;
  summary: string | null;
  content: string;
  entities: string[];
  tags: string[];
  created_at: string;
  position: number;
  feedback: string | null;
  carried_over?: boolean;
  review?: ReviewDigest | null;
}

export interface MeResponse {
  user: {
    id: string;
    email: string | null;
    phone: string | null;
    username?: string | null;
    display_name: string | null;
    avatar_url?: string | null;
  };
  has_password?: boolean;
  devices: { id: string; name: string; platform: string; last_seen_at: string }[];
  auth_required: boolean;
}

export interface InviteItem {
  id: string;
  email: string;
  status: 'pending' | 'accepted' | 'expired' | 'revoked' | string;
  created_at: string;
  expires_at: string;
  accepted_at?: string | null;
  revoked_at?: string | null;
}

export interface InviteList {
  items: InviteItem[];
  pending_count: number;
  max_pending: number;
}

export interface InviteCreated {
  id: string;
  email: string;
  invite_url: string;
  expires_at: string;
  created_at: string;
  email_sent: boolean;
  email_error?: string | null;
}

export interface InviteValidation {
  valid: boolean;
  reason?: string | null;
  email_masked?: string;
  inviter_name?: string;
  expires_at?: string;
}

export interface ProviderSettings {
  base: string;
  api_key_masked: string;
  api_key_set: boolean;
  model: string;
}

export type AiCap = 'chat' | 'embed' | 'asr' | 'vision';

export interface AiSettings {
  providers: Record<AiCap, ProviderSettings>;
  active: { llm: boolean; embedding: boolean; asr: boolean; vision: boolean };
}

export interface SaveProviderInput {
  base: string;
  api_key?: string;
  model: string;
}

export interface SaveAiSettingsInput {
  chat: SaveProviderInput;
  embed: SaveProviderInput;
  asr: SaveProviderInput;
  vision: SaveProviderInput;
}

export interface CapTestResult {
  ok: boolean;
  skipped?: boolean;
  detail?: string;
  ms?: number;
}

export interface TestAiSettingsInput extends SaveAiSettingsInput {
  targets?: AiCap[];
}

export interface SyncMessage {
  type: 'fragment' | 'calendar_event' | 'reload';
  action?: 'upsert' | 'delete' | 'reload';
  fragment?: Fragment;
  id?: string | null;
}

export interface Calendar {
  id: string;
  user_id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface CalendarEventOccurrence {
  id: string;
  calendar_id: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  base_start_at: string;
  base_end_at: string;
  all_day: boolean;
  recurrence: string;
  recurrence_until: string | null;
  reminder_minutes: number;
  source_fragment_id: string | null;
  color: string | null;
  is_recurring: boolean;
  occurrence_start: string;
  occurrence_end: string;
  created_at: string;
  updated_at: string;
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
  user_id: string;
  name: string;
  aliases: string[];
  color: string;
  description: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectInput {
  name?: string;
  aliases?: string[];
  color?: string;
  description?: string;
  archived?: boolean;
}

export interface ProjectSummaryContent {
  generated_by: 'llm' | 'rule' | string;
  overview: string;
  progress: string[];
  open_questions: string[];
  next_steps: string[];
}

export interface ProjectSummary {
  project_id: string;
  summary: ProjectSummaryContent;
  generated_at: string;
  stale: boolean;
}

export interface Diary {
  id: string;
  user_id: string;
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

export interface DiaryDraft {
  day: string;
  content: string;
  generated_by: string;
  context?: { fragments: number; events: number; todos: number };
}

export interface ProjectChatRecord {
  id: string;
  role: 'user' | 'assistant' | string;
  content: string;
  sources: Fragment[];
  answer_source: string | null;
  created_at: string;
}

export interface DailyBriefingFollowup {
  question: string;
  hint: string;
  topic: string;
}

export interface DailyBriefingContent {
  generated_by: 'llm' | 'rule' | string;
  overview: string;
  followups: DailyBriefingFollowup[];
  tips: string[];
  warm_message: string;
  stats?: {
    recent_fragments?: number;
    recent_events?: number;
    today_events?: number;
    today_todos?: number;
    overdue_todos?: number;
  };
}

export interface DailyBriefing {
  day: string;
  content: DailyBriefingContent;
  generated_at: string;
}

export const api = {
  listFragments(since?: string) {
    const qs = since ? `?since=${encodeURIComponent(since)}` : '';
    return request<Fragment[]>(`/api/v1/fragments${qs}`);
  },
  createFragment(input: CreateFragmentInput) {
    return request<Fragment>('/api/v1/fragments', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateFragment(id: string, input: UpdateFragmentInput) {
    return request<Fragment>(`/api/v1/fragments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteFragment(id: string) {
    return request<Fragment>(`/api/v1/fragments/${id}`, { method: 'DELETE' });
  },
  search(q: string) {
    return request<Fragment[]>(`/api/v1/search?q=${encodeURIComponent(q)}`);
  },
  ask(q: string, projectId?: string) {
    return request<AskResponse>('/api/v1/ask', {
      method: 'POST',
      body: JSON.stringify(projectId ? { q, project_id: projectId } : { q }),
    });
  },
  aiStatus() {
    return request<AiStatus>('/api/v1/ai/status');
  },
  getAiSettings() {
    return request<AiSettings>('/api/v1/settings/ai');
  },
  saveAiSettings(input: SaveAiSettingsInput) {
    return request<AiSettings>('/api/v1/settings/ai', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  listMemories() {
    return request<Memory[]>('/api/v1/memories');
  },
  addMemory(input: { kind: MemoryKind; content: string }) {
    return request<{ ok: boolean }>('/api/v1/memories', { method: 'POST', body: JSON.stringify(input) });
  },
  deleteMemory(id: string) {
    return request<{ ok: boolean }>(`/api/v1/memories/${id}`, { method: 'DELETE' });
  },
  extractMemories() {
    return request<{ extracted: number; memories: Memory[] }>('/api/v1/memories/extract', { method: 'POST' });
  },
  retranscribeVoice() {
    return request<{ queued: number }>('/api/v1/fragments/retranscribe-voice', {
      method: 'POST',
    });
  },
  retranscribeVoiceOne(id: string) {
    return request<{ queued: number }>('/api/v1/fragments/retranscribe-voice', {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
  },
  testAiSettings(input: TestAiSettingsInput) {
    return request<{ results: Partial<Record<AiCap, CapTestResult>> }>('/api/v1/settings/ai/test', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  getPushSettings() {
    return request<PushSettings>('/api/v1/settings/push');
  },
  savePushSettings(input: SavePushInput) {
    return request<PushSettings>('/api/v1/settings/push', { method: 'PUT', body: JSON.stringify(input) });
  },
  getWechatSettings() {
    return request<WechatSettings>('/api/v1/settings/wechat');
  },
  saveWechatSettings(input: { sandbox: SaveWechatChannel; subscription: SaveWechatChannel }) {
    return request<WechatSettings>('/api/v1/settings/wechat', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  createWechatBindCode(channel: 'sandbox' | 'subscription') {
    return request<WechatBindCode>('/api/v1/settings/wechat/bind-code', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    });
  },
  deleteWechatBinding(id: string) {
    return request<{ ok: boolean }>(`/api/v1/settings/wechat/bindings/${id}`, {
      method: 'DELETE',
    });
  },
  testPush(channel: PushChannel) {
    return request<{ ok: boolean; detail: string }>('/api/v1/settings/push/test', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    });
  },
  pushWeeklyReport(id: string, channels?: PushChannel[]) {
    return request<{ results: PushResult[] }>(`/api/v1/weekly/reports/${id}/push`, {
      method: 'POST',
      body: JSON.stringify(channels ? { channels } : {}),
    });
  },
  listTopicSummaries() {
    return request<TopicSummary[]>('/api/v1/topics/summaries');
  },
  summarizeTopic(topic: string, focus?: string) {
    return request<TopicSummary & { fragments: number }>('/api/v1/topics/summarize', {
      method: 'POST',
      body: JSON.stringify({ topic, focus }),
    });
  },
  mergeTopics(source: string, target: string) {
    return request<{ ok: boolean; source: string; target: string; moved: number }>(
      '/api/v1/topics/merge',
      {
        method: 'POST',
        body: JSON.stringify({ source, target }),
      },
    );
  },
  topicMergeSuggestions() {
    return request<{ merges: { source: string; target: string; reason: string }[] }>(
      '/api/v1/topics/merge-suggestions',
      { method: 'POST' },
    );
  },
  listReports(type: 'daily' | 'weekly') {
    return request<WeeklyReport[]>(`/api/v1/reports?type=${type}`);
  },
  generateReport(type: 'daily' | 'weekly', date?: string) {
    return request<{ period_type: string; week_start: string; week_end: string; summary?: WeeklyReport['summary']; skipped?: boolean; message?: string }>(
      '/api/v1/reports/generate',
      { method: 'POST', body: JSON.stringify(date ? { type, date } : { type }) },
    );
  },
  listWeeklyReports() {
    return request<WeeklyReport[]>('/api/v1/weekly/reports');
  },
  generateWeeklyReport(weekStart?: string) {
    return request<{ week_start: string; summary: WeeklyReport['summary'] }>('/api/v1/weekly/generate', {
      method: 'POST',
      body: JSON.stringify(weekStart ? { week_start: weekStart } : {}),
    });
  },
  embeddingsStatus() {
    return request<EmbeddingStatus>('/api/v1/embeddings/status');
  },
  backfillEmbeddings(limit = 100) {
    return request<BackfillResult>('/api/v1/embeddings/backfill', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    });
  },

  // ---- 账户 ----
  requestOtp(target: string) {
    return request<{ ok: boolean; dev_code?: string }>('/api/v1/auth/request-otp', {
      method: 'POST',
      body: JSON.stringify({ target }),
    });
  },
  verifyOtp(input: { target: string; code: string; device_name?: string; platform?: string; device_id?: string }) {
    return request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/verify', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  me() {
    return request<MeResponse>('/api/v1/me');
  },
  reviewDaily() {
    return request<{
      day: string | null;
      period_kind?: 'daily' | 'weekly' | string;
      range_start?: string | null;
      range_end?: string | null;
      items: ReviewItem[];
    }>('/api/v1/review/daily');
  },
  reviewFeedback(id: string, action: 'later' | 'mastered' | 'worth') {
    return request<{ ok: boolean; action: string }>(`/api/v1/review/${id}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  },
  recordFragmentOpen(id: string) {
    return request<{ ok: boolean }>(`/api/v1/fragments/${id}/open`, { method: 'POST' });
  },
  loginPassword(input: {
    target: string;
    password: string;
    device_name?: string;
    platform?: string;
    device_id?: string;
  }) {
    return request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  health() {
    return request<{ ok: boolean }>('/health');
  },
  authStatus() {
    return request<{ auth_required: boolean; email_otp_enabled: boolean; sms_otp_enabled: boolean }>(
      '/api/v1/auth/status',
    );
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
  registerPassword(input: {
    target: string;
    password: string;
    display_name?: string;
    device_name?: string;
    platform?: string;
    device_id?: string;
    invite_token?: string;
  }) {
    return request<{ token: string; user_id: string; device_id: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  validateInvite(token: string) {
    return request<InviteValidation>(`/api/v1/auth/invite/${encodeURIComponent(token)}`);
  },
  listInvites() {
    return request<InviteList>('/api/v1/invites');
  },
  createInvite(email: string) {
    return request<InviteCreated>('/api/v1/invites', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },
  revokeInvite(id: string) {
    return request<{ ok: boolean }>(`/api/v1/invites/${id}`, { method: 'DELETE' });
  },
  updateProfile(input: { display_name?: string; avatar_url?: string }) {
    return request<MeResponse>('/api/v1/me', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  changePassword(input: { current_password?: string; new_password: string }) {
    return request<{ ok: boolean }>('/api/v1/me/password', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  listCalendars() {
    return request<Calendar[]>('/api/v1/calendars');
  },
  createCalendar(input: { name: string; color?: string }) {
    return request<Calendar>('/api/v1/calendars', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateCalendar(id: string, input: { name?: string; color?: string; sort_order?: number }) {
    return request<Calendar>(`/api/v1/calendars/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteCalendar(id: string) {
    return request<{ ok: boolean }>(`/api/v1/calendars/${id}`, { method: 'DELETE' });
  },
  listEvents(from: string, to: string) {
    const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    return request<CalendarEventOccurrence[]>(`/api/v1/events${qs}`);
  },
  createEvent(input: CalendarEventInput) {
    return request<CalendarEventOccurrence>('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateEvent(id: string, input: CalendarEventInput) {
    return request<CalendarEventOccurrence>(`/api/v1/events/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteEvent(id: string) {
    return request<{ ok: boolean }>(`/api/v1/events/${id}`, { method: 'DELETE' });
  },
  getDailyBriefing(date?: string, refresh?: boolean) {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request<DailyBriefing>(`/api/v1/briefing/daily${qs ? `?${qs}` : ''}`);
  },
  listProjects(includeArchived?: boolean) {
    return request<Project[]>(`/api/v1/projects${includeArchived ? '?include_archived=1' : ''}`);
  },
  createProject(input: ProjectInput) {
    return request<Project>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateProject(id: string, input: ProjectInput) {
    return request<Project>(`/api/v1/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteProject(id: string) {
    return request<{ ok: boolean }>(`/api/v1/projects/${id}`, { method: 'DELETE' });
  },
  getProjectSummary(id: string, refresh?: boolean) {
    return request<ProjectSummary>(
      `/api/v1/projects/${id}/summary${refresh ? '?refresh=1' : ''}`,
    );
  },
  listProjectChat(projectId: string) {
    return request<ProjectChatRecord[]>(`/api/v1/projects/${projectId}/chat`);
  },
  clearProjectChat(projectId: string) {
    return request<{ ok: boolean }>(`/api/v1/projects/${projectId}/chat`, {
      method: 'DELETE',
    });
  },
  dismissProjectSuggestion(fragmentId: string) {
    return request<Fragment>(`/api/v1/fragments/${fragmentId}/dismiss-project-suggestion`, {
      method: 'POST',
    });
  },
  getDiarySettings() {
    return request<{ calendar_entry: boolean }>('/api/v1/settings/diary');
  },
  saveDiarySettings(input: { calendar_entry: boolean }) {
    return request<{ calendar_entry: boolean }>('/api/v1/settings/diary', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  listDiaries(from?: string, to?: string) {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString();
    return request<Diary[]>(`/api/v1/diaries${qs ? `?${qs}` : ''}`);
  },
  getDiary(day: string) {
    return request<Diary | null>(`/api/v1/diaries/${encodeURIComponent(day)}`);
  },
  saveDiary(day: string, input: DiaryInput) {
    return request<Diary>(`/api/v1/diaries/${encodeURIComponent(day)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  deleteDiary(day: string) {
    return request<{ ok: boolean }>(`/api/v1/diaries/${encodeURIComponent(day)}`, {
      method: 'DELETE',
    });
  },
  assistDiary(input: DiaryAssistInput) {
    return request<DiaryAssistResult>('/api/v1/diary-assist', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  generateDiaryDraft(day: string) {
    return request<DiaryDraft>(`/api/v1/diaries/${encodeURIComponent(day)}/generate-draft`, {
      method: 'POST',
    });
  },
  privacyLockStatus() {
    return request<{ configured: boolean }>('/api/v1/privacy/lock');
  },
  setupPrivacyLock(input: { current_password?: string; new_password: string }) {
    return request<{ ok: boolean; privacy_token?: string }>('/api/v1/privacy/lock', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  verifyPrivacyLock(password: string) {
    return request<{ ok: boolean; privacy_token?: string }>('/api/v1/privacy/lock/verify', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  /** 上传文件到对象存储（MinIO），返回对象 key 与访问路径 */
  async uploadFile(file: Blob, filename: string): Promise<UploadResult> {
    const form = new FormData();
    form.append('file', file, filename);
    const res = await fetch(readApiBase() + '/api/v1/uploads', {
      method: 'POST',
      body: form,
      headers: authHeaders(),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error ?? `上传失败 (${res.status})`);
    }
    return res.json() as Promise<UploadResult>;
  },

  fetchLink(url: string) {
    return request<LinkInfo>('/api/v1/links/fetch', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  },

  ocrImage(key: string) {
    return request<TextResult>('/api/v1/ocr', {
      method: 'POST',
      body: JSON.stringify({ key }),
    });
  },

  transcribeAudio(key: string) {
    return request<TextResult>('/api/v1/transcribe', {
      method: 'POST',
      body: JSON.stringify({ key }),
    });
  },
};

/**
 * 建立 WebSocket 实时同步连接，断线自动重连。
 * 返回关闭函数。
 */
export function connectSync(onMessage: (msg: SyncMessage) => void, onStatus?: (ok: boolean) => void): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retry = 0;
  let timer: number | undefined;
  let pingTimer: number | undefined;

  const open = () => {
    if (closed) return;
    const token = getToken();
    const base = readApiBase().replace(/^http/, 'ws');
    const url = `${base}/api/v1/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    try {
      ws = new WebSocket(url);
    } catch {
      schedule();
      return;
    }
    ws.onopen = () => {
      retry = 0;
      onStatus?.(true);
      // 应用层心跳，配合服务端 Ping 防止代理/网络空闲断连
      if (pingTimer) window.clearInterval(pingTimer);
      pingTimer = window.setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('ping');
          } catch {
            /* 忽略 */
          }
        }
      }, 20000);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as SyncMessage;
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
        window.clearInterval(pingTimer);
        pingTimer = undefined;
      }
      onStatus?.(false);
      ws = null;
      schedule();
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        /* 忽略 */
      }
    };
  };

  const schedule = () => {
    if (closed) return;
    retry = Math.min(retry + 1, 6);
    timer = window.setTimeout(open, Math.min(1000 * 2 ** (retry - 1), 15000));
  };

  open();

  const onOnline = () => {
    if (closed) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    window.clearTimeout(timer);
    retry = 0;
    open();
  };
  window.addEventListener('online', onOnline);

  return () => {
    closed = true;
    window.removeEventListener('online', onOnline);
    window.clearTimeout(timer);
    if (pingTimer) window.clearInterval(pingTimer);
    try {
      ws?.close();
    } catch {
      /* 忽略 */
    }
  };
}
