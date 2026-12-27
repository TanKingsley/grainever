import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { Fragment } from '@grainever/core';
import { api, clearPrivacyToken, setPrivacyToken, type Diary } from '../api';
import { diaryDayLabel, localDayStr, shiftLocalDay } from '../format';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import { EmptyState, SkeletonList } from '../components/Feedback';

/* ---------------- 隐私空间 · 日记 ---------------- */
function DiaryPanel() {
  const today = localDayStr(new Date());
  const [diaries, setDiaries] = useState<Diary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [selectedDay, setSelectedDay] = useState(today);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mood, setMood] = useState('');
  const [tags, setTags] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [assistBusy, setAssistBusy] = useState('');
  const [assistResult, setAssistResult] = useState<{
    action: 'title' | 'organize' | 'continue' | 'question';
    text?: string;
    options?: string[];
  } | null>(null);

  const load = async () => {
    setLoading(true);
    setErr('');
    try {
      const list = await api.listDiaries(shiftLocalDay(today, -365), today);
      setDiaries([...list].sort((a, b) => b.day.localeCompare(a.day)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载日记失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const d = diaries.find((x) => x.day === selectedDay);
    setTitle(d?.title ?? '');
    setContent(d?.content ?? '');
    setMood(d?.mood ?? '');
    setTags((d?.tags ?? []).join(', '));
    setConfirmDelete(false);
    setAssistResult(null);
  }, [selectedDay, diaries]);

  const current = diaries.find((d) => d.day === selectedDay) ?? null;

  const selectDay = (day: string) => {
    if (busy) return;
    setSelectedDay(day);
    setErr('');
    setMsg('');
    setConfirmDelete(false);
    setAssistResult(null);
  };

  const save = async () => {
    if (busy) return;
    if (!content.trim() && !title.trim()) {
      setErr('请填写日记正文或标题');
      return;
    }
    setBusy('save');
    setErr('');
    setMsg('');
    try {
      const parsedTags = Array.from(
        new Set(
          tags
            .split(/[,，\s]+/)
            .map((t) => t.replace(/^#/, '').trim())
            .filter(Boolean),
        ),
      ).slice(0, 8);
      const saved = await api.saveDiary(selectedDay, {
        title: title.trim(),
        content: content.trim(),
        mood: mood.trim(),
        tags: parsedTags,
      });
      setDiaries((prev) =>
        [saved, ...prev.filter((x) => x.day !== saved.day)].sort((a, b) =>
          b.day.localeCompare(a.day),
        ),
      );
      setMsg('已加密保存');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存日记失败');
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy('delete');
    setErr('');
    setMsg('');
    try {
      await api.deleteDiary(selectedDay);
      setDiaries((prev) => prev.filter((x) => x.day !== selectedDay));
      setConfirmDelete(false);
      setMsg('已删除该日日记');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除日记失败');
    } finally {
      setBusy('');
    }
  };

  const runAssist = async (
    action: 'title' | 'organize' | 'continue' | 'question',
  ) => {
    if (assistBusy || busy) return;
    setAssistBusy(action);
    setErr('');
    setMsg('');
    setAssistResult(null);
    try {
      const res = await api.assistDiary({
        action,
        day: selectedDay,
        title,
        content,
      });
      setAssistResult({ action, text: res.text, options: res.options });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '写作辅助失败');
    } finally {
      setAssistBusy('');
    }
  };

  const generateDraft = async () => {
    if (busy) return;
    setBusy('draft');
    setErr('');
    setMsg('');
    try {
      const r = await api.generateDiaryDraft(selectedDay);
      const draft = (r.content ?? '').trim();
      if (!draft) {
        setMsg('当天暂无可用于生成草稿的碎片');
        return;
      }
      setContent((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${draft}` : draft));
      setMsg(
        r.generated_by === 'llm'
          ? '已根据当天碎片生成草稿（已调用模型），可继续修改后保存'
          : '已根据当天碎片生成草稿，可继续修改后保存',
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成草稿失败');
    } finally {
      setBusy('');
    }
  };

  return (
    <ScrollView
      contentContainerStyle={s.privacyScroll}
      keyboardShouldPersistTaps="handled"
    >
      <View style={s.privacySummary}>
        <Text style={s.privacySummaryTitle}>日记</Text>
        <Text style={s.hint}>
          所有日记标题与正文均加密保存；仅在点击「生成草稿」时把当天内容发送给模型，不进入搜索、问答、报告与重温。
        </Text>
      </View>

      <View style={s.card}>
        <View style={s.diaryDateRow}>
          <TouchableOpacity
            style={s.diaryNavBtn}
            onPress={() => selectDay(shiftLocalDay(selectedDay, -1))}
          >
            <Text style={s.diaryNavText}>‹</Text>
          </TouchableOpacity>
          <View style={s.diaryDateMain}>
            <Text style={s.diaryDateLabel}>{diaryDayLabel(selectedDay)}</Text>
            <Text style={s.hint}>
              {selectedDay}
              {current ? ' · 已有日记' : ' · 尚未记录'}
            </Text>
          </View>
          <TouchableOpacity
            style={s.diaryNavBtn}
            disabled={selectedDay >= today}
            onPress={() => selectDay(shiftLocalDay(selectedDay, 1))}
          >
            <Text style={[s.diaryNavText, selectedDay >= today && { opacity: 0.3 }]}>›</Text>
          </TouchableOpacity>
        </View>
        {selectedDay !== today ? (
          <TouchableOpacity style={s.diaryTodayBtn} onPress={() => selectDay(today)}>
            <Text style={s.diaryTodayText}>回到今天</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {diaries.length > 0 ? (
        <View style={s.card}>
          <Text style={s.sectionTitle}>最近日记 · {diaries.length}</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.diaryRecentRow}
          >
            {diaries.slice(0, 30).map((d) => {
              const on = d.day === selectedDay;
              return (
                <TouchableOpacity
                  key={d.id}
                  style={[s.diaryRecentChip, on && s.diaryRecentChipOn]}
                  onPress={() => selectDay(d.day)}
                  activeOpacity={0.8}
                >
                  <Text style={[s.diaryRecentDay, on && { color: '#fff' }]}>
                    {d.day.slice(5)}
                  </Text>
                  <Text
                    style={[s.diaryRecentTitle, on && { color: '#fff' }]}
                    numberOfLines={1}
                  >
                    {d.title || d.content.slice(0, 12) || '日记'}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {loading && !diaries.length ? (
        <SkeletonList rows={2} padded={false} />
      ) : (
        <View style={s.card}>
          <Text style={s.aiFieldLabel}>标题</Text>
          <TextInput
            style={s.modalInput}
            placeholder="给今天起个标题（可选）"
            placeholderTextColor={T.ink3}
            value={title}
            onChangeText={setTitle}
            editable={!busy}
          />
          <Text style={s.aiFieldLabel}>心情</Text>
          <TextInput
            style={s.modalInput}
            placeholder="如：平静 / 充实"
            placeholderTextColor={T.ink3}
            value={mood}
            onChangeText={setMood}
            editable={!busy}
          />
          <Text style={s.aiFieldLabel}>标签（逗号或空格分隔）</Text>
          <TextInput
            style={s.modalInput}
            placeholder="如：复盘, 生活"
            placeholderTextColor={T.ink3}
            value={tags}
            onChangeText={setTags}
            editable={!busy}
          />
          <Text style={s.aiFieldLabel}>正文</Text>
          <TextInput
            style={s.diaryContentInput}
            multiline
            placeholder="写下今天的感受与思考…"
            placeholderTextColor={T.ink3}
            value={content}
            onChangeText={setContent}
            editable={!busy}
            textAlignVertical="top"
          />
          <Text style={s.aiFieldLabel}>AI 写作辅助（显式点击才会把当前内容发给模型）</Text>
          <View style={s.diaryAssistRow}>
            {(
              [
                ['organize', '帮我理一理'],
                ['title', '起个标题'],
                ['continue', '续写一句'],
                ['question', '反问一句'],
              ] as const
            ).map(([action, label]) => (
              <TouchableOpacity
                key={action}
                style={[
                  s.diaryAssistBtn,
                  (!!assistBusy || !!busy) && { opacity: 0.5 },
                ]}
                disabled={!!assistBusy || !!busy}
                onPress={() => void runAssist(action)}
              >
                <Text style={s.diaryAssistBtnText}>
                  {assistBusy === action ? '处理中…' : label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {assistResult ? (
            <View style={s.diaryAssistResult}>
              <Text style={s.diaryAssistTitle}>
                {assistResult.action === 'title'
                  ? '可选标题'
                  : assistResult.action === 'organize'
                    ? '整理后的版本'
                    : assistResult.action === 'continue'
                      ? '续写建议'
                      : '一个追问'}
              </Text>
              {assistResult.options && assistResult.options.length > 0 ? (
                <View style={s.diaryAssistOptions}>
                  {assistResult.options.map((opt) => (
                    <TouchableOpacity
                      key={opt}
                      style={s.diaryAssistOption}
                      onPress={() => {
                        setTitle(opt);
                        setAssistResult(null);
                      }}
                    >
                      <Text style={s.diaryAssistOptionText}>{opt}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : (
                <Text style={s.diaryAssistText}>{assistResult.text || ''}</Text>
              )}
              <View style={s.detailActions}>
                {!assistResult.options?.length && assistResult.text ? (
                  <TouchableOpacity
                    style={s.ghostBtn}
                    onPress={() => {
                      const t = assistResult.text || '';
                      if (assistResult.action === 'title') setTitle(t);
                      else if (assistResult.action === 'organize') setContent(t);
                      else setContent((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${t}` : t));
                      setAssistResult(null);
                    }}
                  >
                    <Text style={s.ghostBtnText}>
                      {assistResult.action === 'organize' ? '替换正文' : '插入正文'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={s.ghostBtn}
                  onPress={() => setAssistResult(null)}
                >
                  <Text style={s.ghostBtnText}>放弃</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
          {msg ? <Text style={s.hintOk}>{msg}</Text> : null}
          {err ? <Text style={s.hintErr}>{err}</Text> : null}
          {confirmDelete ? (
            <View style={s.detailFooter}>
              <Text style={s.detailConfirmText}>
                确认删除 {selectedDay} 的日记？删除后无法恢复。
              </Text>
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={s.detailBtn}
                  disabled={!!busy}
                  onPress={() => setConfirmDelete(false)}
                >
                  <Text style={s.detailBtnText}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.detailBtn, s.detailBtnDanger]}
                  disabled={!!busy}
                  onPress={() => void remove()}
                >
                  <Text style={s.detailBtnSolidText}>
                    {busy === 'delete' ? '删除中…' : '确认删除'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <>
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={[s.ghostBtn, busy ? { opacity: 0.5 } : null]}
                  disabled={!!busy}
                  onPress={() => void generateDraft()}
                >
                  <Text style={s.ghostBtnText}>
                    {busy === 'draft' ? '生成中…' : '生成草稿'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.primaryBtn, busy ? { opacity: 0.5 } : null]}
                  disabled={!!busy}
                  onPress={() => void save()}
                >
                  <Text style={s.primaryBtnText}>
                    {busy === 'save' ? '保存中…' : '保存日记'}
                  </Text>
                </TouchableOpacity>
              </View>
              {current ? (
                <TouchableOpacity
                  style={s.diaryDeleteLink}
                  disabled={!!busy}
                  onPress={() => setConfirmDelete(true)}
                >
                  <Text style={s.diaryDeleteLinkText}>删除这篇日记</Text>
                </TouchableOpacity>
              ) : null}
            </>
          )}
        </View>
      )}
    </ScrollView>
  );
}

/* ---------------- 隐私空间 ---------------- */
export function PrivacyModal({
  visible,
  onClose,
  onChanged,
}: {
  visible: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [phase, setPhase] = useState<'loading' | 'setup' | 'locked' | 'unlocked' | 'error'>('loading');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [items, setItems] = useState<Fragment[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [newPrivate, setNewPrivate] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [tab, setTab] = useState<'fragments' | 'diary'>('fragments');

  const loadLock = async () => {
    setPhase('loading');
    setErr('');
    try {
      const r = await api.privacyLockStatus();
      setPhase(r.configured ? 'locked' : 'setup');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '无法获取隐私锁状态');
      setPhase('error');
    }
  };

  useEffect(() => {
    if (!visible) return;
    clearPrivacyToken();
    setPw('');
    setPw2('');
    setErr('');
    setMsg('');
    setItems([]);
    setNewPrivate('');
    setAdding(false);
    setConfirmDeleteId(null);
    setTab('fragments');
    void loadLock();
    return () => {
      clearPrivacyToken();
    };
  }, [visible]);

  const loadItems = async () => {
    setItemsLoading(true);
    setErr('');
    try {
      const all = await api.listFragments({ limit: 1000 });
      setItems(
        all
          .filter((f) => f.is_private && !f.deleted_at)
          .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)),
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载私密碎片失败');
    } finally {
      setItemsLoading(false);
    }
  };

  const unlock = async () => {
    if (busy) return;
    setErr('');
    if (phase === 'setup') {
      if (pw.length < 6) {
        setErr('隐私密码至少 6 位');
        return;
      }
      if (pw !== pw2) {
        setErr('两次输入的密码不一致');
        return;
      }
      setBusy(true);
      try {
        const res = await api.setupPrivacyLock({ new_password: pw });
        if (res.privacy_token) setPrivacyToken(res.privacy_token);
        setPw('');
        setPw2('');
        setPhase('unlocked');
        await loadItems();
      } catch (e) {
        setErr(e instanceof Error ? e.message : '设置隐私密码失败');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!pw) {
      setErr('请输入隐私密码');
      return;
    }
    setBusy(true);
    try {
      const res = await api.verifyPrivacyLock(pw);
      if (res.privacy_token) setPrivacyToken(res.privacy_token);
      setPw('');
      setPhase('unlocked');
      await loadItems();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '解锁失败');
    } finally {
      setBusy(false);
    }
  };

  const lockNow = () => {
    clearPrivacyToken();
    setItems([]);
    setPw('');
    setPw2('');
    setErr('');
    setMsg('');
    setNewPrivate('');
    setConfirmDeleteId(null);
    setTab('fragments');
    setPhase('locked');
  };

  const addPrivate = async () => {
    const content = newPrivate.trim();
    if (!content || adding) return;
    setAdding(true);
    setErr('');
    setMsg('');
    try {
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'text',
        content,
        raw_text: content,
        source: '手机',
        is_private: true,
        meta: { src: '文字', private: true },
      });
      setItems((prev) => [f, ...prev.filter((x) => x.id !== f.id)]);
      setNewPrivate('');
      setMsg('已加密保存到隐私空间');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存私密碎片失败');
    } finally {
      setAdding(false);
    }
  };

  const deletePrivate = async (f: Fragment) => {
    if (actionId) return;
    setActionId(f.id);
    setErr('');
    setMsg('');
    try {
      await api.deleteFragment(f.id);
      setItems((prev) => prev.filter((x) => x.id !== f.id));
      setConfirmDeleteId(null);
      setMsg('已删除私密碎片');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败');
    } finally {
      setActionId(null);
    }
  };

  const cancelPrivate = async (f: Fragment) => {
    if (actionId) return;
    setActionId(f.id);
    setErr('');
    setMsg('');
    try {
      await api.updateFragment(f.id, { is_private: false, base_updated_at: f.updated_at });
      setItems((prev) => prev.filter((x) => x.id !== f.id));
      setMsg('已取消私密，碎片已回到普通时间线');
      await onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActionId(null);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.root}>
        <StatusBar barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'} backgroundColor={T.paper} />
        <View style={s.privacyHead}>
          <TouchableOpacity style={s.privacyBack} onPress={onClose}>
            <Text style={s.searchBackText}>‹ 返回</Text>
          </TouchableOpacity>
          <Text style={s.privacyTitle}>隐私空间</Text>
          {phase === 'unlocked' ? (
            <TouchableOpacity style={s.smallBtn} onPress={lockNow}>
              <Text style={s.smallBtnText}>锁定</Text>
            </TouchableOpacity>
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>

        {phase === 'unlocked' ? (
          <View style={s.privTabs}>
            {(
              [
                ['fragments', '私密碎片'],
                ['diary', '日记'],
              ] as const
            ).map(([k, label]) => (
              <TouchableOpacity
                key={k}
                style={[s.privTab, tab === k && s.privTabOn]}
                onPress={() => setTab(k)}
                activeOpacity={0.8}
              >
                <Text style={[s.privTabText, tab === k && s.privTabTextOn]}>
                  {label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null}

        {phase === 'loading' ? (
          <View style={s.center}>
            <ActivityIndicator color={T.pine} />
            <Text style={s.gateHint}>正在检查隐私锁…</Text>
          </View>
        ) : null}

        {phase === 'error' ? (
          <View style={s.privacyScroll}>
            <View style={s.privacyLockCard}>
              <Text style={s.privacyLockTitle}>隐私暂时无法打开</Text>
              <Text style={s.privacyLockDesc}>
                {err || '无法确认隐私密码状态，请检查网络后重试。'}
              </Text>
              <TouchableOpacity style={s.primaryBtn} onPress={() => void loadLock()}>
                <Text style={s.primaryBtnText}>重试</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {phase === 'setup' || phase === 'locked' ? (
          <ScrollView contentContainerStyle={s.privacyScroll} keyboardShouldPersistTaps="handled">
            <View style={s.privacyLockCard}>
              <Text style={s.privacyLockTitle}>{phase === 'setup' ? '设置隐私密码' : '隐私已锁定'}</Text>
              <Text style={s.privacyLockDesc}>
                {phase === 'setup'
                  ? '首次使用隐私，请先设置一个独立的隐私密码（至少 6 位）。'
                  : '输入隐私密码后查看和管理你的私密碎片。'}
              </Text>
              <TextInput
                style={s.modalInput}
                placeholder={phase === 'setup' ? '设置隐私密码（至少 6 位）' : '输入隐私密码'}
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={pw}
                onChangeText={setPw}
              />
              {phase === 'setup' ? (
                <TextInput
                  style={s.modalInput}
                  placeholder="再次输入确认"
                  placeholderTextColor={T.ink3}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={pw2}
                  onChangeText={setPw2}
                />
              ) : null}
              {err ? <Text style={s.hintErr}>{err}</Text> : null}
              <TouchableOpacity
                style={[s.primaryBtn, s.privacySubmitBtn, busy && { opacity: 0.6 }]}
                disabled={busy}
                onPress={() => void unlock()}
              >
                <Text style={s.primaryBtnText}>
                  {busy ? '验证中…' : phase === 'setup' ? '设置并进入' : '解锁'}
                </Text>
              </TouchableOpacity>
              <Text style={s.privacyNote}>
                隐私密码独立于账户密码；离开隐私页或重启应用后会自动重新锁定。
              </Text>
            </View>
          </ScrollView>
        ) : null}

        {phase === 'unlocked' && tab === 'diary' ? <DiaryPanel /> : null}

        {phase === 'unlocked' && tab === 'fragments' ? (
          <ScrollView contentContainerStyle={s.privacyScroll}>
            <View style={s.privacySummary}>
              <Text style={s.privacySummaryTitle}>
                {itemsLoading ? '正在加载…' : `共 ${items.length} 条私密碎片`}
              </Text>
              <Text style={s.hint}>
                私密碎片只在当前页面展示，不进入时间线、检索、AI、报告和重温。
              </Text>
            </View>
            <View style={s.privacyAddRow}>
              <TextInput
                style={s.privacyAddInput}
                placeholder="新增一条私密碎片…"
                placeholderTextColor={T.ink3}
                value={newPrivate}
                onChangeText={(t) => {
                  setNewPrivate(t);
                  if (err) setErr('');
                }}
                onSubmitEditing={() => void addPrivate()}
                returnKeyType="done"
                editable={!adding}
              />
              <TouchableOpacity
                style={[s.privacyAddBtn, (!newPrivate.trim() || adding) && { opacity: 0.45 }]}
                disabled={!newPrivate.trim() || adding}
                onPress={() => void addPrivate()}
              >
                <Text style={s.privacyAddBtnText}>{adding ? '…' : '保存'}</Text>
              </TouchableOpacity>
            </View>
            {msg ? <Text style={s.hintOk}>{msg}</Text> : null}
            {err ? <Text style={s.hintErr}>{err}</Text> : null}
            {itemsLoading && !items.length ? (
              <SkeletonList rows={2} padded={false} />
            ) : null}
            {!itemsLoading && !items.length ? (
              <View style={s.card}>
                <EmptyState
                  icon="lock"
                  title="还没有私密碎片"
                  hint="可在上方新增，或在记录页用 /privacy 指令记录"
                />
              </View>
            ) : null}
            {items.map((item) => (
              <View key={item.id} style={s.card}>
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
                <Text style={s.cardText}>{item.content}</Text>
                <View style={s.privacyCardFoot}>
                  <Text style={s.src}>私密 · {item.source}</Text>
                  <View style={s.privacyCardActions}>
                    {confirmDeleteId === item.id ? (
                      <>
                        <TouchableOpacity
                          style={s.privacyUnlockBtn}
                          disabled={!!actionId}
                          onPress={() => setConfirmDeleteId(null)}
                        >
                          <Text style={s.privacyUnlockBtnText}>取消</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[s.privacyUnlockBtn, s.privacyDeleteConfirmBtn]}
                          disabled={!!actionId}
                          onPress={() => void deletePrivate(item)}
                        >
                          <Text style={s.privacyDeleteConfirmText}>
                            {actionId === item.id ? '删除中…' : '确认删除'}
                          </Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        <TouchableOpacity
                          style={s.privacyUnlockBtn}
                          disabled={!!actionId}
                          onPress={() => setConfirmDeleteId(item.id)}
                        >
                          <Text style={s.privacyDeleteText}>删除</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={s.privacyUnlockBtn}
                          disabled={!!actionId}
                          onPress={() => void cancelPrivate(item)}
                        >
                          <Text style={s.privacyUnlockBtnText}>
                            {actionId === item.id ? '处理中…' : '取消私密'}
                          </Text>
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                </View>
              </View>
            ))}
          </ScrollView>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

