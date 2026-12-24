import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { CATS, type Category, type Fragment, type FragmentKind } from '@grainever/core';
import { api, ApiError, clearPrivacyToken, connectSync, fileUrl, getApiBase, getToken, setDeviceId, setToken, type AiStatus, type MeResponse, type PushChannel, type PushResult, type Project, type ProjectSearchHit, type CalendarEventSearchHit, type ProjectSummary, type PushSettings, type ReviewDigest, type SyncMessage, type WeeklyReport } from '../lib/api';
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
import { MiniSelect } from '../components/MiniSelect';
import ProjectManager from '../components/ProjectManager';
import DiaryView from '../components/DiaryView';
import PrivacyLockGate from '../components/PrivacyLockGate';
import { defaultShortcuts, loadShortcuts, matchesShortcut, shortcutLabel, toTauriShortcut, type ShortcutMap } from '../lib/shortcuts';

type View = 'timeline' | 'search' | 'topics' | 'diary' | 'calendar' | 'weekly' | 'privacy';

const PRIMARY_NAV: { k: View; icon: IconName; t: string }[] = [
  { k: 'timeline', icon: 'fragments', t: '碎片' },
  { k: 'calendar', icon: 'calendar', t: '日历' },
  { k: 'topics', icon: 'tag', t: '主题' },
  { k: 'weekly', icon: 'chart', t: '报告' },
];

const KIND_TABS: { k: string; v: FragmentKind | 'all' }[] = [
  { k: '全部', v: 'all' },
  { k: '语音', v: 'voice' },
  { k: '文字', v: 'text' },
  { k: '图片', v: 'image' },
  { k: '链接', v: 'link' },
];

const HEAT_COLORS = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)'];
type ProjectSuggestion = { project_id: string; name: string; reason?: string };

function cleanChatText(text: string) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,4}\s*/gm, '')
    .replace(/`([^`]+)`/g, '$1');
}

type ProjectChatMessage = {
  role: 'user' | 'assistant';
  text: string;
  sources?: Fragment[];
  source?: string;
};

function getProjectSuggestion(f: Fragment): ProjectSuggestion | null {
  if (f.project_id) return null;
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const raw = meta.project_suggestion;
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.project_id !== 'string' || typeof s.name !== 'string') return null;
  return {
    project_id: s.project_id,
    name: s.name,
    reason: typeof s.reason === 'string' ? s.reason : undefined,
  };
}


const CHANNEL_LABEL: Record<string, string> = { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信', email: '邮箱' };

const HEAT_DAYS = 7;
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
 * 近 7 天记录热力：每列代表一天（左旧右新，最右是今天），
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
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const cur = new Date();
  // 今天还没记录时，连续天数从昨天往前算；否则从今天开始算
  if (!days.has(dayKey(cur))) cur.setDate(cur.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(cur))) {
    streak += 1;
    cur.setDate(cur.getDate() - 1);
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
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [diaryFocusDay, setDiaryFocusDay] = useState<string | null>(null);
  const [privacyUnlocked, setPrivacyUnlocked] = useState(false);
  const [privacyNavOpen, setPrivacyNavOpen] = useState(() => {
    try {
      return localStorage.getItem('grainever-privacy-nav-open-v2') === '1';
    } catch {
      return true;
    }
  });
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => loadShortcuts());
  const [diaryEntryEnabled, setDiaryEntryEnabled] = useState(true);
  const [projectSummary, setProjectSummary] = useState<ProjectSummary | null>(null);
  const [projectSummaryLoading, setProjectSummaryLoading] = useState(false);
  const [projectSummaryErr, setProjectSummaryErr] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchProject, setBatchProject] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [projectManagerOpen, setProjectManagerOpen] = useState(false);
  const [projectManagerFocus, setProjectManagerFocus] = useState<string | null>(null);
  const [projectChats, setProjectChats] = useState<Record<string, ProjectChatMessage[]>>({});
  const [projectChatInput, setProjectChatInput] = useState('');
  const [projectChatBusy, setProjectChatBusy] = useState(false);
  const [projectChatErr, setProjectChatErr] = useState('');
  const [projectChatCollapsed, setProjectChatCollapsed] = useState(false);
  const [projectChatLoading, setProjectChatLoading] = useState(false);
  const [projectChatClearConfirm, setProjectChatClearConfirm] = useState(false);
  const projectChatEndRef = useRef<HTMLDivElement>(null);
  const [topicFilter, setTopicFilter] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [hits, setHits] = useState<Fragment[]>([]);
  const [projectHits, setProjectHits] = useState<ProjectSearchHit[]>([]);
  const [eventHits, setEventHits] = useState<CalendarEventSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [hitCat, setHitCat] = useState<Category | 'all'>('all');
  const [answer, setAnswer] = useState<{ text: string; source: string; semantic: boolean; memories?: number } | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);

  const [topicSel, setTopicSel] = useState<string | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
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

  const refreshProjects = () =>
    api
      .listProjects()
      .then(setProjects)
      .catch(() => undefined);

  const handleProjectsChanged = async () => {
    const list = await api.listProjects().catch(() => projects);
    setProjects(list);
    if (projectFilter && !list.some((p) => p.id === projectFilter)) {
      setProjectFilter(null);
    }
    await reload();
  };

  const reload = async () => {
    try {
      const list = await api.listFragments();
      applyList(list);
      setError('');
      void cacheReplaceFragments(list.filter((f) => !f.is_private));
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
      void refreshProjects();
      void flushOutbox();
    })();
    api
      .aiStatus()
      .then(setAiStatus)
      .catch(() => undefined);
    api
      .getDiarySettings()
      .then((s) => setDiaryEntryEnabled(s.calendar_entry))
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

  // 打开命令面板（默认 ⌘K / Ctrl+K，可在设置中自定义）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matchesShortcut(e, shortcuts.commandPalette)) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts.commandPalette]);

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
  const todayRailTodos = todos
    .filter((t) => {
      if (t.done || !t.due_at) return false;
      const due = new Date(t.due_at).getTime();
      const now = new Date();
      const endToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
      return due < endToday;
    })
    .slice()
    .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());

  const projectSuggestions = useMemo(
    () =>
      normal.filter((f) => {
        const s = getProjectSuggestion(f);
        return !!s && projects.some((p) => p.id === s.project_id);
      }),
    [normal, projects],
  );
  const rankedProjects = useMemo(() => {
    const stats = new Map<string, { latest: number; count: number }>();
    for (const f of normal) {
      if (!f.project_id) continue;
      const cur = stats.get(f.project_id) ?? { latest: 0, count: 0 };
      const t = Math.max(
        new Date(f.updated_at).getTime() || 0,
        new Date(f.created_at).getTime() || 0,
      );
      cur.latest = Math.max(cur.latest, t);
      cur.count += 1;
      stats.set(f.project_id, cur);
    }
    return [...projects].sort((a, b) => {
      const sa = stats.get(a.id);
      const sb = stats.get(b.id);
      const la = sa?.latest || new Date(a.created_at).getTime() || 0;
      const lb = sb?.latest || new Date(b.created_at).getTime() || 0;
      if (la !== lb) return lb - la;
      const ca = sa?.count ?? 0;
      const cb = sb?.count ?? 0;
      if (ca !== cb) return cb - ca;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [projects, normal]);
  const heat = useMemo(() => heat14BySlot(active), [active]);
  const streak = useMemo(() => streakDays(active), [active]);

  const timeline = useMemo(
    () =>
      normal.filter(
        (f) =>
          (kindFilter === 'all' || f.kind === kindFilter) &&
          (!catFilter || f.cat === catFilter) &&
          (!topicFilter || f.topic === topicFilter) &&
          (!projectFilter || f.project_id === projectFilter),
      ),
    [normal, kindFilter, catFilter, topicFilter, projectFilter],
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
    setProjectHits([]);
    setEventHits([]);
    try {
      const res = await api.ask(text);
      setHits(res.hits);
      setProjectHits(res.projects ?? []);
      setEventHits(res.events ?? []);
      setAnswer({ text: res.answer, source: res.answer_source, semantic: res.semantic, memories: res.memories_used ?? 0 });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '检索失败');
      setHits([]);
      setProjectHits([]);
      setEventHits([]);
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
        setView('timeline');
        setCatFilter('todo');
        setTopicFilter(null);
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

  const patchFragmentMeta = async (
    f: Fragment,
    patch: { project_id?: string | null; topic?: string; tags?: string[] },
  ) => {
    const optimistic: Fragment = {
      ...f,
      ...patch,
      meta: { ...(f.meta ?? {}), pendingUpdate: true },
    };
    setFragments((fs) => upsertLocal(fs, optimistic));
    try {
      const updated = await api.updateFragment(f.id, {
        ...patch,
        base_updated_at: f.updated_at,
      });
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      if (isNetworkError(e)) {
        void cachePutFragment(optimistic);
        await enqueueOutbox('update', {
          id: f.id,
          patch,
          base_updated_at: f.updated_at,
          local: optimistic,
        });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        await handleUpdateConflict(e, optimistic);
        return;
      }
      setFragments((fs) => upsertLocal(fs, f));
      setError(e instanceof Error ? e.message : '保存失败');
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

  const loadProjectSummary = async (refresh: boolean) => {
    if (!projectFilter) return;
    setProjectSummaryLoading(true);
    setProjectSummaryErr('');
    try {
      const res = await api.getProjectSummary(projectFilter, refresh);
      setProjectSummary(res);
    } catch (e) {
      setProjectSummaryErr(e instanceof Error ? e.message : '项目摘要加载失败');
    } finally {
      setProjectSummaryLoading(false);
    }
  };

  useEffect(() => {
    if (!projectFilter) {
      setProjectSummary(null);
      setProjectSummaryErr('');
      return;
    }
    void loadProjectSummary(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectFilter]);

  const projectChatMessages = projectFilter ? projectChats[projectFilter] ?? [] : [];

  useEffect(() => {
    setProjectChatInput('');
    setProjectChatErr('');
    setProjectChatCollapsed(false);
    setProjectChatClearConfirm(false);
  }, [projectFilter]);

  useEffect(() => {
    if (!projectFilter) {
      setProjectChatLoading(false);
      return;
    }
    const pid = projectFilter;
    let cancelled = false;
    setProjectChatLoading(true);
    api
      .listProjectChat(pid)
      .then((rows) => {
        if (cancelled) return;
        const messages: ProjectChatMessage[] = rows.map((r) => ({
          role: r.role === 'assistant' ? 'assistant' : 'user',
          text: r.content,
          sources: Array.isArray(r.sources) ? r.sources : [],
          source: r.answer_source ?? undefined,
        }));
        setProjectChats((prev) => ({ ...prev, [pid]: messages }));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setProjectChatLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectFilter]);

  const clearProjectChat = async () => {
    const pid = projectFilter;
    if (!pid || projectChatBusy) return;
    if (!projectChatClearConfirm) {
      setProjectChatClearConfirm(true);
      window.setTimeout(() => setProjectChatClearConfirm(false), 3000);
      return;
    }
    try {
      await api.clearProjectChat(pid);
      setProjectChats((prev) => ({ ...prev, [pid]: [] }));
      setProjectChatClearConfirm(false);
      setProjectChatErr('');
    } catch (e) {
      setProjectChatErr(e instanceof Error ? e.message : '清空历史失败');
    }
  };

  useEffect(() => {
    projectChatEndRef.current?.scrollIntoView({ block: 'end' });
  }, [projectFilter, projectChatBusy, projectChatMessages.length]);

  const sendProjectQuestion = async (preset?: string) => {
    const pid = projectFilter;
    const q = (preset ?? projectChatInput).trim();
    if (!pid || !q || projectChatBusy || projectChatLoading) return;
    setProjectChatInput('');
    setProjectChatErr('');
    setProjectChatBusy(true);
    setProjectChats((prev) => ({
      ...prev,
      [pid]: [...(prev[pid] ?? []), { role: 'user', text: q }],
    }));
    try {
      const res = await api.ask(q, pid);
      setProjectChats((prev) => ({
        ...prev,
        [pid]: [
          ...(prev[pid] ?? []),
          {
            role: 'assistant',
            text: res.answer,
            sources: res.hits?.slice(0, 4) ?? [],
            source: res.answer_source,
          },
        ],
      }));
    } catch (e) {
      setProjectChatErr(e instanceof Error ? e.message : '项目问答失败');
    } finally {
      setProjectChatBusy(false);
    }
  };

  useEffect(() => {
    if (!batchMode) return;
    const ids = new Set(timeline.map((f) => f.id));
    setBatchSelected((prev) => {
      const next = new Set<string>();
      prev.forEach((id) => {
        if (ids.has(id)) next.add(id);
      });
      return next;
    });
  }, [batchMode, timeline]);

  const toggleBatchSelect = (id: string) => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitBatch = () => {
    setBatchMode(false);
    setBatchSelected(new Set());
    setBatchProject('');
  };

  const assignBatchProject = async () => {
    if (!batchProject || !batchSelected.size || batchBusy) return;
    setBatchBusy(true);
    const targets = normal.filter((f) => batchSelected.has(f.id));
    const results = await Promise.allSettled(
      targets.map((f) =>
        api.updateFragment(f.id, {
          project_id: batchProject,
          base_updated_at: f.updated_at,
        }),
      ),
    );
    const updated: Fragment[] = [];
    let failed = 0;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        updated.push(r.value);
        void cachePutFragment(r.value);
      } else {
        failed += 1;
      }
    }
    if (updated.length) {
      setFragments((prev) => updated.reduce((fs, u) => upsertLocal(fs, u), prev));
    }
    if (failed > 0) {
      setError(`有 ${failed} 条归入失败，已重新同步`);
      await reload();
    } else {
      exitBatch();
    }
    setBatchBusy(false);
    void refreshProjects();
  };

  const dismissProjectSuggestion = async (f: Fragment) => {
    try {
      const updated = await api.dismissProjectSuggestion(f.id);
      setFragments((fs) => upsertLocal(fs, updated));
      void cachePutFragment(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : '忽略建议失败');
    }
  };

  const filteredHits = hits.filter((h) => {
    if (hitCat !== 'all' && h.cat !== hitCat) return false;
    if (hitKind !== 'all' && h.kind !== hitKind) return false;
    if (hitRange !== 'all') {
      const days = hitRange === '7' ? 7 : 30;
      if (+new Date(h.created_at) < Date.now() - days * 86400000) return false;
    }
    return true;
  });

  const reviewCardNode = (
    <ReviewCard
      onOpen={(id, review) => {
        setDetailReview(review ? { id, review } : null);
        setDetailId(id);
      }}
    />
  );

  const rail = (
    <div className="inspector">
      {normal.length === 0 ? (
        <>
          {reviewCardNode}
        <div className="inspector-section">
          <div className="inspector-h">
            <span className="zh">开始使用</span>
            <span className="en">GET STARTED</span>
          </div>
          <ol className="inspector-guide">
            <li>点顶部「记一条」或按 {shortcutLabel(shortcuts.pet)} 让宠物帮你记</li>
            <li>AI 会自动生成摘要、归属、标签与待办</li>
            <li>记录多了之后，这里会出现主题索引，左下角会显示记录热力</li>
          </ol>
        </div>
        </>
      ) : (
        <>
          {/* 待确认 */}
          {aiPendingTodos.length > 0 && (
            <div className="inspector-section inspector-todos inspector-triage">
              <div className="inspector-h">
                <span className="zh">待确认</span>
                <span className="en">AI TRIAGE</span>
                <span className="n">{aiPendingTodos.length}</span>
              </div>
              {aiPendingTodos.map((t) => (
                <div className="insp-triage-row" key={t.id}>
                  <span className="insp-triage-dot" />
                  <button
                    type="button"
                    className="insp-triage-text"
                    onClick={() => setDetailId(t.id)}
                    title="查看详情"
                  >
                    {t.content}
                  </button>
                  <span className="insp-triage-actions">
                    <button
                      type="button"
                      className="insp-mini-btn primary"
                      onClick={() => void confirmTodo(t)}
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      className="insp-mini-btn ghost"
                      onClick={() => void changeCat(t, 'think')}
                    >
                      仅记录
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 项目建议 */}
          {projectSuggestions.length > 0 && (
            <div className="inspector-section inspector-todos inspector-suggest">
              <div className="inspector-h">
                <span className="zh">项目建议</span>
                <span className="en">PROJECT</span>
                <span className="n">{projectSuggestions.length}</span>
              </div>
              {projectSuggestions.slice(0, 4).map((f) => {
                const s = getProjectSuggestion(f)!;
                const proj = projects.find((p) => p.id === s.project_id);
                return (
                  <div className="insp-suggest-row" key={f.id}>
                    <button
                      type="button"
                      className="insp-suggest-text"
                      onClick={() => setDetailId(f.id)}
                      title="查看详情"
                    >
                      {f.summary || f.content}
                    </button>
                    <div className="insp-suggest-meta">
                      <span className="insp-suggest-target">
                        <i className="dot" style={{ background: proj?.color ?? 'var(--pine)' }} />→{' '}
                        {s.name}
                      </span>
                      {s.reason && <span className="insp-suggest-reason">{s.reason}</span>}
                    </div>
                    <span className="insp-triage-actions">
                      <button
                        type="button"
                        className="insp-mini-btn primary"
                        onClick={() => void patchFragmentMeta(f, { project_id: s.project_id })}
                      >
                        归入
                      </button>
                      <button
                        type="button"
                        className="insp-mini-btn ghost"
                        onClick={() => void dismissProjectSuggestion(f)}
                      >
                        忽略
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* 待办 */}
          {todayRailTodos.length > 0 && (
            <div className="inspector-section inspector-todos">
              <div className="inspector-h">
                <span className="zh">待办</span>
                <span className="en">TODO</span>
                <span
                  className="more clickable"
                  onClick={() => {
                    setView('timeline');
                    setCatFilter('todo');
                    setTopicFilter(null);
                  }}
                >
                  全部
                  <Icon name="chev" size={11} />
                </span>
              </div>
              {todayRailTodos.map((t) => (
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

          {reviewCardNode}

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

          {normal.length > 0 && normal.length < 8 && (
            <div className="inspector-section">
              <div className="inspector-h">
                <span className="zh">提示</span>
                <span className="en">HINT</span>
              </div>
              <div className="inspector-note">
                到期待办会自动出现在这里，也可以点击分类里的「待办」查看全部。左下角会显示近 7 天记录热力。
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
    { id: 'capture', icon: 'pen', label: '记一条碎片', hint: '输入框', run: () => { setView('timeline'); setProjectFilter(null); setCatFilter(null); setTopicFilter(null); window.setTimeout(focusCapture, 60); } },
    { id: 'timeline', icon: 'fragments', label: '打开碎片', run: () => setView('timeline') },
    { id: 'todo', icon: 'check', label: '查看待办', run: () => { setView('timeline'); setCatFilter('todo'); setTopicFilter(null); } },
    { id: 'topics', icon: 'tag', label: '打开主题', run: () => setView('topics') },
    { id: 'calendar', icon: 'calendar', label: '打开日历', run: () => setView('calendar') },
    { id: 'diary', icon: 'book', label: '打开日记', run: () => setView('diary') },
    { id: 'reports', icon: 'chart', label: '打开报告', run: () => setView('weekly') },
    { id: 'privacy', icon: 'lock', label: '打开隐私', run: () => setView('privacy') },
    { id: 'settings', icon: 'settings', label: '打开设置', run: () => setSettingsOpen(true) },
    { id: 'pet', icon: 'spark', label: '唤出 / 隐藏桌面宠物', hint: shortcutLabel(shortcuts.pet), run: () => togglePet() },
  ];

  const handleCaptureCreate = (f: Fragment) => {
    void refreshProjects();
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

  useEffect(() => {
    if (view === 'diary' || view === 'privacy') return;
    if (privacyUnlocked) {
      setPrivacyUnlocked(false);
      clearPrivacyToken();
      void reload();
    }
  }, [view, privacyUnlocked]);

  useEffect(() => {
    if (privacyUnlocked) void reload();
  }, [privacyUnlocked]);

  const lockPrivacySession = () => {
    setPrivacyUnlocked(false);
    clearPrivacyToken();
    void reload();
  };
  useEffect(() => {
    const sync = () => setShortcuts(loadShortcuts());
    window.addEventListener('grainever-shortcuts-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('grainever-shortcuts-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    const saved = loadShortcuts();
    if (saved.pet !== defaultShortcuts().pet) {
      void invoke('set_pet_global_shortcut', { shortcut: toTauriShortcut(saved.pet) }).catch(
        () => undefined,
      );
    }
  }, []);


  const togglePrivacyNav = () => {
    setPrivacyNavOpen((v) => {
      const next = !v;
      try {
        localStorage.setItem('grainever-privacy-nav-open-v2', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const showInspector =
    ((view === 'timeline' && !projectFilter) || view === 'search') && !inspectorCollapsed;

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
                  if (projectFilter) setProjectFilter(null);
                }
              }}
            >
              <Icon name={it.icon} size={16} sw={1.6} />
              {it.t}
            </span>
          ))}

          <div className={'dk-nav-group' + (privacyNavOpen ? ' open' : '')}>
            <button type="button" className="dk-nav-parent" onClick={togglePrivacyNav}>
              <Icon name="lock" size={16} sw={1.6} />
              隐私
              <span className="chev">
                <Icon name="chev" size={12} sw={2} />
              </span>
            </button>
            {privacyNavOpen && (
              <div className="dk-nav-children">
                <span
                  className={'it' + (view === 'privacy' ? ' on' : '')}
                  onClick={() => setView('privacy')}
                >
                  <Icon name="fragments" size={15} sw={1.6} />
                  碎片
                  {privateFrags.length ? <span className="n">{privateFrags.length}</span> : null}
                </span>
                <span
                  className={'it' + (view === 'diary' ? ' on' : '')}
                  onClick={() => setView('diary')}
                >
                  <Icon name="book" size={15} sw={1.6} />
                  日记
                </span>
              </div>
            )}
          </div>
        </nav>

        <span
          className={'dk-settings-link' + (settingsOpen ? ' on' : '')}
          onClick={() => setSettingsOpen(true)}
        >
          <Icon name="settings" size={15} sw={1.6} />
          设置
        </span>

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

        <div className="dk-side-sep" />
        <div className="dk-side-h dk-projects-h">
          <span>项目</span>
          <button
            type="button"
            className="dk-side-manage"
            onClick={() => {
              setProjectManagerFocus(projectFilter);
              setProjectManagerOpen(true);
            }}
          >
            管理
          </button>
        </div>
        {projects.length === 0 ? (
          <div className="dk-projects-empty">输入 /项目名 创建</div>
        ) : (
          rankedProjects.slice(0, 5).map((p) => {
            const n = normal.filter((f) => f.project_id === p.id).length;
            return (
              <span
                key={p.id}
                className={
                  'dk-project' +
                  (view === 'timeline' && projectFilter === p.id ? ' on' : '')
                }
                onClick={() => {
                  setProjectFilter((cur) => (cur === p.id ? null : p.id));
                  setCatFilter(null);
                  setTopicFilter(null);
                  setKindFilter('all');
                  if (batchMode) exitBatch();
                  setView('timeline');
                }}
              >
                <i className="dot" style={{ background: p.color }} />
                <span className="name">{p.name}</span>
                <span className="n">{n}</span>
              </span>
            );
          })
        )}
        {projects.length > 5 && (
          <button
            type="button"
            className="dk-projects-more"
            onClick={() => {
              setProjectManagerFocus(projectFilter);
              setProjectManagerOpen(true);
            }}
          >
            还有 {projects.length - 5} 个项目 · 查看全部
          </button>
        )}

        <div className="dk-streak">
          <div className="t">
            <Icon name="chart" size={14} />
            连续记录 {streak} 天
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
      </aside>

      <main className={'dk-main workspace-main' + (view === 'timeline' && !projectFilter ? '' : ' workspace-main--no-dock')}>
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
                <span className="kbd-hint">{shortcutLabel(shortcuts.commandPalette)}</span>
              </div>
              <div className="topbar-actions">
                <button className="dk-icon-btn" title={`唤出宠物（${shortcutLabel(shortcuts.pet)}）`} onClick={togglePet}>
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
                    碎片
                    {projectFilter
                      ? ' · ' + (projects.find((p) => p.id === projectFilter)?.name ?? '项目')
                      : ''}
                    {catFilter ? ' · ' + CATS[catFilter].label : ''}
                    {topicFilter ? ' · #' + topicFilter : ''}
                  </span>
                  {(topicFilter || catFilter || projectFilter) && (
                    <span
                      className="tag"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        setTopicFilter(null);
                        setCatFilter(null);
                        setProjectFilter(null);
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
                {!projectFilter && (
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
                  <button
                    type="button"
                    className={'tl-batch-btn' + (batchMode ? ' on' : '')}
                    onClick={() => {
                      if (batchMode) exitBatch();
                      else {
                        setBatchMode(true);
                        setBatchSelected(new Set());
                        setBatchProject('');
                      }
                    }}
                  >
                    {batchMode ? '退出批量' : '批量归入项目'}
                  </button>
                </div>
                )}

                {!projectFilter && batchMode && (
                  <div className="batch-bar">
                    <span className="batch-count">已选 {batchSelected.size} 条</span>
                    <MiniSelect
                      value={batchProject}
                      options={[
                        { value: '', label: '选择目标项目…' },
                        ...projects.map((p) => ({ value: p.id, label: p.name })),
                      ]}
                      onChange={setBatchProject}
                    />
                    <button
                      type="button"
                      className="dk-btn"
                      disabled={!batchSelected.size || !batchProject || batchBusy}
                      onClick={() => void assignBatchProject()}
                    >
                      {batchBusy ? '归入中…' : '归入项目'}
                    </button>
                    <button
                      type="button"
                      className="dk-btn ghost"
                      onClick={() => setBatchSelected(new Set(timeline.map((f) => f.id)))}
                    >
                      全选当前
                    </button>
                    <button type="button" className="dk-btn ghost" onClick={exitBatch}>
                      取消
                    </button>
                  </div>
                )}

                {projectFilter &&
                  (() => {
                    const p = projects.find((x) => x.id === projectFilter);
                    if (!p) return null;
                    const count = normal.filter((f) => f.project_id === p.id).length;
                    const sum = projectSummary?.summary;
                    return (
                      <section className="project-brief">
                        <div className="project-brief-head">
                          <div>
                            <div className="project-brief-title">
                              <span className="dot" style={{ background: p.color }} />
                              {p.name}
                            </div>
                            <div className="project-brief-meta">
                              {count} 条碎片
                              {p.description ? ` · ${p.description}` : ''}
                            </div>
                          </div>
                          <div className="project-brief-actions">
                            <button
                              type="button"
                              className="project-brief-refresh"
                              onClick={() => {
                                setProjectManagerFocus(p.id);
                                setProjectManagerOpen(true);
                              }}
                            >
                              设置
                            </button>
                            <button
                              type="button"
                              className="project-brief-refresh"
                              disabled={projectSummaryLoading}
                              onClick={() => void loadProjectSummary(true)}
                            >
                              {projectSummaryLoading
                                ? '整理中…'
                                : projectSummary?.stale
                                  ? '有更新 · 刷新摘要'
                                  : '重新生成'}
                            </button>
                          </div>
                        </div>
                        {projectSummaryLoading && !projectSummary ? (
                          <div className="project-brief-loading">正在整理项目进展…</div>
                        ) : projectSummaryErr && !projectSummary ? (
                          <div className="project-brief-err">{projectSummaryErr}</div>
                        ) : sum ? (
                          <>
                            <p className="project-brief-overview">{sum.overview}</p>
                            <div className="project-brief-grid">
                              {sum.progress?.length > 0 && (
                                <div className="project-brief-col">
                                  <div className="project-brief-label">已推进</div>
                                  <ul>
                                    {sum.progress.map((x, i) => (
                                      <li key={i}>{x}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {sum.open_questions?.length > 0 && (
                                <div className="project-brief-col">
                                  <div className="project-brief-label">待思考</div>
                                  <ul>
                                    {sum.open_questions.map((x, i) => (
                                      <li key={i}>{x}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {sum.next_steps?.length > 0 && (
                                <div className="project-brief-col">
                                  <div className="project-brief-label">下一步</div>
                                  <ul>
                                    {sum.next_steps.map((x, i) => (
                                      <li key={i}>{x}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                            <div className="project-brief-foot">
                              {projectSummary?.stale ? '有新碎片，摘要可能已过期' : '已是最新'}
                              {' · '}
                              {sum.generated_by === 'llm' ? 'AI 整理' : '规则整理'}
                            </div>
                          </>
                        ) : null}
                      </section>
                    );
                  })()}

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
                                selectable={batchMode}
                                selected={batchSelected.has(f.id)}
                                onToggleSelect={() => toggleBatchSelect(f.id)}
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
              {projectFilter && (() => {
                const proj = projects.find((p) => p.id === projectFilter);
                return (
                  <aside className={'project-chat' + (projectChatCollapsed ? ' collapsed' : '')}>
                    {projectChatCollapsed ? (
                      <button
                        type="button"
                        className="pc-collapsed-btn"
                        title="展开项目问答"
                        onClick={() => setProjectChatCollapsed(false)}
                      >
                        <Icon name="spark" size={14} sw={1.7} />
                        <span>项目问答</span>
                      </button>
                    ) : (
                      <>
                    <div className="pc-head">
                      <div className="pc-head-row">
                        <div className="pc-title">
                          <span className="dot" style={{ background: proj?.color ?? 'var(--pine)' }} />
                          项目问答
                        </div>
                        <span className="pc-head-actions">
                          {projectChatMessages.length > 0 && (
                            <button
                              type="button"
                              className={
                                'pc-clear-btn' + (projectChatClearConfirm ? ' confirm' : '')
                              }
                              title="清空项目问答历史"
                              onClick={() => void clearProjectChat()}
                            >
                              {projectChatClearConfirm ? '确认清空？' : '清空'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="pc-collapse-btn"
                            title="收起项目问答"
                            onClick={() => setProjectChatCollapsed(true)}
                          >
                            收起
                          </button>
                        </span>
                      </div>
                      <div className="pc-sub">{proj?.name ?? '项目'}</div>
                    </div>
                    <div className="pc-quick">
                      {['总结这个项目', '最近在推进什么？', '还有哪些未解决的问题？'].map((q) => (
                        <button
                          key={q}
                          type="button"
                          disabled={projectChatBusy || projectChatLoading}
                          onClick={() => void sendProjectQuestion(q)}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                    <div className="pc-messages">
                      {projectChatLoading ? (
                        <div className="pc-empty">
                          <Icon name="spark" size={18} sw={1.6} />
                          <b>正在加载项目问答历史…</b>
                        </div>
                      ) : projectChatMessages.length === 0 ? (
                        <div className="pc-empty">
                          <Icon name="spark" size={18} sw={1.6} />
                          <b>问问关于「{proj?.name ?? '项目'}」的事</b>
                          <span>可以让我总结进展、整理结论、找未解决的问题，回答只基于这个项目里的碎片。</span>
                        </div>
                      ) : (
                        projectChatMessages.map((m, idx) => (
                          <div
                            key={idx}
                            className={'pc-msg ' + (m.role === 'user' ? 'user' : 'assistant')}
                          >
                            <div className="pc-bubble">{m.role === 'assistant' ? cleanChatText(m.text) : m.text}</div>
                            {m.role === 'assistant' && m.sources && m.sources.length > 0 && (
                              <div className="pc-sources">
                                {m.source === 'llm' && <span className="pc-src-tag">AI 归纳</span>}
                                {m.sources.map((f) => (
                                  <button
                                    key={f.id}
                                    type="button"
                                    className="pc-source"
                                    onClick={() => setDetailId(f.id)}
                                    title="查看这条碎片"
                                  >
                                    {f.summary || f.content}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                      {projectChatBusy && (
                        <div className="pc-msg assistant">
                          <div className="pc-bubble pc-thinking">正在翻看这个项目的碎片…</div>
                        </div>
                      )}
                      {projectChatErr && <div className="pc-err">{projectChatErr}</div>}
                      <div ref={projectChatEndRef} />
                    </div>
                    <div className="pc-input">
                      <textarea
                        rows={1}
                        value={projectChatInput}
                        disabled={projectChatLoading}
                        placeholder="针对这个项目提问，例如：总结一下目前的结论…"
                        onChange={(e) => setProjectChatInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void sendProjectQuestion();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="cal-primary-btn"
                        disabled={!projectChatInput.trim() || projectChatBusy || projectChatLoading}
                        onClick={() => void sendProjectQuestion()}
                      >
                        {projectChatBusy ? '思考中…' : '发送'}
                      </button>
                    </div>
                      </>
                    )}
                  </aside>
                );
              })()}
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
                返回碎片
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

                    {projectHits.length > 0 && (
                      <div className="dk-search-section">
                        <div className="dk-hits-h">相关项目 · {projectHits.length} 个</div>
                        <div className="dk-search-projects">
                          {projectHits.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="dk-search-project"
                              onClick={() => {
                                setProjectFilter(p.id);
                                setCatFilter(null);
                                setTopicFilter(null);
                                setKindFilter('all');
                                setView('timeline');
                              }}
                            >
                              <span className="dot" style={{ background: p.color }} />
                              <span className="name">{p.name}</span>
                              <span className="cnt num-mono">{p.fragment_count} 条</span>
                              {p.description && <span className="desc">{p.description}</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {eventHits.length > 0 && (
                      <div className="dk-search-section">
                        <div className="dk-hits-h">相关日程 · {eventHits.length} 项</div>
                        <div className="dk-search-events">
                          {eventHits.map((e) => {
                            const d = new Date(e.start_at);
                            const p = (n: number) => String(n).padStart(2, '0');
                            const dayKey = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
                            return (
                              <button
                                key={e.id}
                                type="button"
                                className="dk-search-event"
                                onClick={() => {
                                  setCalendarFocus({
                                    date: dayKey,
                                    eventId: e.id,
                                    nonce: Date.now(),
                                  });
                                  setView('calendar');
                                }}
                              >
                                <span className="when num-mono">
                                  {e.all_day ? '全天' : `${fmtDate(e.start_at)} ${fmtTime(e.start_at)}`}
                                </span>
                                <span className="title">{e.title}</span>
                                {e.location && <span className="loc">{e.location}</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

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

        {view === 'diary' &&
          (privacyUnlocked ? (
            <DiaryView
              fragments={normal}
              initialDay={diaryFocusDay}
              onOpenFragment={(f) => setDetailId(f.id)}
              unlocked
            />
          ) : (
            <PrivacyLockGate onUnlocked={() => setPrivacyUnlocked(true)} />
          ))}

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
            onOpenDiary={(dayKey) => {
              setDiaryFocusDay(dayKey);
              setView('diary');
            }}
            showDiaryEntry={diaryEntryEnabled}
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
            {pageTop('碎片', '隐私 · 私密内容只留在这里：不进入公开碎片、AI 与报告')}
            {privacyUnlocked ? (
              <PrivacyView
                fragments={active}
                onOpen={(f) => {
                  setDetailReview(null);
                  setDetailId(f.id);
                }}
                onChanged={() => void reload()}
                unlocked
                onLockNow={lockPrivacySession}
              />
            ) : (
              <PrivacyLockGate onUnlocked={() => setPrivacyUnlocked(true)} />
            )}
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
            projects={rankedProjects}
            onSetProject={(pid) => void patchFragmentMeta(detail, { project_id: pid })}
            onSetTopic={(topic) => void patchFragmentMeta(detail, { topic: topic ?? '' })}
            onSetTags={(tags) => void patchFragmentMeta(detail, { tags })}
            onDismissProjectSuggestion={() => void dismissProjectSuggestion(detail)}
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

      {view === 'timeline' && !projectFilter && (
        <CaptureBar projects={rankedProjects} onCreate={handleCaptureCreate} onError={(msg) => setError(msg)} />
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

      {projectManagerOpen && (
        <ProjectManager
          focusProjectId={projectManagerFocus}
          onClose={() => setProjectManagerOpen(false)}
          onChanged={handleProjectsChanged}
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
            api
              .getDiarySettings()
              .then((s) => setDiaryEntryEnabled(s.calendar_entry))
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
