import { useEffect, useMemo, useRef, useState } from 'react';
import type { Fragment } from '@grainever/core';
import {
  api,
  fileUrl,
  type Calendar,
  type CalendarEventInput,
  type CalendarEventOccurrence,
  type DailyBriefing,
} from '../lib/api';
import { parseQuickAdd, type QuickParseResult } from '../lib/calendarQuickAdd';
import { holidayLabel, isWeekend } from '../lib/holidays';
import { lunarOf } from '../lib/lunar';
import { Icon } from './Icon';
import { TimePicker } from './TimePicker';
import { MiniSelect } from './MiniSelect';
import { loadShortcuts, matchesShortcut, shortcutLabel, type ShortcutMap } from '../lib/shortcuts';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EVENT_COLORS = [
  '#2F6B5F',
  '#3B5B73',
  '#B5763A',
  '#9E473A',
  '#6C5B9C',
  '#2C8A7A',
  '#C26A8E',
  '#4B5563',
];
function splitDateTime(value: string) {
  const date = value.slice(0, 10);
  const time = value.length >= 16 ? value.slice(11, 16) : '09:00';
  return { date, time };
}
function joinDateTime(date: string, time: string) {
  return `${date}T${time}`;
}
function nextQuarterHour(now: Date) {
  const step = 15 * 60000;
  return new Date(Math.ceil(now.getTime() / step) * step);
}
function defaultStartForDay(day: Date) {
  if (sameDay(day, new Date())) return nextQuarterHour(new Date());
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0);
}
function eventColor(ev: CalendarEventOccurrence, calMap: Map<string, Calendar>) {
  return ev.color || calMap.get(ev.calendar_id)?.color || '#2F6B5F';
}
function relativeEventLabel(start: Date, end: Date, now: Date) {
  const future = start.getTime() - now.getTime();
  if (future > 0) {
    if (future < 60000) return '即将开始';
    const mins = Math.ceil(future / 60000);
    if (mins < 60) return `${mins} 分钟后`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) {
      const rem = mins % 60;
      return `约 ${hours} 小时${rem ? ` ${rem} 分钟` : ''}后`;
    }
    const days = Math.floor(hours / 24);
    if (days < 30) {
      const remH = hours % 24;
      return `约 ${days} 天${remH ? ` ${remH} 小时` : ''}后`;
    }
    return `约 ${Math.round(days / 30)} 个月后`;
  }
  if (now.getTime() < end.getTime()) {
    const mins = Math.max(1, Math.floor((now.getTime() - start.getTime()) / 60000));
    if (mins < 60) return `进行中 · 已开始 ${mins} 分钟`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    return `进行中 · 已开始 ${hours} 小时${rem ? ` ${rem} 分钟` : ''}`;
  }
  const past = now.getTime() - end.getTime();
  const mins = Math.max(1, Math.floor(past / 60000));
  if (mins < 60) return `已结束 ${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const rem = mins % 60;
    return `已结束 ${hours} 小时${rem ? ` ${rem} 分钟` : ''}`;
  }
  return `已结束 ${Math.floor(hours / 24)} 天`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const sameDay = (a: Date, b: Date) => dateKey(a) === dateKey(b);
const toDatetimeLocal = (d: Date) => `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toDateLocal = (d: Date) => dateKey(d);
const fmtHourMin = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmtEventTimeRange = (ev: CalendarEventOccurrence) => {
  if (ev.all_day) return '全天';
  const s = new Date(ev.start_at);
  const e = new Date(ev.end_at);
  const start = fmtHourMin(ev.start_at);
  const last = new Date(Math.max(s.getTime(), e.getTime() - 1000));
  if (!sameDay(s, last)) return `${start} 起`;
  const end = fmtHourMin(ev.end_at);
  return start === end ? start : `${start}–${end}`;
};
const fmtDayTitle = (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAYS[(d.getDay() + 6) % 7]}`;
const parseLocalDate = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

function warmMessageWithEmoji(text: string) {
  const t = text.trim();
  if (!t) return t;
  if (/[\u2600-\u27BF]|[\uD83C-\uDBFF][\uDC00-\uDFFF]/.test(t)) return t;
  if (/满|忙|喘息|休息|节奏/.test(t)) return `${t} 🌿`;
  if (/慢慢|整理|记录|积累|线索/.test(t)) return `${t} 🌱`;
  return `${t} ☀️`;
}

interface EventFormState {
  mode: 'new' | 'edit';
  id?: string;
  calendar_id: string;
  title: string;
  description: string;
  location: string;
  startInput: string;
  endInput: string;
  allDay: boolean;
  recurrence: string;
  recurrenceUntil: string;
  reminder: number;
  color: string | null;
  sourceFragmentId?: string | null;
  isRecurring?: boolean;
}

function eventCoversDay(ev: CalendarEventOccurrence, day: Date) {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 86400000;
  const s = new Date(ev.start_at).getTime();
  const e = new Date(ev.end_at).getTime();
  if (ev.all_day) {
    const sDay = startOfDay(new Date(ev.start_at)).getTime();
    const last = new Date(Math.max(s, e - 1));
    const eDay = startOfDay(last).getTime() + 86400000;
    return sDay < dayEnd && eDay > dayStart;
  }
  return s < dayEnd && e > dayStart;
}

function isMultiDayEvent(ev: CalendarEventOccurrence) {
  if (!ev.all_day) {
    const s = startOfDay(new Date(ev.start_at));
    const e = startOfDay(new Date(Math.max(new Date(ev.start_at).getTime(), new Date(ev.end_at).getTime() - 1)));
    return dateKey(s) !== dateKey(e);
  }
  const s = startOfDay(new Date(ev.start_at));
  const e = startOfDay(new Date(Math.max(new Date(ev.start_at).getTime(), new Date(ev.end_at).getTime() - 1)));
  return dateKey(s) !== dateKey(e);
}

function diffDays(a: Date, b: Date) {
  return Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / 86400000);
}

function layoutOverlaps<T extends { start: number; end: number }>(
  items: T[],
): (T & { lane: number; cols: number })[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: (T & { lane: number; cols: number })[] = [];
  let cluster: (T & { lane: number; cols: number })[] = [];
  let clusterEnd = 0;
  const flush = () => {
    if (!cluster.length) return;
    const laneEnds: number[] = [];
    for (const it of cluster) {
      let lane = laneEnds.findIndex((e) => e <= it.start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(it.end);
      } else {
        laneEnds[lane] = it.end;
      }
      it.lane = lane;
    }
    const cols = laneEnds.length;
    for (const it of cluster) {
      it.cols = cols;
      out.push(it);
    }
    cluster = [];
    clusterEnd = 0;
  };
  for (const item of sorted) {
    if (cluster.length && item.start >= clusterEnd) flush();
    cluster.push({ ...item, lane: 0, cols: 1 });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  flush();
  return out;
}

export default function CalendarView({
  fragments,
  avatarUrl,
  displayName,
  onOpenAuth,
  onOpenFragment,
  onToggleTodo,
  onOpenDiary,
  showDiaryEntry = true,
  focusRequest,
}: {
  fragments: Fragment[];
  avatarUrl?: string | null;
  displayName?: string | null;
  onOpenAuth?: () => void;
  onOpenFragment: (f: Fragment) => void;
  onToggleTodo: (f: Fragment) => void;
  onOpenDiary?: (dayKey: string) => void;
  showDiaryEntry?: boolean;
  focusRequest?: { date: string; eventId?: string | null; nonce: number } | null;
}) {
  const today = useMemo(() => startOfDay(new Date()), []);
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'agenda'>('month');
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState<Date>(() => new Date(today));
  const [weekStart, setWeekStart] = useState<Date>(() => startOfWeek(today));
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [events, setEvents] = useState<CalendarEventOccurrence[]>([]);
  const [diaryDays, setDiaryDays] = useState<Set<string>>(new Set());
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => loadShortcuts());

  useEffect(() => {
    const sync = () => setShortcuts(loadShortcuts());
    window.addEventListener('grainever-shortcuts-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('grainever-shortcuts-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(true);
  const [briefingErr, setBriefingErr] = useState('');
  const [briefingExtraOpen, setBriefingExtraOpen] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [quickConfirm, setQuickConfirm] = useState<string | null>(null);
  const [dragHint, setDragHint] = useState<{ x: number; y: number; text: string } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [drawer, setDrawer] = useState<EventFormState | null>(null);
  const [drawerNow, setDrawerNow] = useState(() => new Date());
  const [drawerSaving, setDrawerSaving] = useState(false);
  const [drawerErr, setDrawerErr] = useState('');
  const [confirmDelEvent, setConfirmDelEvent] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickKind, setQuickKind] = useState<'event' | 'todo'>('event');
  const [quickText, setQuickText] = useState('');
  const [quickReminder, setQuickReminder] = useState(5);
  const [quickErr, setQuickErr] = useState('');
  const [pendingEventId, setPendingEventId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: 'cell'; x: number; y: number; day: Date; minutes?: number }
    | { kind: 'event'; x: number; y: number; ev: CalendarEventOccurrence }
    | { kind: 'todo'; x: number; y: number; todo: Fragment }
    | null
  >(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchEvents, setSearchEvents] = useState<CalendarEventOccurrence[]>([]);
  const [monthDragId, setMonthDragId] = useState<string | null>(null);
  const [monthDropDate, setMonthDropDate] = useState<string | null>(null);
  const [subjectPrompt, setSubjectPrompt] = useState<{
    kind: 'event' | 'allDay' | 'todo';
    day: Date;
    minutes?: number;
  } | null>(null);
  const [subjectText, setSubjectText] = useState('');
  const [subjectBusy, setSubjectBusy] = useState(false);
  const [subjectErr, setSubjectErr] = useState('');
  const [hoverInfo, setHoverInfo] = useState<{ day: Date; x: number; y: number } | null>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const monthGridRef = useRef<HTMLDivElement>(null);
  const [monthChips, setMonthChips] = useState(3);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(() => new Date().getFullYear());

  useEffect(() => {
    try {
      localStorage.removeItem('grainever-calendar-hidden');
    } catch {
      /* ignore */
    }
  }, []);

  const loadBriefing = async (refresh: boolean) => {
    setBriefingLoading(true);
    setBriefingErr('');
    try {
      const res = await api.getDailyBriefing(undefined, refresh);
      setBriefing(res);
    } catch (e) {
      setBriefingErr(e instanceof Error ? e.message : '今日小笺加载失败');
    } finally {
      setBriefingLoading(false);
    }
  };

  useEffect(() => {
    void loadBriefing(false);
  }, []);

  // 月视图按格子实际高度计算可展示的日程条数（3–5 条自适应）
  useEffect(() => {
    if (viewMode !== 'month') return;
    const el = monthGridRef.current;
    if (!el) return;
    const compute = () => {
      const rows = el.querySelectorAll('.cal-week-row');
      if (!rows.length) return;
      const heights = Array.from(rows).map((r) => r.getBoundingClientRect().height);
      const rowH = heights.reduce((a, b) => a + b, 0) / heights.length;
      const slots = Math.floor((rowH - 42) / 19);
      setMonthChips(Math.max(3, Math.min(5, slots)));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    window.addEventListener('resize', compute);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', compute);
    };
  }, [viewMode]);

  // 加载日历与事件
  useEffect(() => {
    let cancelled = false;
    api
      .listCalendars()
      .then((list) => {
        if (cancelled) return;
        setCalendars(list);
      })
      .catch((e) => {
        if (!cancelled) setLoadErr(e instanceof Error ? e.message : '加载日历失败');
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    const now = new Date();
    let from: Date;
    let to: Date;
    if (viewMode === 'month') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const offset = (first.getDay() + 6) % 7;
      from = addDays(first, -offset);
      to = addDays(from, 42);
    } else if (viewMode === 'week') {
      from = startOfDay(weekStart);
      to = addDays(from, 7);
    } else {
      from = startOfDay(now);
      to = addDays(from, 30);
    }
    api
      .listEvents(from.toISOString(), to.toISOString())
      .then((list) => {
        if (cancelled) return;
        setEvents(list);
        setLoading(false);
        setLoadErr('');
      })
      .catch((e) => {
        if (cancelled) return;
        setLoading(false);
        setLoadErr(e instanceof Error ? e.message : '加载日程失败');
      });
    api
      .listDiaries(dateKey(from), dateKey(addDays(to, -1)))
      .then((list) => {
        if (cancelled) return;
        setDiaryDays(
          new Set(
            list
              .filter((d) => d.title.trim() || d.content.trim() || d.mood)
              .map((d) => d.day),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [viewMode, cursor, weekStart, refreshKey]);

  // 实时同步 / 窗口重新聚焦时刷新
  useEffect(() => {
    const sync = () => setRefreshKey((v) => v + 1);
    const onFocus = () => setRefreshKey((v) => v + 1);
    window.addEventListener('grainever-calendar-sync', sync);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('grainever-calendar-sync', sync);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // 外部（宠物提醒点击等）定位日期/日程
  useEffect(() => {
    if (!focusRequest) return;
    const d = parseLocalDate(focusRequest.date);
    setSelected(d);
    setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
    setViewMode('month');
    if (focusRequest.eventId) setPendingEventId(focusRequest.eventId);
  }, [focusRequest?.nonce]);

  // 快速添加快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (typing || drawer || quickOpen) return;
      if (matchesShortcut(e, shortcuts.calendarNew)) {
        e.preventDefault();
        openQuickAdd();
      } else if (e.key === '[') {
        if (viewMode === 'week') setWeekStart((w) => addDays(w, -7));
        else setCursor((c) => new Date(c.getFullYear(), c.getMonth() - 1, 1));
      } else if (e.key === ']') {
        if (viewMode === 'week') setWeekStart((w) => addDays(w, 7));
        else setCursor((c) => new Date(c.getFullYear(), c.getMonth() + 1, 1));
      } else if (matchesShortcut(e, shortcuts.calendarToday)) {
        setCursor(new Date(today.getFullYear(), today.getMonth(), 1));
        setWeekStart(startOfWeek(today));
        setSelected(new Date(today));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, quickOpen, today, viewMode, shortcuts.calendarNew, shortcuts.calendarToday]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    const closeMenu = () => setCtxMenu(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', closeMenu);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', closeMenu);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (subjectPrompt) {
      setSubjectErr('');
      window.setTimeout(() => subjectInputRef.current?.focus(), 40);
    }
  }, [subjectPrompt]);

  const menuPos = (e: React.MouseEvent) => ({
    x: Math.min(e.clientX, Math.max(8, window.innerWidth - 200)),
    y: Math.min(e.clientY, Math.max(8, window.innerHeight - 190)),
  });

  const openContextMenu = (e: React.MouseEvent, day: Date, minutes?: number) => {
    e.preventDefault();
    e.stopPropagation();
    setSelected(day);
    setCtxMenu({ kind: 'cell', ...menuPos(e), day, minutes });
  };

  const openEventMenu = (e: React.MouseEvent, ev: CalendarEventOccurrence) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ kind: 'event', ...menuPos(e), ev });
  };

  const openTodoMenu = (e: React.MouseEvent, todo: Fragment) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ kind: 'todo', ...menuPos(e), todo });
  };

  const openSubjectPrompt = (kind: 'event' | 'allDay' | 'todo') => {
    if (!ctxMenu || ctxMenu.kind !== 'cell') return;
    setSubjectPrompt({ kind, day: ctxMenu.day, minutes: ctxMenu.minutes });
    setSubjectText('');
    setSubjectErr('');
    setCtxMenu(null);
  };

  const pendingTodos = useMemo(
    () =>
      fragments.filter(
        (f) => !f.deleted_at && !f.is_private && f.cat === 'todo' && !!f.due_at,
      ),
    [fragments],
  );

  // 日历搜索：仅在输入搜索词时额外拉取近 90 天～未来 270 天的事件
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchEvents([]);
      return;
    }
    let cancelled = false;
    api
      .listEvents(addDays(today, -90).toISOString(), addDays(today, 270).toISOString())
      .then((list) => {
        if (!cancelled) setSearchEvents(list);
      })
      .catch(() => {
        if (!cancelled) setSearchEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, refreshKey, today]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as (
      | { kind: 'event'; ev: CalendarEventOccurrence }
      | { kind: 'todo'; todo: Fragment }
    )[];
    const seen = new Set<string>();
    const out: (
      | { kind: 'event'; ev: CalendarEventOccurrence }
      | { kind: 'todo'; todo: Fragment }
    )[] = [];
    for (const ev of searchEvents) {
      const hit =
        ev.title.toLowerCase().includes(q) ||
        ev.location.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q);
      const key = `ev:${ev.id}:${ev.start_at}`;
      if (hit && !seen.has(key)) {
        seen.add(key);
        out.push({ kind: 'event', ev });
      }
    }
    for (const todo of pendingTodos) {
      if (todo.content.toLowerCase().includes(q)) out.push({ kind: 'todo', todo });
    }
    return out.slice(0, 12);
  }, [searchQuery, searchEvents, pendingTodos]);

  const submitSubject = async () => {
    if (!subjectPrompt || subjectBusy) return;
    const title = subjectText.trim();
    if (!title) {
      setSubjectErr('请输入主题');
      return;
    }
    setSubjectBusy(true);
    setSubjectErr('');
    const { kind, day, minutes } = subjectPrompt;
    let start: Date;
    if (minutes != null) {
      start = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        Math.floor(minutes / 60),
        minutes % 60,
      );
    } else {
      start = defaultStartForDay(day);
    }
    try {
      if (kind === 'todo') {
        const created = await api.createFragment({
          kind: 'text',
          content: title,
          raw_text: title,
          source: '日历',
          meta: { override: { cat: 'todo' }, src: '日历' },
          due_at: start.toISOString(),
        });
        setSubjectPrompt(null);
        setSubjectText('');
        setRefreshKey((v) => v + 1);
        onOpenFragment(created);
      } else {
        const allDay = kind === 'allDay';
        const calId = defaultCalendarId();
        if (!calId) throw new Error('日历尚未初始化，请稍后重试');
        let start_at: string;
        let end_at: string;
        if (allDay) {
          const s = startOfDay(day);
          start_at = s.toISOString();
          end_at = addDays(s, 1).toISOString();
        } else {
          start_at = start.toISOString();
          end_at = new Date(start.getTime() + 3600000).toISOString();
        }
        const payload: CalendarEventInput = {
          calendar_id: calId,
          title,
          description: '',
          location: '',
          start_at,
          end_at,
          all_day: allDay,
          recurrence: '',
          recurrence_until: null,
          reminder_minutes: 5,
          source_fragment_id: null,
          color: null,
        };
        const created = await api.createEvent(payload);
        setSubjectPrompt(null);
        setSubjectText('');
        setSelected(startOfDay(day));
        setCursor(new Date(day.getFullYear(), day.getMonth(), 1));
        setRefreshKey((v) => v + 1);
        setDrawerErr('');
        setConfirmDelEvent(false);
        setDrawer({
          mode: 'edit',
          id: created.id,
          calendar_id: calId,
          title,
          description: '',
          location: '',
          startInput: allDay ? toDateLocal(startOfDay(day)) : toDatetimeLocal(start),
          endInput: allDay
            ? toDateLocal(startOfDay(day))
            : toDatetimeLocal(new Date(start.getTime() + 3600000)),
          allDay,
          recurrence: '',
          recurrenceUntil: '',
          reminder: 5,
          color: null,
          sourceFragmentId: null,
        });
      }
    } catch (e) {
      setSubjectErr(e instanceof Error ? e.message : '创建失败');
    } finally {
      setSubjectBusy(false);
    }
  };

  const calMap = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const visibleEvents = events;

  const gridDays = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const start = addDays(first, -offset);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);
  const monthWeeks = useMemo(
    () => Array.from({ length: 6 }, (_, w) => gridDays.slice(w * 7, w * 7 + 7)),
    [gridDays],
  );

  const eventsOnDay = (day: Date) =>
    visibleEvents
      .filter((ev) => eventCoversDay(ev, day))
      .sort((a, b) => {
        if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
        return new Date(a.start_at).getTime() - new Date(b.start_at).getTime();
      });

  const todosOnDay = (day: Date) =>
    pendingTodos
      .filter((f) => dateKey(new Date(f.due_at!)) === dateKey(day))
      .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());

  const selectedKey = dateKey(selected);
  const selectedEvents = eventsOnDay(selected);
  const dayTodos = useMemo(() => {
    const key = selectedKey;
    return pendingTodos
      .filter((f) => dateKey(new Date(f.due_at!)) === key)
      .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());
  }, [pendingTodos, selectedKey]);

  const selectedAgenda = useMemo(() => {
    const items: (
      | { kind: 'event'; time: number; ev: CalendarEventOccurrence }
      | { kind: 'todo'; time: number; todo: Fragment }
    )[] = [];
    for (const ev of selectedEvents) {
      items.push({
        kind: 'event',
        time: ev.all_day ? 0 : new Date(ev.start_at).getTime(),
        ev,
      });
    }
    for (const todo of dayTodos) {
      items.push({
        kind: 'todo',
        time: new Date(todo.due_at!).getTime(),
        todo,
      });
    }
    return items.sort((a, b) => a.time - b.time);
  }, [selectedEvents, dayTodos]);

  // 等待事件加载完成后打开定位的日程
  useEffect(() => {
    if (!pendingEventId) return;
    const found = visibleEvents.find((ev) => ev.id === pendingEventId);
    if (found) {
      openEditEvent(found);
      setPendingEventId(null);
    }
  }, [pendingEventId, visibleEvents]);

  function defaultCalendarId() {
    return calendars[0]?.id ?? '';
  }

  function openQuickAdd() {
    setQuickKind('event');
    setQuickErr('');
    setQuickText('');
    setQuickOpen(true);
    window.setTimeout(() => quickInputRef.current?.focus(), 50);
  }

  function openNewOnSelected() {
    const cal = defaultCalendarId();
    if (!cal) return;
    const start = defaultStartForDay(selected);
    const end = new Date(start.getTime() + 3600000);
    setDrawerErr('');
    setConfirmDelEvent(false);
    setDrawer({
      mode: 'new',
      calendar_id: cal,
      title: '',
      description: '',
      location: '',
      startInput: toDatetimeLocal(start),
      endInput: toDatetimeLocal(end),
      allDay: false,
      recurrence: '',
      recurrenceUntil: '',
      reminder: 5,
      color: null,
    });
  }

  function openNewAt(day: Date, minutes: number) {
    const cal = defaultCalendarId();
    if (!cal) return;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    const end = new Date(start.getTime() + 3600000);
    setDrawerErr('');
    setConfirmDelEvent(false);
    setDrawer({
      mode: 'new',
      calendar_id: cal,
      title: '',
      description: '',
      location: '',
      startInput: toDatetimeLocal(start),
      endInput: toDatetimeLocal(end),
      allDay: false,
      recurrence: '',
      recurrenceUntil: '',
      reminder: 5,
      color: null,
    });
  }

  async function rescheduleEvent(
    ev: CalendarEventOccurrence,
    newStart: Date,
    newEnd?: Date,
  ) {
    try {
      const duration = Math.max(
        15 * 60000,
        new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime(),
      );
      let start: Date;
      let end: Date;
      if (ev.is_recurring) {
        const delta =
          newStart.getTime() - new Date(ev.start_at).getTime();
        start = new Date(new Date(ev.base_start_at).getTime() + delta);
        if (newEnd) {
          const deltaEnd = newEnd.getTime() - new Date(ev.end_at).getTime();
          end = new Date(new Date(ev.base_end_at).getTime() + deltaEnd);
        } else {
          end = new Date(new Date(ev.base_end_at).getTime() + delta);
        }
      } else {
        start = newStart;
        end = newEnd ?? new Date(newStart.getTime() + duration);
      }
      if (end.getTime() <= start.getTime()) {
        end = new Date(start.getTime() + 15 * 60000);
      }
      await api.updateEvent(ev.id, {
        calendar_id: ev.calendar_id,
        title: ev.title,
        description: ev.description,
        location: ev.location,
        start_at: start.toISOString(),
        end_at: end.toISOString(),
        all_day: ev.all_day,
        recurrence: ev.recurrence,
        recurrence_until: ev.recurrence_until,
        reminder_minutes: ev.reminder_minutes,
        source_fragment_id: ev.source_fragment_id,
        color: ev.color,
      });
      setSelected(startOfDay(newStart));
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '移动日程失败');
    }
  }

  const rescheduleTodo = async (todo: Fragment, targetDay: Date) => {
    if (!todo.due_at) return;
    try {
      const orig = new Date(todo.due_at);
      const next = new Date(
        targetDay.getFullYear(),
        targetDay.getMonth(),
        targetDay.getDate(),
        orig.getHours(),
        orig.getMinutes(),
        orig.getSeconds(),
      );
      await api.updateFragment(todo.id, { due_at: next.toISOString() });
      setSelected(startOfDay(targetDay));
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '移动待办失败');
    }
  };

  const maybeFlipMonthWhileDragging = (
    clientX: number,
    clientY: number,
    getLast: () => number,
    setLast: (v: number) => void,
  ) => {
    const grid = document.querySelector('.cal-grid') as HTMLElement | null;
    if (!grid) return;
    const r = grid.getBoundingClientRect();
    const now = Date.now();
    if (now - getLast() < 850) return;
    let dir = 0;
    if (clientY < r.top + 20 || clientX < r.left + 14) dir = -1;
    else if (clientY > r.bottom - 20 || clientX > r.right - 14) dir = 1;
    if (!dir) return;
    setLast(now);
    setCursor((c) => new Date(c.getFullYear(), c.getMonth() + dir, 1));
  };

  const startMonthEventDrag = (e: React.PointerEvent, ev: CalendarEventOccurrence) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let targetKey: string | null = null;
    let lastFlip = 0;
    const onMove = (me: PointerEvent) => {
      if (!moved && Math.hypot(me.clientX - startX, me.clientY - startY) < 4) return;
      moved = true;
      setMonthDragId(ev.id);
      const el = document
        .elementsFromPoint(me.clientX, me.clientY)
        .map((node) => node.closest('.cal-cell'))
        .find((node): node is Element => !!node) as HTMLElement | null;
      const dk = el?.dataset.date ?? null;
      targetKey = dk;
      setMonthDropDate(dk);
      if (dk) {
        const target = parseLocalDate(dk);
        setDragHint({
          x: me.clientX,
          y: me.clientY,
          text: `${fmtDayTitle(target)} · ${ev.all_day ? '全天' : fmtHourMin(ev.start_at)}`,
        });
      } else {
        setDragHint({ x: me.clientX, y: me.clientY, text: '拖动到日期格子' });
      }
      maybeFlipMonthWhileDragging(me.clientX, me.clientY, () => lastFlip, (v) => (lastFlip = v));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setMonthDragId(null);
      setMonthDropDate(null);
      setDragHint(null);
      if (moved && targetKey) {
        const target = parseLocalDate(targetKey);
        const orig = new Date(ev.start_at);
        let newStart: Date;
        if (ev.all_day) {
          const delta = diffDays(target, orig);
          newStart = new Date(orig.getTime() + delta * 86400000);
        } else {
          newStart = new Date(
            target.getFullYear(),
            target.getMonth(),
            target.getDate(),
            orig.getHours(),
            orig.getMinutes(),
            orig.getSeconds(),
          );
        }
        void rescheduleEvent(ev, newStart);
      } else if (!moved) {
        const d = new Date(ev.start_at);
        setSelected(startOfDay(d));
        openEditEvent(ev);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startMonthTodoDrag = (e: React.PointerEvent, todo: Fragment) => {
    if (e.button !== 0 || !todo.due_at) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let targetKey: string | null = null;
    let lastFlip = 0;
    const onMove = (me: PointerEvent) => {
      if (!moved && Math.hypot(me.clientX - startX, me.clientY - startY) < 4) return;
      moved = true;
      setMonthDragId(`todo-${todo.id}`);
      const el = document
        .elementsFromPoint(me.clientX, me.clientY)
        .map((node) => node.closest('.cal-cell'))
        .find((node): node is Element => !!node) as HTMLElement | null;
      const dk = el?.dataset.date ?? null;
      targetKey = dk;
      setMonthDropDate(dk);
      if (dk) {
        const target = parseLocalDate(dk);
        setDragHint({
          x: me.clientX,
          y: me.clientY,
          text: `${fmtDayTitle(target)} · ${fmtHourMin(todo.due_at!)}`,
        });
      } else {
        setDragHint({ x: me.clientX, y: me.clientY, text: '拖动到日期格子' });
      }
      maybeFlipMonthWhileDragging(me.clientX, me.clientY, () => lastFlip, (v) => (lastFlip = v));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setMonthDragId(null);
      setMonthDropDate(null);
      setDragHint(null);
      if (moved && targetKey) {
        void rescheduleTodo(todo, parseLocalDate(targetKey));
      } else if (!moved) {
        setSelected(startOfDay(new Date(todo.due_at!)));
        onOpenFragment(todo);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  async function copyEvent(ev: CalendarEventOccurrence) {
    setCtxMenu(null);
    try {
      const start = new Date(ev.start_at);
      const end = new Date(ev.end_at);
      await api.createEvent({
        calendar_id: ev.calendar_id,
        title: `${ev.title}（副本）`.slice(0, 200),
        description: ev.description,
        location: ev.location,
        start_at: start.toISOString(),
        end_at: end.toISOString(),
        all_day: ev.all_day,
        recurrence: '',
        recurrence_until: null,
        reminder_minutes: ev.reminder_minutes,
        source_fragment_id: ev.source_fragment_id,
        color: ev.color,
      });
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '复制失败');
    }
  }

  async function deleteEventQuick(ev: CalendarEventOccurrence) {
    setCtxMenu(null);
    try {
      await api.deleteEvent(ev.id);
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '删除失败');
    }
  }

  function askQuickConfirm(key: string, action: () => void) {
    if (quickConfirm === key) {
      setQuickConfirm(null);
      action();
      return;
    }
    setQuickConfirm(key);
    window.setTimeout(() => {
      setQuickConfirm((cur) => (cur === key ? null : cur));
    }, 2600);
  }

  async function deleteTodoQuick(todo: Fragment) {
    try {
      await api.deleteFragment(todo.id);
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '删除待办失败');
    }
  }

  async function postponeTodoQuick(todo: Fragment) {
    if (!todo.due_at) return;
    try {
      const d = new Date(todo.due_at);
      d.setDate(d.getDate() + 1);
      await api.updateFragment(todo.id, { due_at: d.toISOString() });
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '延后待办失败');
    }
  }

  function openEditEvent(ev: CalendarEventOccurrence) {
    const baseStart = new Date(ev.is_recurring ? ev.base_start_at : ev.start_at);
    const baseEnd = new Date(ev.is_recurring ? ev.base_end_at : ev.end_at);
    let startInput: string;
    let endInput: string;
    if (ev.all_day) {
      startInput = toDateLocal(baseStart);
      const last = new Date(Math.max(baseStart.getTime(), baseEnd.getTime() - 1000));
      endInput = toDateLocal(last);
    } else {
      startInput = toDatetimeLocal(baseStart);
      endInput = toDatetimeLocal(baseEnd);
    }
    setDrawerErr('');
    setConfirmDelEvent(false);
    setDrawer({
      mode: 'edit',
      id: ev.id,
      calendar_id: ev.calendar_id,
      title: ev.title,
      description: ev.description,
      location: ev.location,
      startInput,
      endInput,
      allDay: ev.all_day,
      recurrence: ev.recurrence,
      recurrenceUntil: ev.recurrence_until ?? '',
      reminder: ev.reminder_minutes,
      color: ev.color ?? null,
      sourceFragmentId: ev.source_fragment_id,
      isRecurring: ev.is_recurring,
    });
  }

  function buildFormFromQuick(parsed: QuickParseResult, calendarId: string, reminder: number): EventFormState {
    let start: Date;
    let end: Date;
    let allDay = parsed.allDay;
    if (parsed.start && parsed.end) {
      start = new Date(parsed.start);
      end = new Date(parsed.end);
      if (!parsed.dateFound) {
        // 只有时间没有日期：默认放到当前选中日期
        start = new Date(
          selected.getFullYear(),
          selected.getMonth(),
          selected.getDate(),
          start.getHours(),
          start.getMinutes(),
        );
        end = new Date(start.getTime() + (parsed.end.getTime() - parsed.start.getTime()));
      }
    } else {
      start = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate(), 0, 0);
      end = addDays(start, 1);
      allDay = true;
    }
    return {
      mode: 'new',
      calendar_id: calendarId,
      title: parsed.title,
      description: '',
      location: parsed.location,
      startInput: allDay ? toDateLocal(start) : toDatetimeLocal(start),
      endInput: allDay ? toDateLocal(new Date(end.getTime() - 1000)) : toDatetimeLocal(end),
      allDay,
      recurrence: parsed.recurrence,
      recurrenceUntil: '',
      reminder,
      color: null,
    };
  }

  const quickTodoPrefix = /^\s*(?:待办|todo)(?:\s*[:：]\s*|\s+)/i;
  const quickIsTodo = quickKind === 'todo' || quickTodoPrefix.test(quickText);
  const quickParseText = quickIsTodo ? quickText.replace(quickTodoPrefix, '') : quickText;
  const quickParsed = useMemo(
    () => parseQuickAdd(quickParseText, new Date()),
    [quickParseText],
  );

  function quickTodoDueAt(parsed: QuickParseResult): Date {
    const day = parsed.dateFound && parsed.start ? new Date(parsed.start) : new Date(selected);
    const hour = parsed.timeFound && parsed.start ? parsed.start.getHours() : 9;
    const minute = parsed.timeFound && parsed.start ? parsed.start.getMinutes() : 0;
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  }

  async function submitQuick() {
    const raw = quickText.trim();
    if (!raw) {
      setQuickErr(
        quickIsTodo
          ? '请输入待办内容，例如：明天 下午五点 交周报'
          : '请输入日程内容，例如：明天 15:00 产品评审 @会议室',
      );
      return;
    }
    const parsed = parseQuickAdd(quickParseText, new Date());
    if (quickIsTodo) {
      const title = parsed.title.trim() || raw;
      const due = quickTodoDueAt(parsed);
      try {
        const created = await api.createFragment({
          kind: 'text',
          content: title,
          raw_text: title,
          source: '日历',
          meta: { override: { cat: 'todo' }, src: '日历' },
          due_at: due.toISOString(),
        });
        setQuickOpen(false);
        setQuickText('');
        setQuickErr('');
        setSelected(new Date(due.getFullYear(), due.getMonth(), due.getDate()));
        setCursor(new Date(due.getFullYear(), due.getMonth(), 1));
        setRefreshKey((v) => v + 1);
        onOpenFragment(created);
      } catch (e) {
        setQuickErr(e instanceof Error ? e.message : '保存失败');
      }
      return;
    }
    const calId = defaultCalendarId();
    if (!calId) {
      setQuickErr('日历尚未初始化，请稍后重试');
      return;
    }
    const form = buildFormFromQuick(parsed, calId, quickReminder);
    try {
      const payload = formToPayload(form);
      await api.createEvent(payload);
      setQuickOpen(false);
      setQuickText('');
      setQuickErr('');
      const d = new Date(payload.start_at);
      setSelected(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
      setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setQuickErr(e instanceof Error ? e.message : '保存失败');
    }
  }

  function formToPayload(form: EventFormState): CalendarEventInput {
    const title = form.title.trim();
    if (!title) throw new Error('日程标题不能为空');
    let start_at: string;
    let end_at: string;
    if (form.allDay) {
      const s = parseLocalDate(form.startInput.slice(0, 10));
      let e0 = parseLocalDate(form.endInput.slice(0, 10));
      if (e0 < s) e0 = s;
      const e = addDays(e0, 1);
      start_at = s.toISOString();
      end_at = e.toISOString();
    } else {
      const s = new Date(form.startInput);
      const e = new Date(form.endInput);
      if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
        throw new Error('时间格式无效');
      }
      if (e < s) throw new Error('结束时间不能早于开始时间');
      start_at = s.toISOString();
      end_at = e.toISOString();
    }
    return {
      calendar_id: form.calendar_id,
      title,
      description: form.description.trim(),
      location: form.location.trim(),
      start_at,
      end_at,
      all_day: form.allDay,
      recurrence: form.recurrence,
      recurrence_until: form.recurrence ? form.recurrenceUntil || null : null,
      reminder_minutes: form.reminder,
      source_fragment_id: form.sourceFragmentId ?? null,
      color: form.color,
    };
  }

  async function saveDrawerEvent() {
    if (!drawer || drawerSaving) return;
    setDrawerSaving(true);
    setDrawerErr('');
    try {
      const payload = formToPayload(drawer);
      if (drawer.mode === 'new') await api.createEvent(payload);
      else if (drawer.id) await api.updateEvent(drawer.id, payload);
      const d = new Date(payload.start_at);
      setSelected(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
      setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
      setDrawer(null);
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setDrawerErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setDrawerSaving(false);
    }
  }

  async function deleteDrawerEvent() {
    if (!drawer?.id || !confirmDelEvent) {
      setConfirmDelEvent(true);
      window.setTimeout(() => setConfirmDelEvent(false), 3000);
      return;
    }
    try {
      await api.deleteEvent(drawer.id);
      setDrawer(null);
      setRefreshKey((v) => v + 1);
    } catch (e) {
      setDrawerErr(e instanceof Error ? e.message : '删除失败');
    }
  }

  const pickSearchResult = (
    r:
      | { kind: 'event'; ev: CalendarEventOccurrence }
      | { kind: 'todo'; todo: Fragment },
  ) => {
    setSearchOpen(false);
    setSearchQuery('');
    if (r.kind === 'event') {
      const d = new Date(r.ev.start_at);
      setSelected(startOfDay(d));
      setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
      setWeekStart(startOfWeek(d));
      setViewMode('month');
      openEditEvent(r.ev);
    } else {
      const d = new Date(r.todo.due_at!);
      setSelected(startOfDay(d));
      setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
      setWeekStart(startOfWeek(d));
      setViewMode('month');
      onOpenFragment(r.todo);
    }
  };

  const monthLabel = `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`;
  const weekLabel = `${weekStart.getMonth() + 1}月${weekStart.getDate()}日 - ${addDays(weekStart, 6).getMonth() + 1}月${addDays(weekStart, 6).getDate()}日`;

  useEffect(() => {
    if (!drawer) return;
    setDrawerNow(new Date());
    const timer = window.setInterval(() => setDrawerNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, [drawer !== null]);

  const drawerStartParts = drawer && !drawer.allDay ? splitDateTime(drawer.startInput) : null;
  const drawerEndParts = drawer && !drawer.allDay ? splitDateTime(drawer.endInput) : null;
  const drawerRelative = (() => {
    if (!drawer) return '';
    const s = drawer.allDay
      ? parseLocalDate(drawer.startInput.slice(0, 10))
      : new Date(drawer.startInput);
    const e = drawer.allDay
      ? addDays(parseLocalDate(drawer.endInput.slice(0, 10)), 1)
      : new Date(drawer.endInput);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return '';
    return relativeEventLabel(s, e, drawerNow);
  })();

  const agendaGroups = useMemo(() => {
    const map = new Map<string, CalendarEventOccurrence[]>();
    for (const ev of visibleEvents) {
      const d = new Date(ev.start_at);
      const k = dateKey(d);
      const arr = map.get(k) ?? [];
      arr.push(ev);
      map.set(k, arr);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visibleEvents]);

  const renderBriefingCard = (showHeader = true) => (
                  <div className="cal-briefing">
                    {showHeader && (
                    <div className="cal-briefing-head">
                      <div className="cal-briefing-title">
                        <span className="cal-briefing-dot" />
                        今日小笺
                      </div>
                      <button
                        type="button"
                        className="cal-briefing-refresh"
                        disabled={briefingLoading}
                        onClick={() => void loadBriefing(true)}
                      >
                        {briefingLoading ? '整理中…' : '换一换'}
                      </button>
                    </div>
                    )}
                    {briefingLoading && !briefing ? (
                      <div className="cal-briefing-loading">正在整理最近几天的记录…</div>
                    ) : briefingErr && !briefing ? (
                      <div className="cal-briefing-err">
                        {briefingErr}
                        <button type="button" onClick={() => void loadBriefing(true)}>
                          重试
                        </button>
                      </div>
                    ) : briefing ? (
                      <>
                        <div className="cal-briefing-overview">
                          {briefing.content.overview}
                        </div>
                        {(briefing.content.followups?.length > 0 ||
                          briefing.content.tips?.length > 0) && (
                          <button
                            type="button"
                            className="cal-briefing-more"
                            onClick={() => setBriefingExtraOpen((v) => !v)}
                          >
                            {briefingExtraOpen
                              ? '收起想一想与小提示'
                              : `展开想一想与小提示（${
                                  (briefing.content.followups?.length ?? 0) +
                                  (briefing.content.tips?.length ?? 0)
                                }）`}
                          </button>
                        )}
                        {briefingExtraOpen && briefing.content.followups?.length > 0 && (
                          <div className="cal-briefing-section">
                            <div className="cal-briefing-label">今天可以想一想</div>
                            {briefing.content.followups.map((f, i) => (
                              <div className="cal-briefing-followup" key={i}>
                                {f.topic && (
                                  <span className="cal-briefing-tag">{f.topic}</span>
                                )}
                                <div className="q">{f.question}</div>
                                {f.hint && <div className="hint">{f.hint}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                        {briefingExtraOpen && briefing.content.tips?.length > 0 && (
                          <div className="cal-briefing-section">
                            <div className="cal-briefing-label">今日小提示</div>
                            <ul className="cal-briefing-tips">
                              {briefing.content.tips.map((t, i) => (
                                <li key={i}>{t}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {briefing.content.warm_message && (
                          <div className="cal-briefing-warm">
                            {warmMessageWithEmoji(briefing.content.warm_message)}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="cal-empty">这一天还没有安排</div>
                    )}
                  </div>
  );

  return (
    <div className="cal-page">
      <div className="cal-top">
        <div className="cal-top-title">
          <div className="cal-kicker">日历 · CALENDAR</div>
          {viewMode === 'month' ? (
            <>
              <button
                type="button"
                className="cal-title-btn"
                onClick={() => {
                  setPickerYear(cursor.getFullYear());
                  setMonthPickerOpen((v) => !v);
                }}
                title="点击切换年月"
              >
                <h1>{monthLabel}</h1>
                <span className="cal-title-caret" />
              </button>
              {monthPickerOpen && (
                <>
                  <div
                    className="cal-month-picker-backdrop"
                    onClick={() => setMonthPickerOpen(false)}
                  />
                  <div className="cal-month-picker">
                    <div className="cal-mp-head">
                      <button
                        type="button"
                        onClick={() => setPickerYear((y) => y - 1)}
                        aria-label="上一年"
                      >
                        ‹
                      </button>
                      <b>{pickerYear}年</b>
                      <button
                        type="button"
                        onClick={() => setPickerYear((y) => y + 1)}
                        aria-label="下一年"
                      >
                        ›
                      </button>
                    </div>
                    <div className="cal-mp-grid">
                      {Array.from({ length: 12 }, (_, m) => {
                        const isCur = cursor.getFullYear() === pickerYear && cursor.getMonth() === m;
                        const isThisMonth =
                          today.getFullYear() === pickerYear && today.getMonth() === m;
                        return (
                          <button
                            key={m}
                            type="button"
                            className={
                              'cal-mp-month' +
                              (isCur ? ' on' : '') +
                              (isThisMonth ? ' today' : '')
                            }
                            onClick={() => {
                              const target =
                                isThisMonth
                                  ? new Date(today)
                                  : new Date(pickerYear, m, 1);
                              setCursor(new Date(pickerYear, m, 1));
                              setSelected(target);
                              setWeekStart(startOfWeek(target));
                              setMonthPickerOpen(false);
                            }}
                          >
                            {m + 1}月
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      className="cal-mp-today"
                      onClick={() => {
                        setCursor(new Date(today.getFullYear(), today.getMonth(), 1));
                        setSelected(new Date(today));
                        setWeekStart(startOfWeek(today));
                        setMonthPickerOpen(false);
                      }}
                    >
                      回到今天
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <h1>{viewMode === 'week' ? weekLabel : '未来 30 天'}</h1>
          )}
        </div>
        <div className="cal-top-controls">
          <button
            className="cal-icon-btn"
            title={viewMode === 'week' ? '上一周（[）' : '上个月（[）'}
            onClick={() => {
              if (viewMode === 'week') setWeekStart((w) => addDays(w, -7));
              else setCursor((c) => new Date(c.getFullYear(), c.getMonth() - 1, 1));
            }}
          >
            <Icon name="back" size={14} sw={2} />
          </button>
          <button
            className="cal-today-btn"
            title={`回到今天（${shortcutLabel(shortcuts.calendarToday)}）`}
            onClick={() => {
              setCursor(new Date(today.getFullYear(), today.getMonth(), 1));
              setWeekStart(startOfWeek(today));
              setSelected(new Date(today));
            }}
          >
            今天
          </button>
          <button
            className="cal-icon-btn"
            title={viewMode === 'week' ? '下一周（]）' : '下个月（]）'}
            onClick={() => {
              if (viewMode === 'week') setWeekStart((w) => addDays(w, 7));
              else setCursor((c) => new Date(c.getFullYear(), c.getMonth() + 1, 1));
            }}
          >
            <Icon name="chev" size={14} sw={2} />
          </button>
          <div className="cal-view-switch">
            <button
              className={viewMode === 'month' ? 'on' : ''}
              onClick={() => setViewMode('month')}
            >
              月
            </button>
            <button
              className={viewMode === 'week' ? 'on' : ''}
              onClick={() => {
                if (viewMode !== 'week') setWeekStart(startOfWeek(selected));
                setViewMode('week');
              }}
            >
              周
            </button>
            <button className={viewMode === 'agenda' ? 'on' : ''} onClick={() => setViewMode('agenda')}>
              议程
            </button>
          </div>
          <div
            className="cal-search"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSearchOpen(false);
            }}
          >
            <Icon name="search" size={13} sw={1.8} />
            <input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchQuery('');
                  setSearchOpen(false);
                }
                if (e.key === 'Enter' && searchResults[0]) {
                  e.preventDefault();
                  pickSearchResult(searchResults[0]);
                }
              }}
              placeholder="搜索日程或待办…"
            />
            {searchOpen && searchQuery.trim() && (
              <div className="cal-search-results">
                {searchResults.length === 0 ? (
                  <div className="cal-search-empty">没有匹配的日程或待办</div>
                ) : (
                  searchResults.map((r, idx) => {
                    if (r.kind === 'event') {
                      const d = new Date(r.ev.start_at);
                      const color = eventColor(r.ev, calMap);
                      return (
                        <button
                          key={`se-${r.ev.id}-${r.ev.start_at}-${idx}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            pickSearchResult(r);
                          }}
                        >
                          <span className="dot" style={{ background: color }} />
                          <span className="t">{r.ev.title}</span>
                          <span className="d">
                            {d.getMonth() + 1}/{d.getDate()}{' '}
                            {r.ev.all_day ? '全天' : fmtHourMin(r.ev.start_at)}
                          </span>
                        </button>
                      );
                    }
                    const d = new Date(r.todo.due_at!);
                    return (
                      <button
                        key={`st-${r.todo.id}`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          pickSearchResult(r);
                        }}
                      >
                        <span
                          className="dot"
                          style={{ background: r.todo.done ? 'var(--ink-muted)' : 'var(--cat-todo)' }}
                        />
                        <span className={'t' + (r.todo.done ? ' done' : '')}>{r.todo.content}</span>
                        <span className="d">
                          {d.getMonth() + 1}/{d.getDate()} {fmtHourMin(r.todo.due_at!)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
          <button className="cal-new-btn" onClick={openQuickAdd} title={`新建日程（${shortcutLabel(shortcuts.calendarNew)}）`}>
            <Icon name="plus" size={14} sw={2} />
            新建
          </button>
        </div>
        <div
          className={'dk-avatar cal-avatar'}
          onClick={onOpenAuth}
          title="账户与个人资料"
          style={{ cursor: 'pointer' }}
        >
          {avatarUrl ? (
            <img className="dk-avatar-img" src={fileUrl(avatarUrl)} alt="头像" />
          ) : (
            (displayName || '拾').slice(0, 1)
          )}
        </div>
      </div>

      {loadErr && <div className="dk-error">{loadErr}</div>}

      {viewMode === 'month' ? (
        <div className="cal-layout">
          <div className="cal-month-panel">
            <div className="cal-week-head">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="cal-grid" ref={monthGridRef}>
              {monthWeeks.map((week, wIdx) => {
                const weekStartDay = week[0];
                const weekEndDay = addDays(weekStartDay, 7);
                const multiEvents = visibleEvents.filter(isMultiDayEvent).filter((ev) => {
                  const evStart = startOfDay(new Date(ev.start_at));
                  const last = new Date(
                    Math.max(new Date(ev.start_at).getTime(), new Date(ev.end_at).getTime() - 1),
                  );
                  const evEnd = startOfDay(last);
                  return evEnd >= weekStartDay && evStart < weekEndDay;
                });
                type MultiBar = {
                  ev: CalendarEventOccurrence;
                  startIdx: number;
                  endIdx: number;
                  lane: number;
                  clipLeft: boolean;
                  clipRight: boolean;
                };
                const bars: MultiBar[] = [];
                const laneOcc: boolean[][] = [];
                const overflowMulti: CalendarEventOccurrence[] = [];
                for (const ev of multiEvents.sort(
                  (a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime(),
                )) {
                  const evStart = startOfDay(new Date(ev.start_at));
                  const last = new Date(
                    Math.max(new Date(ev.start_at).getTime(), new Date(ev.end_at).getTime() - 1),
                  );
                  const evEnd = startOfDay(last);
                  const startIdx = Math.max(0, diffDays(evStart, weekStartDay));
                  const endIdx = Math.min(6, diffDays(evEnd, weekStartDay));
                  if (startIdx > endIdx) continue;
                  let lane = 0;
                  while (lane < 3) {
                    if (!laneOcc[lane]) laneOcc[lane] = [];
                    let conflict = false;
                    for (let c = startIdx; c <= endIdx; c++) {
                      if (laneOcc[lane][c]) {
                        conflict = true;
                        break;
                      }
                    }
                    if (!conflict) break;
                    lane++;
                  }
                  if (lane >= 3) {
                    overflowMulti.push(ev);
                    continue;
                  }
                  for (let c = startIdx; c <= endIdx; c++) laneOcc[lane][c] = true;
                  bars.push({
                    ev,
                    startIdx,
                    endIdx,
                    lane,
                    clipLeft: diffDays(evStart, weekStartDay) < 0,
                    clipRight: diffDays(evEnd, weekStartDay) > 6,
                  });
                }
                const laneCount = Math.min(3, laneOcc.length);
                const multiOverflow = overflowMulti.length;
                const laneSpace = laneCount * 19 + (multiOverflow ? 20 : 0);
                const cellChipLimit = Math.max(
                  2,
                  Math.min(5, monthChips - laneCount - (multiOverflow ? 1 : 0)),
                );

                return (
                  <div className="cal-week-row" key={`week-${wIdx}-${dateKey(weekStartDay)}`}>
                    {week.map((day) => {
                      const dayEvents = eventsOnDay(day).filter((ev) => !isMultiDayEvent(ev));
                      const dayTodosCell = todosOnDay(day);
                      const cellItems = [
                        ...dayEvents.map((ev) => ({
                          kind: 'event' as const,
                          time: ev.all_day ? 0 : new Date(ev.start_at).getTime(),
                          ev,
                        })),
                        ...dayTodosCell.map((todo) => ({
                          kind: 'todo' as const,
                          time: new Date(todo.due_at!).getTime(),
                          todo,
                        })),
                      ].sort((a, b) => a.time - b.time);
                      const isToday = sameDay(day, today);
                      const isSelected = sameDay(day, selected);
                      const inMonth = day.getMonth() === cursor.getMonth();
                      const weekend = isWeekend(day);
                      const holiday = holidayLabel(day);
                      const isDrop = monthDropDate === dateKey(day);
                      return (
                        <div
                          key={dateKey(day) + day.getMonth()}
                          data-date={dateKey(day)}
                          className={
                            'cal-cell' +
                            (inMonth ? '' : ' other-month') +
                            (weekend ? ' weekend' : '') +
                            (holiday ? ' holiday' : '') +
                            (isToday ? ' today' : '') +
                            (isSelected ? ' selected' : '') +
                            (isDrop ? ' drop-target' : '')
                          }
                          onClick={() => setSelected(day)}
                          onContextMenu={(e) => openContextMenu(e, day)}
                          onMouseEnter={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setHoverInfo({ day, x: r.left + r.width / 2, y: r.top });
                          }}
                          onMouseLeave={() => setHoverInfo(null)}
                        >
                          <div className="cal-cell-head">
                            <span className="cal-daynum">{day.getDate()}</span>
                            <span className="cal-cell-tags">
                              {showDiaryEntry && diaryDays.has(dateKey(day)) && (
                                <span className="cal-diary-dot" title="这一天写了日记" />
                              )}
                              {holiday && <span className="cal-holiday-tag">{holiday}</span>}
                              {isToday && <span className="cal-today-tag">今天</span>}
                            </span>
                          </div>
                          {laneSpace > 0 && (
                            <div
                              className="cal-cell-multi-space"
                              style={{ height: laneSpace }}
                            />
                          )}
                          <div className="cal-cell-events cal-cell-events--dots">
                            {cellItems.slice(0, cellChipLimit).map((item, idx) => {
                              if (item.kind === 'todo') {
                                const todo = item.todo;
                                return (
                                  <button
                                    key={`todo-${todo.id}`}
                                    className={
                                      'cal-chip cal-todo-chip' +
                                      (todo.done ? ' done' : '') +
                                      (monthDragId === `todo-${todo.id}` ? ' dragging' : '')
                                    }
                                    style={{ ['--cal-color' as string]: 'var(--cat-todo)' }}
                                    title={`${todo.content}（拖动可改期）`}
                                    onClick={(e) => e.stopPropagation()}
                                    onPointerDown={(e) => startMonthTodoDrag(e, todo)}
                                    onContextMenu={(e) => openTodoMenu(e, todo)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        onOpenFragment(todo);
                                      }
                                    }}
                                  >
                                    <span className="cal-chip-dot" />
                                  </button>
                                );
                              }
                              const ev = item.ev;
                              const color = eventColor(ev, calMap);
                              return (
                                <button
                                  key={`${ev.id}-${ev.start_at}-${idx}`}
                                  className={
                                    'cal-chip' +
                                    (ev.all_day ? ' all-day' : '') +
                                    (monthDragId === ev.id ? ' dragging' : '')
                                  }
                                  style={{ ['--cal-color' as string]: color }}
                                  title={`${ev.title}（拖动可改期）`}
                                  onClick={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => startMonthEventDrag(e, ev)}
                                  onContextMenu={(e) => openEventMenu(e, ev)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      setSelected(day);
                                      openEditEvent(ev);
                                    }
                                  }}
                                >
                                  <span className="cal-chip-dot" />
                                </button>
                              );
                            })}
                            {cellItems.length > cellChipLimit && (
                              <button
                                className="cal-more"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelected(day);
                                }}
                              >
                                +{cellItems.length - cellChipLimit}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {(laneCount > 0 || multiOverflow > 0) && (
                      <div
                        className="cal-week-bars"
                        style={{
                          gridTemplateRows: `repeat(${laneCount + (multiOverflow ? 1 : 0)}, 17px)`,
                          height: laneCount * 19 + (multiOverflow ? 20 : 0) - 2,
                        }}
                      >
                        {bars.map((bar) => {
                          const color = eventColor(bar.ev, calMap);
                          return (
                            <button
                              key={`${bar.ev.id}-${bar.ev.start_at}-${bar.lane}`}
                              className={
                                'cal-multi-bar' +
                                (bar.clipLeft ? ' clip-left' : '') +
                                (bar.clipRight ? ' clip-right' : '') +
                                (monthDragId === bar.ev.id ? ' dragging' : '')
                              }
                              style={{
                                gridColumn: `${bar.startIdx + 1} / span ${bar.endIdx - bar.startIdx + 1}`,
                                gridRow: bar.lane + 1,
                                ['--cal-color' as string]: color,
                              }}
                              title={`${bar.ev.title}（${fmtDayTitle(new Date(bar.ev.start_at))}）`}
                              onClick={(e) => e.stopPropagation()}
                              onPointerDown={(e) => startMonthEventDrag(e, bar.ev)}
                              onContextMenu={(e) => openEventMenu(e, bar.ev)}
                            >
                              <span className="cal-multi-bar-title">{bar.ev.title}</span>
                            </button>
                          );
                        })}
                        {multiOverflow > 0 && (
                          <button
                            type="button"
                            className="cal-multi-overflow"
                            style={{ gridColumn: '1 / -1', gridRow: laneCount + 1 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              const target = startOfDay(new Date(overflowMulti[0].start_at));
                              setSelected(target);
                            }}
                            title="点击查看这一天隐藏的跨天日程"
                          >
                            +{multiOverflow} 跨天日程
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <aside className="cal-side">
            <div className="cal-side-head">
              <div>
                <div className="cal-side-date">
                  {fmtDayTitle(selected)}
                  {holidayLabel(selected) && (
                    <span className="cal-holiday-tag" style={{ marginLeft: 7 }}>
                      {holidayLabel(selected)}
                    </span>
                  )}
                </div>
                {(() => {
                  const l = lunarOf(selected);
                  return (
                    <div className="cal-side-lunar">
                      {l
                        ? `农历${l.monthDay}${l.jieQi ? ` · ${l.jieQi}` : ''}${l.festivals.length ? ` · ${l.festivals[0]}` : ''}`
                        : ''}
                    </div>
                  );
                })()}
                <div className="cal-side-sub">
                  {selectedEvents.length + dayTodos.length} 项安排
                  {dayTodos.length ? `（日程 ${selectedEvents.length} · 待办 ${dayTodos.length}）` : ''}
                </div>
              </div>
              <div className="cal-head-actions">
                {onOpenDiary && showDiaryEntry && (
                  <button
                    type="button"
                    className="cal-add-day-btn"
                    onClick={() => onOpenDiary(dateKey(selected))}
                    title="写日记 / 查看这天日记"
                  >
                    <Icon name="book" size={13} sw={1.8} />
                  </button>
                )}
                <button className="cal-add-day-btn" onClick={openNewOnSelected} title="在选中日期添加日程">
                  <Icon name="plus" size={13} sw={2} />
                </button>
              </div>
            </div>

            <div className="cal-side-scroll">
              {selectedAgenda.length === 0 ? (
                dateKey(selected) === dateKey(today) ? (
                  renderBriefingCard()
                ) : (
                  <div className="cal-empty">这一天还没有安排</div>
                )
              ) : (
                <>
                <div className="cal-side-events">
                  {selectedAgenda.map((item, idx) => {
                    if (item.kind === 'todo') {
                      const t = item.todo;
                      return (
                        <div
                          className={
                            'cal-side-todo cal-side-agenda-todo' + (t.done ? ' done' : '')
                          }
                          key={`todo-${t.id}`}
                          onContextMenu={(e) => openTodoMenu(e, t)}
                        >
                          <span className="cal-side-time">{fmtHourMin(t.due_at!)}</span>
                          <span className="cal-side-bar" style={{ background: 'var(--cat-todo)' }} />
                          <button
                            className={'cal-todo-check' + (t.done ? ' on' : '')}
                            title={t.done ? '标记未完成' : '标记完成'}
                            onClick={() => onToggleTodo(t)}
                          >
                            {t.done && <Icon name="check" size={10} sw={2.4} />}
                          </button>
                          <button className="cal-todo-text" onClick={() => onOpenFragment(t)}>
                            {t.content}
                          </button>
                          <span className="cal-side-actions">
                            <button
                              type="button"
                              className="cal-side-act"
                              title="延后一天"
                              onClick={(e) => {
                                e.stopPropagation();
                                void postponeTodoQuick(t);
                              }}
                            >
                              延后
                            </button>
                            <button
                              type="button"
                              className={
                                'cal-side-act danger' +
                                (quickConfirm === `todo:${t.id}` ? ' confirm' : '')
                              }
                              title="删除待办"
                              onClick={(e) => {
                                e.stopPropagation();
                                askQuickConfirm(`todo:${t.id}`, () => void deleteTodoQuick(t));
                              }}
                            >
                              {quickConfirm === `todo:${t.id}` ? '确认' : '删除'}
                            </button>
                          </span>
                        </div>
                      );
                    }
                    const ev = item.ev;
                    const color = eventColor(ev, calMap);
                    return (
                      <div
                        key={`${ev.id}-${ev.start_at}-${idx}`}
                        role="button"
                        tabIndex={0}
                        className="cal-side-event"
                        style={{ ['--cal-color' as string]: color }}
                        onClick={() => openEditEvent(ev)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openEditEvent(ev);
                          }
                        }}
                        onContextMenu={(e) => openEventMenu(e, ev)}
                      >
                        <span className="cal-side-time cal-side-event-time">
                          {fmtEventTimeRange(ev)}
                        </span>
                        <span className="cal-side-bar" />
                        <span className="cal-side-main">
                          <b>{ev.title}</b>
                          <i>
                            {ev.location}
                          </i>
                        </span>
                        <span className="cal-side-actions">
                          <button
                            type="button"
                            className="cal-side-act"
                            title="编辑日程"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditEvent(ev);
                            }}
                          >
                            <Icon name="pen" size={11} sw={1.8} />
                          </button>
                          <button
                            type="button"
                            className={
                              'cal-side-act danger' +
                              (quickConfirm === `ev:${ev.id}` ? ' confirm' : '')
                            }
                            title="删除日程"
                            onClick={(e) => {
                              e.stopPropagation();
                              askQuickConfirm(`ev:${ev.id}`, () => void deleteEventQuick(ev));
                            }}
                          >
                            {quickConfirm === `ev:${ev.id}` ? '确认' : '删除'}
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </div>
                {dateKey(selected) === dateKey(today) && (
                  <div className="cal-briefing-busy">
                    <div className="cal-briefing-toggle-row">
                      <span className="cal-briefing-title">
                        <span className="cal-briefing-dot" />
                        今日小笺
                      </span>
                      <span className="cal-briefing-toggle-actions">
                        {briefingOpen && (
                          <button
                            type="button"
                            className="cal-briefing-refresh"
                            disabled={briefingLoading}
                            onClick={() => void loadBriefing(true)}
                          >
                            {briefingLoading ? '整理中…' : '换一换'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="cal-briefing-toggle-label"
                          onClick={() => setBriefingOpen((v) => !v)}
                        >
                          {briefingOpen ? '收起' : '展开'}
                        </button>
                      </span>
                    </div>
                    {!briefingOpen && briefing && (
                      <div className="cal-briefing-mini">{briefing.content.overview}</div>
                    )}
                    {briefingOpen && renderBriefingCard(false)}
                  </div>
                )}
                </>
              )}

            </div>
          </aside>
        </div>
      ) : viewMode === 'week' ? (
        <WeekGrid
          weekDays={Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))}
          events={visibleEvents}
          calMap={calMap}
          today={today}
          selected={selected}
          todos={pendingTodos}
          onSelectDay={(d) => setSelected(d)}
          onOpenEvent={openEditEvent}
          onOpenTodo={onOpenFragment}
          onCreateSlot={openNewAt}
          onReschedule={(ev, d, end) => void rescheduleEvent(ev, d, end)}
          onContextMenu={(e, d, m) => openContextMenu(e, d, m)}
          onEventMenu={openEventMenu}
          onTodoMenu={openTodoMenu}
        />
      ) : (
        <div className="cal-agenda">
          {loading && !agendaGroups.length ? (
            <div className="cal-empty">加载中…</div>
          ) : agendaGroups.length === 0 ? (
            <div className="cal-empty">未来 30 天还没有日程</div>
          ) : (
            agendaGroups.map(([key, list]) => {
              const d = parseLocalDate(key);
              return (
                <section className="cal-agenda-group" key={key}>
                  <div className="cal-agenda-date">
                    {fmtDayTitle(d)}
                    {holidayLabel(d) && <span className="cal-holiday-tag">{holidayLabel(d)}</span>}
                    {sameDay(d, today) && <span className="cal-today-tag">今天</span>}
                  </div>
                  <div className="cal-agenda-list">
                    {list.map((ev, idx) => {
                      const color = eventColor(ev, calMap);
                      return (
                        <button
                          key={`${ev.id}-${ev.start_at}-${idx}`}
                          className="cal-agenda-row"
                          style={{ ['--cal-color' as string]: color }}
                          onClick={() => openEditEvent(ev)}
                        >
                          <span className="cal-agenda-time cal-side-event-time">
                            {fmtEventTimeRange(ev)}
                          </span>
                          <span className="cal-side-bar" />
                          <span className="cal-agenda-main">
                            <b>{ev.title}</b>
                            <i>
                              {ev.location}
                            </i>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>
      )}

      {dragHint && (
        <div
          className="cal-drag-hint"
          style={{ left: dragHint.x + 14, top: dragHint.y + 14 }}
        >
          {dragHint.text}
        </div>
      )}

      {/* 日历右键菜单 */}
      {ctxMenu && (
        <div
          className="cal-ctx-backdrop"
          onPointerDown={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
        />
      )}
      {ctxMenu && (
        <div
          className="cal-context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          {ctxMenu.kind === 'cell' && (
            <>
              <div className="cal-ctx-title">{fmtDayTitle(ctxMenu.day)}</div>
              <button onClick={() => openSubjectPrompt('event')}>
                <Icon name="calendar" size={13} sw={1.8} />
                新建日程
              </button>
              <button onClick={() => openSubjectPrompt('allDay')}>
                <Icon name="sun" size={13} sw={1.8} />
                新建全天日程
              </button>
              <div className="cal-ctx-sep" />
              <button onClick={() => openSubjectPrompt('todo')}>
                <Icon name="check" size={13} sw={1.8} />
                新建待办
              </button>
            </>
          )}
          {ctxMenu.kind === 'event' && (() => {
            const ev = ctxMenu.ev;
            return (
              <>
                <div className="cal-ctx-title">{ev.title}</div>
                <button
                  onClick={() => {
                    setCtxMenu(null);
                    openEditEvent(ev);
                  }}
                >
                  <Icon name="pen" size={13} sw={1.8} />
                  编辑日程
                </button>
                <button onClick={() => void copyEvent(ev)}>
                  <Icon name="plus" size={13} sw={1.8} />
                  复制日程
                </button>
                <button
                  onClick={() => {
                    setCtxMenu(null);
                    const orig = new Date(ev.start_at);
                    const target = addDays(startOfDay(orig), 1);
                    const ns = ev.all_day
                      ? new Date(orig.getTime() + 86400000)
                      : new Date(
                          target.getFullYear(),
                          target.getMonth(),
                          target.getDate(),
                          orig.getHours(),
                          orig.getMinutes(),
                          orig.getSeconds(),
                        );
                    void rescheduleEvent(ev, ns);
                  }}
                >
                  <Icon name="chev" size={13} sw={1.8} />
                  移到明天
                </button>
                <div className="cal-ctx-sep" />
                <button className="danger" onClick={() => void deleteEventQuick(ev)}>
                  <Icon name="lock" size={13} sw={1.8} />
                  删除日程
                </button>
              </>
            );
          })()}
          {ctxMenu.kind === 'todo' && (() => {
            const todo = ctxMenu.todo;
            return (
              <>
                <div className="cal-ctx-title">{todo.content}</div>
                <button
                  onClick={() => {
                    setCtxMenu(null);
                    onOpenFragment(todo);
                  }}
                >
                  <Icon name="pen" size={13} sw={1.8} />
                  打开详情
                </button>
                <button
                  onClick={() => {
                    setCtxMenu(null);
                    onToggleTodo(todo);
                  }}
                >
                  <Icon name="check" size={13} sw={1.8} />
                  {todo.done ? '恢复待办' : '标记完成'}
                </button>
                {todo.due_at && (
                  <button
                    onClick={() => {
                      setCtxMenu(null);
                      const orig = new Date(todo.due_at!);
                      void rescheduleTodo(todo, addDays(startOfDay(orig), 1));
                    }}
                  >
                    <Icon name="chev" size={13} sw={1.8} />
                    移到明天
                  </button>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* 右键快速填写主题 */}
      {subjectPrompt && (
        <div
          className="cal-modal-backdrop"
          onClick={() => {
            if (!subjectBusy) setSubjectPrompt(null);
          }}
        >
          <div className="cal-quick cal-subject-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cal-quick-head">
              <span>
                {subjectPrompt.kind === 'todo'
                  ? '新建待办'
                  : subjectPrompt.kind === 'allDay'
                    ? '新建全天日程'
                    : '新建日程'}
              </span>
              <button
                className="cal-modal-x"
                onClick={() => {
                  if (!subjectBusy) setSubjectPrompt(null);
                }}
              >
                ×
              </button>
            </div>
            <div className="cal-subject-meta">
              {fmtDayTitle(subjectPrompt.day)}
              {' · '}
              {subjectPrompt.kind === 'allDay'
                ? '全天'
                : (() => {
                    const m = subjectPrompt.minutes ?? 9 * 60;
                    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
                  })()}
              <span>（创建后可继续在详情中调整时间）</span>
            </div>
            <input
              ref={subjectInputRef}
              className="cal-quick-input"
              placeholder="主题"
              value={subjectText}
              onChange={(e) => setSubjectText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') void submitSubject();
                if (e.key === 'Escape' && !subjectBusy) setSubjectPrompt(null);
              }}
              disabled={subjectBusy}
            />
            {subjectErr && <div className="cal-form-err">{subjectErr}</div>}
            <div className="cal-quick-foot">
              <div style={{ flex: 1 }} />
              <button
                className="cal-ghost-btn"
                disabled={subjectBusy}
                onClick={() => setSubjectPrompt(null)}
              >
                取消
              </button>
              <button
                className="cal-primary-btn"
                disabled={subjectBusy || !subjectText.trim()}
                onClick={() => void submitSubject()}
              >
                {subjectBusy ? '创建中…' : '创建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 月视图日期悬停：农历信息 */}
      {hoverInfo && viewMode === 'month' && (() => {
        const l = lunarOf(hoverInfo.day);
        const holiday = holidayLabel(hoverInfo.day);
        const tags = Array.from(
          new Set([holiday, ...(l?.festivals ?? [])].filter((x): x is string => !!x)),
        );
        return (
          <div
            className="cal-hover-tip"
            style={{ left: hoverInfo.x, top: hoverInfo.y - 8 }}
          >
            <div className="tip-date">
              {hoverInfo.day.getMonth() + 1}月{hoverInfo.day.getDate()}日 周
              {WEEKDAYS[(hoverInfo.day.getDay() + 6) % 7]}
            </div>
            {l && (
              <div className="tip-lunar">
                农历{l.monthDay}
                {l.jieQi ? ` · ${l.jieQi}` : ''}
              </div>
            )}
            {l && (
              <div className="tip-sub">
                {l.ganzhiYear}年 · 属{l.zodiac}
              </div>
            )}
            {tags.length > 0 && <div className="tip-tags">{tags.join(' · ')}</div>}
            {(() => {
              const dayEvs = eventsOnDay(hoverInfo.day).filter((ev) => !isMultiDayEvent(ev));
              const dayTds = todosOnDay(hoverInfo.day);
              const total = dayEvs.length + dayTds.length;
              if (total === 0) return null;
              return (
                <div className="tip-events">
                  {dayTds.slice(0, 3).map((t) => (
                    <div key={`tip-todo-${t.id}`}>
                      <span>{fmtHourMin(t.due_at!)}</span>
                      <b>{t.content}</b>
                    </div>
                  ))}
                  {dayEvs.slice(0, 3).map((ev) => (
                    <div key={`tip-ev-${ev.id}-${ev.start_at}`}>
                      <span>{ev.all_day ? '全天' : fmtHourMin(ev.start_at)}</span>
                      <b>{ev.title}</b>
                    </div>
                  ))}
                  {total > 4 && <em>还有 {total - 4} 项…</em>}
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* 快速添加弹层 */}
      {quickOpen && (
        <div className="cal-modal-backdrop" onClick={() => setQuickOpen(false)}>
          <div className="cal-quick" onClick={(e) => e.stopPropagation()}>
            <div className="cal-quick-head">
              <span>
                <Icon name={quickIsTodo ? 'check' : 'plus'} size={14} sw={2} />{' '}
                {quickIsTodo ? '新建待办' : '新建日程'}
              </span>
              <button className="cal-modal-x" onClick={() => setQuickOpen(false)}>
                ×
              </button>
            </div>
            <div className="cal-kind-switch" role="tablist" aria-label="创建类型">
              <button
                type="button"
                className={quickKind === 'event' && !quickTodoPrefix.test(quickText) ? 'active' : ''}
                onClick={() => setQuickKind('event')}
              >
                日程
              </button>
              <button
                type="button"
                className={quickIsTodo ? 'active' : ''}
                onClick={() => setQuickKind('todo')}
              >
                待办
              </button>
            </div>
            <input
              ref={quickInputRef}
              className="cal-quick-input"
              placeholder={
                quickIsTodo
                  ? '例如：明天 下午五点 交周报'
                  : '例如：明天 15:00 产品评审 @会议室 1小时 #工作'
              }
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') void submitQuick();
                if (e.key === 'Escape') setQuickOpen(false);
              }}
            />
            {quickText.trim() && (
              <div className="cal-quick-parsed">
                <span className="cal-parse-chip">
                  {quickParsed.dateFound
                    ? fmtDayTitle(new Date(quickParsed.start || selected))
                    : `默认 ${fmtDayTitle(selected)}`}
                </span>
                {quickIsTodo ? (
                  <span className="cal-parse-chip">
                    {quickParsed.timeFound
                      ? fmtHourMin(quickTodoDueAt(quickParsed).toISOString())
                      : '09:00'}
                  </span>
                ) : (
                  <>
                    <span className="cal-parse-chip">
                      {quickParsed.timeFound
                        ? `${fmtHourMin((quickParsed.start || new Date()).toISOString())}–${fmtHourMin((quickParsed.end || new Date()).toISOString())}`
                        : '全天'}
                    </span>
                    {quickParsed.recurrence && (
                      <span className="cal-parse-chip">重复</span>
                    )}
                    {quickParsed.location && (
                      <span className="cal-parse-chip">@{quickParsed.location}</span>
                    )}
                  </>
                )}
              </div>
            )}
            {quickIsTodo ? (
              <div className="cal-subject-meta">
                保存后自动归类为待办，可在详情中继续调整时间
              </div>
            ) : (
              <div className="cal-quick-row">
                <label>
                  提醒
                  <select value={quickReminder} onChange={(e) => setQuickReminder(Number(e.target.value))}>
                    <option value={5}>提前 5 分钟</option>
                    <option value={10}>提前 10 分钟</option>
                    <option value={15}>提前 15 分钟</option>
                    <option value={30}>提前 30 分钟</option>
                    <option value={60}>提前 1 小时</option>
                    <option value={0}>不提醒</option>
                  </select>
                </label>
              </div>
            )}
            {quickErr && <div className="cal-form-err">{quickErr}</div>}
            <div className="cal-quick-foot">
              {!quickIsTodo && (
                <button
                  className="cal-ghost-btn"
                  onClick={() => {
                    const parsed = parseQuickAdd(quickText || '新日程', new Date());
                    const calId = defaultCalendarId();
                    setDrawer(buildFormFromQuick(parsed, calId, quickReminder));
                    setQuickOpen(false);
                    setDrawerErr('');
                  }}
                >
                  更多选项
                </button>
              )}
              <div style={{ flex: 1 }} />
              <button className="cal-ghost-btn" onClick={() => setQuickOpen(false)}>
                取消
              </button>
              <button className="cal-primary-btn" onClick={() => void submitQuick()}>
                {quickIsTodo ? '创建待办 (Enter)' : '保存 (Enter)'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 日程详情 / 编辑抽屉 */}
      {drawer && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawer(null)} />
          <aside className="drawer cal-event-drawer" role="dialog" aria-label="日程详情">
            <header className="drawer-head">
              <div className="drawer-head-left">
                <span
                  className="cal-dot"
                  style={{
                    background:
                      drawer.color || calMap.get(drawer.calendar_id)?.color || '#2F6B5F',
                  }}
                />
                <span className="cal-drawer-title">{drawer.mode === 'new' ? '新建日程' : '日程'}</span>
              </div>
              <button className="drawer-close" onClick={() => setDrawer(null)}>
                ×
              </button>
            </header>
            <div className="drawer-body cal-form">
              {drawerRelative && (
                <div className="cal-relative-banner">
                  <span
                    className="cal-relative-dot"
                    style={{
                      background:
                        drawer.color || calMap.get(drawer.calendar_id)?.color || '#2F6B5F',
                    }}
                  />
                  {drawerRelative}
                </div>
              )}
              {drawer.isRecurring && (
                <div className="cal-repeat-note">重复日程：修改会作用于整个重复系列</div>
              )}
              <label className="cal-field cal-title-field">
                <span>
                  标题 <em className="cal-req">*</em>
                </span>
                <input
                  autoFocus={drawer.mode === 'new'}
                  value={drawer.title}
                  onChange={(e) => setDrawer({ ...drawer, title: e.target.value })}
                  placeholder="日程标题"
                />
              </label>
              <div className="cal-dt-card">
                <label className="cal-check-row">
                  <input
                    type="checkbox"
                    checked={drawer.allDay}
                    onChange={(e) => {
                      const allDay = e.target.checked;
                      if (allDay) {
                        const sKey = drawer.startInput.slice(0, 10);
                        const eKey = drawer.endInput.slice(0, 10);
                        setDrawer({
                          ...drawer,
                          allDay,
                          startInput: sKey,
                          endInput: eKey >= sKey ? eKey : sKey,
                        });
                      } else {
                        const s = parseLocalDate(drawer.startInput.slice(0, 10));
                        const { time: st } = splitDateTime(drawer.startInput);
                        const { time: et } = splitDateTime(drawer.endInput);
                        const start = new Date(
                          s.getFullYear(),
                          s.getMonth(),
                          s.getDate(),
                          Number(st.slice(0, 2)),
                          Number(st.slice(3, 5)),
                        );
                        const end = new Date(
                          s.getFullYear(),
                          s.getMonth(),
                          s.getDate(),
                          Number(et.slice(0, 2)),
                          Number(et.slice(3, 5)),
                        );
                        if (end <= start) end.setTime(start.getTime() + 3600000);
                        setDrawer({
                          ...drawer,
                          allDay,
                          startInput: toDatetimeLocal(start),
                          endInput: toDatetimeLocal(end),
                        });
                      }
                    }}
                  />
                  <span>全天事件</span>
                </label>
                <div className="cal-dt-field">
                  <span className="cal-dt-label">
                    开始 <em className="cal-req">*</em>
                  </span>
                  <div className="cal-dt-inline">
                    <input
                      type="date"
                      className="cal-dt-date"
                      value={drawer.allDay ? drawer.startInput.slice(0, 10) : drawerStartParts!.date}
                      onChange={(e) => {
                        const date = e.target.value;
                        if (drawer.allDay) {
                          setDrawer({ ...drawer, startInput: date });
                        } else {
                          const nextStart = joinDateTime(date, drawerStartParts!.time);
                          let nextEnd = drawer.endInput;
                          if (new Date(nextEnd) < new Date(nextStart)) {
                            const s = new Date(nextStart);
                            nextEnd = toDatetimeLocal(new Date(s.getTime() + 3600000));
                          }
                          setDrawer({ ...drawer, startInput: nextStart, endInput: nextEnd });
                        }
                      }}
                    />
                    {!drawer.allDay && (
                      <TimePicker
                        value={drawerStartParts!.time}
                        onChange={(t) =>
                          setDrawer({
                            ...drawer,
                            startInput: joinDateTime(drawerStartParts!.date, t),
                          })
                        }
                      />
                    )}
                  </div>
                </div>
                <div className="cal-dt-field">
                  <span className="cal-dt-label">
                    结束 <em className="cal-req">*</em>
                  </span>
                  <div className="cal-dt-inline">
                    <input
                      type="date"
                      className="cal-dt-date"
                      value={drawer.allDay ? drawer.endInput.slice(0, 10) : drawerEndParts!.date}
                      onChange={(e) => {
                        const date = e.target.value;
                        if (drawer.allDay) {
                          setDrawer({ ...drawer, endInput: date });
                        } else {
                          setDrawer({
                            ...drawer,
                            endInput: joinDateTime(date, drawerEndParts!.time),
                          });
                        }
                      }}
                    />
                    {!drawer.allDay && (
                      <TimePicker
                        value={drawerEndParts!.time}
                        onChange={(t) =>
                          setDrawer({
                            ...drawer,
                            endInput: joinDateTime(drawerEndParts!.date, t),
                          })
                        }
                      />
                    )}
                  </div>
                </div>
              </div>
              <div className="cal-field">
                <span>提醒</span>
                <MiniSelect
                  value={String(drawer.reminder)}
                  options={[
                    { value: '5', label: '提前 5 分钟' },
                    { value: '10', label: '提前 10 分钟' },
                    { value: '15', label: '提前 15 分钟' },
                    { value: '30', label: '提前 30 分钟' },
                    { value: '60', label: '提前 1 小时' },
                    { value: '0', label: '不提醒' },
                  ]}
                  onChange={(v) => setDrawer({ ...drawer, reminder: Number(v) })}
                />
              </div>
              <div className="cal-field">
                <span>重复</span>
                <MiniSelect
                  value={drawer.recurrence}
                  options={[
                    { value: '', label: '不重复' },
                    { value: 'daily', label: '每天' },
                    { value: 'weekly', label: '每周' },
                    { value: 'biweekly', label: '每两周' },
                    { value: 'monthly', label: '每月' },
                  ]}
                  onChange={(v) => setDrawer({ ...drawer, recurrence: v })}
                />
              </div>
              {drawer.recurrence && (
                <label className="cal-field">
                  <span>重复截止日期（可选）</span>
                  <input
                    type="date"
                    value={drawer.recurrenceUntil}
                    onChange={(e) => setDrawer({ ...drawer, recurrenceUntil: e.target.value })}
                  />
                </label>
              )}
              <label className="cal-field">
                <span>颜色</span>
                <div className="cal-color-picker">
                  <button
                    type="button"
                    className={'cal-color-default' + (!drawer.color ? ' on' : '')}
                    onClick={() => setDrawer({ ...drawer, color: null })}
                    title="跟随默认颜色"
                  >
                    默认
                  </button>
                  {EVENT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={'cal-color-opt' + (drawer.color === c ? ' on' : '')}
                      style={{ background: c }}
                      title={c}
                      onClick={() => setDrawer({ ...drawer, color: c })}
                    />
                  ))}
                </div>
              </label>
              <label className="cal-field">
                <span>地点</span>
                <input
                  value={drawer.location}
                  onChange={(e) => setDrawer({ ...drawer, location: e.target.value })}
                  placeholder="可选"
                />
              </label>
              <label className="cal-field">
                <span>备注</span>
                <textarea
                  rows={4}
                  value={drawer.description}
                  onChange={(e) => setDrawer({ ...drawer, description: e.target.value })}
                  placeholder="可选"
                />
              </label>
              {drawerErr && <div className="cal-form-err">{drawerErr}</div>}
              <div className="cal-form-foot">
                {drawer.mode === 'edit' && (
                  <button
                    className={'drawer-btn danger' + (confirmDelEvent ? ' confirm' : '')}
                    onClick={() => void deleteDrawerEvent()}
                    onMouseLeave={() => setConfirmDelEvent(false)}
                  >
                    {confirmDelEvent ? '确认删除？' : '删除'}
                  </button>
                )}
                <div style={{ flex: 1 }} />
                <button className="drawer-btn" onClick={() => setDrawer(null)}>
                  取消
                </button>
                <button
                  className="drawer-btn primary"
                  disabled={drawerSaving || !drawer.title.trim()}
                  onClick={() => void saveDrawerEvent()}
                >
                  {drawerSaving ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          </aside>
        </>
      )}

    </div>
  );
}

function WeekGrid({
  weekDays,
  events,
  calMap,
  today,
  selected,
  todos,
  onSelectDay,
  onOpenEvent,
  onOpenTodo,
  onCreateSlot,
  onReschedule,
  onContextMenu,
  onEventMenu,
  onTodoMenu,
}: {
  weekDays: Date[];
  events: CalendarEventOccurrence[];
  calMap: Map<string, Calendar>;
  today: Date;
  selected: Date;
  todos: Fragment[];
  onSelectDay: (d: Date) => void;
  onOpenEvent: (ev: CalendarEventOccurrence) => void;
  onOpenTodo: (f: Fragment) => void;
  onCreateSlot: (day: Date, minutes: number) => void;
  onReschedule: (ev: CalendarEventOccurrence, newStart: Date, newEnd?: Date) => void;
  onContextMenu: (e: React.MouseEvent, day: Date, minutes: number) => void;
  onEventMenu: (e: React.MouseEvent, ev: CalendarEventOccurrence) => void;
  onTodoMenu: (e: React.MouseEvent, todo: Fragment) => void;
}) {
  const HOUR_H = 48;
  const SNAP = 15;
  const scrollRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const [dragPreview, setDragPreview] = useState<{
    evId: string;
    dayIdx: number;
    startMin: number;
    durationMin: number;
  } | null>(null);
  const [nowTick, setNowTick] = useState(() => new Date());
  const [dragHint, setDragHint] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(new Date()), 60000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    // 默认滚动到早上 8 点附近
    if (scrollRef.current) scrollRef.current.scrollTop = 8 * HOUR_H - 16;
  }, [weekDays[0].getTime()]);

  const allDayForDay = (day: Date) =>
    events
      .filter((ev) => ev.all_day && eventCoversDay(ev, day))
      .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());

  const timedForDay = (day: Date) =>
    events
      .filter((ev) => !ev.all_day && eventCoversDay(ev, day))
      .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());

  const todosForDay = (day: Date) =>
    todos
      .filter((t) => t.due_at && dateKey(new Date(t.due_at)) === dateKey(day))
      .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());

  const startDrag = (
    e: React.PointerEvent,
    ev: CalendarEventOccurrence,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origStart = new Date(ev.start_at).getTime();
    const origEnd = new Date(ev.end_at).getTime();
    const durationMin = Math.max(15, Math.round((origEnd - origStart) / 60000));
    const durationMs = durationMin * 60000;
    let moved = false;
    let targetDayIdx = -1;
    let targetStart: Date | null = null;
    const cols = colsRef.current;
    if (!cols) return;
    const rect = cols.getBoundingClientRect();
    const colWidth = rect.width / 7;

    const compute = (clientX: number, clientY: number) => {
      const dayIdx = Math.max(0, Math.min(6, Math.floor((clientX - rect.left) / colWidth)));
      const rawMin = ((clientY - rect.top) / HOUR_H) * 60;
      const snapped = Math.max(
        0,
        Math.min(24 * 60 - durationMin, Math.round(rawMin / SNAP) * SNAP),
      );
      const day = weekDays[dayIdx];
      const start = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        Math.floor(snapped / 60),
        snapped % 60,
      );
      return { dayIdx, startMin: snapped, start };
    };

    const onMove = (me: PointerEvent) => {
      if (!moved && Math.hypot(me.clientX - startX, me.clientY - startY) < 4) return;
      moved = true;
      const c = compute(me.clientX, me.clientY);
      targetDayIdx = c.dayIdx;
      targetStart = c.start;
      setDragPreview({
        evId: ev.id,
        dayIdx: c.dayIdx,
        startMin: c.startMin,
        durationMin,
      });
      const end = new Date(c.start.getTime() + durationMin * 60000);
      setDragHint({
        x: me.clientX,
        y: me.clientY,
        text: `${fmtDayTitle(c.start)} · ${fmtHourMin(c.start.toISOString())}–${fmtHourMin(end.toISOString())}`,
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragPreview(null);
      setDragHint(null);
      if (moved && targetStart && targetDayIdx >= 0) {
        const swallow = (ce: MouseEvent) => {
          ce.stopPropagation();
          ce.preventDefault();
        };
        window.addEventListener('click', swallow, true);
        window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
        onReschedule(ev, targetStart);
      } else {
        onOpenEvent(ev);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // 防止未使用告警
    void durationMs;
  };

  const startResize = (e: React.PointerEvent, ev: CalendarEventOccurrence) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    const startAt = new Date(ev.start_at);
    const origStart = startAt.getTime();
    const origEnd = new Date(ev.end_at).getTime();
    const baseDuration = Math.max(15, Math.round((origEnd - origStart) / 60000));
    const dayIdx = Math.max(0, weekDays.findIndex((d) => sameDay(d, startAt)));
    const startMin = startAt.getHours() * 60 + startAt.getMinutes();
    let moved = false;
    let newDuration = baseDuration;
    const onMove = (me: PointerEvent) => {
      if (!moved && Math.abs(me.clientY - startY) < 4) return;
      moved = true;
      const deltaPx = me.clientY - startY;
      const deltaMin = Math.round((deltaPx / HOUR_H) * 60 / SNAP) * SNAP;
      newDuration = Math.max(15, baseDuration + deltaMin);
      setDragPreview({ evId: ev.id, dayIdx, startMin, durationMin: newDuration });
      const end = new Date(origStart + newDuration * 60000);
      setDragHint({
        x: me.clientX,
        y: me.clientY,
        text: `结束 ${fmtHourMin(end.toISOString())} · ${newDuration} 分钟`,
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragPreview(null);
      setDragHint(null);
      if (moved) {
        const swallow = (ce: MouseEvent) => {
          ce.stopPropagation();
          ce.preventDefault();
        };
        window.addEventListener('click', swallow, true);
        window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
        onReschedule(ev, new Date(ev.start_at), new Date(origStart + newDuration * 60000));
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <div className="cal-week">
      <div className="cal-week-head-row">
        <div className="cal-week-gutter" />
        {weekDays.map((day) => {
          const isToday = sameDay(day, today);
          const isSel = sameDay(day, selected);
          const weekend = isWeekend(day);
          const holiday = holidayLabel(day);
          return (
            <button
              key={dateKey(day)}
              className={
                'cal-week-day-head' +
                (weekend ? ' weekend' : '') +
                (holiday ? ' holiday' : '') +
                (isToday ? ' today' : '') +
                (isSel ? ' selected' : '')
              }
              onClick={() => onSelectDay(day)}
              title={
                lunarOf(day)
                  ? `农历${lunarOf(day)!.monthDay}${lunarOf(day)!.jieQi ? ` · ${lunarOf(day)!.jieQi}` : ''}`
                  : undefined
              }
            >
              <span className="w">{holiday ?? `周${WEEKDAYS[(day.getDay() + 6) % 7]}`}</span>
              <span className="d">{day.getDate()}</span>
            </button>
          );
        })}
      </div>

      <div className="cal-week-allday-row">
        <div className="cal-week-gutter allday-label">全天</div>
        {weekDays.map((day) => (
          <div
            key={dateKey(day)}
            className="cal-week-allday-cell"
            onClick={() => onSelectDay(day)}
          >
            {allDayForDay(day).map((ev, idx) => {
              const color = eventColor(ev, calMap);
              return (
                <button
                  key={`${ev.id}-${ev.start_at}-${idx}`}
                  className="cal-chip all-day"
                  style={{ ['--cal-color' as string]: color }}
                  title={ev.title}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenEvent(ev);
                  }}
                  onContextMenu={(e) => onEventMenu(e, ev)}
                >
                  <span className="cal-chip-title">{ev.title}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="cal-week-scroll" ref={scrollRef}>
        <div className="cal-week-body" style={{ height: 24 * HOUR_H }}>
          <div className="cal-week-times">
            {hours.map((h) => (
              <span key={h} style={{ top: h * HOUR_H }}>
                {String(h).padStart(2, '0')}:00
              </span>
            ))}
          </div>
          <div className="cal-week-cols" ref={colsRef}>
            {weekDays.map((day, dayIdx) => {
              const dayStart = startOfDay(day).getTime();
              const dayEnd = dayStart + 86400000;
              const rawItems = [
                ...timedForDay(day).map((ev) => {
                  const s = Math.max(new Date(ev.start_at).getTime(), dayStart);
                  const en = Math.min(new Date(ev.end_at).getTime(), dayEnd);
                  return { kind: 'event' as const, start: s, end: Math.max(en, s + 1), ev };
                }),
                ...todosForDay(day).map((todo) => {
                  const due = new Date(todo.due_at!).getTime();
                  const s = Math.max(due, dayStart);
                  const en = Math.min(due + 30 * 60000, dayEnd);
                  return { kind: 'todo' as const, start: s, end: Math.max(en, s + 1), todo };
                }),
              ];
              const laidOut = layoutOverlaps(rawItems);
              return (
                <div
                  key={dateKey(day)}
                  className={
                    'cal-week-col' +
                    (isWeekend(day) ? ' weekend' : '') +
                    (sameDay(day, today) ? ' today' : '')
                  }
                  onClick={(e) => {
                    if (e.target !== e.currentTarget) return;
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const rawMin = ((e.clientY - rect.top) / HOUR_H) * 60;
                    const snapped = Math.max(
                      0,
                      Math.min(23 * 60 + 45, Math.round(rawMin / SNAP) * SNAP),
                    );
                    onSelectDay(day);
                    onCreateSlot(day, snapped);
                  }}
                  onContextMenu={(e) => {
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const rawMin = ((e.clientY - rect.top) / HOUR_H) * 60;
                    const snapped = Math.max(
                      0,
                      Math.min(23 * 60 + 45, Math.round(rawMin / SNAP) * SNAP),
                    );
                    onContextMenu(e, day, snapped);
                  }}
                >
                  {laidOut.map((item, idx) => {
                    const top = ((item.start - dayStart) / 3600000) * HOUR_H;
                    const height = Math.max(18, ((item.end - item.start) / 3600000) * HOUR_H);
                    const laneStyle = {
                      left: `calc(${item.lane}/${item.cols} * 100% + 1px)`,
                      width: `calc(100% / ${item.cols} - 2px)`,
                      right: 'auto',
                    };
                    if (item.kind === 'todo') {
                      const todo = item.todo;
                      return (
                        <button
                          key={`todo-${todo.id}`}
                          className={'cal-week-event cal-week-todo' + (todo.done ? ' done' : '')}
                          style={{
                            top,
                            height,
                            ...laneStyle,
                            ['--cal-color' as string]: 'var(--cat-todo)',
                          }}
                          title={`${fmtHourMin(todo.due_at!)} ${todo.content}（待办）`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenTodo(todo);
                          }}
                          onContextMenu={(e) => onTodoMenu(e, todo)}
                        >
                          <span className="cal-week-event-title">{todo.content}</span>
                        </button>
                      );
                    }
                    const ev = item.ev;
                    const color = eventColor(ev, calMap);
                    const dragging = dragPreview?.evId === ev.id;
                    return (
                      <button
                        key={`${ev.id}-${ev.start_at}-${idx}`}
                        className={'cal-week-event' + (dragging ? ' dragging' : '')}
                        style={{
                          top,
                          height,
                          ...laneStyle,
                          ['--cal-color' as string]: color,
                        }}
                        onPointerDown={(e) => startDrag(e, ev)}
                        onContextMenu={(e) => onEventMenu(e, ev)}
                        title={`${fmtHourMin(ev.start_at)} ${ev.title}（拖动可改期）`}
                      >
                        <span className="cal-week-event-title">{ev.title}</span>
                        {ev.location && height >= 32 && (
                          <span className="cal-week-event-loc">{ev.location}</span>
                        )}
                        <span
                          className="cal-event-resize"
                          title="拖动调整时长"
                          onPointerDown={(e) => startResize(e, ev)}
                          onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                          }}
                        />
                      </button>
                    );
                  })}
                  {dragPreview && dragPreview.dayIdx === dayIdx && (
                    <div
                      className="cal-week-event drag-preview"
                      style={{
                        top: (dragPreview.startMin / 60) * HOUR_H,
                        height: Math.max(
                          18,
                          (dragPreview.durationMin / 60) * HOUR_H,
                        ),
                        ['--cal-color' as string]: (() => {
                          const de = events.find((x) => x.id === dragPreview.evId);
                          return de ? eventColor(de, calMap) : '#2F6B5F';
                        })(),
                      }}
                    >
                      <span className="cal-week-event-title">
                        {events.find((x) => x.id === dragPreview.evId)?.title}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
            {(() => {
              const idx = weekDays.findIndex((d) => sameDay(d, nowTick));
              if (idx < 0) return null;
              const mins = nowTick.getHours() * 60 + nowTick.getMinutes() + nowTick.getSeconds() / 60;
              return (
                <div className="cal-now-line" style={{ top: (mins / 60) * HOUR_H }}>
                  <span
                    className="cal-now-dot"
                    style={{ left: `${((idx + 0.5) / 7) * 100}%` }}
                  />
                </div>
              );
            })()}
          </div>
        </div>
      </div>
      {dragHint && (
        <div
          className="cal-drag-hint"
          style={{ left: dragHint.x + 14, top: dragHint.y + 14 }}
        >
          {dragHint.text}
        </div>
      )}
    </div>
  );
}
