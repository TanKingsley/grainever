import Database from '@tauri-apps/plugin-sql';
import type { Fragment } from '@grainever/core';

let dbPromise: Promise<Database | null> | null = null;

async function getDb(): Promise<Database | null> {
  if (!dbPromise) {
    dbPromise = (async () => {
      try {
        const db = await Database.load('sqlite:grainever.db');
        await db.execute(
          'CREATE TABLE IF NOT EXISTS fragments_cache (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL)',
        );
        await db.execute('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
        await db.execute(
          'CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)',
        );
        return db;
      } catch (e) {
        // 浏览器预览或插件不可用时退回内存态
        console.warn('本地 SQLite 不可用，跳过离线缓存', e);
        return null;
      }
    })();
  }
  return dbPromise;
}

/** 启动时从本地 SQLite 读取缓存的时间线（离线可用） */
export async function loadCachedFragments(): Promise<Fragment[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    const rows = await db.select<{ data: string }[]>(
      'SELECT data FROM fragments_cache WHERE json_extract(data, "$.deleted_at") IS NULL ORDER BY updated_at DESC',
    );
    return rows
      .map((r) => {
        try {
          return JSON.parse(r.data) as Fragment;
        } catch {
          return null;
        }
      })
      .filter((f): f is Fragment => f !== null)
      .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  } catch (e) {
    console.warn('读取本地缓存失败', e);
    return [];
  }
}

export async function cachePutFragment(f: Fragment): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute(
      'INSERT INTO fragments_cache (id, data, updated_at) VALUES ($1, $2, $3) ON CONFLICT(id) DO UPDATE SET data = $2, updated_at = $3',
      [f.id, JSON.stringify(f), f.updated_at],
    );
  } catch (e) {
    console.warn('写入本地缓存失败', e);
  }
}

export async function cachePutFragments(list: Fragment[]): Promise<void> {
  for (const f of list) await cachePutFragment(f);
}

/** 用服务端最新全量列表重建缓存（同时清掉服务端已删除的记录，如示例数据） */
export async function cacheReplaceFragments(list: Fragment[]): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute('DELETE FROM fragments_cache');
    await cachePutFragments(list);
  } catch (e) {
    console.warn('重建本地缓存失败', e);
  }
}

/** 切换账号时清空缓存，避免串数据 */
export async function cacheClear(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute('DELETE FROM fragments_cache');
  } catch (e) {
    console.warn('清空本地缓存失败', e);
  }
}

export async function getKV(k: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  try {
    const rows = await db.select<{ v: string }[]>('SELECT v FROM kv WHERE k = $1', [k]);
    return rows[0]?.v ?? null;
  } catch {
    return null;
  }
}

export async function setKV(k: string, v: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute(
      'INSERT INTO kv (k, v) VALUES ($1, $2) ON CONFLICT(k) DO UPDATE SET v = $2',
      [k, v],
    );
  } catch {
    /* 忽略 */
  }
}

// ---------- 离线写队列（outbox） ----------
export interface OutboxOp {
  seq: number;
  op: 'create' | 'update' | 'delete';
  payload: string;
  created_at: string;
}

export async function enqueueOutbox(op: OutboxOp['op'], payload: unknown): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // 浏览器预览没有 SQLite 时退回内存队列
  if (!db) return;
  try {
    await db.execute('INSERT INTO outbox (op, payload, created_at) VALUES ($1, $2, $3)', [
      op,
      JSON.stringify(payload),
      new Date().toISOString(),
    ]);
  } catch (e) {
    console.warn('写入离线队列失败', e);
  }
}

export async function listOutbox(): Promise<OutboxOp[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    return await db.select<OutboxOp[]>('SELECT seq, op, payload, created_at FROM outbox ORDER BY seq ASC');
  } catch {
    return [];
  }
}

export async function removeOutbox(seq: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute('DELETE FROM outbox WHERE seq = $1', [seq]);
  } catch (e) {
    console.warn('移除离线队列项失败', e);
  }
}
