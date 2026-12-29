import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import Feather from '@expo/vector-icons/Feather';
import type { Fragment } from '@grainever/core';
import {
  api,
  type AiCap,
  type AiSettings,
  type CapTestResult,
  type EmbeddingStatus,
  type Project,
  type ProjectChatRecord,
  type ProjectSummary,
  type SaveAiSettingsInput,
  type SaveProviderInput,
} from '../api';
import { fmtFullTime } from '../format';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import FragmentDetailModal from '../components/FragmentDetailModal';
import { EmptyState, ErrorRetry, SkeletonList } from '../components/Feedback';

/* ---------------- AI 模型配置 ---------------- */
const AI_CAPS: {
  k: AiCap;
  title: string;
  short: string;
  desc: string;
  basePh: string;
  modelPh: string;
  activeKey: keyof AiSettings['active'];
}[] = [
  {
    k: 'chat',
    title: '对话模型',
    short: '对话',
    desc: '碎片归类打标 · 检索问答 · 周报生成',
    basePh: 'https://api.deepseek.com 或 https://api.siliconflow.cn/v1',
    modelPh: '如 deepseek-chat / Qwen/Qwen2.5-7B-Instruct',
    activeKey: 'llm',
  },
  {
    k: 'embed',
    title: 'Embedding 模型',
    short: '向量',
    desc: '语义检索 · 按意思找回碎片',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 BAAI/bge-m3',
    activeKey: 'embedding',
  },
  {
    k: 'asr',
    title: '语音识别 ASR',
    short: '语音',
    desc: '语音碎片转写',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 FunAudioLLM/SenseVoiceSmall',
    activeKey: 'asr',
  },
  {
    k: 'vision',
    title: '视觉模型',
    short: '视觉',
    desc: '图片 OCR · 白板要点提取',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 Qwen/Qwen2.5-VL-7B-Instruct',
    activeKey: 'vision',
  },
];

type AiForm = Record<AiCap, { base: string; model: string; key: string }>;
const emptyAiForm: AiForm = {
  chat: { base: '', model: '', key: '' },
  embed: { base: '', model: '', key: '' },
  asr: { base: '', model: '', key: '' },
  vision: { base: '', model: '', key: '' },
};

export function AiConfigModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [form, setForm] = useState<AiForm>(emptyAiForm);
  const [baseline, setBaseline] = useState('');
  const [selectedCap, setSelectedCap] = useState<AiCap>('chat');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<AiCap | null>(null);
  const [results, setResults] = useState<Partial<Record<AiCap, CapTestResult>>>({});
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [retranscribeBusy, setRetranscribeBusy] = useState(false);
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [backfillMsg, setBackfillMsg] = useState('');
  const [embedStatus, setEmbedStatus] = useState<EmbeddingStatus | null>(null);

  const loadEmbedStatus = async () => {
    try {
      setEmbedStatus(await api.embeddingsStatus());
    } catch {
      setEmbedStatus(null);
    }
  };

  const apply = (s: AiSettings) => {
    const f: AiForm = {
      chat: { base: '', model: '', key: '' },
      embed: { base: '', model: '', key: '' },
      asr: { base: '', model: '', key: '' },
      vision: { base: '', model: '', key: '' },
    };
    for (const c of AI_CAPS) {
      const p = s.providers?.[c.k];
      f[c.k] = { base: p?.base ?? '', model: p?.model ?? '', key: '' };
    }
    setSettings(s);
    setForm(f);
    setBaseline(JSON.stringify(f));
  };

  const load = async () => {
    setLoading(true);
    setErr('');
    try {
      apply(await api.getAiSettings());
      await loadEmbedStatus();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载 AI 配置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!visible) return;
    setErr('');
    setMsg('');
    setResults({});
    setSelectedCap('chat');
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const buildPayload = (): SaveAiSettingsInput => {
    const p = (k: AiCap): SaveProviderInput => ({
      base: form[k].base,
      model: form[k].model,
      api_key: form[k].key.trim() || undefined,
    });
    return { chat: p('chat'), embed: p('embed'), asr: p('asr'), vision: p('vision') };
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setErr('');
    setMsg('');
    try {
      const next = await api.saveAiSettings(buildPayload());
      apply(next);
      setBackfillMsg('');
      await loadEmbedStatus();
      setMsg('已保存并即时生效，同一账号其他端共享');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const retranscribeVoice = async () => {
    if (retranscribeBusy) return;
    setRetranscribeBusy(true);
    setErr('');
    setMsg('');
    try {
      const r = await api.retranscribeVoice();
      setMsg(
        r.queued > 0
          ? `已加入后台重转写队列：${r.queued} 条语音`
          : '没有需要重新转写的历史占位语音',
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发起重转写失败');
    } finally {
      setRetranscribeBusy(false);
    }
  };

  const backfill = async () => {
    if (backfillBusy) return;
    setBackfillBusy(true);
    setErr('');
    setMsg('');
    setBackfillMsg('');
    let embeddedTotal = 0;
    let failedTotal = 0;
    try {
      const initial = await api.embeddingsStatus();
      setEmbedStatus(initial);
      let remaining = initial.pending;
      if (remaining <= 0) {
        setBackfillMsg('所有碎片都已有当前模型向量，无需补全');
        return;
      }
      let guard = 0;
      while (remaining > 0 && guard < 200) {
        guard += 1;
        setBackfillMsg(`正在向量化… 已完成 ${embeddedTotal} 条，剩余 ${remaining} 条`);
        const r = await api.backfillEmbeddings(100);
        embeddedTotal += r.embedded;
        failedTotal += r.failed;
        remaining = r.remaining;
        setEmbedStatus((prev) =>
          prev
            ? { ...prev, embedded: prev.embedded + r.embedded, pending: r.remaining, stale: r.stale }
            : prev,
        );
        if (r.embedded === 0) break;
      }
      const final = await api.embeddingsStatus().catch(() => null);
      if (final) setEmbedStatus(final);
      setBackfillMsg(
        remaining > 0
          ? `已生成 ${embeddedTotal} 条向量，仍有 ${remaining} 条未完成${failedTotal > 0 ? `（失败 ${failedTotal} 条）` : ''}，可稍后重试`
          : `完成：本次生成 ${embeddedTotal} 条向量${failedTotal > 0 ? `，失败 ${failedTotal} 条` : ''}`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '补全失败');
    } finally {
      setBackfillBusy(false);
    }
  };

  const testCap = async (k: AiCap) => {
    if (testing) return;
    setTesting(k);
    setErr('');
    setResults((r) => {
      const next = { ...r };
      delete next[k];
      return next;
    });
    try {
      const res = await api.testAiSettings({ ...buildPayload(), targets: [k] });
      setResults((r) => ({
        ...r,
        [k]: res.results?.[k] ?? { ok: false, detail: '没有返回测试结果' },
      }));
    } catch (e) {
      setResults((r) => ({
        ...r,
        [k]: { ok: false, detail: e instanceof Error ? e.message : '测试失败' },
      }));
    } finally {
      setTesting(null);
    }
  };

  const patch = (cap: AiCap, field: 'base' | 'model' | 'key', value: string) => {
    setMsg('');
    setForm((f) => ({ ...f, [cap]: { ...f[cap], [field]: value } }));
  };

  const capMeta = AI_CAPS.find((c) => c.k === selectedCap) ?? AI_CAPS[0];
  const dirty = JSON.stringify(form) !== baseline;
  const currentResult = results[selectedCap];
  const activeCount = settings ? AI_CAPS.filter((c) => settings.active?.[c.activeKey]).length : 0;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.root}>
        <StatusBar
          barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
          backgroundColor={T.paper}
        />
        <View style={s.privacyHead}>
          <TouchableOpacity style={s.privacyBack} onPress={onClose}>
            <Text style={s.searchBackText}>‹ 返回</Text>
          </TouchableOpacity>
          <Text style={s.privacyTitle}>AI 模型配置</Text>
          <View style={{ width: 44 }} />
        </View>

        {loading && !settings ? (
          <View style={s.center}>
            <ActivityIndicator color={T.pine} />
            <Text style={s.gateHint}>正在加载 AI 配置…</Text>
          </View>
        ) : (
          <ScrollView contentContainerStyle={s.privacyScroll} keyboardShouldPersistTaps="handled">
            <View style={s.aiSummaryCard}>
              <Text style={s.privacySummaryTitle}>已启用 {activeCount}/4 项能力</Text>
              <Text style={s.hint}>
                四类能力独立配置，保存后立即热更新；同一账号在桌面端与移动端共享生效。
              </Text>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={s.aiCapRow}
            >
              {AI_CAPS.map((c) => {
                const on = selectedCap === c.k;
                const active = !!settings?.active?.[c.activeKey];
                return (
                  <TouchableOpacity
                    key={c.k}
                    style={[s.aiCapChip, on && s.aiCapChipOn]}
                    onPress={() => setSelectedCap(c.k)}
                    activeOpacity={0.8}
                  >
                    <View
                      style={[s.dot, { backgroundColor: active ? (on ? '#fff' : T.pine) : T.ink3 }]}
                    />
                    <Text style={[s.aiCapTitle, on && s.aiCapTitleOn]}>{c.short}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={s.card}>
              <Text style={s.aiFieldTitle}>{capMeta.title}</Text>
              <Text style={s.hint}>{capMeta.desc}</Text>
              <Text style={s.aiFieldLabel}>Base URL</Text>
              <TextInput
                style={s.modalInput}
                placeholder={capMeta.basePh}
                placeholderTextColor={T.ink3}
                autoCapitalize="none"
                autoCorrect={false}
                value={form[selectedCap].base}
                onChangeText={(v) => patch(selectedCap, 'base', v)}
                editable={!saving}
              />
              <Text style={s.aiFieldLabel}>
                API Key（当前：{settings?.providers?.[selectedCap]?.api_key_masked ?? '未设置'}）
              </Text>
              <TextInput
                style={s.modalInput}
                placeholder={
                  settings?.providers?.[selectedCap]?.api_key_set
                    ? '已保存，留空表示不修改'
                    : '输入 API Key'
                }
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={form[selectedCap].key}
                onChangeText={(v) => patch(selectedCap, 'key', v)}
                editable={!saving}
              />
              <Text style={s.aiFieldLabel}>模型名称</Text>
              <TextInput
                style={s.modalInput}
                placeholder={capMeta.modelPh}
                placeholderTextColor={T.ink3}
                autoCapitalize="none"
                autoCorrect={false}
                value={form[selectedCap].model}
                onChangeText={(v) => patch(selectedCap, 'model', v)}
                editable={!saving}
              />
              {currentResult ? (
                <Text style={currentResult.ok ? s.hintOk : s.hintErr}>
                  {currentResult.skipped ? '已跳过' : currentResult.ok ? '测试通过' : '测试失败'}
                  {currentResult.detail ? ` · ${currentResult.detail}` : ''}
                  {typeof currentResult.ms === 'number' ? ` · ${currentResult.ms}ms` : ''}
                </Text>
              ) : null}
            </View>

            {msg ? <Text style={s.hintOk}>{msg}</Text> : null}
            {err ? <Text style={s.hintErr}>{err}</Text> : null}

            <View style={s.detailActions}>
              <TouchableOpacity
                style={[s.ghostBtn, (!!testing || saving) && { opacity: 0.5 }]}
                disabled={!!testing || saving}
                onPress={() => void testCap(selectedCap)}
              >
                <Text style={s.ghostBtnText}>
                  {testing === selectedCap ? '测试中…' : '测试当前能力'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.primaryBtn, (saving || !dirty) && { opacity: 0.5 }]}
                disabled={saving || !dirty}
                onPress={() => void save()}
              >
                <Text style={s.primaryBtnText}>{saving ? '保存中…' : '保存配置'}</Text>
              </TouchableOpacity>
            </View>

            {selectedCap === 'embed' ? (
              <View style={s.localCard}>
                <View style={s.pushLabelRow}>
                  <Feather name="layers" size={13} color={T.ink2} />
                  <Text style={s.serverLabel}>历史碎片向量</Text>
                </View>
                <Text style={s.hint}>
                  {embedStatus
                    ? !embedStatus.configured
                      ? '保存 Embedding 配置后可用；向量用于语义检索。'
                      : embedStatus.stale > 0
                        ? `当前模型「${embedStatus.model}」已向量化 ${embedStatus.embedded}/${embedStatus.total} 条，检测到 ${embedStatus.stale} 条旧模型向量需要重建。`
                        : `当前模型「${embedStatus.model}」已向量化 ${embedStatus.embedded}/${embedStatus.total} 条${embedStatus.pending > 0 ? `，待补全 ${embedStatus.pending} 条` : '，已全部就绪'}${embedStatus.backend === 'pgvector' ? '（pgvector 索引）' : ''}`
                    : '正在读取向量状态…'}
                </Text>
                {backfillMsg ? <Text style={s.hint}>{backfillMsg}</Text> : null}
                <TouchableOpacity
                  style={[
                    s.ghostBtn,
                    { alignSelf: 'flex-start' },
                    (backfillBusy || !settings?.active?.embedding) && { opacity: 0.5 },
                  ]}
                  disabled={backfillBusy || !settings?.active?.embedding}
                  onPress={() => void backfill()}
                >
                  <Text style={s.ghostBtnText}>
                    {backfillBusy ? '处理中…' : '补全 / 重建历史碎片向量'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {selectedCap === 'asr' ? (
              <View style={s.localCard}>
                <View style={s.pushLabelRow}>
                  <Feather name="refresh-cw" size={13} color={T.ink2} />
                  <Text style={s.serverLabel}>历史语音补转写</Text>
                </View>
                <Text style={s.hint}>
                  将仍停留在「待配置 ASR 转写」占位的普通语音（不含私密）重新交给后台转写，最多 50
                  条。
                </Text>
                <TouchableOpacity
                  style={[
                    s.ghostBtn,
                    { alignSelf: 'flex-start' },
                    retranscribeBusy && { opacity: 0.5 },
                  ]}
                  disabled={retranscribeBusy}
                  onPress={() => void retranscribeVoice()}
                >
                  <Text style={s.ghostBtnText}>
                    {retranscribeBusy ? '提交中…' : '重新转写历史语音'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <Text style={s.privacyNote}>
              API Key 仅提交给当前拾穗服务器，不会回显到移动端；已保存的 Key 留空即可保持不变。
            </Text>
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

/* ---------------- 项目 ---------------- */
export function ProjectsModal({
  visible,
  onClose,
  onDelete,
  onUpdate,
}: {
  visible: boolean;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdate: (f: Fragment) => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [detailErr, setDetailErr] = useState('');
  const [detailMsg, setDetailMsg] = useState('');
  const [selectedFrag, setSelectedFrag] = useState<Fragment | null>(null);
  const [editingProject, setEditingProject] = useState(false);
  const [collapsedSummary, setCollapsedSummary] = useState<Record<string, boolean>>({});
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editAliases, setEditAliases] = useState('');
  const [savingProject, setSavingProject] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [chat, setChat] = useState<ProjectChatRecord[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatErr, setChatErr] = useState('');
  const [clearConfirm, setClearConfirm] = useState(false);
  const openSeq = useRef(0);
  const chatScrollRef = useRef<ScrollView>(null);
  const chatAutoScrollRef = useRef(false);

  const loadProjects = useCallback(async (archived: boolean) => {
    setLoading(true);
    setErr('');
    try {
      const list = await api.listProjects(archived);
      setProjects(list);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载项目失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setSelectedProject(null);
    setSummary(null);
    setFragments([]);
    setDetailErr('');
    setDetailMsg('');
    setNewName('');
    setErr('');
    setEditingProject(false);
    setConfirmArchive(false);
    setCollapsedSummary({});
    setChat([]);
    setChatInput('');
    setChatErr('');
    setClearConfirm(false);
    setShowArchived(false);
    void loadProjects(false);
  }, [visible, loadProjects]);

  const openProject = async (p: Project) => {
    const seq = ++openSeq.current;
    setSelectedProject(p);
    setSummary(null);
    setFragments([]);
    setChat([]);
    setDetailErr('');
    setDetailMsg('');
    setEditingProject(false);
    setConfirmArchive(false);
    setChatErr('');
    setChatInput('');
    setDetailLoading(true);
    try {
      const [sum, frags, history] = await Promise.all([
        api.getProjectSummary(p.id),
        api.listFragments({ projectId: p.id, limit: 1000 }),
        api.listProjectChat(p.id).catch(() => [] as ProjectChatRecord[]),
      ]);
      if (seq !== openSeq.current) return;
      setSummary(sum);
      setFragments(frags.filter((f) => !f.is_private));
      chatAutoScrollRef.current = true;
      setChat(history);
    } catch (e) {
      if (seq !== openSeq.current) return;
      setDetailErr(e instanceof Error ? e.message : '加载项目详情失败');
    } finally {
      if (seq === openSeq.current) setDetailLoading(false);
    }
  };

  const refreshSummary = async () => {
    if (!selectedProject || summaryBusy) return;
    setSummaryBusy(true);
    setDetailErr('');
    setDetailMsg('');
    try {
      const sum = await api.getProjectSummary(selectedProject.id, true);
      setSummary(sum);
      setDetailMsg('摘要已刷新');
    } catch (e) {
      setDetailErr(e instanceof Error ? e.message : '刷新摘要失败');
    } finally {
      setSummaryBusy(false);
    }
  };

  const create = async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setErr('');
    try {
      const created = await api.createProject({ name });
      setProjects((prev) => [...prev, created]);
      setNewName('');
      await openProject(created);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建项目失败');
    } finally {
      setCreating(false);
    }
  };

  const startEditProject = () => {
    if (!selectedProject) return;
    setEditName(selectedProject.name);
    setEditDesc(selectedProject.description ?? '');
    setEditAliases((selectedProject.aliases ?? []).join(', '));
    setEditingProject(true);
    setDetailMsg('');
    setDetailErr('');
    setConfirmArchive(false);
  };

  const saveProject = async () => {
    if (!selectedProject || savingProject) return;
    const name = editName.trim();
    if (!name) {
      setDetailErr('项目名不能为空');
      return;
    }
    const aliases = Array.from(
      new Set(
        editAliases
          .split(/[,，\s]+/)
          .map((a) => a.trim())
          .filter((a) => a && a.toLowerCase() !== name.toLowerCase()),
      ),
    ).slice(0, 8);
    setSavingProject(true);
    setDetailErr('');
    setDetailMsg('');
    try {
      const updated = await api.updateProject(selectedProject.id, {
        name,
        description: editDesc.trim(),
        aliases,
      });
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setSelectedProject(updated);
      setEditingProject(false);
      setDetailMsg('项目信息已保存');
    } catch (e) {
      setDetailErr(e instanceof Error ? e.message : '保存项目失败');
    } finally {
      setSavingProject(false);
    }
  };

  const toggleArchive = async () => {
    if (!selectedProject || savingProject) return;
    const archived = !!selectedProject.archived_at;
    if (!archived && !confirmArchive) {
      setConfirmArchive(true);
      return;
    }
    setSavingProject(true);
    setDetailErr('');
    setDetailMsg('');
    try {
      const updated = await api.updateProject(selectedProject.id, { archived: !archived });
      setConfirmArchive(false);
      if (!showArchived) {
        openSeq.current += 1;
        setProjects((prev) => prev.filter((p) => p.id !== updated.id));
        setSelectedProject(null);
        setSummary(null);
        setFragments([]);
        setChat([]);
        return;
      }
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setSelectedProject(updated);
      setDetailMsg(updated.archived_at ? '项目已归档' : '项目已恢复');
      if (!updated.archived_at && !showArchived) {
        setProjects((prev) => [...prev, updated]);
      }
    } catch (e) {
      setDetailErr(e instanceof Error ? e.message : '归档操作失败');
    } finally {
      setSavingProject(false);
    }
  };

  const scrollChatToEnd = () => {
    chatAutoScrollRef.current = true;
    setTimeout(() => {
      if (chatAutoScrollRef.current) {
        chatAutoScrollRef.current = false;
        chatScrollRef.current?.scrollToEnd({ animated: true });
      }
    }, 80);
  };

  const askProject = async (preset?: string) => {
    if (!selectedProject || chatBusy) return;
    const q = (preset ?? chatInput).trim();
    if (!q) return;
    if (preset === undefined) setChatInput('');
    setChatErr('');
    setChatBusy(true);
    const tempId = `local-${Date.now()}`;
    setChat((prev) => [...prev, { id: tempId, role: 'user', content: q }]);
    scrollChatToEnd();
    try {
      const res = await api.ask(q, selectedProject.id);
      setChat((prev) => [
        ...prev,
        {
          id: `local-a-${Date.now()}`,
          role: 'assistant',
          content: res.answer,
          sources: (res.hits ?? []).slice(0, 4),
          answer_source: res.answer_source,
        },
      ]);
      scrollChatToEnd();
    } catch (e) {
      setChatErr(e instanceof Error ? e.message : '项目问答失败');
    } finally {
      setChatBusy(false);
    }
  };

  const clearChat = async () => {
    if (!selectedProject || chatBusy) return;
    if (!clearConfirm) {
      setClearConfirm(true);
      setTimeout(() => setClearConfirm(false), 3000);
      return;
    }
    try {
      await api.clearProjectChat(selectedProject.id);
      setChat([]);
      setClearConfirm(false);
      setChatErr('');
    } catch (e) {
      setChatErr(e instanceof Error ? e.message : '清空问答历史失败');
    }
  };

  const back = () => {
    if (selectedProject) {
      openSeq.current += 1;
      setSelectedProject(null);
      setSummary(null);
      setFragments([]);
      setChat([]);
      setDetailErr('');
      setDetailMsg('');
      setEditingProject(false);
      setConfirmArchive(false);
      setDetailLoading(false);
      if (showArchived) void loadProjects(showArchived);
      return;
    }
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={back}>
      <SafeAreaView style={s.root}>
        <StatusBar
          barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
          backgroundColor={T.paper}
        />
        <View style={s.privacyHead}>
          <TouchableOpacity style={s.privacyBack} onPress={back}>
            <Text style={s.searchBackText}>‹ 返回</Text>
          </TouchableOpacity>
          <Text style={s.privacyTitle} numberOfLines={1}>
            {selectedProject ? selectedProject.name : '项目'}
          </Text>
          <TouchableOpacity
            style={s.smallBtn}
            disabled={loading}
            onPress={() => void loadProjects(showArchived)}
          >
            <Text style={s.smallBtnText}>{loading ? '…' : '刷新'}</Text>
          </TouchableOpacity>
        </View>

        {!selectedProject ? (
          <ScrollView contentContainerStyle={s.privacyScroll} keyboardShouldPersistTaps="handled">
            <View style={s.card}>
              <View style={s.cardTop}>
                <Text style={s.aiFieldTitle}>新建项目</Text>
                <TouchableOpacity
                  style={s.smallBtn}
                  onPress={() => {
                    const next = !showArchived;
                    setShowArchived(next);
                    void loadProjects(next);
                  }}
                >
                  <Text style={s.smallBtnText}>{showArchived ? '隐藏已归档' : '显示已归档'}</Text>
                </TouchableOpacity>
              </View>
              <View style={s.todoAddRow}>
                <TextInput
                  style={s.todoAddInput}
                  placeholder="项目名称（不含空格）"
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={newName}
                  onChangeText={(t) => {
                    setNewName(t);
                    if (err) setErr('');
                  }}
                  onSubmitEditing={() => void create()}
                  returnKeyType="done"
                  editable={!creating}
                />
                <TouchableOpacity
                  style={[s.todoAddBtn, (!newName.trim() || creating) && { opacity: 0.45 }]}
                  disabled={!newName.trim() || creating}
                  onPress={() => void create()}
                >
                  <Text style={s.todoAddBtnText}>{creating ? '…' : '创建'}</Text>
                </TouchableOpacity>
              </View>
              {err ? <Text style={s.hintErr}>{err}</Text> : null}
            </View>

            {loading && projects.length === 0 ? (
              <SkeletonList rows={2} padded={false} />
            ) : projects.length === 0 ? (
              <View style={s.card}>
                <EmptyState
                  icon="layers"
                  title="还没有项目"
                  hint={
                    showArchived
                      ? '没有已归档的项目'
                      : '在上方新建项目，或在记录页用 /项目名 指令创建'
                  }
                />
              </View>
            ) : (
              projects.map((p) => (
                <TouchableOpacity
                  key={p.id}
                  style={s.card}
                  activeOpacity={0.82}
                  onPress={() => void openProject(p)}
                >
                  <View style={s.cardTop}>
                    <View style={s.chip}>
                      <View style={[s.dot, { backgroundColor: p.color || T.pine }]} />
                      <Text style={s.projectName}>{p.name}</Text>
                      {p.archived_at ? <Text style={s.projectBadge}>已归档</Text> : null}
                    </View>
                    <View style={s.projectHeadRow}>
                      {typeof p.fragment_count === 'number' ? (
                        <Text style={s.src}>{p.fragment_count} 条碎片</Text>
                      ) : null}
                      <Text style={s.src}>›</Text>
                    </View>
                  </View>
                  {p.description ? <Text style={s.cardText}>{p.description}</Text> : null}
                  {p.aliases && p.aliases.length > 0 ? (
                    <Text style={s.detailMetaLine}>别名：{p.aliases.join(' / ')}</Text>
                  ) : null}
                </TouchableOpacity>
              ))
            )}
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={s.privacyScroll} keyboardShouldPersistTaps="handled">
            <View style={s.aiSummaryCard}>
              <View style={s.projectHeadRow}>
                <View style={s.chip}>
                  <View style={[s.dot, { backgroundColor: selectedProject.color || T.pine }]} />
                  <Text style={s.projectName}>{selectedProject.name}</Text>
                  {selectedProject.archived_at ? <Text style={s.projectBadge}>已归档</Text> : null}
                </View>
                {!editingProject ? (
                  <View style={s.projectActionRow}>
                    <TouchableOpacity style={s.smallBtn} onPress={startEditProject}>
                      <Text style={s.smallBtnText}>编辑</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        s.smallBtn,
                        !selectedProject.archived_at &&
                          confirmArchive && {
                            borderColor: T.danger,
                            backgroundColor: T.dangerSoft,
                          },
                      ]}
                      disabled={savingProject}
                      onPress={() => void toggleArchive()}
                    >
                      <Text
                        style={[
                          s.smallBtnText,
                          !selectedProject.archived_at && confirmArchive && { color: T.danger },
                        ]}
                      >
                        {selectedProject.archived_at
                          ? '恢复项目'
                          : confirmArchive
                            ? '确认归档？'
                            : '归档'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
              {selectedProject.description ? (
                <Text style={s.hint}>{selectedProject.description}</Text>
              ) : null}
              {selectedProject.aliases && selectedProject.aliases.length > 0 ? (
                <Text style={s.hint}>别名：{selectedProject.aliases.join(' / ')}</Text>
              ) : null}
              {detailMsg ? <Text style={s.hintOk}>{detailMsg}</Text> : null}
            </View>

            {editingProject ? (
              <View style={s.card}>
                <Text style={s.aiFieldTitle}>编辑项目</Text>
                <Text style={s.aiFieldLabel}>项目名称</Text>
                <TextInput
                  style={s.modalInput}
                  value={editName}
                  onChangeText={setEditName}
                  placeholder="项目名称"
                  placeholderTextColor={T.ink3}
                  editable={!savingProject}
                />
                <Text style={s.aiFieldLabel}>描述</Text>
                <TextInput
                  style={s.modalInput}
                  value={editDesc}
                  onChangeText={setEditDesc}
                  placeholder="一句话描述项目"
                  placeholderTextColor={T.ink3}
                  editable={!savingProject}
                />
                <Text style={s.aiFieldLabel}>别名（逗号或空格分隔）</Text>
                <TextInput
                  style={s.modalInput}
                  value={editAliases}
                  onChangeText={setEditAliases}
                  placeholder="如：官网, 主页"
                  placeholderTextColor={T.ink3}
                  editable={!savingProject}
                />
                <View style={s.detailActions}>
                  <TouchableOpacity
                    style={s.ghostBtn}
                    disabled={savingProject}
                    onPress={() => setEditingProject(false)}
                  >
                    <Text style={s.ghostBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.primaryBtn, savingProject && { opacity: 0.5 }]}
                    disabled={savingProject}
                    onPress={() => void saveProject()}
                  >
                    <Text style={s.primaryBtnText}>{savingProject ? '保存中…' : '保存项目'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}

            {detailErr ? (
              <ErrorRetry
                message={detailErr}
                onRetry={() => {
                  if (selectedProject) void openProject(selectedProject);
                }}
              />
            ) : null}

            <View style={s.card}>
              <View style={s.cardTop}>
                <Text style={s.sectionTitle}>项目摘要</Text>
                {summary?.stale ? <Text style={s.reviewDue}>有新碎片</Text> : null}
              </View>
              {detailLoading && !summary ? (
                <SkeletonList rows={1} padded={false} />
              ) : summary ? (
                <>
                  <Text style={s.cardText}>
                    {summary.summary.overview || '项目还没有摘要，点击下方按钮生成。'}
                  </Text>
                  {summary.summary.progress?.length ? (
                    <View style={s.projectSection}>
                      <TouchableOpacity
                        style={s.projectSectionHead}
                        onPress={() =>
                          setCollapsedSummary((prev) => ({
                            ...prev,
                            progress: !prev.progress,
                          }))
                        }
                      >
                        <Text style={s.detailLabel}>进展</Text>
                        <Feather
                          name={collapsedSummary.progress ? 'chevron-right' : 'chevron-down'}
                          size={14}
                          color={T.ink3}
                        />
                      </TouchableOpacity>
                      {!collapsedSummary.progress
                        ? summary.summary.progress.map((x, i) => (
                            <Text key={i} style={s.projectBullet}>
                              · {x}
                            </Text>
                          ))
                        : null}
                    </View>
                  ) : null}
                  {summary.summary.open_questions?.length ? (
                    <View style={s.projectSection}>
                      <TouchableOpacity
                        style={s.projectSectionHead}
                        onPress={() =>
                          setCollapsedSummary((prev) => ({
                            ...prev,
                            open: !prev.open,
                          }))
                        }
                      >
                        <Text style={s.detailLabel}>待解问题</Text>
                        <Feather
                          name={collapsedSummary.open ? 'chevron-right' : 'chevron-down'}
                          size={14}
                          color={T.ink3}
                        />
                      </TouchableOpacity>
                      {!collapsedSummary.open
                        ? summary.summary.open_questions.map((x, i) => (
                            <Text key={i} style={s.projectBullet}>
                              · {x}
                            </Text>
                          ))
                        : null}
                    </View>
                  ) : null}
                  {summary.summary.next_steps?.length ? (
                    <View style={s.projectSection}>
                      <TouchableOpacity
                        style={s.projectSectionHead}
                        onPress={() =>
                          setCollapsedSummary((prev) => ({
                            ...prev,
                            next: !prev.next,
                          }))
                        }
                      >
                        <Text style={s.detailLabel}>下一步</Text>
                        <Feather
                          name={collapsedSummary.next ? 'chevron-right' : 'chevron-down'}
                          size={14}
                          color={T.ink3}
                        />
                      </TouchableOpacity>
                      {!collapsedSummary.next
                        ? summary.summary.next_steps.map((x, i) => (
                            <Text key={i} style={s.projectBullet}>
                              · {x}
                            </Text>
                          ))
                        : null}
                    </View>
                  ) : null}
                  <Text style={s.hint}>
                    生成于 {fmtFullTime(summary.generated_at)} · 仅基于项目内普通碎片
                  </Text>
                </>
              ) : !detailLoading ? (
                <Text style={s.hint}>暂无摘要。</Text>
              ) : null}
              <TouchableOpacity
                style={[s.ghostBtn, s.projectRefreshBtn, summaryBusy && { opacity: 0.5 }]}
                disabled={summaryBusy}
                onPress={() => void refreshSummary()}
              >
                <Text style={s.ghostBtnText}>
                  {summaryBusy ? '生成中…' : summary ? '刷新摘要' : '生成摘要'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={s.card}>
              <View style={s.cardTop}>
                <Text style={s.sectionTitle}>项目问答</Text>
                {chat.length > 0 ? (
                  <TouchableOpacity disabled={chatBusy} onPress={() => void clearChat()}>
                    <Text
                      style={
                        clearConfirm ? [s.chatClearText, { color: T.danger }] : s.chatClearText
                      }
                    >
                      {clearConfirm ? '确认清空？' : '清空历史'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <Text style={s.hint}>
                回答仅基于本项目普通碎片，不含私密内容；对话会保存在项目问答历史中。
              </Text>
              {detailLoading && chat.length === 0 ? (
                <SkeletonList rows={1} padded={false} />
              ) : chat.length === 0 ? (
                <EmptyState
                  icon="message-circle"
                  title="还没有问答记录"
                  hint="在下方问一个关于项目的问题，回答只基于项目内的普通碎片"
                />
              ) : (
                <ScrollView
                  ref={chatScrollRef}
                  style={s.chatScroll}
                  contentContainerStyle={s.chatList}
                  nestedScrollEnabled
                  showsVerticalScrollIndicator
                  onContentSizeChange={() => {
                    if (chatAutoScrollRef.current) {
                      chatAutoScrollRef.current = false;
                      chatScrollRef.current?.scrollToEnd({ animated: true });
                    }
                  }}
                >
                  {chat.map((m) => {
                    const isUser = m.role === 'user';
                    return (
                      <View key={m.id} style={isUser ? s.chatRowUser : s.chatRowAi}>
                        <View style={isUser ? s.chatBubbleUser : s.chatBubbleAi}>
                          <Text style={isUser ? s.chatBubbleUserText : s.chatBubbleAiText}>
                            {m.content}
                          </Text>
                          {!isUser && m.sources && m.sources.length > 0 ? (
                            <View style={s.chatSources}>
                              <Text style={s.chatMeta}>引用原文 · 点击查看：</Text>
                              {m.sources.map((src, si) => (
                                <TouchableOpacity
                                  key={src.id ?? `${m.id}-${si}`}
                                  style={s.chatSourceChip}
                                  activeOpacity={0.75}
                                  onPress={() => setSelectedFrag(src)}
                                >
                                  <Text style={s.chatSourceText} numberOfLines={1}>
                                    {si + 1}. {catLabel(src.cat)} ·{' '}
                                    {src.topic || src.content.slice(0, 12)}
                                  </Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                  {chatBusy ? (
                    <View style={s.chatRowAi}>
                      <View style={s.chatBubbleAi}>
                        <Text style={s.chatMeta}>正在思考…</Text>
                      </View>
                    </View>
                  ) : null}
                </ScrollView>
              )}
              {chatErr ? <Text style={s.hintErr}>{chatErr}</Text> : null}
              <View style={s.chatInputRow}>
                <TextInput
                  style={s.chatInput}
                  placeholder="问问这个项目…"
                  placeholderTextColor={T.ink3}
                  value={chatInput}
                  onChangeText={(t) => {
                    setChatInput(t);
                    if (chatErr) setChatErr('');
                  }}
                  onSubmitEditing={() => void askProject()}
                  returnKeyType="send"
                  editable={!chatBusy}
                />
                <TouchableOpacity
                  style={[s.chatSendBtn, (!chatInput.trim() || chatBusy) && { opacity: 0.45 }]}
                  disabled={!chatInput.trim() || chatBusy}
                  onPress={() => void askProject()}
                >
                  <Feather name="arrow-up" size={16} color="#fff" />
                </TouchableOpacity>
              </View>
              {chat.length === 0 ? (
                <View style={s.chatSuggestRow}>
                  {['目前进展如何？', '下一步优先做什么？'].map((q) => (
                    <TouchableOpacity
                      key={q}
                      style={s.historyChip}
                      disabled={chatBusy || detailLoading}
                      onPress={() => void askProject(q)}
                    >
                      <Text style={s.historyChipText}>{q}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
            </View>

            <View style={s.card}>
              <Text style={s.sectionTitle}>项目碎片 · {fragments.length}</Text>
              {detailLoading && fragments.length === 0 ? (
                <SkeletonList rows={1} padded={false} />
              ) : fragments.length === 0 ? (
                <EmptyState
                  icon="file-text"
                  title="项目还没有普通碎片"
                  hint="记录时用 /项目名，或在碎片详情里把所属项目改为它"
                />
              ) : (
                fragments.map((f) => (
                  <TouchableOpacity
                    key={f.id}
                    style={s.projectFragRow}
                    activeOpacity={0.8}
                    onPress={() => setSelectedFrag(f)}
                  >
                    <View style={s.cardTop}>
                      <View style={s.chip}>
                        <View style={[s.dot, { backgroundColor: catColor(f.cat) }]} />
                        <Text style={[s.chipText, { color: catColor(f.cat) }]}>
                          {catLabel(f.cat)}
                          {f.topic ? ` · #${f.topic}` : ''}
                        </Text>
                      </View>
                      <Text style={s.cardTime}>{fmtTime(f.created_at)}</Text>
                    </View>
                    <Text style={s.cardText} numberOfLines={3}>
                      {f.content}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </View>
          </ScrollView>
        )}

        <FragmentDetailModal
          fragment={selectedFrag}
          onClose={() => setSelectedFrag(null)}
          onDelete={async (id) => {
            await onDelete(id);
            setFragments((xs) => xs.filter((x) => x.id !== id));
          }}
          onUpdated={(f) => {
            onUpdate(f);
            setFragments((xs) => xs.map((x) => (x.id === f.id ? f : x)));
          }}
        />
      </SafeAreaView>
    </Modal>
  );
}
