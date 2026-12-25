import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Audio } from 'expo-av';
import * as ImagePicker from 'expo-image-picker';
import type { Category, Fragment } from '@grainever/core';
import { CATS } from '@grainever/core';
import {
  api,
  extractInviteToken,
  fileUrl,
  getApiBase,
  initApiBase,
  loadToken,
  onUnauthorized,
  setApiBase,
  setToken,
  testServer,
  type ReviewItem,
} from './src/api';
import { catColor, catLabel, fmtTime, T } from './src/theme';

type Tab = 'capture' | 'timeline' | 'search' | 'review' | 'weekly';

const TABS: { k: Tab; label: string }[] = [
  { k: 'capture', label: '捕捉' },
  { k: 'timeline', label: '时间线' },
  { k: 'search', label: '检索' },
  { k: 'review', label: '重温' },
  { k: 'weekly', label: '周报' },
];

type AuthStatus = {
  auth_required: boolean;
  email_otp_enabled: boolean;
  sms_otp_enabled: boolean;
  dev_mode?: boolean;
};

export default function App() {
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<Tab>('capture');
  const [loggedIn, setLoggedIn] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [gate, setGate] = useState<'checking' | 'login' | 'app'>('checking');
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [gateErr, setGateErr] = useState('');

  const refresh = useCallback(async () => {
    try {
      const list = await api.listFragments();
      // 私密碎片只属于隐私空间，不在移动端普通页面展示
      setFragments(list.filter((f) => !f.is_private));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接服务端失败，请确认后端已启动且地址正确');
    } finally {
      setLoading(false);
    }
  }, []);

  const checkGate = useCallback(async () => {
    setGate('checking');
    try {
      const st = await api.authStatus();
      setAuthStatus(st);
      const t = await loadToken();
      setLoggedIn(!!t);
      if (st.auth_required && !t) {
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
      await checkGate();
    })();
  }, [checkGate]);

  useEffect(() => {
    const off = onUnauthorized(() => {
      void setToken(null);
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

  const onCreated = (f: Fragment) => {
    if (f.is_private) {
      setNotice('该内容已归入隐私空间，移动端暂不展示');
      return;
    }
    setNotice('');
    setFragments((fs) => [f, ...fs]);
  };

  if (gate === 'checking') {
    return (
      <SafeAreaView style={s.root}>
        <StatusBar barStyle="dark-content" backgroundColor={T.paper} />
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
        onLoggedIn={async () => {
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
      <StatusBar barStyle="dark-content" backgroundColor={T.paper} />
      <View style={s.header}>
        <View style={s.brandRow}>
          <View style={s.logo}>
            <Text style={s.logoText}>拾</Text>
          </View>
          <View>
            <Text style={s.brand}>拾穗</Text>
            <Text style={s.brandSub}>碎片沉淀助手</Text>
          </View>
        </View>
        <TouchableOpacity style={s.loginBtn} onPress={() => setShowLogin(true)}>
          <Text style={s.loginBtnText}>{loggedIn ? '已登录' : '本地模式'}</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={s.error}>{error}</Text> : null}
      {notice ? <Text style={s.notice}>{notice}</Text> : null}

      <View style={s.body}>
        {tab === 'capture' && (
          <CaptureScreen fragments={fragments} onCreated={onCreated} onError={setError} />
        )}
        {tab === 'timeline' && (
          <TimelineScreen fragments={fragments} loading={loading} onRefresh={refresh} />
        )}
        {tab === 'search' && <SearchScreen />}
        {tab === 'review' && <ReviewScreen />}
        {tab === 'weekly' && <WeeklyScreen fragments={fragments} />}
      </View>

      <View style={s.tabbar}>
        {TABS.map((t) => (
          <TouchableOpacity key={t.k} style={s.tabItem} onPress={() => setTab(t.k)}>
            <Text style={[s.tabText, tab === t.k && s.tabTextOn]}>{t.label}</Text>
            {tab === t.k && <View style={s.tabLine} />}
          </TouchableOpacity>
        ))}
      </View>

      <LoginModal
        visible={showLogin}
        onClose={() => setShowLogin(false)}
        onLoggedIn={async () => {
          setLoggedIn(true);
          setShowLogin(false);
          await refresh();
        }}
        onLogout={async () => {
          await setToken(null);
          setLoggedIn(false);
          setFragments([]);
          setError('');
          setNotice('');
          setShowLogin(false);
          setGateErr('');
          setGate('login');
        }}
      />
    </SafeAreaView>
  );
}

/* ---------------- 图片全图 / 语音播放 ---------------- */
function ImageLightbox({ uri, onClose }: { uri: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!uri} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.lightbox} onPress={onClose}>
        {uri ? <Image source={{ uri }} style={s.lightboxImg} resizeMode="contain" /> : null}
        <Text style={s.lightboxHint}>点击任意位置关闭</Text>
      </Pressable>
    </Modal>
  );
}

function VoicePlayer({ src }: { src: string }) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const soundRef = useRef<Audio.Sound | null>(null);

  useEffect(() => {
    return () => {
      void soundRef.current?.unloadAsync().catch(() => undefined);
    };
  }, []);

  const toggle = async () => {
    if (loading) return;
    setErr('');
    try {
      if (!soundRef.current) {
        setLoading(true);
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
        const { sound } = await Audio.Sound.createAsync({ uri: src }, { shouldPlay: true });
        soundRef.current = sound;
        sound.setOnPlaybackStatusUpdate((st) => {
          if (!st.isLoaded) return;
          setPlaying(st.isPlaying);
          if (st.didJustFinish) {
            setPlaying(false);
            void sound.setPositionAsync(0).catch(() => undefined);
          }
        });
        setPlaying(true);
      } else if (playing) {
        await soundRef.current.pauseAsync();
        setPlaying(false);
      } else {
        await soundRef.current.playAsync();
        setPlaying(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '播放失败');
      setPlaying(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <TouchableOpacity style={s.voicePlayer} onPress={() => void toggle()} disabled={loading}>
      <View style={s.voicePlayIcon}>
        <Text style={s.voicePlayText}>{playing ? '❚❚' : '▶'}</Text>
      </View>
      <Text style={s.voiceText} numberOfLines={1}>
        {loading ? '加载语音…' : err || (playing ? '正在播放语音' : '点击播放语音')}
      </Text>
    </TouchableOpacity>
  );
}

/* ---------------- 捕捉屏 ---------------- */
function CaptureScreen({
  fragments,
  onCreated,
  onError,
}: {
  fragments: Fragment[];
  onCreated: (f: Fragment) => void;
  onError: (m: string) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [recording, setRecording] = useState<Audio.Recording | null>(null);

  const sendText = async () => {
    const content = text.trim();
    if (!content || busy || recording) return;
    setBusy('AI 理解中…');
    try {
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'text',
        content,
        raw_text: content,
        source: '手机',
        meta: { src: '文字' },
      });
      setText('');
      onCreated(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy('');
    }
  };

  const pickImage = async () => {
    if (busy || recording) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
    });
    if (res.canceled || !res.assets?.length) return;
    const asset = res.assets[0];
    setBusy('正在上传图片…');
    try {
      const up = await api.uploadFile(asset.uri, asset.fileName ?? 'image.jpg', asset.mimeType ?? 'image/jpeg');
      setBusy('AI 正在理解图片…');
      const ocr = await api.ocrImage(up.key);
      const content = ocr.text?.trim() || '（图片已保存，待配置视觉模型理解）';
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'image',
        content,
        raw_text: ocr.text?.trim() || content,
        source: '手机',
        meta: { img: up.url, src: ocr.text ? '图片 OCR' : '图片' },
      });
      onCreated(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setBusy('');
    }
  };

  const startRec = async () => {
    if (busy || recording) return;
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        onError('需要麦克风权限才能录音');
        return;
      }
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      const { recording: rec } = await Audio.Recording.createAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
      setRecording(rec);
    } catch (e) {
      onError('无法开始录音：' + String(e));
    }
  };

  const stopRec = async () => {
    if (!recording) return;
    const rec = recording;
    setRecording(null);
    setBusy('正在处理语音…');
    try {
      await rec.stopAndUnloadAsync();
      const uri = rec.getURI();
      if (!uri) return;
      const up = await api.uploadFile(uri, 'voice.m4a', 'audio/mp4');
      setBusy('AI 正在转写…');
      const tr = await api.transcribeAudio(up.key);
      const raw = tr.text?.trim() || '';
      const content = raw || '（语音已保存，待配置 ASR 转写）';
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'voice',
        content,
        raw_text: raw || content,
        source: '手机',
        meta: { src: '语音', audio: up.url, audioKey: up.key },
      });
      onCreated(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '语音上传失败');
    } finally {
      setBusy('');
    }
  };

  const recent = fragments.slice(0, 8).reverse();

  return (
    <View style={s.flex}>
      <ScrollView style={s.flex} contentContainerStyle={{ padding: 14, gap: 12 }}>
        {recent.length === 0 && (
          <Text style={s.emptyText}>像给自己发消息一样，随手丢进一条碎片吧。</Text>
        )}
        {recent.map((f) => (
          <View key={f.id} style={s.bubbleWrap}>
            {f.kind === 'image' && typeof f.meta?.img === 'string' && (
              <TouchableOpacity activeOpacity={0.85} onPress={() => setViewerUri(fileUrl(f.meta.img as string))}>
                <Image source={{ uri: fileUrl(f.meta.img) }} style={s.bubbleImg} />
              </TouchableOpacity>
            )}
            {f.kind === 'voice' && typeof f.meta?.audio === 'string' && (
              <VoicePlayer src={fileUrl(f.meta.audio)} />
            )}
            <View style={s.bubble}>
              <Text style={s.bubbleText}>{f.content}</Text>
            </View>
            <View style={s.bubbleMeta}>
              <View style={[s.dot, { backgroundColor: catColor(f.cat) }]} />
              <Text style={s.bubbleMetaText}>
                {catLabel(f.cat)}
                {f.topic ? ` · #${f.topic}` : ''}
              </Text>
            </View>
          </View>
        ))}
      </ScrollView>

      {busy ? (
        <View style={s.busyBar}>
          <ActivityIndicator size="small" color={T.pine} />
          <Text style={s.busyText}>{busy}</Text>
        </View>
      ) : null}

      <View style={s.composer}>
        <View style={s.composerRow}>
          <TextInput
            style={s.input}
            placeholder="记点什么…"
            placeholderTextColor={T.ink3}
            value={text}
            onChangeText={setText}
            multiline
            editable={!recording && !busy}
          />
          <TouchableOpacity style={s.iconBtn} onPress={() => void pickImage()}>
            <Text style={s.iconBtnText}>图</Text>
          </TouchableOpacity>
          {recording ? (
            <TouchableOpacity style={[s.micBtn, s.micRec]} onPress={() => void stopRec()}>
              <Text style={s.micBtnText}>停</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={s.iconBtn} onPress={() => void startRec()}>
              <Text style={s.iconBtnText}>音</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[s.micBtn, (!text.trim() || !!busy || !!recording) && { opacity: 0.4 }]}
            disabled={!text.trim() || !!busy || !!recording}
            onPress={() => void sendText()}
          >
            <Text style={s.micBtnText}>发</Text>
          </TouchableOpacity>
        </View>
      </View>
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
    </View>
  );
}

/* ---------------- 时间线 ---------------- */
function TimelineScreen({
  fragments,
  loading,
  onRefresh,
}: {
  fragments: Fragment[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  if (loading && !fragments.length) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={T.pine} />
      </View>
    );
  }
  return (
    <>
    <FlatList
      data={fragments}
      keyExtractor={(f) => f.id}
      contentContainerStyle={{ padding: 14, gap: 10 }}
      refreshing={loading}
      onRefresh={onRefresh}
      ListEmptyComponent={<Text style={s.emptyText}>还没有碎片，去「捕捉」记一条。</Text>}
      renderItem={({ item }) => (
        <View style={s.card}>
          <View style={s.cardTop}>
            <View style={s.chip}>
              <View style={[s.dot, { backgroundColor: catColor(item.cat) }]} />
              <Text style={[s.chipText, { color: catColor(item.cat) }]}>
                {catLabel(item.cat)}
                {item.topic ? ` · #${item.topic}` : ''}
              </Text>
            </View>
            <Text style={s.cardTime}>{fmtTime(item.created_at)}</Text>
          </View>
          {item.kind === 'image' && typeof item.meta?.img === 'string' && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => setViewerUri(fileUrl(item.meta.img as string))}
            >
              <Image source={{ uri: fileUrl(item.meta.img) }} style={s.cardImg} />
            </TouchableOpacity>
          )}
          {item.kind === 'voice' && typeof item.meta?.audio === 'string' && (
            <VoicePlayer src={fileUrl(item.meta.audio)} />
          )}
          <Text style={s.cardText}>{item.content}</Text>
          <View style={s.cardFoot}>
            {item.tags.slice(0, 3).map((t) => (
              <Text key={t} style={s.tag}>
                #{t}
              </Text>
            ))}
            <Text style={s.src}>{item.source}</Text>
          </View>
        </View>
      )}
    />
    <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
    </>
  );
}

/* ---------------- 检索 ---------------- */
function SearchScreen() {
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState('');
  const [hits, setHits] = useState<Fragment[]>([]);
  const [asked, setAsked] = useState(false);

  const run = async () => {
    const text = q.trim();
    if (!text || loading) return;
    setLoading(true);
    try {
      const res = await api.ask(text);
      setAnswer(res.answer);
      setHits(res.hits.filter((h) => !h.is_private));
      setAsked(true);
    } catch (e) {
      setAnswer(e instanceof Error ? e.message : '检索失败');
      setHits([]);
      setAsked(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
      <View style={s.searchBar}>
        <TextInput
          style={s.searchInput}
          placeholder="问问过去的自己…"
          placeholderTextColor={T.ink3}
          value={q}
          onChangeText={setQ}
          onSubmitEditing={() => void run()}
          returnKeyType="search"
        />
        <TouchableOpacity style={s.searchBtn} onPress={() => void run()}>
          <Text style={s.searchBtnText}>{loading ? '…' : '问'}</Text>
        </TouchableOpacity>
      </View>
      {asked && answer ? (
        <View style={s.answerCard}>
          <Text style={s.answerLabel}>拾穗的回答 · 基于你的原文</Text>
          <Text style={s.answerText}>{answer}</Text>
        </View>
      ) : null}
      {hits.map((h) => (
        <View key={h.id} style={s.card}>
          <View style={s.cardTop}>
            <Text style={[s.chipText, { color: catColor(h.cat) }]}>{catLabel(h.cat)}</Text>
            <Text style={s.cardTime}>{fmtTime(h.created_at)}</Text>
          </View>
          <Text style={s.cardText}>{h.content}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

/* ---------------- 重温 ---------------- */
function ReviewScreen() {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [day, setDay] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const res = await api.reviewDaily();
      setItems(res.items ?? []);
      setDay(res.day ?? null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载重温失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, action: 'later' | 'mastered') => {
    if (busy) return;
    setBusy(`${id}:${action}`);
    setErr('');
    try {
      await api.reviewFeedback(id, action);
      setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  if (loading && items.length === 0) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={T.pine} />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
      <View style={s.reviewHead}>
        <View>
          <Text style={s.sectionTitle}>昨日重温</Text>
          <Text style={s.reviewSub}>
            {day ? `${day} 的碎片精选` : '每天从昨天新增的知识 / 随想中精选'}
          </Text>
        </View>
        <TouchableOpacity style={s.ghostBtn} disabled={loading} onPress={() => void load()}>
          <Text style={s.ghostBtnText}>{loading ? '刷新中…' : '刷新'}</Text>
        </TouchableOpacity>
      </View>

      {err ? <Text style={s.hintErr}>{err}</Text> : null}

      {!loading && items.length === 0 ? (
        <View style={s.card}>
          <Text style={s.emptyText}>昨天还没有可重温的知识 / 随想，或今日重温尚未生成。</Text>
        </View>
      ) : null}

      {items.map((it) => {
        const digest = it.review && typeof it.review === 'object' ? it.review : null;
        const title = digest?.title?.trim();
        const text = digest?.summary?.trim() || it.summary || it.content;
        const cat = (it.cat ?? 'think') as Category;
        return (
          <View key={it.id} style={s.card}>
            <View style={s.cardTop}>
              <View style={s.chip}>
                <View style={[s.dot, { backgroundColor: catColor(cat) }]} />
                <Text style={[s.chipText, { color: catColor(cat) }]}>
                  {catLabel(cat)}
                  {it.topic ? ` · #${it.topic}` : ''}
                </Text>
              </View>
              {it.carried_over ? <Text style={s.reviewDue}>到期回顾</Text> : null}
            </View>
            {title ? <Text style={s.reviewTitle}>{title}</Text> : null}
            <Text style={s.cardText}>{text}</Text>
            {digest?.questions && digest.questions.length > 0 ? (
              <Text style={s.reviewQuestion}>想一想：{digest.questions[0]}</Text>
            ) : null}
            <View style={s.reviewActions}>
              <TouchableOpacity
                style={[s.ghostBtn, busy ? { opacity: 0.55 } : null]}
                disabled={!!busy}
                onPress={() => void act(it.id, 'later')}
              >
                <Text style={s.ghostBtnText}>{busy === `${it.id}:later` ? '处理中…' : '留着'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.primaryBtn, busy ? { opacity: 0.55 } : null]}
                disabled={!!busy}
                onPress={() => void act(it.id, 'mastered')}
              >
                <Text style={s.primaryBtnText}>
                  {busy === `${it.id}:mastered` ? '处理中…' : '已掌握'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

/* ---------------- 周报 ---------------- */
function WeeklyScreen({ fragments }: { fragments: Fragment[] }) {
  const { total, counts, themes, todos } = useMemo(() => {
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const week = fragments.filter((f) => +new Date(f.created_at) >= +monday);
    const c: Record<Category, number> = { proj: 0, think: 0, know: 0, todo: 0 };
    const themeMap = new Map<string, number>();
    for (const f of week) {
      if (f.cat) c[f.cat]++;
      if (f.topic) themeMap.set(f.topic, (themeMap.get(f.topic) ?? 0) + 1);
    }
    return {
      total: week.length,
      counts: c,
      themes: [...themeMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
      todos: week.filter((f) => f.cat === 'todo'),
    };
  }, [fragments]);

  const cats = Object.keys(CATS) as Category[];

  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
      <View style={s.card}>
        <Text style={s.weekTotal}>{total}</Text>
        <Text style={s.weekSub}>条本周新碎片</Text>
        <View style={s.strat}>
          {cats.map((k) => (
            <View
              key={k}
              style={{
                flexGrow: counts[k] || 0.0001,
                backgroundColor: counts[k] ? CATS[k].color : T.line,
                height: 8,
                borderRadius: 3,
                marginRight: 2,
              }}
            />
          ))}
        </View>
        <View style={s.legend}>
          {cats.map((k) => (
            <Text key={k} style={s.legendText}>
              {CATS[k].label} {counts[k]}
            </Text>
          ))}
        </View>
      </View>

      <View style={s.card}>
        <Text style={s.sectionTitle}>反复浮现的主题</Text>
        <View style={s.themes}>
          {themes.length === 0 && <Text style={s.emptyText}>本周还没有聚合出主题。</Text>}
          {themes.map(([t, n]) => (
            <Text key={t} style={s.themeChip}>
              #{t} ×{n}
            </Text>
          ))}
        </View>
      </View>

      <View style={s.card}>
        <Text style={s.sectionTitle}>本周待办</Text>
        {todos.length === 0 && <Text style={s.emptyText}>本周没有待办。</Text>}
        {todos.map((t) => (
          <View key={t.id} style={s.todoRow}>
            <View style={[s.todoDot, t.done && { backgroundColor: T.pine }]} />
            <Text style={[s.cardText, { flex: 1 }, t.done && { color: T.ink3, textDecorationLine: 'line-through' }]}>
              {t.content}
            </Text>
            {t.due_label ? <Text style={s.due}>{t.due_label}</Text> : null}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/* ---------------- 全屏登录页 ---------------- */
function LoginScreen({
  status,
  initialError,
  onLoggedIn,
  onServerChanged,
  onSkipLocal,
}: {
  status: AuthStatus | null;
  initialError?: string;
  onLoggedIn: () => void | Promise<void>;
  onServerChanged: () => void | Promise<void>;
  onSkipLocal?: () => void;
}) {
  const [mode, setMode] = useState<'password' | 'register' | 'reset'>('password');
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [err, setErr] = useState(initialError ?? '');
  const [notice, setNotice] = useState('');
  const [showServer, setShowServer] = useState(false);
  const [serverDraft, setServerDraft] = useState(getApiBase());
  const [serverBusy, setServerBusy] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [serverErr, setServerErr] = useState('');

  useEffect(() => {
    if (initialError) setErr(initialError);
  }, [initialError]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const finish = async (r: { token: string }) => {
    await setToken(r.token);
    await onLoggedIn();
  };

  const sendCode = async () => {
    if (!target.trim() || sending || cooldown > 0) return;
    if (status && !status.email_otp_enabled && !status.dev_mode) {
      setErr('当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱重置密码');
      return;
    }
    setSending(true);
    setErr('');
    setNotice('');
    try {
      const r = await api.requestPasswordReset(target.trim());
      if (r.dev_code) {
        setCode(r.dev_code);
        setNotice('开发模式：重置验证码已自动填入');
      } else {
        setNotice('验证码已发送至邮箱，10 分钟内有效');
      }
      setCooldown(60);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '验证码发送失败');
    } finally {
      setSending(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!target.trim()) {
      setErr(
        mode === 'register' || mode === 'reset'
          ? '请输入邮箱地址'
          : '请输入邮箱、手机号或用户名',
      );
      return;
    }
    setBusy(true);
    setErr('');
    setNotice('');
    try {
      if (mode === 'reset') {
        if (!code.trim()) {
          setErr('请输入邮箱验证码');
          return;
        }
        if (password.length < 6) {
          setErr('新密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的新密码不一致');
          return;
        }
        await api.confirmPasswordReset({
          target: target.trim(),
          code: code.trim(),
          new_password: password,
        });
        setMode('password');
        setPassword('');
        setRegConfirm('');
        setCode('');
        setCooldown(0);
        setNotice('密码已重置，请使用新密码登录');
      } else if (mode === 'register') {
        const inviteToken = extractInviteToken(inviteInput);
        if (!inviteToken) {
          setErr('请输入邀请码或邀请链接');
          return;
        }
        if (password.length < 6) {
          setErr('密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的密码不一致');
          return;
        }
        const r = await api.registerPassword({ target: target.trim(), password, invite_token: inviteToken });
        await finish(r);
      } else {
        if (!password) {
          setErr('请输入密码');
          return;
        }
        const r = await api.loginPassword(target.trim(), password);
        await finish(r);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const saveServer = async () => {
    if (serverBusy) return;
    setServerBusy(true);
    setServerErr('');
    setServerMsg('');
    try {
      const v = await testServer(serverDraft);
      await setApiBase(v);
      setServerDraft(getApiBase());
      setShowServer(false);
      setServerMsg(`已连接到 ${getApiBase()}`);
      setErr('');
      setNotice('');
      await onServerChanged();
    } catch (e) {
      setServerErr(e instanceof Error ? e.message : '无法连接该服务器');
    } finally {
      setServerBusy(false);
    }
  };

  const emailDisabled = !status?.email_otp_enabled && !status?.dev_mode;

  return (
    <SafeAreaView style={s.loginRoot}>
      <StatusBar barStyle="dark-content" backgroundColor={T.paper} />
      <ScrollView
        contentContainerStyle={s.loginScroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={s.loginBrand}>
          <View style={s.loginBrandRow}>
            <View style={s.loginLogo}>
              <Text style={s.loginLogoText}>拾</Text>
            </View>
            <View>
              <Text style={s.loginBrandName}>拾穗</Text>
              <Text style={s.loginBrandSub}>GRAINEVER · 碎片沉淀助手</Text>
            </View>
          </View>
          <Text style={s.loginTagline}>{'把随手丢下的碎片，\n沉淀成随时可取的记忆。'}</Text>
          <Text style={s.loginBrandDesc}>
            登录后，桌面端、手机端与微信消息源共享同一个云端碎片库；所有内容按账号隔离。
          </Text>
        </View>

        <View style={s.loginCard}>
          <Text style={s.loginCardTitle}>
            {mode === 'register' ? '创建你的账号' : mode === 'reset' ? '找回密码' : '登录拾穗'}
          </Text>
          {mode === 'reset' ? (
            <TouchableOpacity
              style={s.loginBackBtn}
              onPress={() => {
                setMode('password');
                setErr('');
                setNotice('');
                setCode('');
                setCooldown(0);
              }}
            >
              <Text style={s.loginBackText}>← 返回密码登录</Text>
            </TouchableOpacity>
          ) : (
            <View style={s.modalTabs}>
              {(
                [
                  ['password', '密码登录'],
                  ['register', '注册账号'],
                ] as const
              ).map(([k, label]) => (
                <TouchableOpacity
                  key={k}
                  style={[s.modalTab, mode === k && s.modalTabOn]}
                  onPress={() => {
                    setMode(k);
                    setErr('');
                    setNotice('');
                  }}
                >
                  <Text style={[s.modalTabText, mode === k && s.modalTabTextOn]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <TextInput
            style={s.modalInput}
            placeholder={
              mode === 'reset' || mode === 'register'
                ? '邮箱地址'
                : '邮箱、手机号或用户名'
            }
            placeholderTextColor={T.ink3}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType={mode === 'reset' || mode === 'register' ? 'email-address' : 'default'}
            value={target}
            onChangeText={setTarget}
            editable={!busy}
          />

          {mode === 'reset' ? (
            <>
              <View style={s.modalRow}>
                <TextInput
                  style={[s.modalInput, { flex: 1, marginBottom: 0 }]}
                  placeholder="6 位验证码"
                  placeholderTextColor={T.ink3}
                  keyboardType="number-pad"
                  value={code}
                  onChangeText={setCode}
                  editable={!busy}
                />
                <TouchableOpacity
                  style={[s.ghostBtn, (sending || cooldown > 0 || emailDisabled || !target.trim()) && { opacity: 0.45 }]}
                  disabled={sending || cooldown > 0 || emailDisabled || !target.trim() || busy}
                  onPress={() => void sendCode()}
                >
                  <Text style={s.ghostBtnText}>
                    {sending ? '发送中…' : cooldown > 0 ? `${cooldown}s` : '获取验证码'}
                  </Text>
                </TouchableOpacity>
              </View>
              {emailDisabled ? (
                <Text style={s.hint}>
                  当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱找回密码，请联系管理员配置。
                </Text>
              ) : null}
              <TextInput
                style={s.modalInput}
                placeholder="新密码（至少 6 位）"
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={password}
                onChangeText={setPassword}
                editable={!busy}
              />
              <TextInput
                style={s.modalInput}
                placeholder="再次输入新密码"
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={regConfirm}
                onChangeText={setRegConfirm}
                editable={!busy}
              />
            </>
          ) : (
            <>
              {mode === 'register' ? (
                <TextInput
                  style={s.modalInput}
                  placeholder="邀请码 / 邀请链接"
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={inviteInput}
                  onChangeText={setInviteInput}
                  editable={!busy}
                />
              ) : null}
              {mode === 'password' ? (
                <TouchableOpacity
                  style={s.loginForgotBtn}
                  onPress={() => {
                    setMode('reset');
                    setPassword('');
                    setRegConfirm('');
                    setCode('');
                    setErr('');
                    setNotice('');
                  }}
                >
                  <Text style={s.loginForgotText}>忘记密码？</Text>
                </TouchableOpacity>
              ) : null}
              <TextInput
                style={s.modalInput}
                placeholder={mode === 'register' ? '设置密码（至少 6 位）' : '输入密码'}
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={password}
                onChangeText={setPassword}
                editable={!busy}
              />
              {mode === 'register' ? (
                <TextInput
                  style={s.modalInput}
                  placeholder="再次输入密码"
                  placeholderTextColor={T.ink3}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={regConfirm}
                  onChangeText={setRegConfirm}
                  editable={!busy}
                />
              ) : null}
              {mode === 'register' ? (
                <Text style={s.hint}>当前采用邀请制注册：请粘贴邀请邮件中的链接或邀请码。</Text>
              ) : null}
            </>
          )}

          {err ? <Text style={s.hintErr}>{err}</Text> : null}
          {notice ? <Text style={s.hintOk}>{notice}</Text> : null}

          <TouchableOpacity
            style={[s.primaryBtn, busy && { opacity: 0.55 }]}
            disabled={busy}
            onPress={() => void submit()}
          >
            <Text style={s.primaryBtnText}>
              {busy
                ? mode === 'register'
                  ? '注册中…'
                  : mode === 'reset'
                    ? '重置中…'
                    : '请稍候…'
                : mode === 'register'
                  ? '注册并进入'
                  : mode === 'reset'
                    ? '重置密码'
                    : '登录'}
            </Text>
          </TouchableOpacity>

          <View style={s.serverCard}>
            <View style={s.serverHead}>
              <Text style={s.serverLabel}>服务器</Text>
              <Text style={s.serverUrl} numberOfLines={1}>
                {getApiBase()}
              </Text>
              <TouchableOpacity
                style={s.smallBtn}
                onPress={() => {
                  setShowServer((v) => !v);
                  setServerDraft(getApiBase());
                  setServerErr('');
                }}
              >
                <Text style={s.smallBtnText}>{showServer ? '收起' : '修改'}</Text>
              </TouchableOpacity>
            </View>
            {showServer ? (
              <>
                <TextInput
                  style={s.modalInput}
                  placeholder="https://api.example.com"
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={serverDraft}
                  onChangeText={setServerDraft}
                  editable={!serverBusy}
                />
                <View style={s.modalRow}>
                  <TouchableOpacity
                    style={[s.primaryBtn, (serverBusy || !serverDraft.trim()) && { opacity: 0.55 }]}
                    disabled={serverBusy || !serverDraft.trim()}
                    onPress={() => void saveServer()}
                  >
                    <Text style={s.primaryBtnText}>{serverBusy ? '检测中…' : '保存并测试'}</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : null}
            {serverMsg ? <Text style={s.hintOk}>{serverMsg}</Text> : null}
            {serverErr ? <Text style={s.hintErr}>{serverErr}</Text> : null}
          </View>

          {status && !status.auth_required && onSkipLocal ? (
            <TouchableOpacity style={s.loginSkipBtn} onPress={onSkipLocal}>
              <Text style={s.loginSkipText}>不登录，继续以本地单用户模式使用</Text>
            </TouchableOpacity>
          ) : null}

          <Text style={s.loginFoot}>
            本地单用户服务（AUTH_REQUIRED=false）无需登录；公网服务请注册或登录账号。
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/* ---------------- 登录 ---------------- */
function LoginModal({
  visible,
  onClose,
  onLoggedIn,
  onLogout,
}: {
  visible: boolean;
  onClose: () => void;
  onLoggedIn: () => void | Promise<void>;
  onLogout: () => void | Promise<void>;
}) {
  const [mode, setMode] = useState<'password' | 'register' | 'otp'>('password');
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [code, setCode] = useState('');
  const [hint, setHint] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [serverDraft, setServerDraft] = useState(getApiBase());
  const [showServer, setShowServer] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [serverErr, setServerErr] = useState('');

  useEffect(() => {
    if (visible) {
      void loadToken().then((t) => setHasToken(!!t));
      setErr('');
      setHint('');
      setServerDraft(getApiBase());
      setServerErr('');
    }
  }, [visible]);

  const finish = async (r: { token: string }) => {
    await setToken(r.token);
    await onLoggedIn();
  };

  const sendCode = async () => {
    if (!target.trim() || busy) return;
    setBusy(true);
    setErr('');
    setHint('');
    try {
      const r = await api.requestOtp(target.trim());
      if (r.dev_code) {
        setCode(r.dev_code);
        setHint('开发模式：验证码已自动填入');
      } else {
        setHint('验证码已发送（当前服务端尚未接入短信/邮件发送时可能收不到，可改用密码登录/注册）');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!target.trim()) {
      setErr(mode === 'register' ? '请输入邮箱地址' : '请输入邮箱、手机号或用户名');
      return;
    }
    setBusy(true);
    setErr('');
    setHint('');
    try {
      if (mode === 'otp') {
        if (!code.trim()) {
          setErr('请输入验证码');
          return;
        }
        const r = await api.verifyOtp(target.trim(), code.trim());
        await finish(r);
      } else if (mode === 'register') {
        const inviteToken = extractInviteToken(inviteInput);
        if (!inviteToken) {
          setErr('请输入邀请码或邀请链接');
          return;
        }
        if (password.length < 6) {
          setErr('密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的密码不一致');
          return;
        }
        const r = await api.registerPassword({ target: target.trim(), password, invite_token: inviteToken });
        await finish(r);
      } else {
        if (!password) {
          setErr('请输入密码');
          return;
        }
        const r = await api.loginPassword(target.trim(), password);
        await finish(r);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const saveServer = async () => {
    if (serverBusy) return;
    setServerBusy(true);
    setServerErr('');
    setServerMsg('');
    try {
      const v = await testServer(serverDraft);
      await setApiBase(v);
      setServerDraft(v);
      setShowServer(false);
      setServerMsg(`已连接到 ${v}`);
      if (hasToken) {
        await setToken(null);
        setHasToken(false);
        await onLogout();
      }
    } catch (e) {
      setServerErr(e instanceof Error ? e.message : '无法连接该服务器');
    } finally {
      setServerBusy(false);
    }
  };

  const serverBlock = (
    <View style={s.serverCard}>
      <View style={s.serverHead}>
        <Text style={s.serverLabel}>服务器</Text>
        <Text style={s.serverUrl} numberOfLines={1}>
          {getApiBase()}
        </Text>
        <TouchableOpacity
          style={s.smallBtn}
          onPress={() => {
            setShowServer((v) => !v);
            setServerDraft(getApiBase());
            setServerErr('');
          }}
        >
          <Text style={s.smallBtnText}>{showServer ? '收起' : '修改'}</Text>
        </TouchableOpacity>
      </View>
      {showServer ? (
        <>
          <TextInput
            style={s.modalInput}
            placeholder="https://api.example.com"
            placeholderTextColor={T.ink3}
            autoCapitalize="none"
            autoCorrect={false}
            value={serverDraft}
            onChangeText={setServerDraft}
          />
          {hasToken ? <Text style={s.hint}>切换服务器会退出当前登录</Text> : null}
          <View style={s.modalRow}>
            <TouchableOpacity style={s.primaryBtn} disabled={serverBusy} onPress={() => void saveServer()}>
              <Text style={s.primaryBtnText}>{serverBusy ? '检测中…' : '保存并测试'}</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}
      {serverMsg ? <Text style={s.hintOk}>{serverMsg}</Text> : null}
      {serverErr ? <Text style={s.hintErr}>{serverErr}</Text> : null}
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalBackdrop}>
        <View style={s.modalCard}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={s.modalContent}
            showsVerticalScrollIndicator={false}
          >
            <Text style={s.modalTitle}>{hasToken ? '账户设置' : '登录拾穗'}</Text>
            {hasToken ? (
              <>
                <Text style={s.emptyText}>已登录当前服务器。</Text>
                {serverBlock}
                <View style={s.modalRow}>
                  <TouchableOpacity style={s.ghostBtn} onPress={onClose}>
                    <Text style={s.ghostBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.primaryBtn} onPress={() => void onLogout()}>
                    <Text style={s.primaryBtnText}>退出登录</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <>
                <View style={s.modalTabs}>
                  {(
                    [
                      ['password', '密码登录'],
                      ['register', '注册账号'],
                      ['otp', '验证码'],
                    ] as const
                  ).map(([k, label]) => (
                    <TouchableOpacity
                      key={k}
                      style={[s.modalTab, mode === k && s.modalTabOn]}
                      onPress={() => {
                        setMode(k);
                        setErr('');
                        setHint('');
                      }}
                    >
                      <Text style={[s.modalTabText, mode === k && s.modalTabTextOn]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TextInput
                  style={s.modalInput}
                  placeholder={mode === 'register' ? 'you@example.com' : '邮箱 / 手机号 / 用户名'}
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={target}
                  onChangeText={setTarget}
                />
                {mode === 'register' ? (
                  <TextInput
                    style={s.modalInput}
                    placeholder="邀请码 / 邀请链接"
                    placeholderTextColor={T.ink3}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={inviteInput}
                    onChangeText={setInviteInput}
                  />
                ) : null}
                {mode === 'otp' ? (
                  <View style={s.modalRow}>
                    <TextInput
                      style={[s.modalInput, { flex: 1, marginBottom: 0 }]}
                      placeholder="6 位验证码"
                      placeholderTextColor={T.ink3}
                      keyboardType="number-pad"
                      value={code}
                      onChangeText={setCode}
                    />
                    <TouchableOpacity style={s.ghostBtn} disabled={busy} onPress={() => void sendCode()}>
                      <Text style={s.ghostBtnText}>获取验证码</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <>
                    <TextInput
                      style={s.modalInput}
                      placeholder={mode === 'register' ? '设置密码（至少 6 位）' : '输入密码'}
                      placeholderTextColor={T.ink3}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={password}
                      onChangeText={setPassword}
                    />
                    {mode === 'register' ? (
                      <TextInput
                        style={s.modalInput}
                        placeholder="再次输入密码"
                        placeholderTextColor={T.ink3}
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={regConfirm}
                        onChangeText={setRegConfirm}
                      />
                    ) : null}
                  </>
                )}
                {hint ? <Text style={s.hintOk}>{hint}</Text> : null}
                {err ? <Text style={s.hintErr}>{err}</Text> : null}
                {serverBlock}
                <View style={s.modalRow}>
                  <TouchableOpacity style={s.ghostBtn} onPress={onClose}>
                    <Text style={s.ghostBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.primaryBtn} disabled={busy} onPress={() => void submit()}>
                    <Text style={s.primaryBtnText}>
                      {busy
                        ? mode === 'register'
                          ? '注册中…'
                          : '处理中…'
                        : mode === 'register'
                          ? '注册并登录'
                          : '登录'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: T.paper },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  logo: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: T.pine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  brand: { fontSize: 19, fontWeight: '700', color: T.ink, letterSpacing: 1 },
  brandSub: { fontSize: 10, color: T.ink3 },
  loginBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: T.pineSoft },
  loginBtnText: { color: T.pine, fontSize: 12 },
  error: {
    marginHorizontal: 14,
    marginBottom: 6,
    padding: 8,
    borderRadius: 8,
    backgroundColor: '#F7E8E2',
    color: '#BF5B3F',
    fontSize: 12,
  },
  notice: {
    marginHorizontal: 14,
    marginBottom: 6,
    padding: 8,
    borderRadius: 8,
    backgroundColor: T.pineSoft,
    color: T.pine,
    fontSize: 12,
  },
  body: { flex: 1 },
  tabbar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: T.line,
    backgroundColor: T.card,
    paddingBottom: 4,
  },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 10 },
  tabText: { fontSize: 12.5, color: T.ink2 },
  tabTextOn: { color: T.pine, fontWeight: '700' },
  tabLine: { marginTop: 4, width: 18, height: 2, borderRadius: 1, backgroundColor: T.pine },
  emptyText: { fontSize: 12.5, color: T.ink3, textAlign: 'center', paddingVertical: 12 },

  bubbleWrap: { alignItems: 'flex-end', gap: 4 },
  bubble: {
    maxWidth: '84%',
    backgroundColor: T.card,
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  bubbleText: { fontSize: 13.5, lineHeight: 21, color: T.ink },
  bubbleImg: { width: 200, height: 130, borderRadius: 12 },
  bubbleMeta: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingRight: 4 },
  bubbleMetaText: { fontSize: 11, color: T.ink2 },
  dot: { width: 6, height: 6, borderRadius: 3 },

  busyBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingBottom: 6 },
  busyText: { fontSize: 12, color: T.pine },
  composer: { paddingHorizontal: 12, paddingBottom: 8 },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    backgroundColor: T.card,
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 22,
    padding: 6,
  },
  input: {
    flex: 1,
    minHeight: 36,
    maxHeight: 100,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13.5,
    color: T.ink,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: T.pineSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnText: { color: T.pine, fontSize: 13, fontWeight: '600' },
  micBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: T.pine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micRec: { backgroundColor: '#BF5B3F' },
  micBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  card: {
    backgroundColor: T.card,
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  chipText: { fontSize: 12, fontWeight: '600' },
  cardTime: { fontSize: 10.5, color: T.ink3 },
  cardText: { fontSize: 13.5, lineHeight: 21, color: T.ink },
  cardImg: { width: '100%', height: 150, borderRadius: 8 },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tag: { fontSize: 11, color: T.ink2, backgroundColor: '#EEF0EA', paddingHorizontal: 7, paddingVertical: 1, borderRadius: 999 },
  src: { marginLeft: 'auto', fontSize: 10.5, color: T.ink3 },

  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: T.card,
    borderWidth: 1.5,
    borderColor: T.pine,
    borderRadius: 14,
    padding: 6,
  },
  searchInput: { flex: 1, paddingHorizontal: 8, fontSize: 14, color: T.ink },
  searchBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: T.pine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  answerCard: {
    backgroundColor: T.pineSoft,
    borderWidth: 1,
    borderColor: '#D8E4DC',
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  answerLabel: { fontSize: 11, fontWeight: '700', color: T.pine },
  answerText: { fontSize: 13, lineHeight: 21, color: T.ink },

  weekTotal: { fontSize: 40, fontWeight: '600', color: T.pine },
  weekSub: { fontSize: 12.5, color: T.ink2, marginTop: -6 },
  strat: { flexDirection: 'row', height: 8, marginTop: 8 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  legendText: { fontSize: 12, color: T.ink2 },
  sectionTitle: { fontSize: 12.5, fontWeight: '700', color: T.ink2 },
  themes: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  themeChip: {
    fontSize: 12,
    color: T.pine,
    backgroundColor: T.pineSoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  todoRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  todoDot: { width: 15, height: 15, borderRadius: 8, borderWidth: 1.6, borderColor: '#C4CABF' },
  due: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#BF5B3F',
    backgroundColor: '#F7E8E2',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },

  reviewHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  reviewSub: { fontSize: 11.5, color: T.ink3, marginTop: 3 },
  reviewTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: T.ink,
    marginBottom: 5,
    lineHeight: 21,
  },
  reviewDue: {
    fontSize: 10,
    fontWeight: '700',
    color: '#9A6A2F',
    backgroundColor: '#F5EDDD',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  reviewQuestion: {
    marginTop: 8,
    fontSize: 11.5,
    lineHeight: 17,
    color: T.ink2,
    backgroundColor: T.paper,
    borderRadius: 8,
    padding: 8,
  },
  reviewActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 12,
  },

  lightbox: {
    flex: 1,
    backgroundColor: 'rgba(8,12,10,0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  lightboxImg: { width: '100%', height: '82%' },
  lightboxHint: { position: 'absolute', bottom: 34, fontSize: 11.5, color: 'rgba(255,255,255,0.72)' },
  voicePlayer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    backgroundColor: T.pineSoft,
    borderRadius: 999,
    paddingVertical: 5,
    paddingLeft: 4,
    paddingRight: 12,
    marginBottom: 8,
    maxWidth: 240,
  },
  voicePlayIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: T.pine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voicePlayText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  voiceText: { fontSize: 12, color: T.pine, fontWeight: '600' },

  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(38,51,45,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', maxHeight: '88%', backgroundColor: T.card, borderRadius: 16, padding: 16 },
  modalContent: { gap: 10 },
  modalTitle: { fontSize: 16, fontWeight: '700', color: T.ink },
  modalTabs: {
    flexDirection: 'row',
    backgroundColor: T.paper,
    borderRadius: 10,
    padding: 3,
    borderWidth: 1,
    borderColor: T.line,
  },
  modalTab: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: 7 },
  modalTabOn: { backgroundColor: T.card },
  modalTabText: { fontSize: 12, color: T.ink2 },
  modalTabTextOn: { color: T.ink, fontWeight: '700' },
  serverCard: {
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 10,
    padding: 9,
    gap: 7,
    backgroundColor: T.paper,
  },
  serverHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  serverLabel: { fontSize: 11.5, color: T.ink2, fontWeight: '600' },
  serverUrl: { flex: 1, fontSize: 10.5, color: T.ink2 },
  smallBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: T.line,
    backgroundColor: T.card,
  },
  smallBtnText: { fontSize: 10.5, color: T.ink2 },
  modalInput: {
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 10,
    backgroundColor: T.paper,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: T.ink,
    marginBottom: 2,
  },
  modalRow: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'flex-end' },
  ghostBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: T.line,
    backgroundColor: T.card,
  },
  ghostBtnText: { fontSize: 12.5, color: T.ink2 },
  primaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: T.pine,
  },
  primaryBtnText: { fontSize: 12.5, color: '#fff', fontWeight: '600' },
  hint: { fontSize: 11, color: T.ink3 },
  gateHint: { marginTop: 10, fontSize: 12.5, color: T.ink3 },
  loginRoot: { flex: 1, backgroundColor: T.paper },
  loginScroll: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 36, gap: 22 },
  loginBrand: { gap: 10 },
  loginBrandRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  loginLogo: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: T.pine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loginLogoText: { color: '#fff', fontWeight: '700', fontSize: 20 },
  loginBrandName: { fontSize: 24, fontWeight: '700', color: T.ink, letterSpacing: 1 },
  loginBrandSub: { fontSize: 9.5, color: T.ink3, letterSpacing: 1.4, marginTop: 2 },
  loginTagline: { fontSize: 21, lineHeight: 30, fontWeight: '700', color: T.ink, marginTop: 6 },
  loginBrandDesc: { fontSize: 12.5, lineHeight: 20, color: T.ink2 },
  loginCard: {
    backgroundColor: T.card,
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  loginCardTitle: { fontSize: 16, fontWeight: '700', color: T.ink },
  loginFoot: { fontSize: 11, lineHeight: 17, color: T.ink3, marginTop: 2 },
  loginSkipBtn: { alignItems: 'center', paddingVertical: 4 },
  loginBackBtn: { alignSelf: 'flex-start', paddingVertical: 2 },
  loginBackText: { fontSize: 12, color: T.ink2 },
  loginForgotBtn: { alignSelf: 'flex-end', paddingVertical: 2 },
  loginForgotText: { fontSize: 12, color: T.pine },
  loginSkipText: { fontSize: 12, color: T.ink2, textDecorationLine: 'underline' },

  hintOk: { fontSize: 11.5, color: T.pine },
  hintErr: { fontSize: 11.5, color: '#BF5B3F' },
});
