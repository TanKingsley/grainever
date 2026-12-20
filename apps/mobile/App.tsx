import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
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
import { api, fileUrl, loadToken, setToken } from './src/api';
import { catColor, catLabel, fmtTime, T } from './src/theme';

type Tab = 'capture' | 'timeline' | 'search' | 'weekly';

const TABS: { k: Tab; label: string }[] = [
  { k: 'capture', label: '捕捉' },
  { k: 'timeline', label: '时间线' },
  { k: 'search', label: '检索' },
  { k: 'weekly', label: '周报' },
];

export default function App() {
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('capture');
  const [loggedIn, setLoggedIn] = useState(false);
  const [showLogin, setShowLogin] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await api.listFragments();
      setFragments(list);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接服务端失败，请确认后端已启动且地址正确');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const t = await loadToken();
      setLoggedIn(!!t);
      await refresh();
    })();
  }, [refresh]);

  const onCreated = (f: Fragment) => {
    setFragments((fs) => [f, ...fs]);
  };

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
          <Text style={s.loginBtnText}>{loggedIn ? '已登录' : '登录'}</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={s.error}>{error}</Text> : null}

      <View style={s.body}>
        {tab === 'capture' && (
          <CaptureScreen fragments={fragments} onCreated={onCreated} onError={setError} />
        )}
        {tab === 'timeline' && (
          <TimelineScreen fragments={fragments} loading={loading} onRefresh={refresh} />
        )}
        {tab === 'search' && <SearchScreen />}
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
          setShowLogin(false);
          await refresh();
        }}
      />
    </SafeAreaView>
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
              <Image source={{ uri: fileUrl(f.meta.img) }} style={s.bubbleImg} />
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
  if (loading && !fragments.length) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={T.pine} />
      </View>
    );
  }
  return (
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
            <Image source={{ uri: fileUrl(item.meta.img) }} style={s.cardImg} />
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
      setHits(res.hits);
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
  const [target, setTarget] = useState('');
  const [code, setCode] = useState('');
  const [hint, setHint] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasToken, setHasToken] = useState(false);

  useEffect(() => {
    if (visible) {
      void loadToken().then((t) => setHasToken(!!t));
      setErr('');
      setHint('');
    }
  }, [visible]);

  const sendCode = async () => {
    if (!target.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await api.requestOtp(target.trim());
      if (r.dev_code) {
        setCode(r.dev_code);
        setHint('开发模式：验证码已自动填入');
      } else {
        setHint('验证码已发送');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!target.trim() || !code.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await api.verifyOtp(target.trim(), code.trim());
      await setToken(r.token);
      await onLoggedIn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalBackdrop}>
        <View style={s.modalCard}>
          <Text style={s.modalTitle}>登录拾穗</Text>
          {hasToken ? (
            <>
              <Text style={s.emptyText}>已登录，退出后会回到未登录状态。</Text>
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
              <TextInput
                style={s.modalInput}
                placeholder="邮箱或手机号"
                placeholderTextColor={T.ink3}
                autoCapitalize="none"
                value={target}
                onChangeText={setTarget}
              />
              <View style={s.modalRow}>
                <TextInput
                  style={[s.modalInput, { flex: 1, marginBottom: 0 }]}
                  placeholder="验证码"
                  placeholderTextColor={T.ink3}
                  keyboardType="number-pad"
                  value={code}
                  onChangeText={setCode}
                />
                <TouchableOpacity style={s.ghostBtn} disabled={busy} onPress={() => void sendCode()}>
                  <Text style={s.ghostBtnText}>获取验证码</Text>
                </TouchableOpacity>
              </View>
              {hint ? <Text style={s.hintOk}>{hint}</Text> : null}
              {err ? <Text style={s.hintErr}>{err}</Text> : null}
              <View style={s.modalRow}>
                <TouchableOpacity style={s.ghostBtn} onPress={onClose}>
                  <Text style={s.ghostBtnText}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.primaryBtn} disabled={busy} onPress={() => void verify()}>
                  <Text style={s.primaryBtnText}>{busy ? '登录中…' : '登录'}</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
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

  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(38,51,45,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', backgroundColor: T.card, borderRadius: 16, padding: 16, gap: 10 },
  modalTitle: { fontSize: 16, fontWeight: '700', color: T.ink },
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
  hintOk: { fontSize: 11.5, color: T.pine },
  hintErr: { fontSize: 11.5, color: '#BF5B3F' },
});
