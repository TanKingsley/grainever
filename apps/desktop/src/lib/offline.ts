import type { CreateFragmentInput, Fragment } from '@grainever/core';
import { api } from './api';
import { enqueueOutbox } from './db';

/** 判断是否为网络不可达类错误（fetch 抛 TypeError，HTTP 错误是 ApiError/Error） */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /Failed to fetch|Load failed|NetworkError|network request failed|fetch failed/i.test(msg);
}

export function isPendingFragment(f: Fragment): boolean {
  const m = f.meta as Record<string, unknown> | null | undefined;
  return !!m?.pending || !!m?.pendingUpdate;
}

/** 构造本地待同步的乐观碎片 */
export function makePendingFragment(input: CreateFragmentInput): Fragment {
  const now = new Date().toISOString();
  const cid = input.client_id ?? `${Date.now()}-local`;
  const content = input.content.trim();
  return {
    id: `local-${cid}`,
    user_id: '',
    device_id: null,
    kind: input.kind,
    status: 'processing',
    raw_text: input.raw_text ?? content,
    content,
    summary: content.length > 48 ? content.slice(0, 48) + '…' : content,
    entities: [],
    cat: null,
    topic: null,
    tags: [],
    due_at: null,
    due_label: null,
    done: false,
    source: input.source ?? '电脑',
    meta: { ...(input.meta ?? {}), pending: true },
    is_private: !!input.is_private,
    client_id: cid,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
}

/**
 * 创建碎片：在线时直接请求服务端；网络不可达时写入本地离线队列并返回乐观记录，
 * 联网后由 outbox 用同一个 client_id 补推（服务端幂等，不会重复）。
 */
export async function createWithOffline(input: CreateFragmentInput): Promise<Fragment> {
  try {
    return await api.createFragment(input);
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const cid = input.client_id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = { ...input, client_id: cid };
    await enqueueOutbox('create', payload);
    return makePendingFragment(payload);
  }
}
