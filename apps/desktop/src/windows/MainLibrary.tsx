import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { CATS, type Category, type Fragment, type FragmentKind } from '@grainever/core';
import { api, ApiError, connectSync, fileUrl, getApiBase, getToken, setDeviceId, setToken, type AiStatus, type MeResponse, type PushChannel, type PushResult, type PushSettings, type ReviewDigest, type SyncMessage, type WeeklyReport } from '../lib/api';
import { cachePutFragment, cacheReplaceFragments, enqueueOutbox, listOutbox, loadCachedFragments, removeOutbox } from '../lib/db';
import { createWithOffline, isNetworkError } from '../lib/offline';
import {
  getAutoExport,
  getDefaultStorageDir,
  getExportPrivate,
  getStorageDir,
  loadExportedIds,
  saveExportedIds,
  writeNoteToDir,
} from '../lib/notesStorage';
import { Icon, type IconName } from '../components/Icon';
import { CatChip, dayBucket, fmtDate, fmtTime, FragCard, FragmentRow, kindMeta, Logo, StratBar } from '../components/ui';
import CaptureBar from '../components/CaptureBar';
import CommandPalette, { type PaletteAction } from '../components/CommandPalette';
import ReportPoster from '../components/ReportPoster';
import AuthModal from '../components/AuthModal';
import SettingsView from '../components/SettingsView';
import FragmentDrawer from '../components/FragmentDrawer';
import TopicsView from '../components/TopicsView';
import PrivacyView from '../components/PrivacyView';
import CalendarView from '../components/CalendarView';
import ReviewCard from '../components/ReviewCard';

type View = 'timeline' | 'search' | 'topics' | 'todo' | 'calendar' | 'weekly' | 'privacy';

const PRIMARY_NAV: { k: View; icon: IconName; t: string }[] = [
  { k: 'timeline', icon: 'list', t: '时间线' },
  { k: 'todo', icon: 'inbox', t: '待办看板' },
  { k: 'topics', icon: 'tag', t: '主题' },
  { k: 'calendar', icon: 'calendar', t: '日历' },
  { k: 'weekly', icon: 'chart', t: '报告' },
  { k: 'privacy', icon: 'lock', t: '隐私' },
];

const KIND_TABS: { k: string; v: FragmentKind | 'all' }[] = [
  { k: '全部', v: 'all' },
  { k: '语音', v: 'voice' },
  { k: '文字', v: 'text' },
  { k: '图片', v: 'image' },
  { k: '链接', v: 'link' },
];

const HEAT_COLORS = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)'];

const CHANNEL_LABEL: Record<string, string> = { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信', email: '邮箱' };

const HEAT_DAYS = 14;
// 只统计 9:00–24:00，均分成 5 段/行（每段 3 小时）
const HEAT_START_HOUR = 9;
const HEAT_ROWS = 5;
const HEAT_ROW_HOURS = (24 - HEAT_START_HOUR) / HEAT_ROWS;
const HEAT_ROW_LABELS = Array.from({ length: HEAT_ROWS }, (_, r) => {
  const fmt = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${h % 1 === 0 ? '00' : '30'}`;
  const from = HEAT_START_HOUR + r * HEAT_ROW_HOURS;
  return `${fmt(from)}–${fmt(from + HEAT_ROW_HOURS)}`;
});

/** 时间线里一天内的时间段：与热力一致，9:00–24:00 均分 5 段（每段 3 小时），从晚到早排列；9 点之前单独归为一段 */
const TIMELINE_SLOTS = [
  ...HEAT_ROW_LABELS.map((range, i) => ({
    range,
    from: HEAT_START_HOUR + i * HEAT_ROW_HOURS,
    to: HEAT_START_HOUR + (i + 1) * HEAT_ROW_HOURS,
  })).reverse(),
  { range: '00:00–09:00', from: 0, to: HEAT_START_HOUR },
];

/**
 * 近 14 天记录热力：每列代表一天（左旧右新，最右是今天），
 * 每行代表 9:00–24:00 均分后的一个时间段（共 5 行，每行 3 小时），不显示行名。
 */
function heat14BySlot(fragments: Fragment[]) {
  const today = new Date();
  const days: Date[] = [];
  for (let i = HEAT_DAYS - 1; i >= 0; i--) {
    days.push(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i));
  }
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const index = new Map<string, number>();
  days.forEach((d, i) => index.set(dayKey(d), i));

  const counts: number[][] = Array.from({ length: HEAT_ROWS }, () =>
    new Array<number>(HEAT_DAYS).fill(0),
  );
  for (const f of fragments) {
    const d = new Date(f.created_at);
    const col = index.get(dayKey(d));
    if (col === undefined) continue;
    const hour = d.getHours() + d.getMinutes() / 60;
    const row = Math.floor((hour - HEAT_START_HOUR) / HEAT_ROW_HOURS);
    if (row < 0 || row >= HEAT_ROWS) continue; // 9:00 之前的记录不计入热力
    counts[row][col]++;
  }
  const level = (n: number) => (n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : 3);
  const grid = counts.map((row) => row.map(level));
  const dayTotals = days.map((_, col) => level(counts.reduce((sum, row) => sum + row[col], 0)));
  return { grid, dayTotals, days };
}

function streakDays(fragments: Fragment[]) {
  const days = new Set<string>();
  for (const f of fragments) {
    const d = new Date(f.created_at);
    days.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
  }
  let streak = 0;
  const cur = new Date();
  for (;;) {
    const key = `${cur.getFullYear()}-${cur.getMonth()}-${cur.getDate()}`;
    if (days.has(key)) {
      streak++;
      cur.setDate(cur.getDate() - 1);
    } else if (streak === 0 && days.size > 0) {
      // 今天还没记录时，从昨天开始算
      cur.setDate(cur.getDate() - 1);
      const yk = `${cur.getFullYear()}-${cur.getMonth()}-${cur.getDate()}`;
      if (!days.has(yk)) break;
    } else {
      break;
    }
  }
  return streak;
}

export default function MainLibrary() {
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [view, setView] = useState<View>('timeline');

  const [kindFilter, setKindFilter] = useState<FragmentKind | 'all'>('all');
  const [catFilter, setCatFilter] = useState<Category | null>(null);
  const [topicFilter, setTopicFilter] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [hits, setHits] = useState<Fragment[]>([]);
  const [searching, setSearching] = useState(false);
  const [hitCat, setHitCat] = useState<Category | 'all'>('all');
  const [answer, setAnswer] = useState<{ text: string; source: string; semantic: boolean; memories?: number } | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);

  const [topicSel, setTopicSel] = useState<string | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [showDoneTodos, setShowDoneTodos] = useState(false);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [storageDir, setStorageDirState] = useState<string>(() => getStorageDir());
  const [defaultStorageDir, setDefaultStorageDir] = useState('');
  const [autoExport, setAutoExportState] = useState<boolean>(() => getAutoExport());
  const [exportPrivate, setExportPrivateState] = useState<boolean>(() => getExportPrivate());
  const exportedIdsRef = useRef<Set<string>>(new Set());
  const [hitKind, setHitKind] = useState<FragmentKind | 'all'>('all');
  const [hitRange, setHitRange] = useState<'all' | '7' | '30'>('all');
  const [topQuery, setTopQuery] = useState('');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [detailReview, setDetailReview] = useState<{ id: string; review: ReviewDigest } | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authVersion, setAuthVersion] = useState(0);
  const [syncOk, setSyncOk] = useState(false);
  const [calendarFocus, setCalendarFocus] = useState<{ date: string; eventId?: string | null; nonce: number } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const topSearchRef = useRef<HTMLInputElement>(null);
  const fragmentsRef = useRef<Fragment[]>([]);
  fragmentsRef.current = fragments;
  const localCreatedRef = useRef<Set<string>>(new Set());

  const petSay = (anim: string, say: string) => {
    void emit('pet-action', { anim, say }).catch(() => undefined);
  };

  const applyList = (list: Fragment[]) => {
    // 按 id 去重后再排序，防止任何来源的重复记录
    const map = new Map<string, Fragment>();
    for (const f of list) map.set(f.id, f);
    setFragments([...map.values()].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)));
  };

  // 幂等写入：存在则替换，不存在则插入，始终按创建时间倒序
  const upsertLocal = (fs: Fragment[], f: Fragment) => {
    const exists = fs.some((x) => x.id === f.id);
    const next = exists ? fs.map((x) => (x.id === f.id ? f : x)) : [f, ...fs];
    return [...next].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  };

  const reload = async () => {
    try {
      const list = await api.listFragments();
      applyList(list);
      setError('');
      void cacheReplaceFragments(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败，请确认服务端已启动');
    } finally {
      setLoading(false);
    }
  };

  // 启动：先读本地 SQLite 缓存（离线可看），再拉服务端数据
  useEffect(() => {
    void (async () => {
      const cached = await loadCachedFragments();
      if (cached.length) {
        setFragments(cached);
        setLoading(false);
      }
      // 开发模式（AUTH_REQUIRED=false）下即使没有 token，/me 也会返回开发账号资料；
      // 生产环境未登录时返回 401，这里静默忽略即可。
      api
        .me()
        .then(setMe)
        .catch(() => undefined);
      await reload();
      void flushOutbox();
    })();
    api
      .aiStatus()
      .then(setAiStatus)
      .catch(() => undefined);
    exportedIdsRef.current = loadExportedIds();
    getDefaultStorageDir()
      .then(setDefaultStorageDir)
      .catch(() => undefined);
    const onStorageChanged = () => {
      setStorageDirState(getStorageDir());
      setAutoExportState(getAutoExport());
      setExportPrivateState(getExportPrivate());
    };
    window.addEventListener('grainever-storage-changed', onStorageChanged);
    return () => window.removeEventListener('grainever-storage-changed', onStorageChanged);
  }, []);

  // 自动导出：开启后，新碎片（包括同步进来的）会以 Markdown 写入用户指定的目录
  useEffect(() => {
    const dir = storageDir || defaultStorageDir;
    if (!autoExport || !dir || loading) return;
    let cancelled = false;
    void (async () => {
      const pending = fragments.filter(
        (f) =>
          !f.deleted_at &&
          f.status === 'done' &&
          (exportPrivate || !f.is_private) &&
          !exportedIdsRef.current.has(f.id),
      );
      if (!pending.length) return;
      let changed = false;
      for (const f of pending) {
        if (cancelled) break;
        try {
          await writeNoteToDir(dir, f);
          exportedIdsRef.current.add(f.id);
          changed = true;
        } catch (e) {
          console.warn('自动导出 Markdown 失败', e);
          break;
        }
      }
      if (changed) saveExportedIds(exportedIdsRef.current);
    })();
    return () => {
      cancelled = true;
    };
  }, [fragments, storageDir, defaultStorageDir, autoExport, exportPrivate, loading]);

  // 每日提醒：在宠物每天首次被唤醒时触发（定时任务生成新一期重温后也能再次触发）
  // 优先级：昨日/上周重温第一条 > 到期待办 > 一周前旧记录回顾
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const remindingRef = useRef(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    const readKey = () => {
      try {
        return localStorage.getItem('grainever-remind-key-v2') || '';
      } catch {
        return '';
      }
    };
    const writeKey = (v: string) => {
      try {
        localStorage.setItem('grainever-remind-key-v2', v);
      } catch {
        /* 忽略 */
      }
    };

    const remind = async () => {
      if (remindingRef.current) return;
      remindingRef.current = true;
      try {
        const today = new Date().toDateString();
        let review: Awaited<ReturnType<typeof api.reviewDaily>> | null = null;
        try {
          review = await api.reviewDaily();
        } catch {
          review = null;
        }
        const first = review?.items?.[0];
        if (first) {
          const keyVal = `${today}|${review?.day ?? first.id}`;
          if (readKey() === keyVal) return;
          writeKey(keyVal);
          const raw = first.summary || first.content || '';
          const txt = raw.slice(0, 24);
          const prefix = review?.period_kind === 'weekly' ? '上周重温' : '昨日重温';
          window.setTimeout(() => {
            petSay('idle', `${prefix}：${txt}${raw.length > 24 ? '…' : ''}`);
          }, 400);
          return;
        }
        const keyVal = `${today}|fallback`;
        if (readKey() === keyVal) return;
        writeKey(keyVal);
        const live = fragmentsRef.current.filter((f) => !f.deleted_at && !f.is_private);
        const due = live.filter((f) => f.cat === 'todo' && !f.done && f.due_label);
        if (due.length) {
          const firstDue = due[0].content.slice(0, 18);
          petSay(
            'attack',
            `有 ${due.length} 条到期待办：「${firstDue}${due[0].content.length > 18 ? '…' : ''}」`,
          );
          return;
        }
        const weekAgo = Date.now() - 7 * 86400000;
        const old = live.filter((f) => +new Date(f.created_at) < weekAgo);
        if (!old.length) return;
        const dayNum = Math.floor(Date.now() / 86400000);
        const pick = old[dayNum % old.length];
        const raw = pick.summary || pick.content;
        const text = raw.slice(0, 24);
        window.setTimeout(() => {
          petSay('idle', `还记得这条吗？「${text}${raw.length > 24 ? '…' : ''}」`);
        }, 2500);
      } finally {
        remindingRef.current = false;
      }
    };

    listen<boolean>('pet-visibility', (ev) => {
      if (ev.payload) void remind();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    // 如果应用启动时宠物窗口已经可见（例如 --show-pet / 上次保持显示），也立刻触发一次
    window.setTimeout(() => {
      void (async () => {
        try {
          const { Window } = await import('@tauri-apps/api/window');
          const pet = await Window.getByLabel('pet');
          if (!cancelled && pet && (await pet.isVisible())) void remind();
        } catch {
          /* 忽略 */
        }
      })();
    }, 1500);

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // WebSocket 实时同步：其他设备（或宠物窗口）写入的碎片即时出现
  useEffect(() => {
    const applyMsg = (msg: SyncMessage) => {
      if (msg.type === 'calendar_event') {
        window.dispatchEvent(new CustomEvent('grainever-calendar-sync'));
        return;
      }
      const f = msg.fragment;
      if (!f) return;
      void cachePutFragment(f);
      const prev = fragmentsRef.current.find((x) => x.id === f.id);
      const existed = !!prev;
      setFragments((fs) => {
        if (msg.action === 'delete' || f.deleted_at) return fs.filter((x) => x.id !== f.id);
        return upsertLocal(fs, f);
      });
      // 其他端新记的碎片 → 宠物冒泡提醒（本窗口自己创建的不重复提醒）
      if (msg.action === 'upsert' && !f.deleted_at && !existed) {
        const selfCreated = localCreatedRef.current.has(f.id);
        localCreatedRef.current.delete(f.id);
        if (!selfCreated && f.source !== '宠物' && f.source !== '电脑') {
          const catLabel = f.cat ? CATS[f.cat].label : '未分类';
          petSay('attack', `新碎片已归入「${catLabel}${f.topic ? ' · #' + f.topic : ''}」`);
        }
      }
    };
    const close = connectSync(applyMsg, setSyncOk);
    return close;
  }, [authVersion]);

  // 联网 / WebSocket 恢复后自动补推离线队列；另外每 15 秒尝试一次
  useEffect(() => {
    if (syncOk) void flushOutbox();
  }, [syncOk]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void flushOutbox();
    }, 15000);
    const onOnline = () => void flushOutbox();
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  useEffect(() => {
    if (view === 'search') searchRef.current?.focus();
  }, [view]);

  const focusCapture = () => {
    window.dispatchEvent(new Event('grainever:expand-capture'));
    window.setTimeout(() => {
      const el = document.querySelector<HTMLTextAreaElement>('#grainever-capture textarea');
      el?.focus();
    }, 60);
  };

  // ⌘K / Ctrl+K：打开命令面板（搜索 / 跳转 / 快捷操作）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 托盘菜单「记一条碎片」→ 回到时间线并聚焦底部悬浮输入栏
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen('open-composer', () => {
      setView('timeline');
      window.setTimeout(focusCapture, 60);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null);
      setDeviceId(null);
      setMe(null);
      setAuthOpen(true);
      setError('登录状态已失效，请重新登录');
    };
    window.addEventListener('grainever-unauthorized', onUnauthorized);
    return () => window.removeEventListener('grainever-unauthorized', onUnauthorized);
  }, []);

  const active = useMemo(() => fragments.filter((f) => !f.deleted_at), [fragments]);
  // 私密碎片只进入隐私页，不进入时间线、分类计数、热力、待办与主题
  const normal = useMemo(() => active.filter((f) => !f.is_private), [active]);
  const privateFrags = useMemo(() => active.filter((f) => f.is_private), [active]);

  const counts = useMemo(() => {
    const c: Record<Category, number> = { proj: 0, think: 0, know: 0, todo: 0 };
    for (const f of normal) if (f.cat) c[f.cat]++;
    return c;
  }, [normal]);

  const topics = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of normal) if (f.topic) m.set(f.topic, (m.get(f.topic) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [normal]);

  const todos = useMemo(() => normal.filter((f) => f.cat === 'todo'), [normal]);
  const pendingTodos = todos.filter((t) => !t.done);
  const aiPendingTodos = todos.filter((t) => !t.done && !t.due_label && !t.due_at);

  const heat = useMemo(() => heat14BySlot(normal), [normal]);
  const streak = useMemo(() => streakDays(normal), [normal]);

  const timeline = useMemo(
    () =>
      normal.filter(
        (f) =>
          (kindFilter === 'all' || f.kind === kindFilter) &&
          (!catFilter || f.cat === catFilter) &&
          (!topicFilter || f.topic === topicFilter),
      ),
    [normal, kindFilter, catFilter, topicFilter],
  );

  const grouped = useMemo(() => {
    const groups: { key: string; label: string; items: Fragment[] }[] = [];
    for (const f of timeline) {
      const b = dayBucket(f.created_at);
      let g = groups.find((x) => x.key === b.key);
      if (!g) {
        g = { key: b.key, label: b.label, items: [] };
        groups.push(g);
      }
      g.items.push(f);
    }
    return groups;
  }, [timeline]);

  const isDayOpen = (key: string) => expandedDays[key] ?? (key === 'today' || key === 'yesterday');
  const olderGroups = grouped.filter((g) => g.key !== 'today' && g.key !== 'yesterday');
  const allOlderOpen = olderGroups.length > 0 && olderGroups.every((g) => expandedDays[g.key] === true);
  const toggleAllDays = () => {
    setExpandedDays((prev) => {
      const next = { ...prev };
      if (allOlderOpen) {
        olderGroups.forEach((g) => (next[g.key] = false));
      } else {
        grouped.forEach((g) => (next[g.key] = true));
      }
      return next;
    });
  };

  /** 收到 409 冲突：保留服务端最新版本，同时把本地修改存成一条「冲突副本」，提示用户合并 */
  const handleUpdateConflict = async (e: ApiError, localFrag: Fragment | undefined) => {
    const current = e.body?.current as Fragment | undefined;
    if (current) {
      setFragments((fs) => upsertLocal(fs, current));
      void cachePutFragment(current);
    }
    if (localFrag && localFrag.content.trim() && !localFrag.id.startsWith('local-')) {
      try {
        const copy = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: localFrag.kind,
          content: localFrag.content,
          source: localFrag.source,
          meta: { ...(localFrag.meta ?? {}), conflictCopy: true, src: '冲突副本' },
        });
        setFragments((fs) => upsertLocal(fs, copy));
        void cachePutFragment(copy);
      } catch {
        /* 副本创建失败时至少保留服务端版本 */
      }
    }
    petSay('attack', '检测到同步冲突，两条记录都给你留着了');
  };

  const toggleTodo = async (t: Fragment) => {
    const nextDone = !t.done;
    const optimistic: Fragment = {
      ...t,
      done: nextDone,
      meta: { ...(t.meta ?? {}), pendingUpdate: true },
    };
    try {
      const updated = await api.updateFragment(t.id, { done: nextDone, base_updated_at: t.updated_at });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => upsertLocal(fs, optimistic));
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', { id: t.id, patch: { done: nextDone }, base_updated_at: t.updated_at, local: optimistic });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        return;
      }
      setError(e instanceof Error ? e.message : '更新失败');
    }
  };

  const runSearch = async (q: string) => {
    const text = q.trim();
    if (!text || searching) return;
    setQuery(text);
    setSubmitted(text);
    setHitCat('all');
    setHitKind('all');
    setHitRange('all');
    setSearching(true);
    setAnswer(null);
    try {
      const res = await api.ask(text);
      setHits(res.hits);
      setAnswer({ text: res.answer, source: res.answer_source, semantic: res.semantic, memories: res.memories_used ?? 0 });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '检索失败');
      setHits([]);
      setAnswer({ text: '检索失败，请确认服务端已启动。', source: 'template', semantic: false });
    } finally {
      setSearching(false);
    }
  };

  const openTopic = (t: string) => {
    setTopicFilter(t);
    setCatFilter(null);
    setView('timeline');
  };

  // 侧栏「分类」不再是单独页面，而是作为时间线的归属筛选
  const toggleCategory = (k: Category) => {
    setCatFilter((cur) => (cur === k ? null : k));
    setTopicFilter(null);
    setView('timeline');
  };

  const togglePet = () => {
    void invoke('toggle_pet').catch((e) => setError('唤出宠物失败：' + String(e)));
  };

  // ---------- 日程 / 待办提醒（5 分钟前宠物冒泡） ----------
  type ReminderPayload = {
    key: string;
    kind: 'event' | 'todo';
    refId: string;
    date: string;
    text: string;
    sub?: string;
    autoHide?: boolean;
    startAt: number;
  };
  type PendingReminder = {
    key: string;
    kind: 'event' | 'todo';
    refId: string;
    date: string;
    title: string;
    location?: string;
    startAt: number;
  };
  const remindedRef = useRef<Record<string, number>>({});
  const pendingRemindersRef = useRef<PendingReminder[]>([]);
  const remindedLoadedRef = useRef(false);

  useEffect(() => {
    if (remindedLoadedRef.current) return;
    remindedLoadedRef.current = true;
    try {
      const raw = localStorage.getItem('grainever-reminded-v1');
      const obj = raw ? (JSON.parse(raw) as Record<string, number>) : {};
      const cutoff = Date.now() - 7 * 86400000;
      const fresh: Record<string, number> = {};
      for (const [k, v] of Object.entries(obj)) if (v > cutoff) fresh[k] = v;
      remindedRef.current = fresh;
    } catch {
      remindedRef.current = {};
    }
    try {
      const rawP = localStorage.getItem('grainever-pending-reminders-v1');
      const arr = rawP ? (JSON.parse(rawP) as PendingReminder[]) : [];
      pendingRemindersRef.current = Array.isArray(arr) ? arr : [];
    } catch {
      pendingRemindersRef.current = [];
    }
  }, []);

  const saveReminded = () => {
    try {
      localStorage.setItem('grainever-reminded-v1', JSON.stringify(remindedRef.current));
    } catch {
      /* ignore */
    }
  };
  const savePendingReminders = () => {
    try {
      localStorage.setItem(
        'grainever-pending-reminders-v1',
        JSON.stringify(pendingRemindersRef.current),
      );
    } catch {
      /* ignore */
    }
  };
  const localDateKey = (d: Date) => {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const hm = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  useEffect(() => {
    let disposed = false;
    const tenantKey = (iso: string) => {
      const d = new Date(iso);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const tick = async () => {
      if (disposed) return;
      const now = Date.now();
      let petVisible = false;
      try {
        const { Window } = await import('@tauri-apps/api/window');
        const pet = await Window.getByLabel('pet');
        if (pet) petVisible = await pet.isVisible();
      } catch {
        petVisible = false;
      }
      // 日程：开始前按 reminder_minutes 提醒；宠物隐藏时不主动弹出，记为待提醒
      let events: Awaited<ReturnType<typeof api.listEvents>> = [];
      try {
        events = await api.listEvents(
          new Date(now - 60000).toISOString(),
          new Date(now + 2 * 3600000).toISOString(),
        );
      } catch {
        events = [];
      }
      for (const ev of events) {
        if (ev.reminder_minutes <= 0) continue;
        const start = new Date(ev.start_at).getTime();
        if (!Number.isFinite(start)) continue;
        const trigger = start - ev.reminder_minutes * 60000;
        const key = `event:${ev.id}:${start}`;
        if (now >= trigger && now < start && !remindedRef.current[key]) {
          remindedRef.current[key] = now;
          saveReminded();
          const mins = Math.max(1, Math.ceil((start - now) / 60000));
          const payload: ReminderPayload = {
            key,
            kind: 'event',
            refId: ev.id,
            date: tenantKey(ev.start_at),
            text: `还有 ${mins} 分钟：${ev.title}`,
            sub: [hm(ev.start_at), ev.location].filter(Boolean).join(' · '),
            autoHide: false,
            startAt: start,
          };
          if (petVisible) {
            void emit('pet-remind', payload).catch(() => undefined);
          } else if (!pendingRemindersRef.current.some((p) => p.key === key)) {
            pendingRemindersRef.current.push({
              key,
              kind: 'event',
              refId: ev.id,
              date: payload.date,
              title: ev.title,
              location: ev.location || undefined,
              startAt: start,
            });
            savePendingReminders();
          }
        }
      }
      // 待办：到期前 5 分钟提醒；宠物隐藏时主动唤醒
      for (const f of fragmentsRef.current) {
        if (f.deleted_at || f.is_private || f.cat !== 'todo' || f.done || !f.due_at) continue;
        const due = new Date(f.due_at).getTime();
        if (!Number.isFinite(due)) continue;
        const trigger = due - 5 * 60000;
        const key = `todo:${f.id}:${due}`;
        if (now >= trigger && now < due && !remindedRef.current[key]) {
          remindedRef.current[key] = now;
          saveReminded();
          const mins = Math.max(1, Math.ceil((due - now) / 60000));
          const payload: ReminderPayload = {
            key,
            kind: 'todo',
            refId: f.id,
            date: localDateKey(new Date(f.due_at)),
            text: `还有 ${mins} 分钟到期：${f.content.slice(0, 24)}${f.content.length > 24 ? '…' : ''}`,
            sub: `${hm(f.due_at)} 到期`,
            autoHide: !petVisible,
            startAt: due,
          };
          if (petVisible) {
            void emit('pet-remind', payload).catch(() => undefined);
          } else {
            void invoke('show_pet')
              .catch(() => undefined)
              .finally(() => {
                window.setTimeout(() => {
                  void emit('pet-remind', payload).catch(() => undefined);
                }, 200);
              });
          }
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 15000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  // 宠物被手动唤出时：补发隐藏期间积压的日程提醒
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<boolean>('pet-visibility', (ev) => {
      if (!ev.payload) return;
      window.setTimeout(() => {
        const now = Date.now();
        const list = pendingRemindersRef.current.filter((p) => p.startAt > now);
        if (!list.length) return;
        pendingRemindersRef.current = [];
        savePendingReminders();
        list.forEach((p, idx) => {
          const mins = Math.max(1, Math.ceil((p.startAt - now) / 60000));
          const payload: ReminderPayload = {
            key: p.key,
            kind: 'event',
            refId: p.refId,
            date: p.date,
            text: `还有 ${mins} 分钟：${p.title}`,
            sub: [hm(new Date(p.startAt).toISOString()), p.location].filter(Boolean).join(' · '),
            autoHide: false,
            startAt: p.startAt,
          };
          window.setTimeout(() => {
            void emit('pet-remind', payload).catch(() => undefined);
          }, 300 + idx * 250);
        });
      }, 250);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 点击宠物提醒：打开主窗口并定位到对应日程/待办
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<ReminderPayload>('pet-remind-activate', (ev) => {
      const p = ev.payload;
      if (!p) return;
      if (p.kind === 'event') {
        setCalendarFocus({ date: p.date, eventId: p.refId, nonce: Date.now() });
        setView('calendar');
      } else {
        setView('todo');
        if (p.refId) setDetailId(p.refId);
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const flushingRef = useRef(false);

  /** 清空离线写队列：按顺序补推 create / update / delete（失败的网络错误留待下次重试） */
  const flushOutbox = async () => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    let synced = 0;
    try {
      const ops = await listOutbox();
      for (const op of ops) {
        try {
          const payload = JSON.parse(op.payload) as Record<string, unknown>;
          if (op.op === 'create') {
            const input = payload as unknown as Parameters<typeof api.createFragment>[0];
            const f = await api.createFragment(input);
            await removeOutbox(op.seq);
            const conflict = !!(f.meta && (f.meta as Record<string, unknown>)._conflict);
            setFragments((fs) => {
              const cleaned = fs.filter(
                (x) => !(x.id.startsWith('local-') && x.client_id === input.client_id),
              );
              return upsertLocal(cleaned, f);
            });
            void cachePutFragment(f);
            synced++;
            if (conflict) {
              petSay('attack', '检测到同步冲突，两条记录都给你留着了');
            }
          } else if (op.op === 'update') {
            const id = payload.id as string;
            const patch = payload.patch as Record<string, unknown>;
            try {
              const updated = await api.updateFragment(id, {
                ...(patch as object),
                base_updated_at: payload.base_updated_at as string,
              });
              await removeOutbox(op.seq);
              setFragments((fs) => upsertLocal(fs, updated));
              void cachePutFragment(updated);
              synced++;
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) {
                await removeOutbox(op.seq);
                await handleUpdateConflict(e, payload.local as Fragment | undefined);
                synced++;
              } else if (e instanceof ApiError && e.status === 404) {
                await removeOutbox(op.seq);
              } else {
                throw e;
              }
            }
          } else if (op.op === 'delete') {
            try {
              await api.deleteFragment(payload.id as string);
            } catch (e) {
              if (!(e instanceof ApiError && e.status === 404)) throw e;
            }
            await removeOutbox(op.seq);
            synced++;
          }
        } catch (e) {
          if (isNetworkError(e)) break;
          // 其他异常：丢弃该条避免卡死队列，记录到控制台
          console.warn('离线操作同步失败，已跳过', e);
          await removeOutbox(op.seq);
        }
      }
    } finally {
      flushingRef.current = false;
    }
  };

  const changeCat = async (f: Fragment, cat: Category) => {
    const optimistic: Fragment = { ...f, cat, meta: { ...(f.meta ?? {}), pendingUpdate: true } };
    try {
      const updated = await api.updateFragment(f.id, { cat, base_updated_at: f.updated_at });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => upsertLocal(fs, optimistic));
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', { id: f.id, patch: { cat }, base_updated_at: f.updated_at, local: optimistic });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        return;
      }
      setError(e instanceof Error ? e.message : '修改失败');
    }
  };

  const editFragment = async (f: Fragment, text: string): Promise<void> => {
    const t = text.trim();
    if (!t) throw new Error('内容不能为空');
    const optimistic: Fragment = {
      ...f,
      content: t,
      raw_text: t,
      summary: null,
      meta: { ...(f.meta ?? {}), pendingUpdate: true },
    };
    try {
      const updated = await api.updateFragment(f.id, {
        content: t,
        raw_text: t,
        base_updated_at: f.updated_at,
      });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => upsertLocal(fs, optimistic));
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', {
          id: f.id,
          patch: { content: t, raw_text: t },
          base_updated_at: f.updated_at,
          local: optimistic,
        });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        throw new Error('内容已在其他设备修改，已加载最新版本，请关闭后重新打开查看');
      }
      throw e instanceof Error ? e : new Error('保存失败');
    }
  };

  const setTodoDueAt = async (f: Fragment, iso: string | null) => {
    const optimistic: Fragment = {
      ...f,
      due_at: iso,
      meta: { ...(f.meta ?? {}), pendingUpdate: true },
    };
    try {
      const updated = await api.updateFragment(f.id, {
        due_at: iso,
        base_updated_at: f.updated_at,
      });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => upsertLocal(fs, optimistic));
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', {
          id: f.id,
          patch: { due_at: iso },
          base_updated_at: f.updated_at,
          local: optimistic,
        });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        return;
      }
      setError(e instanceof Error ? e.message : '设置提醒时间失败');
    }
  };

  const togglePrivate = async (f: Fragment) => {
    const next = !f.is_private;
    const optimistic: Fragment = {
      ...f,
      is_private: next,
      meta: { ...(f.meta ?? {}), pendingUpdate: true },
    };
    try {
      const updated = await api.updateFragment(f.id, {
        is_private: next,
        base_updated_at: f.updated_at,
      });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => upsertLocal(fs, optimistic));
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', {
          id: f.id,
          patch: { is_private: next },
          base_updated_at: f.updated_at,
          local: optimistic,
        });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        return;
      }
      setError(e instanceof Error ? e.message : '私密设置失败');
    }
  };

  const confirmTodo = async (t: Fragment) => {
    try {
      const updated = await api.updateFragment(t.id, {
        due_label: '待办',
        base_updated_at: t.updated_at,
      });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, t);
        return;
      }
      setError(e instanceof Error ? e.message : '确认失败');
    }
  };

  const removeFrag = async (f: Fragment) => {
    if (f.id.startsWith('local-')) {
      // 尚未同步的本地记录：直接从队列里移除
      const ops = await listOutbox();
      for (const op of ops) {
        if (op.op === 'create') {
          try {
            const p = JSON.parse(op.payload) as { client_id?: string };
            if (p.client_id && p.client_id === f.client_id) await removeOutbox(op.seq);
          } catch {
            /* 忽略 */
          }
        }
      }
      setFragments((fs) => fs.filter((x) => x.id !== f.id));
      return;
    }
    try {
      const deleted = await api.deleteFragment(f.id);
      void cachePutFragment(deleted);
      setFragments((fs) => fs.filter((x) => x.id !== f.id));
    } catch (e) {
      if (isNetworkError(e)) {
        setFragments((fs) => fs.filter((x) => x.id !== f.id));
        await enqueueOutbox('delete', { id: f.id });
        return;
      }
      setError(e instanceof Error ? e.message : '删除失败');
    }
  };

  // macOS 服务菜单「发送至拾穗」：其他应用选中的文字通过 Rust 侧转过来，自动归类入库
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<string>('send-selected-text', async (ev) => {
      const content = (ev.payload ?? '').trim();
      if (!content) return;
      try {
        const f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'text',
          content,
          raw_text: content,
          source: '选中即送',
          meta: { src: '选中即送' },
        });
        localCreatedRef.current.add(f.id);
        setFragments((fs) => upsertLocal(fs, f));
        void cachePutFragment(f);
        const pending = !!(f.meta as Record<string, unknown> | null)?.pending;
        const label = `${f.cat ? CATS[f.cat].label : '未分类'}${f.topic ? ' · #' + f.topic : ''}`;
        if (!pending) petSay('attack', '已收下选中的文字，正在后台归位');
      } catch (e) {
        setError(e instanceof Error ? e.message : '发送选中文字失败');
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const filteredHits = hits.filter((h) => {
    if (hitCat !== 'all' && h.cat !== hitCat) return false;
    if (hitKind !== 'all' && h.kind !== hitKind) return false;
    if (hitRange !== 'all') {
      const days = hitRange === '7' ? 7 : 30;
      if (+new Date(h.created_at) < Date.now() - days * 86400000) return false;
    }
    return true;
  });

  const rail = (
    <div className="inspector">
      <ReviewCard
        onOpen={(id, review) => {
          setDetailReview(review ? { id, review } : null);
          setDetailId(id);
        }}
      />
      {normal.length === 0 ? (
        <div className="inspector-section">
          <div className="inspector-h">
            <span className="zh">开始使用</span>
            <span className="en">GET STARTED</span>
          </div>
          <ol className="inspector-guide">
            <li>点顶部「记一条」或按 Alt+Space 让宠物帮你记</li>
            <li>AI 会自动生成摘要、归属、标签与待办</li>
            <li>记录多了之后，这里会出现主题索引与记录热力</li>
          </ol>
        </div>
      ) : (
        <>
          {topics.length > 0 && (
            <div className="inspector-section inspector-topics">
              <div className="inspector-h">
                <span className="zh">主题</span>
                <span className="en">TOPICS</span>
                <span className="more">点击筛选</span>
              </div>
              <div className="topic-index">
                {topics.slice(0, 5).map(([t, n]) => (
                  <button
                    key={t}
                    className={'topic-index-row' + (topicFilter === t ? ' on' : '')}
                    onClick={() => openTopic(t)}
                  >
                    <span className="hash">#</span>
                    <span className="name">{t}</span>
                    <span className="count num-mono">{n}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {normal.length >= 8 && (
            <div className="inspector-section inspector-heat">
              <div className="inspector-h">
                <span className="zh">记录热力</span>
                <span className="en">ACTIVITY</span>
                <span className="more">近 14 天</span>
              </div>
              <div className="dk-heatgrid14">
                {heat.grid.map((row, r) =>
                  row.map((v, col) => (
                    <i
                      key={`${r}-${col}`}
                      style={{ background: HEAT_COLORS[v] }}
                      title={`${fmtDate(heat.days[col].toISOString())} ${HEAT_ROW_LABELS[r]}`}
                    />
                  )),
                )}
              </div>
              <div className="dk-heat-lab">
                <span>{fmtDate(heat.days[0].toISOString())}</span>
                <span>今天</span>
              </div>
            </div>
          )}

          {todos.length > 0 && (
            <div className="inspector-section inspector-todos">
              <div className="inspector-h">
                <span className="zh">待办</span>
                <span className="en">TODO</span>
                <span className="more clickable" onClick={() => setView('todo')}>
                  看板
                  <Icon name="chev" size={11} />
                </span>
              </div>
              {todos.slice(0, 4).map((t) => (
                <div className="insp-todo-row" key={t.id}>
                  <span
                    className={'insp-check' + (t.done ? ' on' : '')}
                    onClick={() => void toggleTodo(t)}
                  />
                  <span className={'t' + (t.done ? ' done' : '')}>{t.content}</span>
                  <span className={'due' + (t.done ? ' done' : '')}>
                    {t.done
                      ? '已完成'
                      : t.due_at
                        ? `${fmtDate(t.due_at)} ${fmtTime(t.due_at)}`
                        : t.due_label || '待确认'}
                  </span>
                </div>
              ))}
            </div>
          )}

          {normal.length > 0 && normal.length < 8 && (
            <div className="inspector-section">
              <div className="inspector-h">
                <span className="zh">提示</span>
                <span className="en">HINT</span>
              </div>
              <div className="inspector-note">
                记录达到 8 条后会在这里显示 14 天记录热力。到期待办会自动出现在这里，也可以去「待办看板」查看。
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );

  const pageTop = (title: string, sub: string, extra?: React.ReactNode) => (
    <div className="dk-top" style={{ paddingBottom: 18 }}>
      <div>
        <h1>{title}</h1>
        <div className="sub">{sub}</div>
      </div>
      {extra}
      <div
        className={'dk-avatar' + (getToken() ? ' on' : '')}
        style={{ marginLeft: extra ? undefined : 'auto' }}
        title={me ? '管理账户' : '点击登录'}
        onClick={() => setAuthOpen(true)}
      >
        {avatarNode()}
      </div>
    </div>
  );

  const paletteActions: PaletteAction[] = [
    { id: 'capture', icon: 'pen', label: '记一条碎片', hint: '输入框', run: () => { setView('timeline'); window.setTimeout(focusCapture, 60); } },
    { id: 'timeline', icon: 'list', label: '打开时间线', run: () => setView('timeline') },
    { id: 'todo', icon: 'check', label: '打开待办看板', run: () => setView('todo') },
    { id: 'topics', icon: 'tag', label: '打开主题', run: () => setView('topics') },
    { id: 'calendar', icon: 'calendar', label: '打开日历', run: () => setView('calendar') },
    { id: 'reports', icon: 'chart', label: '打开报告', run: () => setView('weekly') },
    { id: 'privacy', icon: 'lock', label: '打开隐私', run: () => setView('privacy') },
    { id: 'settings', icon: 'settings', label: '打开设置', run: () => setSettingsOpen(true) },
    { id: 'pet', icon: 'spark', label: '唤出 / 隐藏桌面宠物', hint: 'Alt+Space', run: () => togglePet() },
  ];

  const handleCaptureCreate = (f: Fragment) => {
    localCreatedRef.current.add(f.id);
    setFragments((fs) => upsertLocal(fs, f));
    void cachePutFragment(f);
    setFreshId(f.id);
    setError('');
    if (f.is_private) {
      if (view !== 'privacy') setView('privacy');
    } else if (view !== 'timeline') {
      setView('timeline');
    }
    window.setTimeout(() => setFreshId((id) => (id === f.id ? null : id)), 2000);
  };

  const showInspector = (view === 'timeline' || view === 'search') && !inspectorCollapsed;

  const avatarNode = (fallback = '拾') =>
    me?.user.avatar_url ? (
      <img className="dk-avatar-img" src={fileUrl(me.user.avatar_url)} alt="头像" />
    ) : (
      (me?.user.display_name || fallback).slice(0, 1)
    );

  return (
    <div className={'app-shell' + (showInspector ? '' : ' app-shell--inspector-collapsed')}>
      <aside className="dk-side rail-left">
        <div className="dk-brand">
          <Logo size={30} />
          <div>
            <div className="name">拾穗</div>
            <div className="sub">碎片沉淀助手</div>
          </div>
        </div>

        <nav className="dk-nav">
          {PRIMARY_NAV.map((it) => (
            <span
              key={it.k}
              className={'it' + (view === it.k ? ' on' : '')}
              onClick={() => {
                setView(it.k);
                if (it.k === 'timeline') {
                  if (topicFilter) setTopicFilter(null);
                  if (catFilter) setCatFilter(null);
                }
              }}
            >
              <Icon name={it.icon} size={16} sw={1.6} />
              {it.t}
              {it.k === 'todo' && aiPendingTodos.length ? <span className="n">{aiPendingTodos.length}</span> : null}
              {it.k === 'privacy' && privateFrags.length ? <span className="n">{privateFrags.length}</span> : null}
            </span>
          ))}

        </nav>

        <div className="dk-side-sep" />
        <div className="dk-side-h">分类</div>
        {(Object.keys(CATS) as Category[]).map((k) => (
          <span
            key={k}
            className={'dk-cat' + (view === 'timeline' && catFilter === k ? ' on' : '')}
            style={{ cursor: 'pointer' }}
            onClick={() => toggleCategory(k)}
          >
            <i className="dot" style={{ background: `var(--cat-${k})` }} />
            {CATS[k].label}
            <span className="n">{counts[k]}</span>
          </span>
        ))}

        <span
          className={'dk-settings-link' + (settingsOpen ? ' on' : '')}
          onClick={() => setSettingsOpen(true)}
        >
          <Icon name="settings" size={15} sw={1.6} />
          设置
        </span>

        <div className="dk-streak">
          <div className="t">
            <Icon name="chart" size={14} />
            连续记录 {streak} 天
          </div>
          <div className="heat">
            {heat.dayTotals.map((v, i) => (
              <i
                key={i}
                style={{ background: HEAT_COLORS[v] }}
                title={`${fmtDate(heat.days[i].toISOString())}`}
              />
            ))}
          </div>
          <div className="d">近 14 天 · 桌面 / 手机 / 平板</div>
        </div>
      </aside>

      <main className={'dk-main workspace-main' + (view === 'timeline' ? '' : ' workspace-main--no-dock')}>
        {error && <div className="dk-error">{error}</div>}

        {view === 'timeline' && (
          <>
            <div className="dk-top workspace-topbar">
              <div className="topbar-title">
                <h1>GrainEver</h1>
                <div className="sub top-status">
                  <span className="num-mono">{normal.length}</span> 条碎片 · {loading ? '加载中…' : '已同步'}
                  <span
                    className={'sync-dot' + (syncOk ? ' on' : '')}
                    title={syncOk ? '实时同步已连接' : '离线缓存'}
                  />
                </div>
              </div>
              <div className="dk-searchpill" onClick={() => topSearchRef.current?.focus()}>
                <Icon name="search" size={16} />
                <input
                  ref={topSearchRef}
                  value={topQuery}
                  onChange={(e) => setTopQuery(e.target.value)}
                  placeholder="问问过去的自己…"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && topQuery.trim()) {
                      const q = topQuery.trim();
                      setTopQuery('');
                      setQuery(q);
                      void runSearch(q);
                      setView('search');
                    }
                    if (e.key === 'Escape') {
                      setTopQuery('');
                      topSearchRef.current?.blur();
                    }
                  }}
                />
                <span className="kbd-hint">⌘K</span>
              </div>
              <div className="topbar-actions">
                <button className="dk-icon-btn" title="唤出宠物（Alt+Space）" onClick={togglePet}>
                  <Icon name="spark" size={15} sw={1.6} />
                </button>
                <button
                  className={'dk-icon-btn' + (inspectorCollapsed ? '' : ' on')}
                  title={inspectorCollapsed ? '展开右侧检视栏' : '收起右侧检视栏'}
                  onClick={() => setInspectorCollapsed((v) => !v)}
                >
                  <Icon name="list" size={15} sw={1.6} />
                </button>
                <div
                  className={'dk-avatar' + (getToken() ? ' on' : '')}
                  title={me ? `${me.user.display_name || me.user.email || '已登录'} · 点击管理账户` : '点击登录'}
                  onClick={() => setAuthOpen(true)}
                >
                  {avatarNode()}
                </div>
              </div>
            </div>

            <div className="dk-cols">
              <div className="dk-left dk-scroll">
                <div className="dk-tl-h" style={{ marginTop: 0 }}>
                  <span className="t">
                    时间线{catFilter ? ' · ' + CATS[catFilter].label : ''}
                    {topicFilter ? ' · #' + topicFilter : ''}
                  </span>
                  {(topicFilter || catFilter) && (
                    <span
                      className="tag"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        setTopicFilter(null);
                        setCatFilter(null);
                      }}
                    >
                      清除筛选 ✕
                    </span>
                  )}
                  {olderGroups.length > 0 && (
                    <button className="tl-toggle" onClick={toggleAllDays}>
                      {allOlderOpen ? '折叠更早记录' : '展开全部记录'}
                    </button>
                  )}
                </div>
                <div className="tl-filter-row">
                  <span className="tl-filter-label">类型</span>
                  <div className="seg">
                    {KIND_TABS.map((tab) => (
                      <span
                        key={tab.k}
                        className={kindFilter === tab.v ? 'on' : ''}
                        onClick={() => setKindFilter(tab.v)}
                      >
                        {tab.k}
                      </span>
                    ))}
                  </div>
                </div>

                {grouped.map((g) => {
                  const open = isDayOpen(g.key);
                  const latest = g.items[0];
                  const d = new Date(latest.created_at);
                  const dateStr = fmtDate(latest.created_at);
                  const weekday = '日一二三四五六'[d.getDay()];
                  const dayCatCounts: Record<Category, number> = { proj: 0, think: 0, know: 0, todo: 0 };
                  for (const it of g.items) if (it.cat) dayCatCounts[it.cat]++;
                  const daySummary = latest.summary || latest.content;
                  return (
                    <div key={g.key} className={'tl-day' + (open ? ' open' : '')}>
                      <button
                        className="tl-dayhead day-header"
                        onClick={() =>
                          setExpandedDays((p) => ({ ...p, [g.key]: !open }))
                        }
                      >
                        <span className="day-date num-mono">{dateStr}</span>
                        <span className="day-meta">
                          {g.key === 'today' ? '今天' : g.key === 'yesterday' ? '昨天' : g.label.split(' · ')[0]}
                          {' · '}周{weekday}
                          {' · '}
                          <span className="num-mono">{g.items.length}</span> 条记录
                        </span>
                        <span className={'tl-chev' + (open ? ' open' : '')}>
                          <Icon name="chev" size={14} sw={2} />
                        </span>
                      </button>
                      {open && (
                        <div className="tl-daybody">
                          <div className="frag-rows">
                            {g.items.map((f) => (
                              <FragmentRow
                                key={f.id}
                                f={f}
                                fresh={f.id === freshId}
                                onOpen={() => setDetailId(f.id)}
                                onSetCat={(cat) => void changeCat(f, cat)}
                                onDelete={() => void removeFrag(f)}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {loading && !normal.length && (
                  <div className="dk-frags">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="frag-card dk-frag sk-card">
                        <div className="sk-line" style={{ width: '42%', height: 16 }} />
                        <div className="sk-line" style={{ width: '94%' }} />
                        <div className="sk-line" style={{ width: '68%' }} />
                      </div>
                    ))}
                  </div>
                )}
                {!loading && !timeline.length && (
                  <div className="dk-empty">
                    <span className="dk-empty-ic">
                      <Icon name="inbox" size={22} color="var(--ink-3)" />
                    </span>
                    <span className="dk-empty-title">这里还没有碎片</span>
                    <span className="dk-empty-sub">记一条试试，或者清除筛选条件</span>
                    <button
                      className="dk-empty-btn"
                      onClick={() => {
                        setKindFilter('all');
                        setTopicFilter(null);
                        setCatFilter(null);
                        focusCapture();
                      }}
                    >
                      记一条
                    </button>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {view === 'search' && (
          <>
            <div className="dk-top workspace-topbar">
              <div>
                <h1>智能检索</h1>
                <div className="sub">用平常说话的方式，问过去的自己</div>
              </div>
              <button className="dk-btn ghost" style={{ marginLeft: 'auto' }} onClick={() => setView('timeline')}>
                <Icon name="back" size={13} />
                返回时间线
              </button>
              <button
                className={'dk-icon-btn' + (inspectorCollapsed ? '' : ' on')}
                onClick={() => setInspectorCollapsed((v) => !v)}
                title={inspectorCollapsed ? '展开右侧检视栏' : '收起右侧检视栏'}
              >
                <Icon name="list" size={15} sw={1.6} />
              </button>
              <div className="dk-avatar" onClick={() => setAuthOpen(true)} style={{ cursor: 'pointer' }}>{avatarNode()}</div>
            </div>
            <div className="dk-cols">
              <div className="dk-left dk-scroll">
                <div className="dk-search-hero">
                  <div className="dk-query">
                    <Icon name="search" size={19} color="var(--pine)" />
                    <input
                      ref={searchRef}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void runSearch(query);
                      }}
                      placeholder="用平常说话的方式，问过去的事…"
                    />
                    <span className="kbd" onClick={() => void runSearch(query)}>
                      {searching ? '检索中…' : '回车'}
                    </span>
                  </div>
                  {topics.length > 0 && (
                    <div className="dk-query-hint">
                      试试：
                      {topics.slice(0, 4).map(([t]) => (
                        <span key={t} className="suggest" onClick={() => void runSearch(t)}>
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                  {aiStatus && (
                    <div className="dk-ai-status">
                      <span>问答：{aiStatus.llm ? 'LLM 已接入' : '模板回答（未配置 LLM）'}</span>
                      <span>· 语义检索：{aiStatus.embedding ? '已启用' : '未配置'}</span>
                    </div>
                  )}
                </div>

                {submitted && (
                  <>
                    <div className="dk-answer">
                      <div className="h">
                        <Icon name="spark" size={14} sw={1.6} />
                        拾穗的回答 · 基于你的原文
                        {answer && (
                          <span className="src-badge">
                            {answer.source === 'llm' ? 'AI 归纳' : '模板'} · {answer.semantic ? '语义+关键词' : '关键词'}
                            {(answer.memories ?? 0) > 0 ? ` · 参考 ${answer.memories} 条长期记忆` : ''}
                          </span>
                        )}
                      </div>
                      <p>{answer ? answer.text : searching ? '正在翻找你的碎片…' : ''}</p>
                    </div>

                    <div className="dk-hits-h">
                      命中碎片 · {filteredHits.length} 条
                    </div>
                    <div className="dk-filters-row">
                      <div className="filters">
                        {(['all', 'proj', 'think', 'know', 'todo'] as (Category | 'all')[]).map((k) => (
                          <span
                            key={k}
                            className={hitCat === k ? 'on' : ''}
                            onClick={() => setHitCat(k)}
                          >
                            {k === 'all' ? '全部归属' : CATS[k].label}
                          </span>
                        ))}
                      </div>
                      <div className="filters">
                        {KIND_TABS.map((tab) => (
                          <span
                            key={tab.k}
                            className={hitKind === tab.v ? 'on' : ''}
                            onClick={() => setHitKind(tab.v)}
                          >
                            {tab.k}
                          </span>
                        ))}
                      </div>
                      <div className="filters">
                        {([
                          ['all', '不限时间'],
                          ['7', '近 7 天'],
                          ['30', '近 30 天'],
                        ] as const).map(([v, label]) => (
                          <span
                            key={v}
                            className={hitRange === v ? 'on' : ''}
                            onClick={() => setHitRange(v)}
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="dk-hits">
                      {filteredHits.map((f) => (
                        <FragCard
                          key={f.id}
                          f={f}
                          highlight={submitted}
                          onOpen={() => {
                            setDetailId(f.id);
                            void api.recordFragmentOpen(f.id).catch(() => undefined);
                          }}
                          onSetCat={(cat) => void changeCat(f, cat)}
                          onDelete={() => void removeFrag(f)}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        )}

        {view === 'topics' && (
          <TopicsView fragments={normal} aiEnabled={!!aiStatus?.llm} avatarUrl={me?.user.avatar_url ?? null} displayName={me?.user.display_name ?? null} onOpenAuth={() => setAuthOpen(true)} onOpen={(f) => setDetailId(f.id)} />
        )}

        {view === 'todo' && (
          <>
            {pageTop('待办看板', 'AI 从碎片里识别时限与动作，确认后进入今日清单')}
            <div className="dk-scroll" style={{ flex: 1 }}>
              <div className="todo-wrap">
                {(() => {
                  const doneList = todos.filter((t) => t.done);
                  const openList = todos.filter((t) => !t.done);
                  const todayList = openList.filter((t) => !!t.due_label || !!t.due_at);
                  const aiPending = openList.filter((t) => !t.due_label && !t.due_at);
                  return (
                    <>
                      {aiPending.length > 0 && (
                        <div className="todo-triage-bar">
                          <span className="todo-triage-dot" />
                          <span>
                            AI 新发现 <b>{aiPending.length}</b> 条待办，等待确认
                          </span>
                          <button
                            onClick={() =>
                              document
                                .getElementById('todo-triage')
                                ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                            }
                          >
                            去确认
                          </button>
                        </div>
                      )}
                      <div className="todo-group">
                        <div className="todo-group-h">
                          <span className="zh">今日</span>
                          <span className="en">TODAY</span>
                          <span className="n">{todayList.length}</span>
                        </div>
                        <div className="todo-panel">
                          {todayList.map((t) => (
                            <div key={t.id} className="todo-row">
                              <span className="ck" onClick={() => void toggleTodo(t)}>
                                <Icon name="check" size={12} sw={2.4} />
                              </span>
                              <span className="t">{t.content}</span>
                              {t.cat && <CatChip cat={t.cat} topic={t.topic} />}
                              <span className="due">
                                {t.due_at
                                  ? `${fmtDate(t.due_at)} ${fmtTime(t.due_at)}`
                                  : t.due_label || '待办'}
                              </span>
                              <div className="row-btns">
                                <button className="todo-mini-btn" onClick={() => setDetailId(t.id)}>
                                  详情
                                </button>
                              </div>
                            </div>
                          ))}
                          {!todayList.length && (
                            <div className="todo-empty-hint">
                              今天清单是空的。可以在下面「待确认」里把 AI 发现的任务确认加入。
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="todo-group" id="todo-triage">
                        <div className="todo-group-h">
                          <span className="zh">待确认</span>
                          <span className="en">AI 发现</span>
                          <span className="n">{aiPending.length}</span>
                        </div>
                        <div className="todo-panel">
                          {aiPending.map((t) => (
                            <div key={t.id} className="todo-row">
                              <span className="ck" style={{ borderStyle: 'dashed', cursor: 'default' }} />
                              <span className="t">{t.content}</span>
                              <div className="row-btns">
                                <button
                                  className="todo-mini-btn primary"
                                  title="确认后加入今日清单"
                                  onClick={() => void confirmTodo(t)}
                                >
                                  确认加入
                                </button>
                                <button
                                  className="todo-mini-btn"
                                  title="这条只是想法，归回随想，不再作为待办"
                                  onClick={() => void changeCat(t, 'think')}
                                >
                                  仅作记录
                                </button>
                              </div>
                            </div>
                          ))}
                          {!aiPending.length && (
                            <div className="todo-empty-hint">AI 暂未发现需要确认的新任务。</div>
                          )}
                        </div>
                      </div>

                      <div className="todo-group">
                        <div
                          className={'todo-group-h collapsible' + (showDoneTodos ? ' open' : '')}
                          onClick={() => setShowDoneTodos((v) => !v)}
                        >
                          <span className="zh">已完成</span>
                          <span className="en">COMPLETED</span>
                          <span className="n">{doneList.length}</span>
                          <span className="chev">
                            <Icon name="chev" size={12} sw={2} />
                          </span>
                        </div>
                        {showDoneTodos && (
                          <div className="todo-panel">
                            {doneList.map((t) => (
                              <div key={t.id} className="todo-row done">
                                <span className="ck" onClick={() => void toggleTodo(t)}>
                                  <Icon name="check" size={12} sw={2.4} />
                                </span>
                                <span className="t">{t.content}</span>
                                <span className="due done">已完成</span>
                              </div>
                            ))}
                            {!doneList.length && <div className="todo-empty-hint">还没有已完成的待办。</div>}
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </>
        )}

        {view === 'calendar' && (
          <CalendarView
            fragments={normal}
            avatarUrl={me?.user.avatar_url ?? null}
            displayName={me?.user.display_name ?? null}
            onOpenAuth={() => setAuthOpen(true)}
            onOpenFragment={(f) => {
              setFragments((fs) => upsertLocal(fs, f));
              void cachePutFragment(f);
              setDetailReview(null);
              setDetailId(f.id);
            }}
            onToggleTodo={(t) => void toggleTodo(t)}
            focusRequest={calendarFocus}
          />
        )}

        {view === 'weekly' && (
          <WeeklyView
            me={me}
            onOpenAuth={() => setAuthOpen(true)}
            onOpenFragment={(id, review) => {
              setDetailReview(review ? { id, review } : null);
              setDetailId(id);
            }}
          />
        )}

        {view === 'privacy' && (
          <>
            {pageTop('隐私', '敏感内容只留在这里：不进入时间线、AI 与报告')}
            <PrivacyView
              fragments={active}
              onOpen={(f) => {
                setDetailReview(null);
                setDetailId(f.id);
              }}
              onChanged={() => void reload()}
            />
          </>
        )}

      </main>

      {showInspector && <aside className="rail-right">{rail}</aside>}

      {(() => {
        const detail = detailId ? fragments.find((x) => x.id === detailId) : null;
        if (!detail) return null;
        return (
          <FragmentDrawer
            f={detail}
            review={detailReview?.id === detail.id ? detailReview.review : null}
            onClose={() => {
              setDetailId(null);
              setDetailReview(null);
            }}
            onSetCat={(cat) => void changeCat(detail, cat)}
            onEdit={(text) => editFragment(detail, text)}
            onSetDueAt={(iso) => setTodoDueAt(detail, iso)}
            onTogglePrivate={() => void togglePrivate(detail)}
            onToggleDone={() => void toggleTodo(detail)}
            onDelete={() => {
              setDetailId(null);
              void removeFrag(detail);
            }}
          />
        );
      })()}

      {view === 'timeline' && (
        <CaptureBar onCreate={handleCaptureCreate} onError={(msg) => setError(msg)} />
      )}

      {paletteOpen && (
        <CommandPalette
          actions={paletteActions}
          onSearch={(q) => {
            setPaletteOpen(false);
            setView('search');
            setQuery(q);
            void runSearch(q);
          }}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsView
          fragments={active}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            api
              .aiStatus()
              .then(setAiStatus)
              .catch(() => undefined);
            void reload();
          }}
        />
      )}

      {authOpen && (
        <AuthModal
          me={me}
          onClose={() => setAuthOpen(false)}
          onChanged={(info) => {
            setMe(info);
            setAuthVersion((v) => v + 1);
            setFragments([]);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function WeeklyView({
  me,
  onOpenAuth,
  onOpenFragment,
}: {
  me: MeResponse | null;
  onOpenAuth: () => void;
  onOpenFragment: (id: string, review?: ReviewDigest | null) => void;
}) {
  const [reportType, setReportType] = useState<'daily' | 'weekly'>('daily');
  const [reports, setReports] = useState<WeeklyReport[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pushResults, setPushResults] = useState<PushResult[]>([]);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  const pad = (n: number) => String(n).padStart(2, '0');
  const fmtDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  // 日报：报告的是「昨天」的完整一天；周报：本周一
  const yesterdayStr = fmtDateStr(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1));
  const mondayStr = (() => {
    const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    return fmtDateStr(mon);
  })();
  const currentStart = reportType === 'daily' ? yesterdayStr : mondayStr;

  // 仅加载已有报告，不在打开页面时即时调用模型生成（由定时任务或手动按钮触发）
  const load = async (type: 'daily' | 'weekly') => {
    setLoading(true);
    try {
      const list = (await api.listReports(type)).filter((r) => (r.period_type ?? 'weekly') === type);
      setReports(list);
      const cur = list.find((r) => r.week_start === currentStart);
      setSelectedId(cur?.id ?? list[0]?.id ?? null);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载报告失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedId(null);
    setPushResults([]);
    void load(reportType);
  }, [reportType]);


  const regenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setErr('');
    try {
      // 日报生成「昨天」的完整日报；周报生成本周周报
      if (reportType === 'daily') await api.generateReport('daily', yesterdayStr);
      else await api.generateReport('weekly');
      await load(reportType);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成失败');
      setGenerating(false);
    }
  };

  const selected = reports.find((r) => r.id === selectedId) ?? null;
  const isLlm = selected?.summary?.digest_source === 'llm';
  const isDailyReport = (selected?.period_type ?? reportType) === 'daily';

  const pushReport = async () => {
    if (!selected || pushing) return;
    setErr('');
    setPushing(true);
    setPushResults([]);
    try {
      // 推送到「设置 → 报告推送」里启用且已配置的所有通道
      const res = await api.pushWeeklyReport(selected.id);
      setPushResults(res.results);
      if (!res.results.length) {
        setErr('没有可用的推送通道：请到「设置 → 报告推送」配置并启用至少一个通道');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '推送失败');
    } finally {
      setPushing(false);
    }
  };

  const copyShare = async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(`${getApiBase()}/r/${selected.id}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 忽略 */
    }
  };

  const periodText = selected
    ? isDailyReport
      ? selected.week_start
      : `${selected.week_start} ~ ${selected.week_end}`
    : reportType === 'daily'
      ? '每天一份当日沉淀报告'
      : '每周一份本周沉淀报告';

  const weekdayLabel = (d: string) => '周' + '日一二三四五六'[new Date(`${d}T00:00:00`).getDay()];
  const weekNumOf = (d: string) => {
    const dt = new Date(`${d}T00:00:00`);
    const t = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
    const dayNum = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((Number(t) - Number(yearStart)) / 86400000 + 1) / 7);
  };
  const monthGroups: { ym: string; items: WeeklyReport[] }[] = [];
  for (const r of reports) {
    const ym = r.week_start.slice(0, 7);
    let g = monthGroups.find((x) => x.ym === ym);
    if (!g) {
      g = { ym, items: [] };
      monthGroups.push(g);
    }
    g.items.push(r);
  }

  return (
    <>
      <div className="dk-top" style={{ paddingBottom: 12 }}>
        <div>
          <h1>报告</h1>
          <div className="sub">
            {selected
              ? `${periodText} · 生成于 ${fmtDate(selected.generated_at)} ${fmtTime(selected.generated_at)}`
              : '自动汇总本期碎片 · 生成刊物式沉淀报告'}
          </div>
        </div>

        <div className="report-tabs" style={{ marginLeft: 'auto' }}>
          <span className={reportType === 'daily' ? 'on' : ''} onClick={() => setReportType('daily')}>
            日报
          </span>
          <span className={reportType === 'weekly' ? 'on' : ''} onClick={() => setReportType('weekly')}>
            周报
          </span>
        </div>

        <button
          className="dk-btn ghost"
          disabled={!selected || pushing}
          onClick={() => void pushReport()}
          title="推送到设置里已启用且已配置的平台"
        >
          <Icon name="send" size={13} sw={1.8} />
          {pushing ? '推送中…' : '推送到平台'}
        </button>
        <button className="dk-btn ghost" disabled={generating} onClick={() => void regenerate()}>
          <Icon name="refresh" size={13} sw={1.9} />
          {generating ? '生成中…' : reportType === 'daily' ? '生成昨日日报' : '生成本周周报'}
        </button>
        <div className="dk-avatar" onClick={onOpenAuth} style={{ cursor: 'pointer' }} title={me ? '管理账户' : '点击登录'}>{me?.user.avatar_url ? <img className="dk-avatar-img" src={fileUrl(me.user.avatar_url)} alt="头像" /> : (me?.user.display_name || '拾').slice(0, 1)}</div>
      </div>

      {err && <div className="dk-error">{err}</div>}

      <div className="report-body">
        <aside className="report-timeline">
          <div className="rt-head">
            <span>{reportType === 'daily' ? '日报时间线' : '周报时间线'}</span>
            <em>{reports.length} 份</em>
          </div>
          <div className="rt-list">
            {loading && !reports.length && <div className="rt-empty">加载中…</div>}
            {!loading && !reports.length && (
              <div className="rt-empty">还没有{reportType === 'daily' ? '日报' : '周报'}</div>
            )}
            {monthGroups.map((g) => (
              <div key={g.ym} className="rt-group">
                <div className="rt-month">
                  {g.ym.slice(0, 4)} 年 {Number(g.ym.slice(5, 7))} 月
                </div>
                <div className="rt-items">
                  {g.items.map((r) => {
                    const on = r.id === selectedId;
                    const isCur = r.week_start === currentStart;
                    return (
                      <button
                        key={r.id}
                        className={'rt-item' + (on ? ' on' : '')}
                        onClick={() => setSelectedId(r.id)}
                      >
                        <span className="rt-card">
                          {reportType === 'daily' ? (
                            <span className="rt-row">
                              <span className="rt-day">{Number(r.week_start.slice(8, 10))}</span>
                              <span className="rt-daymeta">
                                <b>{weekdayLabel(r.week_start)}</b>
                                <i>日报</i>
                              </span>
                              {isCur && <em className="rt-badge">昨日</em>}
                            </span>
                          ) : (
                            <span className="rt-row">
                              <span className="rt-week">W{weekNumOf(r.week_start)}</span>
                              <span className="rt-daymeta">
                                <b>
                                  {fmtDate(r.week_start)} – {fmtDate(r.week_end)}
                                </b>
                                <i>周报</i>
                              </span>
                              {isCur && <em className="rt-badge">本周</em>}
                            </span>
                          )}
                          <span className="rt-foot">
                            {fmtDate(r.generated_at)} {fmtTime(r.generated_at)} 生成
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        <div className="report-main">
          {pushResults.length > 0 && (
            <div className="report-push-results">
              {pushResults.map((r) => (
                <span key={r.channel} className={'push-chip' + (r.ok ? ' ok' : ' err')}>
                  {r.ok ? '✓' : '✗'} {CHANNEL_LABEL[r.channel] ?? r.channel}：{r.detail}
                </span>
              ))}
            </div>
          )}

          <div className="dk-scroll report-scroll">
            {loading ? (
              <div className="report-skel">
                <div className="sk-line" style={{ width: 220, height: 26 }} />
                <div className="sk-line" style={{ width: '100%', height: 120, marginTop: 16 }} />
                <div className="sk-line" style={{ width: '100%', height: 160 }} />
              </div>
            ) : !selected ? (
              <div className="dk-empty">
                <span className="dk-empty-ic">
                  <Icon name="chart" size={22} color="var(--ink-3)" />
                </span>
                <span className="dk-empty-title">还没有{reportType === 'daily' ? '日报' : '周报'}</span>
                <span className="dk-empty-sub">
                  {reportType === 'daily'
                    ? '每日报告会在次日上午 06:00 自动生成（可在设置里改时间）；也可以现在手动生成昨天的日报'
                    : '点右上角可立即生成本周报告，或在设置里开启每周自动生成'}
                </span>
                <button className="dk-empty-btn" onClick={() => void regenerate()}>
                  {reportType === 'daily' ? '生成昨日日报' : '生成本周报告'}
                </button>
              </div>
            ) : (
              <>
                <ReportPoster report={selected} />
                <div className="report-foot">
                  <span className={'report-src' + (isLlm ? ' ai' : '')}>
                    <i />
                    {isLlm ? 'AI 生成报告' : '规则汇总报告'}
                  </span>
                  <span className="report-share">
                    分享链接：
                    <code>
                      {getApiBase()}/r/{selected.id}
                    </code>
                    <button onClick={() => void copyShare()}>{copied ? '已复制' : '复制'}</button>
                  </span>
                </div>
                {isDailyReport && <ReviewCard onOpen={onOpenFragment} />}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function daysAgo(iso: string) {
  const diff = Math.floor((Date.now() - +new Date(iso)) / 86400000);
  if (diff <= 0) return '今天';
  if (diff < 30) return `${diff} 天前`;
  return `${Math.floor(diff / 30)} 个月前`;
}
