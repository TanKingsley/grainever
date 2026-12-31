import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Keyboard,
  Modal,
  Platform,
  SafeAreaView,
  StatusBar,
  Text,
  TouchableOpacity,
  useColorScheme,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Fragment } from '@grainever/core';
import {
  api,
  clearUserId,
  connectRealtimeSync,
  getApiBase,
  initApiBase,
  isOfflineError,
  loadToken,
  loadUserId,
  onUnauthorized,
  setToken,
  type AuthStatus,
} from './src/api';
import { configureNotifications, getDevicePushToken } from './src/notifications';
import {
  clearCachedFragments,
  clearDraft,
  clearPendingQueue,
  clearPushToken,
  clearSearchHistory,
  loadCachedFragments,
  loadPendingQueue,
  loadPushEnabled,
  loadPushToken,
  saveCachedFragments,
  savePushEnabled,
  savePushToken,
  savePendingQueue,
  setStorageScope,
  type PendingTextItem,
} from './src/offline';
import {
  applyThemeMode,
  loadFontChoice,
  loadThemeChoice,
  saveFontChoice,
  saveThemeChoice,
  T,
  type FontChoice,
  type ThemeChoice,
  type ThemeMode,
} from './src/theme';
import { applyStyles, s } from './src/styles';
import { Toast } from './src/components/Feedback';
import ErrorBoundary from './src/components/ErrorBoundary';
import { tapHaptic } from './src/haptics';
import BrandLogo from './src/components/BrandLogo';
import CaptureScreen from './src/screens/CaptureScreen';
import TimelineScreen from './src/screens/TimelineScreen';
import TodoScreen from './src/screens/TodoScreen';
import SearchScreen from './src/screens/SearchScreen';
import { ReviewScreen, ReportScreen } from './src/screens/ReviewReportScreens';
import { LoginScreen, LoginModal } from './src/screens/LoginScreens';
import { PrivacyModal } from './src/screens/PrivacyScreens';
import { AiConfigModal, ProjectsModal } from './src/screens/ToolScreens';
import CalendarModal from './src/screens/CalendarScreen';

type Tab = 'capture' | 'timeline' | 'todo' | 'review' | 'report';

type FeatherName = React.ComponentProps<typeof Feather>['name'];

const TABS: { k: Tab; label: string; icon: FeatherName }[] = [
  { k: 'timeline', label: '时间线', icon: 'clock' },
  { k: 'todo', label: '待办', icon: 'check-square' },
  { k: 'capture', label: '记录', icon: 'edit-3' },
  { k: 'review', label: '重温', icon: 'repeat' },
  { k: 'report', label: '报告', icon: 'bar-chart-2' },
];

function AppContent() {
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [privacyNotice, setPrivacyNotice] = useState('');
  const [tab, setTab] = useState<Tab>('timeline');
  const [loggedIn, setLoggedIn] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showAiConfig, setShowAiConfig] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const bodyOpacity = useRef(new Animated.Value(1)).current;
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [gate, setGate] = useState<'checking' | 'login' | 'app'>('checking');
  const [syncTick, setSyncTick] = useState(0);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [gateErr, setGateErr] = useState('');

  // Toast 统一自动消失：错误停留稍久，普通提示 3 秒
  useEffect(() => {
    const msg = error || notice;
    if (!msg) return;
    const timer = setTimeout(
      () => {
        setError('');
        setNotice('');
      },
      error ? 4500 : 3200,
    );
    return () => clearTimeout(timer);
  }, [error, notice]);
  const systemScheme = useColorScheme();
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>('system');
  const [fontChoice, setFontChoice] = useState<FontChoice>('normal');
  const effectiveMode: ThemeMode =
    themeChoice === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : themeChoice;
  applyThemeMode(effectiveMode);
  applyStyles(effectiveMode, fontChoice);
  const [queue, setQueue] = useState<PendingTextItem[]>([]);
  const [offline, setOffline] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number } | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const queueRef = useRef<PendingTextItem[]>([]);
  const fragmentsRef = useRef<Fragment[]>([]);
  const pushSyncingRef = useRef(false);
  const wsEverConnectedRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(true);
  const syncingRef = useRef(false);
  const hasCacheRef = useRef(false);
  const cacheReadyRef = useRef(false);
  const PAGE_SIZE = 80;

  useEffect(() => {
    fragmentsRef.current = fragments;
    hasMoreRef.current = hasMore;
  }, [fragments, hasMore]);

  const applyStorageScope = useCallback(async () => {
    const token = await loadToken();
    const uid = await loadUserId();
    setStorageScope(`${getApiBase()}::${uid || (token ? token.slice(-12) : 'local')}`);
  }, []);

  /** 发送离线队列：使用 client_id 幂等补推；网络错误保留队列，服务端拒绝的条目标记失败并跳过 */
  const flushQueue = useCallback(async (onlyId?: string) => {
    if (syncingRef.current || !queueRef.current.length) return;
    const initialItems = onlyId
      ? queueRef.current.filter((x) => x.id === onlyId)
      : [...queueRef.current];
    if (!initialItems.length) return;
    syncingRef.current = true;
    setSyncing(true);
    let synced = 0;
    let privateSynced = 0;
    let failed = 0;
    let offlineHit = false;
    const initialCount = initialItems.length;
    setSyncProgress({ done: 0, total: initialCount });
    try {
      let processed = 0;
      while (processed < initialCount) {
        const item = onlyId ? queueRef.current.find((x) => x.id === onlyId) : queueRef.current[0];
        if (!item) break;
        try {
          let f: Fragment;
          if (item.kind === 'image' || item.kind === 'voice' || item.kind === 'file') {
            if (!item.uri) throw new Error('离线附件缺少本地文件，无法同步');
            const fallbackName =
              item.kind === 'image' ? 'image.jpg' : item.kind === 'voice' ? 'voice.m4a' : 'file';
            const fallbackMime =
              item.kind === 'image'
                ? 'image/jpeg'
                : item.kind === 'voice'
                  ? 'audio/mp4'
                  : 'application/octet-stream';
            const up = await api.uploadFile(
              item.uri,
              item.name ?? fallbackName,
              item.mime ?? fallbackMime,
            );
            const meta: Record<string, unknown> = {};
            let content = item.content;
            let raw = item.raw_text ?? item.content;
            if (item.kind === 'file') {
              content = item.content || item.name || '文件';
              raw = item.raw_text || item.name || content;
              meta.file = up.url;
              meta.fileKey = up.key;
              meta.name = item.name ?? '文件';
              meta.mime = item.mime ?? 'application/octet-stream';
              meta.size = item.size ?? 0;
              meta.src = '文件';
            } else if (item.kind === 'image') {
              let ocrText = '';
              try {
                const ocr = await api.ocrImage(up.key);
                ocrText = ocr.text?.trim() || '';
              } catch {
                /* OCR 失败不阻塞入库 */
              }
              content = item.content || ocrText || '（图片已保存，待配置视觉模型理解）';
              raw = item.raw_text || ocrText || content;
              meta.img = up.url;
              meta.src = ocrText ? '图片 OCR' : '图片';
            } else {
              let trText = '';
              try {
                const tr = await api.transcribeAudio(up.key);
                trText = tr.text?.trim() || '';
              } catch {
                /* 转写失败不阻塞入库 */
              }
              content = item.content || trText || '（语音已保存，待配置 ASR 转写）';
              raw = item.raw_text || trText || content;
              meta.src = '语音';
              meta.audio = up.url;
              meta.audioKey = up.key;
              if (trText) meta.transcribed = true;
            }
            if (item.override && Object.keys(item.override).length) meta.override = item.override;
            f = await api.createFragment({
              client_id: item.id,
              kind: item.kind,
              content,
              raw_text: raw,
              source: '手机',
              is_private: item.is_private || undefined,
              meta,
            });
          } else if (item.kind === 'link') {
            const url = item.content.trim();
            const domain = url.split('://')[1]?.split('/')[0] ?? '';
            const meta: Record<string, unknown> = {
              link: { url, domain, title: domain || url },
              src: '网页链接',
              offline: true,
            };
            if (item.override && Object.keys(item.override).length) meta.override = item.override;
            f = await api.createFragment({
              client_id: item.id,
              kind: 'link',
              content: url,
              raw_text: item.raw_text ?? url,
              source: '手机',
              is_private: item.is_private || undefined,
              meta,
            });
          } else {
            const meta: Record<string, unknown> = { src: '文字', offline: true };
            if (item.override && Object.keys(item.override).length) meta.override = item.override;
            f = await api.createFragment({
              client_id: item.id,
              kind: 'text',
              content: item.content,
              raw_text: item.raw_text ?? item.content,
              source: '手机',
              is_private: item.is_private || undefined,
              due_at: item.due_at ?? undefined,
              meta,
            });
          }
          const remaining = queueRef.current.filter((x) => x.id !== item.id);
          queueRef.current = remaining;
          setQueue(remaining);
          await savePendingQueue(remaining);
          processed += 1;
          setSyncProgress({ done: processed, total: initialCount });
          synced += 1;
          if (f.is_private) {
            privateSynced += 1;
          } else {
            setFragments((fs) => (fs.some((x) => x.id === f.id) ? fs : [f, ...fs]));
          }
        } catch (e) {
          processed += 1;
          if (isOfflineError(e)) {
            offlineHit = true;
            setOffline(true);
            setError('');
            break;
          }
          failed += 1;
          const rawMsg = e instanceof Error ? e.message : '';
          const localMissing =
            item.kind && item.kind !== 'text'
              ? /no such file|not found|does not exist|cannot read|unable to upload|missing|本地文件/i.test(
                  rawMsg,
                )
              : false;
          const failedItem: PendingTextItem = {
            ...item,
            last_error: localMissing
              ? '本地附件已失效（可能被系统清理），请移除后重新上传'
              : rawMsg || '同步失败',
            failed_at: new Date().toISOString(),
          };
          const remaining = onlyId
            ? queueRef.current.map((x) => (x.id === item.id ? failedItem : x))
            : [...queueRef.current.filter((x) => x.id !== item.id), failedItem];
          queueRef.current = remaining;
          setQueue(remaining);
          await savePendingQueue(remaining);
          setSyncProgress({ done: processed, total: initialCount });
          if (onlyId) break;
        }
      }
      if (!offlineHit) {
        setOffline(false);
        setError('');
      }
      const parts: string[] = [];
      if (synced > 0) {
        parts.push(
          privateSynced > 0
            ? `已同步 ${synced} 条离线记录（其中 ${privateSynced} 条归入隐私空间）`
            : `已同步 ${synced} 条离线记录`,
        );
      }
      if (failed > 0) {
        parts.push(`${failed} 条同步失败，可在记录页查看并移除`);
      }
      if (!offlineHit && parts.length) {
        setNotice(parts.join('；'));
      } else if (!offlineHit && queueRef.current.length > 0) {
        setNotice(`剩余 ${queueRef.current.length} 条待同步`);
      }
    } catch (e) {
      if (synced > 0) {
        setNotice(`已同步 ${synced} 条，剩余 ${queueRef.current.length} 条待同步`);
      }
      if (isOfflineError(e)) {
        setOffline(true);
        setError('');
      } else {
        setError(e instanceof Error ? e.message : '同步待发送碎片失败');
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      setSyncProgress(null);
    }
  }, []);

  const retryQueueItem = useCallback(
    async (id: string) => {
      const idx = queueRef.current.findIndex((x) => x.id === id);
      if (idx < 0) return;
      const item: PendingTextItem = { ...queueRef.current[idx] };
      delete item.last_error;
      delete item.failed_at;
      const next = queueRef.current.map((x, i) => (i === idx ? item : x));
      queueRef.current = next;
      setQueue(next);
      await savePendingQueue(next);
      void flushQueue(id);
    },
    [flushQueue],
  );

  const removeQueueItem = useCallback((id: string) => {
    const next = queueRef.current.filter((x) => x.id !== id);
    queueRef.current = next;
    setQueue(next);
    void savePendingQueue(next);
    if (!next.length) setOffline(false);
    setNotice('已移除待同步项');
  }, []);

  const enqueueItem = useCallback(
    (input: {
      kind?: PendingTextItem['kind'];
      content: string;
      raw_text?: string;
      override?: PendingTextItem['override'];
      is_private?: boolean;
      uri?: string;
      name?: string;
      mime?: string;
      size?: number;
      due_at?: string;
    }) => {
      const trimmed = input.content.trim();
      if (!trimmed && !input.uri) return;
      const item: PendingTextItem = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: input.kind ?? 'text',
        content: trimmed,
        created_at: new Date().toISOString(),
        raw_text: input.raw_text,
        override: input.override,
        is_private: input.is_private,
        uri: input.uri,
        name: input.name,
        mime: input.mime,
        size: input.size,
        due_at: input.due_at,
      };
      const next = [...queueRef.current, item];
      queueRef.current = next;
      setQueue(next);
      void savePendingQueue(next);
      setOffline(true);
      setError('');
      setNotice('当前离线，已存入待同步队列，联网后自动发送');
    },
    [],
  );

  const clearLocalData = useCallback(async () => {
    await Promise.all([
      clearCachedFragments(),
      clearPendingQueue(),
      clearDraft(),
      clearSearchHistory(),
    ]);
    queueRef.current = [];
    setQueue([]);
    setOffline(false);
    setNotice('已清除本地缓存、待同步队列与输入草稿');
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await api.listFragments({ limit: PAGE_SIZE });
      // 私密碎片只属于隐私空间，不在移动端普通页面展示
      const visible = list.filter((f) => !f.is_private);
      hasCacheRef.current = true;
      setOffline(false);
      setError('');
      setFragments((prev) => {
        // 保留用户已经「加载更早」出来的旧碎片，同时用最新一页覆盖近期内容
        const firstIds = new Set(visible.map((f) => f.id));
        const oldestNew = visible.length
          ? +new Date(visible[visible.length - 1].created_at)
          : Number.POSITIVE_INFINITY;
        const older = prev.filter(
          (f) => !firstIds.has(f.id) && +new Date(f.created_at) < oldestNew,
        );
        return [...visible, ...older];
      });
      if (visible.length >= PAGE_SIZE) {
        setHasMore(true);
      } else if (fragmentsRef.current.length <= visible.length) {
        setHasMore(false);
      }
      if (queueRef.current.length) void flushQueue();
    } catch (e) {
      if (hasCacheRef.current) {
        setOffline(true);
        setError('');
      } else {
        setError(e instanceof Error ? e.message : '连接服务端失败，请确认后端已启动且地址正确');
      }
    } finally {
      setLoading(false);
    }
  }, [flushQueue]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;
    const cur = fragmentsRef.current;
    if (!cur.length) return;
    const last = cur[cur.length - 1];
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const list = await api.listFragments({ before: last.created_at, limit: PAGE_SIZE });
      const visible = list.filter((f) => !f.is_private);
      const known = new Set(fragmentsRef.current.map((f) => f.id));
      const freshCount = visible.filter((f) => !known.has(f.id)).length;
      setFragments((prev) => {
        const ids = new Set(prev.map((f) => f.id));
        const merged = [...prev, ...visible.filter((f) => !ids.has(f.id))];
        fragmentsRef.current = merged;
        return merged;
      });
      const more = visible.length >= PAGE_SIZE && freshCount > 0;
      setHasMore(more);
      hasMoreRef.current = more;
      setOffline(false);
      setError('');
    } catch (e) {
      if (isOfflineError(e)) {
        setOffline(true);
        setError('');
      } else {
        setError(e instanceof Error ? e.message : '加载更早碎片失败');
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, []);

  // 离线时若有待同步队列，每 15 秒轻量探测一次网络，恢复后自动补推
  useEffect(() => {
    if (gate !== 'app' || !queue.length || !offline) return;
    const timer = setInterval(() => {
      void refresh();
    }, 15000);
    return () => clearInterval(timer);
  }, [gate, queue.length, offline, refresh]);

  const checkGate = useCallback(async () => {
    setGate('checking');
    try {
      const st = await api.authStatus();
      setAuthStatus(st);
      const t = await loadToken();
      setLoggedIn(!!t);
      if (st.auth_required && !t) {
        // 未登录时清理上个会话残留的本地缓存与待同步队列，避免串号
        queueRef.current = [];
        setQueue([]);
        void clearPendingQueue();
        void clearCachedFragments();
        void clearDraft();
        void clearSearchHistory();
        void clearUserId();
        setStorageScope(`${getApiBase()}::local`);
        hasCacheRef.current = false;
        setFragments([]);
        setOffline(false);
        setGateErr('');
        setLoading(false);
        setGate('login');
        return;
      }
      setGateErr('');
      setGate('app');
      await refresh();
    } catch (e) {
      setGateErr(e instanceof Error ? e.message : '无法连接服务器，请检查服务器地址');
      setLoading(false);
      setGate('login');
    }
  }, [refresh]);

  useEffect(() => {
    void (async () => {
      await initApiBase();
      await applyStorageScope();
      const [cached, queued] = await Promise.all([loadCachedFragments(), loadPendingQueue()]);
      if (cached.length) {
        setFragments(cached.filter((f) => !f.is_private));
        hasCacheRef.current = true;
      }
      queueRef.current = queued;
      setQueue(queued);
      cacheReadyRef.current = true;
      setThemeChoice(await loadThemeChoice());
      setFontChoice(await loadFontChoice());
      setPushEnabled(await loadPushEnabled());
      await checkGate();
    })();
  }, [applyStorageScope, checkGate]);

  // 已展示的普通碎片写入本地缓存，离线时仍可浏览
  useEffect(() => {
    if (gate === 'app' && cacheReadyRef.current) void saveCachedFragments(fragments);
  }, [fragments, gate]);

  useEffect(() => {
    configureNotifications();
  }, []);

  // 键盘弹出时隐藏底部 Tab 栏，把空间让给输入框
  useEffect(() => {
    const show = () => setKeyboardVisible(true);
    const hide = () => setKeyboardVisible(false);
    const subs = [
      Keyboard.addListener('keyboardWillShow', show),
      Keyboard.addListener('keyboardWillHide', hide),
      Keyboard.addListener('keyboardDidShow', show),
      Keyboard.addListener('keyboardDidHide', hide),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, []);

  // 已开启推送时，登录后在后台刷新本机 Expo Push Token 绑定
  useEffect(() => {
    if (gate !== 'app' || !loggedIn || !pushEnabled || pushSyncingRef.current) return;
    pushSyncingRef.current = true;
    void (async () => {
      try {
        const r = await getDevicePushToken();
        if (!r) return;
        const old = await loadPushToken();
        if (old && old !== r.token) {
          await api.unregisterPushToken(old).catch(() => undefined);
        }
        await api.registerPushToken(r.token, r.platform, Platform.OS);
        await savePushToken(r.token);
      } catch {
        /* 权限被拒或模拟器无 FCM 时保持已开启偏好，等用户重新开启 */
      } finally {
        pushSyncingRef.current = false;
      }
    })();
  }, [gate, loggedIn, pushEnabled]);

  const togglePush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushMsg('');
    try {
      if (pushEnabled) {
        const token = await loadPushToken();
        if (token) {
          await api.unregisterPushToken(token).catch(() => undefined);
        }
        await clearPushToken();
        await savePushEnabled(false);
        setPushEnabled(false);
        setPushMsg('已关闭移动端推送');
      } else {
        const r = await getDevicePushToken();
        if (!r) {
          setPushMsg('当前平台不支持移动端推送');
          return;
        }
        const old = await loadPushToken();
        if (old && old !== r.token) {
          await api.unregisterPushToken(old).catch(() => undefined);
        }
        await api.registerPushToken(r.token, r.platform, Platform.OS);
        await savePushToken(r.token);
        await savePushEnabled(true);
        setPushEnabled(true);
        setPushMsg('已开启，日报/周报生成后会自动推送到本机');
      }
    } catch (e) {
      setPushMsg(e instanceof Error ? e.message : '操作移动端推送失败');
    } finally {
      setPushBusy(false);
    }
  };

  useEffect(() => {
    const off = onUnauthorized(() => {
      void setToken(null);
      void clearCachedFragments();
      void clearPendingQueue();
      void clearDraft();
      void clearSearchHistory();
      void clearUserId();
      setStorageScope(`${getApiBase()}::local`);
      queueRef.current = [];
      setQueue([]);
      setFragments([]);
      hasCacheRef.current = false;
      setOffline(false);
      setLoggedIn(false);
      setGateErr('登录状态已失效，请重新登录');
      setGate('login');
    });
    return off;
  }, []);

  // 回到前台或保持打开时定时刷新，接收其他设备写入的碎片
  useEffect(() => {
    if (gate !== 'app' || !loggedIn) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    const timer = setInterval(() => {
      void refresh();
    }, 30000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [gate, loggedIn, refresh]);

  // WebSocket 实时同步：其他端新增/修改/删除碎片即时更新；断线自动重连，重连后补拉一次
  useEffect(() => {
    if (gate !== 'app') return;
    const close = connectRealtimeSync(
      (msg) => {
        if (msg.type === 'fragment' && msg.fragment) {
          const f = msg.fragment;
          if (msg.action === 'delete' || f.deleted_at || f.is_private) {
            setFragments((prev) => prev.filter((x) => x.id !== f.id));
            if (f.is_private && !f.deleted_at && msg.action === 'upsert') {
              const meta = (f.meta ?? {}) as Record<string, unknown>;
              setPrivacyNotice(
                meta.private_auto === true
                  ? '有新内容命中敏感规则，已自动归入隐私空间'
                  : '有新内容已归入隐私空间',
              );
            }
          } else {
            setFragments((prev) => {
              const exists = prev.some((x) => x.id === f.id);
              const next = exists ? prev.map((x) => (x.id === f.id ? f : x)) : [f, ...prev];
              return next.sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
            });
          }
          return;
        }
        if (msg.type === 'reload' || msg.type === 'calendar_event') {
          void refresh();
          setSyncTick((t) => t + 1);
        }
      },
      (ok) => {
        if (!ok) return;
        if (wsEverConnectedRef.current) {
          void refresh();
          setSyncTick((t) => t + 1);
        }
        wsEverConnectedRef.current = true;
      },
    );
    return close;
  }, [gate, refresh]);

  const onCreated = (f: Fragment) => {
    if (f.is_private) {
      const meta = (f.meta ?? {}) as Record<string, unknown>;
      setPrivacyNotice(
        meta.private_auto === true
          ? '检测到敏感内容，已自动归入隐私空间'
          : '该内容已归入隐私空间，移动端暂不展示',
      );
      return;
    }
    setNotice('');
    setFragments((fs) => [f, ...fs]);
  };

  const toggleTodo = async (t: Fragment) => {
    const nextDone = !t.done;
    setFragments((fs) => fs.map((x) => (x.id === t.id ? { ...x, done: nextDone } : x)));
    try {
      const updated = await api.updateFragment(t.id, {
        done: nextDone,
        base_updated_at: t.updated_at,
      });
      setFragments((fs) => fs.map((x) => (x.id === t.id ? updated : x)));
    } catch (e) {
      setFragments((fs) => fs.map((x) => (x.id === t.id ? t : x)));
      setError(e instanceof Error ? e.message : '更新待办失败');
    }
  };

  const removeFragment = async (id: string) => {
    try {
      await api.deleteFragment(id);
      setFragments((fs) => fs.filter((f) => f.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除碎片失败');
      throw e;
    }
  };

  const replaceFragment = (f: Fragment) => {
    setFragments((fs) => fs.map((x) => (x.id === f.id ? f : x)));
  };

  const addTodo = async (content: string, dueAt?: string | null): Promise<'ok' | 'queued'> => {
    const trimmed = content.trim();
    if (!trimmed) throw new Error('请输入待办内容');
    try {
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'text',
        content: trimmed,
        raw_text: trimmed,
        source: '手机',
        due_at: dueAt ?? undefined,
        meta: { src: '文字', override: { cat: 'todo' } },
      });
      if (f.is_private) {
        setPrivacyNotice('该内容被判定为私密，已归入隐私空间');
      } else {
        setNotice('');
        setFragments((fs) => (fs.some((x) => x.id === f.id) ? fs : [f, ...fs]));
      }
      return 'ok';
    } catch (e) {
      if (isOfflineError(e)) {
        enqueueItem({
          content: trimmed,
          raw_text: trimmed,
          override: { cat: 'todo' },
          due_at: dueAt ?? undefined,
        });
        return 'queued';
      }
      throw e;
    }
  };

  const switchTab = (next: Tab) => {
    if (next === tab) return;
    tapHaptic();
    setTab(next);
    bodyOpacity.setValue(0);
    Animated.timing(bodyOpacity, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
  };

  if (gate === 'checking') {
    return (
      <SafeAreaView style={s.root}>
        <StatusBar
          barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
          backgroundColor={T.paper}
        />
        <View style={s.center}>
          <ActivityIndicator color={T.pine} />
          <Text style={s.gateHint}>正在连接服务器…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (gate === 'login') {
    return (
      <LoginScreen
        status={authStatus}
        initialError={gateErr}
        themeChoice={themeChoice}
        onThemeChoice={(c) => {
          setThemeChoice(c);
          void saveThemeChoice(c);
        }}
        onLoggedIn={async () => {
          await applyStorageScope();
          setGateErr('');
          setError('');
          setLoggedIn(true);
          setGate('app');
          await refresh();
        }}
        onServerChanged={async () => {
          await checkGate();
        }}
        onSkipLocal={() => {
          setGateErr('');
          setGate('app');
          void refresh();
        }}
      />
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar
        barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
        backgroundColor={T.paper}
      />
      <View style={s.header}>
        <View style={s.brandRow}>
          <BrandLogo size={32} />
          <View>
            <Text style={s.brand}>拾穗</Text>
            <Text style={s.brandSub}>把碎片沉淀成记忆</Text>
          </View>
        </View>
        <View style={s.headerActions}>
          <TouchableOpacity
            style={s.headerIconBtn}
            onPress={() => setSearchOpen(true)}
            accessibilityLabel="搜索"
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          >
            <Feather name="search" size={17} color={T.ink2} />
          </TouchableOpacity>
          <TouchableOpacity
            style={s.headerIconBtn}
            onPress={() => setShowCalendar(true)}
            accessibilityLabel="日历"
          >
            <Feather name="calendar" size={17} color={T.ink2} />
          </TouchableOpacity>
          <TouchableOpacity
            style={s.headerIconBtn}
            onPress={() => setShowProjects(true)}
            accessibilityLabel="项目"
          >
            <Feather name="layers" size={17} color={T.ink2} />
          </TouchableOpacity>
          <TouchableOpacity
            style={s.loginBtn}
            onPress={() => setShowLogin(true)}
            accessibilityLabel={loggedIn ? '我的' : '登录'}
          >
            <Feather name="user" size={13} color={T.pine} />
            <Text style={s.loginBtnText}>{loggedIn ? '我的' : '登录'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      {offline || queue.length > 0 || syncing ? (
        <View style={s.offlineBar}>
          <View style={s.offlineDot} />
          <Text style={s.offlineText}>
            {syncing
              ? syncProgress
                ? `正在同步待发送碎片 ${syncProgress.done}/${syncProgress.total}…`
                : '正在同步待发送碎片…'
              : offline
                ? queue.length > 0
                  ? `离线模式 · ${queue.length} 条待同步${
                      queue.some((q) => q.last_error) ? '（含同步失败）' : ''
                    }`
                  : '离线模式 · 显示上次同步内容'
                : `${queue.length} 条碎片待同步${
                    queue.some((q) => q.last_error) ? '（含同步失败）' : ''
                  }`}
          </Text>
          {queue.length > 0 && !syncing ? (
            <TouchableOpacity style={s.offlineBtn} onPress={() => void flushQueue()}>
              <Text style={s.offlineBtnText}>立即同步</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {privacyNotice ? (
        <View style={s.privacyNoticeBar}>
          <Feather name="lock" size={12} color={T.pine} />
          <Text style={s.privacyNoticeText} numberOfLines={2}>
            {privacyNotice}
          </Text>
          <TouchableOpacity
            style={s.privacyNoticeBtn}
            onPress={() => {
              setPrivacyNotice('');
              setShowPrivacy(true);
            }}
          >
            <Text style={s.privacyNoticeBtnText}>查看</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={s.privacyNoticeClose}
            onPress={() => setPrivacyNotice('')}
            accessibilityLabel="关闭提示"
            hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          >
            <Feather name="x" size={13} color={T.ink3} />
          </TouchableOpacity>
        </View>
      ) : null}

      <Animated.View style={[s.body, { opacity: bodyOpacity }]}>
        <View style={[s.flex, tab !== 'capture' && { display: 'none' }]}>
          <CaptureScreen
            fragments={fragments}
            onCreated={onCreated}
            onError={setError}
            queue={queue}
            onQueueItem={enqueueItem}
            onRemoveQueueItem={removeQueueItem}
            onRetryQueueItem={retryQueueItem}
            onInputFocusChange={setComposerFocused}
            onUpdate={replaceFragment}
            onDelete={removeFragment}
          />
        </View>
        {tab === 'timeline' && (
          <TimelineScreen
            fragments={fragments}
            loading={loading}
            onRefresh={refresh}
            onDelete={removeFragment}
            onUpdate={replaceFragment}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
            queue={queue}
          />
        )}
        {tab === 'todo' && (
          <TodoScreen
            fragments={fragments}
            onToggle={toggleTodo}
            onAddTodo={addTodo}
            onUpdate={replaceFragment}
            onDelete={removeFragment}
            onRefresh={refresh}
          />
        )}
        {tab === 'review' && <ReviewScreen syncTick={syncTick} />}
        {tab === 'report' && (
          <ReportScreen onDelete={removeFragment} onUpdate={replaceFragment} syncTick={syncTick} />
        )}
      </Animated.View>

      {!keyboardVisible && !composerFocused ? (
        <View style={s.tabbarWrap}>
          <View style={s.tabbarBg} />
          <View style={s.tabbar}>
            {TABS.map((t) => {
              const on = tab === t.k;
              if (t.k === 'capture') {
                return (
                  <TouchableOpacity
                    key={t.k}
                    style={s.tabCenter}
                    onPress={() => switchTab(t.k)}
                    activeOpacity={0.85}
                    accessibilityLabel="记录"
                  >
                    <View style={[s.tabCenterBtn, on && s.tabCenterBtnOn]}>
                      <Feather name="edit-3" size={21} color="#fff" />
                    </View>
                    <Text style={[s.tabText, s.tabCenterLabel, on && s.tabTextOn]}>{t.label}</Text>
                  </TouchableOpacity>
                );
              }
              return (
                <TouchableOpacity
                  key={t.k}
                  style={[s.tabItem, on && s.tabItemOn]}
                  onPress={() => switchTab(t.k)}
                  activeOpacity={0.75}
                  accessibilityLabel={t.label}
                >
                  <Feather name={t.icon} size={18} color={on ? T.pine : T.ink3} />
                  <Text style={[s.tabText, on && s.tabTextOn]}>{t.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}

      <Modal visible={searchOpen} animationType="slide" onRequestClose={() => setSearchOpen(false)}>
        <SafeAreaView style={s.root}>
          <StatusBar
            barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
            backgroundColor={T.paper}
          />
          <SearchScreen
            onBack={() => setSearchOpen(false)}
            onDelete={removeFragment}
            onUpdate={replaceFragment}
          />
        </SafeAreaView>
      </Modal>

      <LoginModal
        visible={showLogin}
        onClose={() => setShowLogin(false)}
        onLoggedIn={async () => {
          await applyStorageScope();
          setLoggedIn(true);
          setShowLogin(false);
          await refresh();
        }}
        onLogout={async () => {
          const pushToken = await loadPushToken();
          if (pushToken) {
            await api.unregisterPushToken(pushToken).catch(() => undefined);
            await clearPushToken();
          }
          await setToken(null);
          await Promise.all([
            clearCachedFragments(),
            clearPendingQueue(),
            clearDraft(),
            clearSearchHistory(),
          ]);
          await clearUserId();
          setStorageScope(`${getApiBase()}::local`);
          queueRef.current = [];
          setQueue([]);
          setOffline(false);
          hasCacheRef.current = false;
          setLoggedIn(false);
          setFragments([]);
          setError('');
          setNotice('');
          setShowLogin(false);
          setGateErr('');
          setGate('login');
        }}
        onOpenPrivacy={() => {
          setShowLogin(false);
          setShowPrivacy(true);
        }}
        onOpenAiConfig={() => {
          setShowLogin(false);
          setShowAiConfig(true);
        }}
        cacheCount={fragments.length}
        pendingCount={queue.length}
        onClearLocal={() => void clearLocalData()}
        themeChoice={themeChoice}
        onThemeChoice={(c) => {
          setThemeChoice(c);
          void saveThemeChoice(c);
        }}
        fontChoice={fontChoice}
        onFontChoice={(c) => {
          setFontChoice(c);
          void saveFontChoice(c);
        }}
        pushEnabled={pushEnabled}
        pushBusy={pushBusy}
        pushMsg={pushMsg}
        onTogglePush={() => void togglePush()}
      />

      <PrivacyModal
        visible={showPrivacy}
        onClose={() => setShowPrivacy(false)}
        onChanged={async () => {
          setNotice('已取消私密，碎片已回到普通时间线');
          await refresh();
        }}
      />

      <AiConfigModal visible={showAiConfig} onClose={() => setShowAiConfig(false)} />
      <CalendarModal
        visible={showCalendar}
        onClose={() => setShowCalendar(false)}
        syncTick={syncTick}
      />
      <ProjectsModal
        visible={showProjects}
        onClose={() => setShowProjects(false)}
        onDelete={removeFragment}
        onUpdate={replaceFragment}
      />
      <Toast message={error || notice} type={error ? 'error' : 'info'} />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
