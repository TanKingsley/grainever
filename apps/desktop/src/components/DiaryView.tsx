import { useEffect, useMemo, useRef, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { api, type CalendarEventOccurrence, type Diary, type DiaryInput, type DiaryAssistResult } from '../lib/api';
import { Icon } from './Icon';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const PROMPTS = [
  '今天最值得记住的一件小事是什么？',
  '今天推进了什么，又在什么地方卡住了？',
  '明天想先完成的一件小事是什么？',
  '今天的心情，用一个词形容会是什么？',
  '今天有哪一句话或一个瞬间，让你停下来想了想？',
  '如果给今天起一个小标题，会是什么？',
];

const MOODS = [
  { k: '平静', icon: '🌿' },
  { k: '开心', icon: '☀️' },
  { k: '充实', icon: '✨' },
  { k: '疲惫', icon: '🌙' },
  { k: '低落', icon: '🌧️' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const sameDay = (a: Date, b: Date) => dateKey(a) === dateKey(b);
const fmtDayTitle = (d: Date) =>
  `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · 周${
    WEEKDAYS[(d.getDay() + 6) % 7]
  }`;
const fmtShortTime = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function hasDiaryContent(d?: Diary) {
  return !!d && (!!d.title.trim() || !!d.content.trim() || !!d.mood);
}

export default function DiaryView({
  fragments,
  initialDay,
  onOpenFragment,
  unlocked,
}: {
  fragments: Fragment[];
  initialDay?: string | null;
  onOpenFragment?: (f: Fragment) => void;
  unlocked?: boolean;
}) {
  const today = useMemo(() => startOfDay(new Date()), []);
  const [selected, setSelected] = useState<Date>(() =>
    initialDay ? parseKey(initialDay) : startOfDay(new Date()),
  );
  const [cursor, setCursor] = useState<Date>(
    () => new Date(selected.getFullYear(), selected.getMonth(), 1),
  );
  const [entries, setEntries] = useState<Record<string, Diary>>({});
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mood, setMood] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState('');
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftConfirm, setDraftConfirm] = useState(false);
  const [draftInfo, setDraftInfo] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pastDiaries, setPastDiaries] = useState<Diary[]>([]);
  const [lockPhase, setLockPhase] = useState<'loading' | 'setup' | 'locked' | 'unlocked' | 'error'>(() =>
    unlocked ? 'unlocked' : 'loading',
  );
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [lockErr, setLockErr] = useState('');
  const [lockBusy, setLockBusy] = useState(false);
  const [dayEvents, setDayEvents] = useState<CalendarEventOccurrence[]>([]);
  const [assistBusy, setAssistBusy] = useState<string | null>(null);
  const [assistResult, setAssistResult] = useState<{
    action: string;
    text?: string;
    options?: string[];
  } | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [recSec, setRecSec] = useState<number | null>(null);
  const [recBusy, setRecBusy] = useState(false);
  const [promptIdx, setPromptIdx] = useState(() => new Date().getDate() % PROMPTS.length);
  const [diarySearch, setDiarySearch] = useState('');
  const [searchEntries, setSearchEntries] = useState<Diary[]>([]);
  const [searchingDiaries, setSearchingDiaries] = useState(false);
  const [copied, setCopied] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const selectedKey = dateKey(selected);
  const monthLabel = `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`;

  const gridDays = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const start = addDays(first, -offset);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);

  const checkLockStatus = () => {
    setLockPhase('loading');
    setLockErr('');
    api
      .privacyLockStatus()
      .then((r) => setLockPhase(r.configured ? 'locked' : 'setup'))
      .catch((e) => {
        setLockErr(e instanceof Error ? e.message : '无法确认隐私密码状态');
        setLockPhase('error');
      });
  };

  useEffect(() => {
    if (unlocked) {
      setLockPhase('unlocked');
      return;
    }
    checkLockStatus();
  }, [unlocked]);

  // 加载当前月份日记标记
  useEffect(() => {
    if (lockPhase !== 'unlocked') return;
    let cancelled = false;
    const from = dateKey(gridDays[0]);
    const to = dateKey(gridDays[gridDays.length - 1]);
    api
      .listDiaries(from, to)
      .then((list) => {
        if (cancelled) return;
        setEntries((prev) => {
          const next = { ...prev };
          for (const d of list) next[d.day] = d;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [gridDays, lockPhase]);

  // 读取选中日期的日记
  useEffect(() => {
    if (lockPhase !== 'unlocked') return;
    let cancelled = false;
    setLoading(true);
    setErr('');
    api
      .getDiary(selectedKey)
      .then((d) => {
        if (cancelled) return;
        if (d) {
          setTitle(d.title);
          setContent(d.content);
          setMood(d.mood);
          setSavedAt(d.updated_at);
          setEntries((prev) => ({ ...prev, [d.day]: d }));
        } else {
          setTitle('');
          setContent('');
          setMood('');
          setSavedAt(null);
        }
        setDirty(false);
        setDraftInfo('');
        setConfirmDelete(false);
        setDraftConfirm(false);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : '日记加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey, lockPhase]);

  // 其他端保存/删除日记（WebSocket reload）时静默刷新；本地有未保存编辑时不覆盖当前输入
  useEffect(() => {
    if (lockPhase !== 'unlocked') return;
    const onSync = () => {
      const from = dateKey(gridDays[0]);
      const to = dateKey(gridDays[gridDays.length - 1]);
      void api
        .listDiaries(from, to)
        .then((list) => {
          setEntries((prev) => {
            const next = { ...prev };
            for (const d of list) next[d.day] = d;
            return next;
          });
          if (dirtyRef.current) return;
          return api.getDiary(selectedKey).then((d) => {
            if (d) {
              setTitle(d.title);
              setContent(d.content);
              setMood(d.mood);
              setSavedAt(d.updated_at);
              setEntries((prev) => ({ ...prev, [d.day]: d }));
            } else {
              setTitle('');
              setContent('');
              setMood('');
              setSavedAt(null);
            }
          });
        })
        .catch(() => undefined);
    };
    window.addEventListener('grainever-data-sync', onSync);
    return () => window.removeEventListener('grainever-data-sync', onSync);
  }, [gridDays, selectedKey, lockPhase]);

  // 那年今日：过去几年的同月同日日记与碎片
  useEffect(() => {
    if (lockPhase !== 'unlocked') return;
    let cancelled = false;
    const month = selected.getMonth() + 1;
    const day = selected.getDate();
    const years: number[] = [];
    for (let y = selected.getFullYear() - 1; y >= selected.getFullYear() - 5; y -= 1) {
      years.push(y);
    }
    Promise.all(
      years.map((y) => api.getDiary(`${y}-${pad(month)}-${pad(day)}`).catch(() => null)),
    )
      .then((list) => {
        if (!cancelled) {
          setPastDiaries(
            list.filter((d): d is Diary => !!d && !!(d.title.trim() || d.content.trim())),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selected, lockPhase]);

  // 当天日程（用于左侧素材区）
  useEffect(() => {
    if (lockPhase !== 'unlocked') return;
    let cancelled = false;
    const start = startOfDay(selected);
    const end = addDays(start, 1);
    api
      .listEvents(start.toISOString(), end.toISOString())
      .then((list) => {
        if (!cancelled) setDayEvents(list);
      })
      .catch(() => {
        if (!cancelled) setDayEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey, lockPhase]);

  useEffect(() => {
    const q = diarySearch.trim().toLowerCase();
    if (lockPhase !== 'unlocked' || !q) {
      setSearchEntries([]);
      setSearchingDiaries(false);
      return;
    }
    let cancelled = false;
    setSearchingDiaries(true);
    api
      .listDiaries('2000-01-01', '2100-12-31')
      .then((list) => {
        if (cancelled) return;
        setSearchEntries(
          list.filter((d) =>
            `${d.title}\n${d.content}\n${d.mood}`.toLowerCase().includes(q),
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setSearchEntries([]);
      })
      .finally(() => {
        if (!cancelled) setSearchingDiaries(false);
      });
    return () => {
      cancelled = true;
    };
  }, [diarySearch, lockPhase]);

  // 离开页面时停止录音
  useEffect(
    () => () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  const pastFragments = useMemo(
    () =>
      fragments
        .filter((f) => {
          if (f.is_private || f.deleted_at) return false;
          const d = new Date(f.created_at);
          return (
            d.getFullYear() < selected.getFullYear() &&
            d.getMonth() === selected.getMonth() &&
            d.getDate() === selected.getDate()
          );
        })
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)),
    [fragments, selected],
  );

  const saveSnapshot = async (dayKey: string, payload: DiaryInput) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setErr('');
    try {
      const saved = await api.saveDiary(dayKey, payload);
      setEntries((prev) => ({ ...prev, [dayKey]: saved }));
      if (dayKey === selectedKey) {
        setSavedAt(saved.updated_at);
        setDirty(false);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const currentPayload = (): DiaryInput => ({
    title: title.trim(),
    content,
    mood,
    tags: [],
  });

  // 自动保存
  useEffect(() => {
    if (!dirty || loading || lockPhase !== 'unlocked') return;
    const timer = window.setTimeout(() => {
      const empty = !title.trim() && !content.trim() && !mood;
      if (empty && !entries[selectedKey]) {
        setDirty(false);
        return;
      }
      void saveSnapshot(selectedKey, {
        title: title.trim(),
        content,
        mood,
        tags: [],
      });
    }, 900);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, loading, lockPhase, selectedKey, title, content, mood]);

  // 离开页面时兜底保存
  const latestRef = useRef({ day: selectedKey, payload: currentPayload(), dirty: false });
  latestRef.current = { day: selectedKey, payload: currentPayload(), dirty };
  useEffect(
    () => () => {
      if (latestRef.current.dirty) {
        void api.saveDiary(latestRef.current.day, latestRef.current.payload).catch(() => undefined);
      }
    },
    [],
  );

  const goToDay = async (day: Date) => {
    const target = startOfDay(day);
    if (dateKey(target) === selectedKey) return;
    if (dirty) await saveSnapshot(selectedKey, currentPayload());
    setSelected(target);
    setCursor(new Date(target.getFullYear(), target.getMonth(), 1));
    setDraftConfirm(false);
    setConfirmDelete(false);
  };

  const toggleMood = (m: string) => {
    setMood((cur) => (cur === m ? '' : m));
    setDirty(true);
    setDraftInfo('');
  };

  const generateDraft = async () => {
    if (draftBusy) return;
    if (content.trim() && !draftConfirm) {
      setDraftConfirm(true);
      window.setTimeout(() => setDraftConfirm(false), 3000);
      return;
    }
    setDraftBusy(true);
    setErr('');
    try {
      const res = await api.generateDiaryDraft(selectedKey);
      setContent(res.content);
      setDirty(true);
      setDraftConfirm(false);
      setDraftInfo(
        `基于 ${res.context?.fragments ?? 0} 条碎片、${res.context?.events ?? 0} 项日程生成 · ${
          res.generated_by === 'llm' ? 'AI' : '模板'
        }`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成草稿失败');
    } finally {
      setDraftBusy(false);
    }
  };

  const deleteDiary = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    try {
      await api.deleteDiary(selectedKey);
      setEntries((prev) => {
        const next = { ...prev };
        delete next[selectedKey];
        return next;
      });
      setTitle('');
      setContent('');
      setMood('');
      setDirty(false);
      setSavedAt(null);
      setConfirmDelete(false);
      setDraftInfo('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败');
    }
  };

  const submitLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockBusy) return;
    setLockErr('');
    if (lockPhase === 'setup') {
      if (pw.length < 6) {
        setLockErr('隐私密码至少 6 位');
        return;
      }
      if (pw !== pw2) {
        setLockErr('两次输入的密码不一致');
        return;
      }
      setLockBusy(true);
      try {
        await api.setupPrivacyLock({ new_password: pw });
        setPw('');
        setPw2('');
        setLockPhase('unlocked');
      } catch (err) {
        setLockErr(err instanceof Error ? err.message : '设置隐私密码失败');
      } finally {
        setLockBusy(false);
      }
    } else if (lockPhase === 'locked') {
      if (!pw) {
        setLockErr('请输入隐私密码');
        return;
      }
      setLockBusy(true);
      try {
        await api.verifyPrivacyLock(pw);
        setPw('');
        setLockPhase('unlocked');
      } catch (err) {
        setLockErr(err instanceof Error ? err.message : '解锁失败');
      } finally {
        setLockBusy(false);
      }
    }
  };

  const copyDiary = async () => {
    const text = [
      title.trim() ? `# ${title.trim()}` : '',
      mood ? `心情：${mood}` : '',
      content,
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setErr('复制失败，请检查剪贴板权限');
    }
  };

  const dayFragments = useMemo(
    () =>
      fragments
        .filter((f) => !f.is_private && !f.deleted_at && dateKey(new Date(f.created_at)) === selectedKey)
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)),
    [fragments, selectedKey],
  );

  const dayDueTodos = useMemo(
    () =>
      fragments
        .filter(
          (f) =>
            !f.is_private &&
            !f.deleted_at &&
            f.cat === 'todo' &&
            !!f.due_at &&
            dateKey(new Date(f.due_at)) === selectedKey,
        )
        .sort((a, b) => +new Date(a.due_at!) - +new Date(b.due_at!)),
    [fragments, selectedKey],
  );

  const insertText = (rawSnippet: string, replaceAll = false) => {
    const snippet = rawSnippet.trim();
    if (!snippet) return;
    if (replaceAll) {
      setContent(snippet);
      setDirty(true);
      setDraftInfo('');
      return;
    }
    const ta = taRef.current;
    const base = content;
    const start = ta?.selectionStart ?? base.length;
    const end = ta?.selectionEnd ?? base.length;
    const before = base.slice(0, start);
    const after = base.slice(end);
    const lead = before && !before.endsWith('\n') ? '\n' : '';
    const tail = after && !after.startsWith('\n') ? '\n' : '';
    const insertion = `${lead}${snippet}${tail}`;
    setContent(before + insertion + after);
    setDirty(true);
    setDraftInfo('');
    const caret = (before + insertion).length;
    window.requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(caret, caret);
    });
  };

  const runAssist = async (action: 'title' | 'organize' | 'continue' | 'question') => {
    if (assistBusy) return;
    if (!content.trim() && !title.trim()) {
      setErr('先写一点内容再让我帮忙');
      return;
    }
    setAssistBusy(action);
    setErr('');
    try {
      const res: DiaryAssistResult = await api.assistDiary({
        action,
        day: selectedKey,
        title,
        content,
      });
      setAssistResult({ action, text: res.text, options: res.options });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '写作辅助失败');
    } finally {
      setAssistBusy(null);
    }
  };

  const startRec = async () => {
    if (recSec !== null || recBusy) return;
    setErr('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const mime = candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        void transcribeRec(mr.mimeType || mime);
      };
      mediaRef.current = mr;
      mr.start();
      setRecSec(0);
      timerRef.current = window.setInterval(() => {
        setRecSec((s) => (s === null ? null : s + 1));
      }, 1000);
    } catch (e) {
      setErr(
        '无法访问麦克风：' + (e instanceof Error ? e.message : String(e)),
      );
    }
  };

  const stopRec = () => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    mediaRef.current?.stop();
    mediaRef.current = null;
  };

  const transcribeRec = async (mime: string) => {
    setRecSec(null);
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (!chunks.length) return;
    setRecBusy(true);
    try {
      const type = mime || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      const blob = new Blob(chunks, { type });
      const up = await api.uploadFile(blob, `diary-voice.${ext}`);
      const res = await api.transcribeAudio(up.key);
      if (res.configured && res.text) {
        insertText(res.text);
      } else {
        setErr('还没有配置语音识别模型，请先到 设置 → AI 模型 配置 ASR');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '语音转写失败');
    } finally {
      setRecBusy(false);
    }
  };

  const monthWrittenCount = useMemo(
    () =>
      gridDays.filter((d) => {
        if (d.getMonth() !== cursor.getMonth()) return false;
        return hasDiaryContent(entries[dateKey(d)]);
      }).length,
    [gridDays, entries, cursor],
  );

  if (lockPhase !== 'unlocked') {
    const setup = lockPhase === 'setup';
    return (
      <div className="privacy-lock-wrap">
        <div className="privacy-lock-card">
          <span className="privacy-lock-icon">
            <Icon name="lock" size={22} sw={1.7} />
          </span>
          {lockPhase === 'loading' ? (
            <div className="privacy-lock-loading">正在检查隐私锁…</div>
          ) : lockPhase === 'error' ? (
            <>
              <h2>日记暂时无法打开</h2>
              <p>无法确认隐私密码状态：{lockErr || '请稍后重试'}</p>
              <button type="button" className="privacy-lock-submit" onClick={checkLockStatus}>
                重试
              </button>
            </>
          ) : (
            <>
              <h2>{setup ? '设置隐私密码' : '日记已锁定'}</h2>
              <p>
                {setup
                  ? '日记会使用隐私密码保护，首次使用请先设置一个独立密码（至少 6 位）。'
                  : '输入隐私密码后查看和书写日记。'}
              </p>
              <form className="privacy-lock-form" onSubmit={(e) => void submitLock(e)}>
                <input
                  type="password"
                  autoFocus
                  autoComplete={setup ? 'new-password' : 'current-password'}
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  placeholder={setup ? '设置隐私密码（至少 6 位）' : '输入隐私密码'}
                  disabled={lockBusy}
                />
                {setup && (
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={pw2}
                    onChange={(e) => setPw2(e.target.value)}
                    placeholder="再次输入确认"
                    disabled={lockBusy}
                  />
                )}
                {lockErr && <div className="privacy-lock-err">{lockErr}</div>}
                <button type="submit" className="privacy-lock-submit" disabled={lockBusy}>
                  {lockBusy ? '验证中…' : setup ? '设置并进入' : '解锁'}
                </button>
              </form>
              <p className="privacy-lock-note">
                隐私密码与隐私共用；离开日记页后重新进入会再次验证。
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  const hasCurrentDiary = !!entries[selectedKey];

  return (
    <div className={'diary-page' + (focusMode ? ' focus-mode' : '')}>
      <div className="diary-top">
        <div>
          <div className="cal-kicker">日记 · JOURNAL</div>
          <h1>{fmtDayTitle(selected)}</h1>
        </div>
        <div className="diary-top-actions">
          <button
            type="button"
            className="cal-icon-btn"
            title="前一天"
            onClick={() => void goToDay(addDays(selected, -1))}
          >
            <Icon name="back" size={14} sw={2} />
          </button>
          <button type="button" className="cal-today-btn" onClick={() => void goToDay(today)}>
            今天
          </button>
          <button
            type="button"
            className="cal-icon-btn"
            title="后一天"
            onClick={() => void goToDay(addDays(selected, 1))}
          >
            <Icon name="back" size={14} sw={2} style={{ transform: 'rotate(180deg)' }} />
          </button>
          <button
            type="button"
            className={'diary-focus-btn' + (focusMode ? ' on' : '')}
            onClick={() => setFocusMode((v) => !v)}
          >
            {focusMode ? '退出专注' : '专注写作'}
          </button>
          <button
            type="button"
            className="diary-draft-btn"
            disabled={draftBusy || loading}
            title="根据当天碎片、日程和待办生成日记草稿"
            onClick={() => void generateDraft()}
          >
            <Icon name="spark" size={13} sw={1.7} />
            {draftBusy ? '生成中…' : draftConfirm ? '覆盖当前内容？' : '从碎片生成草稿'}
          </button>
        </div>
      </div>

      <div className="diary-layout">
        <aside className="diary-side">
          <div className="diary-month-head">
            <button
              type="button"
              onClick={() =>
                setCursor((c) => new Date(c.getFullYear(), c.getMonth() - 1, 1))
              }
              aria-label="上个月"
            >
              ‹
            </button>
            <b>{monthLabel}</b>
            <button
              type="button"
              onClick={() =>
                setCursor((c) => new Date(c.getFullYear(), c.getMonth() + 1, 1))
              }
              aria-label="下个月"
            >
              ›
            </button>
          </div>
          <div className="diary-weekdays">
            {WEEKDAYS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div className="diary-grid">
            {gridDays.map((day) => {
              const key = dateKey(day);
              const d = entries[key];
              return (
                <button
                  type="button"
                  key={key}
                  className={
                    'diary-day' +
                    (day.getMonth() === cursor.getMonth() ? '' : ' other') +
                    (sameDay(day, today) ? ' today' : '') +
                    (sameDay(day, selected) ? ' selected' : '') +
                    (hasDiaryContent(d) ? ' has' : '')
                  }
                  onClick={() => void goToDay(day)}
                  title={hasDiaryContent(d) ? shortPreview(d!) : undefined}
                >
                  <span>{day.getDate()}</span>
                  {hasDiaryContent(d) && <i />}
                </button>
              );
            })}
          </div>
          <div className="diary-month-stat">本月已写 {monthWrittenCount} 天</div>

          <div className="diary-search">
            <input
              value={diarySearch}
              placeholder="搜索日记…"
              onChange={(e) => setDiarySearch(e.target.value)}
            />
            {diarySearch.trim() && (
              <div className="diary-search-results">
                {searchingDiaries ? (
                  <div className="diary-context-empty">搜索中…</div>
                ) : searchEntries.length === 0 ? (
                  <div className="diary-context-empty">没有匹配的日记</div>
                ) : (
                  searchEntries.slice(0, 20).map((d) => (
                    <button
                      type="button"
                      key={d.day}
                      className="diary-search-item"
                      onClick={() => {
                        setDiarySearch('');
                        void goToDay(parseKey(d.day));
                      }}
                    >
                      <b>
                        {d.day.slice(5)} · {d.title.trim() || '未命名日记'}
                      </b>
                      <span>{shortPreview(d)}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="diary-day-context">
            <div className="diary-context-h">
              当天素材
              <span>{dayFragments.length + dayEvents.length + dayDueTodos.length}</span>
            </div>
            {dayFragments.length === 0 && dayEvents.length === 0 && dayDueTodos.length === 0 ? (
              <div className="diary-context-empty">这一天没有可参考的素材</div>
            ) : (
              <>
                {dayFragments.slice(0, 8).map((f) => (
                  <div className="diary-frag-row" key={f.id}>
                    <button
                      type="button"
                      className="diary-frag"
                      onClick={() => onOpenFragment?.(f)}
                      title="查看碎片详情"
                    >
                      <span className="time">{fmtShortTime(f.created_at)}</span>
                      <span className="text">{f.summary || f.content}</span>
                    </button>
                    <button
                      type="button"
                      className="diary-frag-add"
                      title="引用到正文"
                      onClick={() =>
                        insertText(`> ${fmtShortTime(f.created_at)} ${f.summary || f.content}`)
                      }
                    >
                      +
                    </button>
                  </div>
                ))}
                {dayEvents.map((ev) => {
                  const text = `${ev.all_day ? '全天' : fmtShortTime(ev.start_at)} 日程 · ${
                    ev.title
                  }${ev.location ? `（${ev.location}）` : ''}`;
                  return (
                    <div className="diary-frag-row" key={`ev-${ev.id}-${ev.start_at}`}>
                      <button
                        type="button"
                        className="diary-frag"
                        onClick={() => insertText(`> ${text}`)}
                        title="引用日程到正文"
                      >
                        <span className="time">{ev.all_day ? '全天' : fmtShortTime(ev.start_at)}</span>
                        <span className="text">{ev.title}{ev.location ? ` · ${ev.location}` : ''}</span>
                      </button>
                      <button
                        type="button"
                        className="diary-frag-add"
                        title="引用到正文"
                        onClick={() => insertText(`> ${text}`)}
                      >
                        +
                      </button>
                    </div>
                  );
                })}
                {dayDueTodos.map((t) => (
                  <div className="diary-frag-row" key={`todo-${t.id}`}>
                    <button
                      type="button"
                      className="diary-frag"
                      onClick={() => insertText(`- [${t.done ? 'x' : ' '}] ${t.content}`)}
                      title="引用待办到正文"
                    >
                      <span className="time">{fmtShortTime(t.due_at!)}</span>
                      <span className="text">{t.content}</span>
                    </button>
                    <button
                      type="button"
                      className="diary-frag-add"
                      title="引用到正文"
                      onClick={() => insertText(`- [${t.done ? 'x' : ' '}] ${t.content}`)}
                    >
                      +
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>

          {(pastDiaries.length > 0 || pastFragments.length > 0) && (
            <div className="diary-day-context diary-then">
              <div className="diary-context-h">
                那年今日
                <span>{pastDiaries.length + pastFragments.length}</span>
              </div>
              {pastDiaries.map((d) => (
                <button
                  type="button"
                  key={d.day}
                  className="diary-then-item"
                  onClick={() => void goToDay(parseKey(d.day))}
                  title="回到那天的日记"
                >
                  <b>{d.day.slice(0, 4)} · {d.title.trim() || '未命名日记'}</b>
                  <span>{shortPreview(d)}</span>
                </button>
              ))}
              {pastFragments.slice(0, 3).map((f) => (
                <button
                  type="button"
                  key={f.id}
                  className="diary-then-item"
                  onClick={() => onOpenFragment?.(f)}
                  title="查看这条碎片"
                >
                  <b>{new Date(f.created_at).getFullYear()} · 碎片</b>
                  <span>{f.summary || f.content}</span>
                </button>
              ))}
            </div>
          )}
        </aside>

        <section className={'diary-editor' + (loading ? ' loading' : '')}>
          <div className="diary-editor-head">
            <input
              className="diary-title-input"
              value={title}
              maxLength={100}
              placeholder="给今天起个标题（可选）"
              onChange={(e) => {
                setTitle(e.target.value);
                setDirty(true);
              }}
            />
            <span className="diary-save-state">
              {loading
                ? '加载中…'
                : saving
                  ? '保存中…'
                  : dirty
                    ? '待保存'
                    : savedAt
                      ? `已保存 ${fmtShortTime(savedAt)}`
                      : ''}
            </span>
          </div>

          <div className="diary-mood-row">
            {MOODS.map((m) => (
              <button
                type="button"
                key={m.k}
                className={'diary-mood' + (mood === m.k ? ' on' : '')}
                onClick={() => toggleMood(m.k)}
              >
                <span>{m.icon}</span>
                {m.k}
              </button>
            ))}
            <span className="diary-encrypted-note" title="日记标题与正文在服务端加密保存">
              <Icon name="lock" size={11} sw={1.8} />
              已加密保护
            </span>
          </div>

          <div className="diary-prompt-row">
            <span className="diary-prompt-label">今日一问</span>
            <button
              type="button"
              className="diary-prompt-chip"
              onClick={() => insertText(`【${PROMPTS[promptIdx]}】\n`)}
              title="点击插入到正文"
            >
              {PROMPTS[promptIdx]}
            </button>
            <button
              type="button"
              className="diary-prompt-refresh"
              onClick={() => setPromptIdx((i) => (i + 1) % PROMPTS.length)}
            >
              换一个
            </button>
          </div>

          <div className="diary-toolbar">
            <div className="diary-assist-btns">
              {([
                ['organize', '帮我理一理'],
                ['title', '起个标题'],
                ['continue', '续写一句'],
                ['question', '反问一句'],
              ] as const).map(([action, label]) => (
                <button
                  type="button"
                  key={action}
                  className="diary-tool-btn"
                  disabled={!!assistBusy}
                  onClick={() => void runAssist(action)}
                >
                  <Icon name="spark" size={11} sw={1.7} />
                  {assistBusy === action ? '处理中…' : label}
                </button>
              ))}
            </div>
            <div className="diary-tool-right">
              <button
                type="button"
                className={'diary-tool-btn' + (recSec !== null ? ' recording' : '')}
                disabled={recBusy}
                title="语音输入到正文（需要配置 ASR 模型）"
                onClick={() => (recSec !== null ? stopRec() : void startRec())}
              >
                <Icon name="mic" size={12} sw={1.7} />
                {recBusy
                  ? '转写中…'
                  : recSec !== null
                    ? `停止录音 ${recSec}s`
                    : '语音输入'}
              </button>
            </div>
          </div>

          {assistResult && (
            <div className="diary-assist-panel">
              <div className="diary-assist-h">
                <Icon name="spark" size={12} sw={1.7} />
                {assistResult.action === 'title'
                  ? '可选标题'
                  : assistResult.action === 'organize'
                    ? '整理后的版本'
                    : assistResult.action === 'continue'
                      ? '续写建议'
                      : '一个追问'}
              </div>
              {assistResult.options ? (
                <div className="diary-assist-options">
                  {assistResult.options.map((opt) => (
                    <button
                      type="button"
                      key={opt}
                      onClick={() => {
                        setTitle(opt);
                        setDirty(true);
                        setAssistResult(null);
                      }}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="diary-assist-text">{assistResult.text}</div>
              )}
              <div className="diary-assist-actions">
                {!assistResult.options && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      if (assistResult.action === 'organize') {
                        insertText(assistResult.text || '', true);
                      } else {
                        insertText(assistResult.text || '');
                      }
                      setAssistResult(null);
                    }}
                  >
                    {assistResult.action === 'organize' ? '替换正文' : '插入正文'}
                  </button>
                )}
                <button type="button" onClick={() => setAssistResult(null)}>
                  放弃
                </button>
              </div>
            </div>
          )}

          <textarea
            ref={taRef}
            className="diary-textarea"
            value={content}
            placeholder="今天过得怎么样？写下想留下的一点…"
            onChange={(e) => {
              setContent(e.target.value);
              setDirty(true);
              setDraftInfo('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                const ta = e.currentTarget;
                const start = ta.selectionStart;
                const end = ta.selectionEnd;
                const next = content.slice(0, start) + '  ' + content.slice(end);
                setContent(next);
                setDirty(true);
                setDraftInfo('');
                window.requestAnimationFrame(() => {
                  ta.selectionStart = ta.selectionEnd = start + 2;
                });
              }
            }}
          />

          <div className="diary-editor-foot">
            <span className="diary-meta">
              {content.trim().length} 字
              {draftInfo ? ` · ${draftInfo}` : ''}
            </span>
            {err && <span className="diary-err">{err}</span>}
            <div className="diary-foot-actions">
              <button
                type="button"
                className="diary-copy-btn"
                disabled={!content.trim() && !title.trim()}
                onClick={() => void copyDiary()}
              >
                {copied ? '已复制' : '复制日记'}
              </button>
              {hasCurrentDiary && (
                <button
                  type="button"
                  className={'diary-del-btn' + (confirmDelete ? ' confirm' : '')}
                  disabled={saving}
                  onClick={() => void deleteDiary()}
                >
                  {confirmDelete ? '确认删除？' : '删除日记'}
                </button>
              )}
              <button
                type="button"
                className="diary-save-btn"
                disabled={saving || loading || !dirty}
                onClick={() => void saveSnapshot(selectedKey, currentPayload())}
              >
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function shortPreview(d: Diary) {
  const text = d.title.trim() || d.content.trim();
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}
