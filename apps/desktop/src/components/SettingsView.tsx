import { useEffect, useMemo, useState } from 'react';
import {
  api,
  type AiCap,
  type AiSettings,
  type CapTestResult,
  type Memory,
  type MemoryKind,
  type PushChannel,
  type PushSettings,
} from '../lib/api';
import type { Fragment } from '@grainever/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Icon, type IconName } from './Icon';
import { THEMES, applyTheme, getSavedTheme } from '../lib/themes';
import {
  getAutoExport,
  getDefaultStorageDir,
  getStorageDir,
  loadExportedIds,
  notifyStorageChanged,
  saveExportedIds,
  setAutoExport,
  setStorageDir,
  writeNoteToDir,
} from '../lib/notesStorage';

interface CapMeta {
  k: AiCap;
  title: string;
  desc: string;
  icon: IconName;
  color: string;
  soft: string;
  basePh: string;
  modelPh: string;
  activeKey: keyof AiSettings['active'];
}

const CAPS: CapMeta[] = [
  {
    k: 'chat',
    title: '对话模型',
    desc: '碎片归类打标 · 检索问答 · 周报生成',
    icon: 'spark',
    color: '#33604F',
    soft: '#E7EFE9',
    basePh: 'https://api.deepseek.com 或 https://api.siliconflow.cn/v1',
    modelPh: '如 deepseek-chat / Qwen/Qwen2.5-7B-Instruct',
    activeKey: 'llm',
  },
  {
    k: 'embed',
    title: 'Embedding 模型',
    desc: '语义检索 · 按意思找回碎片',
    icon: 'search',
    color: '#4C5E9C',
    soft: '#EAEDF6',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 BAAI/bge-m3',
    activeKey: 'embedding',
  },
  {
    k: 'asr',
    title: '语音识别 ASR',
    desc: '语音碎片转写',
    icon: 'mic',
    color: '#A8752C',
    soft: '#F5EDDD',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 FunAudioLLM/SenseVoiceSmall',
    activeKey: 'asr',
  },
  {
    k: 'vision',
    title: '视觉模型',
    desc: '图片 OCR · 白板要点提取',
    icon: 'image',
    color: '#2F7A68',
    soft: '#E4F0EC',
    basePh: 'https://api.siliconflow.cn/v1',
    modelPh: '如 Qwen/Qwen2.5-VL-7B-Instruct',
    activeKey: 'vision',
  },
];

const CHANNELS: { k: PushChannel; title: string; desc: string; icon: IconName; color: string; soft: string }[] = [
  { k: 'feishu', title: '飞书', desc: '自定义机器人 Webhook（卡片消息）', icon: 'send', color: '#3370FF', soft: '#E8EEFF' },
  { k: 'dingtalk', title: '钉钉', desc: '自定义机器人 Webhook（Markdown）', icon: 'send', color: '#1E90FF', soft: '#E5F2FF' },
  { k: 'wecom', title: '企业微信', desc: '群机器人 Webhook（Markdown）', icon: 'send', color: '#2F7A68', soft: '#E4F0EC' },
  { k: 'email', title: '邮箱', desc: 'SMTP 发送 HTML 版完整报告', icon: 'inbox', color: '#A8752C', soft: '#F5EDDD' },
];

const MEM_KINDS: { k: MemoryKind; label: string }[] = [
  { k: 'preference', label: '偏好' },
  { k: 'project', label: '项目' },
  { k: 'convention', label: '约定' },
  { k: 'fact', label: '事实' },
];
const memLabel = (k: MemoryKind) => MEM_KINDS.find((m) => m.k === k)?.label ?? '事实';

type AiForm = Record<AiCap, { base: string; model: string; key: string }>;
const emptyAiForm: AiForm = {
  chat: { base: '', model: '', key: '' },
  embed: { base: '', model: '', key: '' },
  asr: { base: '', model: '', key: '' },
  vision: { base: '', model: '', key: '' },
};

type PushForm = {
  auto: boolean;
  schedule_day: string;
  schedule_time: string;
  review_time: string;
  feishu_enabled: boolean;
  dingtalk_enabled: boolean;
  wecom_enabled: boolean;
  email_enabled: boolean;
  feishu_webhook: string;
  feishu_secret: string;
  dingtalk_webhook: string;
  dingtalk_secret: string;
  wecom_webhook: string;
  email_host: string;
  email_port: string;
  email_user: string;
  email_pass: string;
  email_from: string;
  email_to: string;
};
const emptyPushForm: PushForm = {
  auto: false,
  schedule_day: '7',
  schedule_time: '20:00',
  review_time: '06:00',
  feishu_enabled: true,
  dingtalk_enabled: true,
  wecom_enabled: true,
  email_enabled: true,
  feishu_webhook: '',
  feishu_secret: '',
  dingtalk_webhook: '',
  dingtalk_secret: '',
  wecom_webhook: '',
  email_host: '',
  email_port: '465',
  email_user: '',
  email_pass: '',
  email_from: '',
  email_to: '',
};

type Tab = 'ai' | 'push' | 'storage' | 'theme' | 'memory';

/**
 * 设置弹窗：居中浮窗 + 左侧 Tab（AI 模型 / 报告推送 / 长期记忆）
 * AI 模型与推送通道都改为「左侧能力列表 + 右侧单一表单」，不再平铺全部配置。
 */
export default function SettingsView({
  fragments,
  onClose,
  onSaved,
}: {
  fragments: Fragment[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [tab, setTab] = useState<Tab>('ai');

  // ---- AI ----
  const [aiInfo, setAiInfo] = useState<AiSettings | null>(null);
  const [aiForm, setAiForm] = useState<AiForm>(emptyAiForm);
  const [aiBaseline, setAiBaseline] = useState('');
  const [selectedCap, setSelectedCap] = useState<AiCap>('chat');
  const [aiLoading, setAiLoading] = useState(true);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiMsg, setAiMsg] = useState('');
  const [aiErr, setAiErr] = useState('');
  const [capTests, setCapTests] = useState<Partial<Record<AiCap, { testing: boolean; result?: CapTestResult }>>>({});
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [backfillMsg, setBackfillMsg] = useState('');

  // ---- Push ----
  const [pushInfo, setPushInfo] = useState<PushSettings | null>(null);
  const [pushForm, setPushForm] = useState<PushForm>(emptyPushForm);
  const [selectedCh, setSelectedCh] = useState<PushChannel>('feishu');
  const [pushSaving, setPushSaving] = useState(false);
  const [pushMsg, setPushMsg] = useState('');
  const [pushErr, setPushErr] = useState('');
  const [pushTesting, setPushTesting] = useState<
    Partial<Record<PushChannel, { testing: boolean; result?: { ok: boolean; detail: string } }>>
  >({});

  // ---- Storage ----
  const [storageDir, setStorageDirState] = useState<string>(() => getStorageDir());
  const [defaultDir, setDefaultDir] = useState('');
  const [autoExport, setAutoExportState] = useState<boolean>(() => getAutoExport());
  const [storageMsg, setStorageMsg] = useState('');
  const [storageErr, setStorageErr] = useState('');
  const [exporting, setExporting] = useState(false);

  // ---- Theme ----
  const [themeId, setThemeId] = useState<string>(() => getSavedTheme());

  // ---- Memory ----
  const [memories, setMemories] = useState<Memory[]>([]);
  const [memKind, setMemKind] = useState<MemoryKind>('preference');
  const [memContent, setMemContent] = useState('');
  const [memBusy, setMemBusy] = useState(false);
  const [memMsg, setMemMsg] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const applyAi = (s: AiSettings) => {
    const f: AiForm = { ...emptyAiForm };
    for (const c of CAPS) f[c.k] = { base: s.providers[c.k].base ?? '', model: s.providers[c.k].model ?? '', key: '' };
    setAiInfo(s);
    setAiForm(f);
    setAiBaseline(JSON.stringify(f));
  };

  const applyPush = (p: PushSettings) => {
    setPushInfo(p);
    setPushForm({
      auto: p.auto,
      schedule_day: p.schedule_day || '7',
      schedule_time: p.schedule_time || '20:00',
      review_time: p.review_time || '06:00',
      feishu_enabled: p.feishu.enabled !== false,
      dingtalk_enabled: p.dingtalk.enabled !== false,
      wecom_enabled: p.wecom.enabled !== false,
      email_enabled: p.email.enabled !== false,
      feishu_webhook: p.feishu.webhook,
      feishu_secret: '',
      dingtalk_webhook: p.dingtalk.webhook,
      dingtalk_secret: '',
      wecom_webhook: p.wecom.webhook,
      email_host: p.email.host,
      email_port: p.email.port || '465',
      email_user: p.email.user,
      email_pass: '',
      email_from: p.email.from,
      email_to: p.email.to,
    });
  };

  const loadAi = async () => {
    setAiLoading(true);
    try {
      applyAi(await api.getAiSettings());
      setAiErr('');
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : '加载失败');
    } finally {
      setAiLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      await loadAi();
      api.getPushSettings().then(applyPush).catch(() => undefined);
      api.listMemories().then(setMemories).catch(() => undefined);
      getDefaultStorageDir().then(setDefaultDir).catch(() => undefined);
    })();
  }, []);

  const aiDirty = useMemo(() => JSON.stringify(aiForm) !== aiBaseline, [aiForm, aiBaseline]);

  const patchAi = (cap: AiCap, field: 'base' | 'model' | 'key', value: string) => {
    setAiMsg('');
    setAiForm((f) => ({ ...f, [cap]: { ...f[cap], [field]: value } }));
  };

  const saveAi = async () => {
    if (aiSaving) return;
    setAiSaving(true);
    setAiErr('');
    setAiMsg('');
    try {
      const p = (cap: AiCap) => ({
        base: aiForm[cap].base,
        model: aiForm[cap].model,
        api_key: aiForm[cap].key.trim() || undefined,
      });
      applyAi(await api.saveAiSettings({ chat: p('chat'), embed: p('embed'), asr: p('asr'), vision: p('vision') }));
      setAiMsg('已保存并即时生效');
      onSaved();
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setAiSaving(false);
    }
  };

  const testCap = async (cap: AiCap) => {
    setCapTests((t) => ({ ...t, [cap]: { testing: true } }));
    const p = (k: AiCap) => ({ base: aiForm[k].base, model: aiForm[k].model, api_key: aiForm[k].key.trim() || undefined });
    try {
      const res = await api.testAiSettings({ chat: p('chat'), embed: p('embed'), asr: p('asr'), vision: p('vision'), targets: [cap] });
      setCapTests((t) => ({ ...t, [cap]: { testing: false, result: res.results[cap] } }));
    } catch (e) {
      setCapTests((t) => ({
        ...t,
        [cap]: { testing: false, result: { ok: false, detail: e instanceof Error ? e.message : '测试失败' } },
      }));
    }
  };

  const backfill = async () => {
    if (backfillBusy) return;
    setBackfillBusy(true);
    setBackfillMsg('');
    try {
      const r = await api.backfillEmbeddings();
      setBackfillMsg(`完成：待处理 ${r.total} 条，已生成向量 ${r.embedded} 条`);
    } catch (e) {
      setBackfillMsg(e instanceof Error ? e.message : '补全失败');
    } finally {
      setBackfillBusy(false);
    }
  };

  const patchPush = <K extends keyof PushForm>(k: K, v: PushForm[K]) => {
    setPushMsg('');
    setPushForm((f) => ({ ...f, [k]: v }));
  };

  const savePush = async () => {
    if (pushSaving) return;
    setPushSaving(true);
    setPushErr('');
    setPushMsg('');
    try {
      const res = await api.savePushSettings({
        auto: pushForm.auto,
        schedule_day: pushForm.schedule_day,
        schedule_time: pushForm.schedule_time,
        review_time: pushForm.review_time || '06:00',
        feishu: {
          webhook: pushForm.feishu_webhook,
          secret: pushForm.feishu_secret.trim() || undefined,
          enabled: pushForm.feishu_enabled,
        },
        dingtalk: {
          webhook: pushForm.dingtalk_webhook,
          secret: pushForm.dingtalk_secret.trim() || undefined,
          enabled: pushForm.dingtalk_enabled,
        },
        wecom: { webhook: pushForm.wecom_webhook, enabled: pushForm.wecom_enabled },
        email: {
          enabled: pushForm.email_enabled,
          host: pushForm.email_host,
          port: pushForm.email_port,
          user: pushForm.email_user,
          pass: pushForm.email_pass.trim() || undefined,
          from: pushForm.email_from,
          to: pushForm.email_to,
        },
      });
      applyPush(res);
      setPushMsg('推送设置已保存');
    } catch (e) {
      setPushErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setPushSaving(false);
    }
  };

  const testPush = async (channel: PushChannel) => {
    setPushTesting((t) => ({ ...t, [channel]: { testing: true } }));
    try {
      const res = await api.testPush(channel);
      setPushTesting((t) => ({ ...t, [channel]: { testing: false, result: res } }));
    } catch (e) {
      setPushTesting((t) => ({
        ...t,
        [channel]: { testing: false, result: { ok: false, detail: e instanceof Error ? e.message : '测试失败' } },
      }));
    }
  };

  const pushChannelConfigured = (k: PushChannel): boolean => {
    if (k === 'feishu') return !!pushForm.feishu_webhook.trim();
    if (k === 'dingtalk') return !!pushForm.dingtalk_webhook.trim();
    if (k === 'wecom') return !!pushForm.wecom_webhook.trim();
    return !!(pushForm.email_host.trim() && pushForm.email_to.trim());
  };

  const extractMemories = async () => {
    if (memBusy) return;
    setMemBusy(true);
    setMemMsg('');
    try {
      const r = await api.extractMemories();
      setMemories(r.memories);
      setMemMsg(`提取完成：本次新增/更新 ${r.extracted} 条，共 ${r.memories.length} 条长期记忆`);
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '提取失败');
    } finally {
      setMemBusy(false);
    }
  };

  const addMemory = async () => {
    const content = memContent.trim();
    if (!content || memBusy) return;
    setMemBusy(true);
    setMemMsg('');
    try {
      await api.addMemory({ kind: memKind, content });
      setMemContent('');
      setMemories(await api.listMemories());
      setMemMsg('已添加');
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '添加失败');
    } finally {
      setMemBusy(false);
    }
  };

  const removeMemory = async (id: string) => {
    try {
      await api.deleteMemory(id);
      setMemories((ms) => ms.filter((m) => m.id !== id));
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '删除失败');
    }
  };

  const effectiveStorageDir = storageDir || defaultDir;

  const pickStorageDir = async () => {
    setStorageErr('');
    setStorageMsg('');
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: '选择随记保存目录',
        defaultPath: effectiveStorageDir || undefined,
      });
      if (typeof picked === 'string' && picked) {
        setStorageDir(picked);
        setStorageDirState(picked);
        notifyStorageChanged();
        setStorageMsg('存储位置已更新');
      }
    } catch (e) {
      setStorageErr(e instanceof Error ? e.message : '选择目录失败');
    }
  };

  const resetStorageDir = () => {
    setStorageDir('');
    setStorageDirState('');
    notifyStorageChanged();
    setStorageMsg('已恢复为默认目录');
    setStorageErr('');
  };

  const toggleAutoExport = (on: boolean) => {
    setAutoExport(on);
    setAutoExportState(on);
    notifyStorageChanged();
    setStorageMsg(on ? '已开启：新碎片会自动保存为 Markdown' : '已关闭自动保存');
  };

  const exportAllNotes = async () => {
    if (exporting) return;
    if (!effectiveStorageDir) {
      setStorageErr('还没有可用的保存目录，请先选择目录');
      return;
    }
    setExporting(true);
    setStorageErr('');
    setStorageMsg('');
    try {
      const list = fragments.filter((f) => !f.deleted_at && f.status === 'done');
      const exported = loadExportedIds();
      let ok = 0;
      for (const f of list) {
        try {
          await writeNoteToDir(effectiveStorageDir, f);
          exported.add(f.id);
          ok++;
        } catch (e) {
          setStorageErr(`第 ${ok + 1} 条导出失败：${e instanceof Error ? e.message : String(e)}`);
          break;
        }
      }
      saveExportedIds(exported);
      setStorageMsg(`已导出 ${ok} / ${list.length} 条随记到「${effectiveStorageDir}」`);
    } finally {
      setExporting(false);
    }
  };

  const capMeta = CAPS.find((c) => c.k === selectedCap)!;
  const capP = aiInfo?.providers[selectedCap];
  const capActive = !!aiInfo?.active[capMeta.activeKey];
  const capTest = capTests[selectedCap];
  const chMeta = CHANNELS.find((c) => c.k === selectedCh)!;
  const chTest = pushTesting[selectedCh];

  return (
    <div className="modal-backdrop settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings-modal" role="dialog" aria-label="设置">
        <header className="sm-head">
          <Icon name="settings" size={16} color="var(--pine)" />
          <span className="t">设置</span>
          <button className="sm-close" onClick={onClose} title="关闭（Esc）">
            ×
          </button>
        </header>

        <div className="sm-body">
          <nav className="sm-tabs">
            {([
              { k: 'ai', icon: 'spark', label: 'AI 模型' },
              { k: 'push', icon: 'send', label: '报告推送' },
              { k: 'storage', icon: 'folder', label: '存储' },
              { k: 'theme', icon: 'palette', label: '外观' },
              { k: 'memory', icon: 'bulb', label: '长期记忆' },
            ] as { k: Tab; icon: IconName; label: string }[]).map((t) => (
              <button key={t.k} className={'sm-tab' + (tab === t.k ? ' on' : '')} onClick={() => setTab(t.k)}>
                <Icon name={t.icon} size={15} sw={1.7} />
                {t.label}
              </button>
            ))}
            <div className="sm-tab-foot">配置保存在服务端 · 保存后即时生效</div>
          </nav>

          <div className="sm-content">
            {/* ================= AI 模型 ================= */}
            {tab === 'ai' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">AI 模型</div>
                    <div className="sm-pane-sub">
                      四类能力各自独立配置：可指向不同服务商、使用不同 Key；留空即不启用该类能力。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {aiMsg && <span className="st-saved">{aiMsg}</span>}
                    {aiDirty && !aiMsg && <span className="st-dirty">有未保存修改</span>}
                    <button className="dk-btn ghost" onClick={() => void loadAi()}>
                      重新读取
                    </button>
                    <button className="dk-btn" disabled={aiSaving} onClick={() => void saveAi()}>
                      {aiSaving ? '保存中…' : '保存并生效'}
                    </button>
                  </div>
                </div>
                {aiErr && <div className="dk-error" style={{ marginBottom: 10 }}>{aiErr}</div>}

                {aiLoading ? (
                  <div className="sm-skel">
                    <div className="sk-line" style={{ width: 160 }} />
                    <div className="sk-line" style={{ width: '100%', height: 36, marginTop: 16 }} />
                    <div className="sk-line" style={{ width: '100%', height: 36 }} />
                    <div className="sk-line" style={{ width: '100%', height: 36 }} />
                  </div>
                ) : (
                  <div className="sm-split ai">
                    <div className="sm-list">
                      {CAPS.map((cap) => {
                        const active = !!aiInfo?.active[cap.activeKey];
                        return (
                          <button
                            key={cap.k}
                            className={'sm-list-item' + (selectedCap === cap.k ? ' on' : '')}
                            onClick={() => setSelectedCap(cap.k)}
                          >
                            <span className="st-icon sm" style={{ background: cap.soft, color: cap.color }}>
                              <Icon name={cap.icon} size={15} sw={1.8} />
                            </span>
                            <span className="txt">
                              <b>{cap.title}</b>
                              <i>{cap.desc}</i>
                            </span>
                            <span className={'sm-dot' + (active ? ' on' : '')} title={active ? '已启用' : '未启用'} />
                          </button>
                        );
                      })}
                    </div>

                    <div className="sm-detail">
                      <div className="sm-detail-head">
                        <span className="st-icon" style={{ background: capMeta.soft, color: capMeta.color }}>
                          <Icon name={capMeta.icon} size={17} sw={1.8} />
                        </span>
                        <div className="sm-detail-title">
                          <b>{capMeta.title}</b>
                          <span>{capMeta.desc}</span>
                        </div>
                        <span className={'st-status' + (capActive ? ' on' : '')}>
                          <i />
                          {capActive ? '已启用' : '未启用'}
                        </span>
                      </div>

                      <label className="st-field">
                        <span>API Base（只到域名或 /v1，不要带 /chat/completions）</span>
                        <input
                          spellCheck={false}
                          placeholder={capMeta.basePh}
                          value={aiForm[selectedCap].base}
                          onChange={(e) => patchAi(selectedCap, 'base', e.target.value)}
                        />
                      </label>
                      <label className="st-field">
                        <span>
                          API Key
                          {capP?.api_key_set && <em className="st-keychip">已保存 · {capP.api_key_masked}</em>}
                        </span>
                        <input
                          type="password"
                          autoComplete="off"
                          placeholder={capP?.api_key_set ? '留空保持不变' : '粘贴该服务商的 API Key'}
                          value={aiForm[selectedCap].key}
                          onChange={(e) => patchAi(selectedCap, 'key', e.target.value)}
                        />
                      </label>
                      <label className="st-field">
                        <span>模型</span>
                        <input
                          spellCheck={false}
                          placeholder={capMeta.modelPh}
                          value={aiForm[selectedCap].model}
                          onChange={(e) => patchAi(selectedCap, 'model', e.target.value)}
                        />
                      </label>

                      <div className="st-test-foot">
                        <button className="st-ghost-btn" disabled={!!capTest?.testing} onClick={() => void testCap(selectedCap)}>
                          {capTest?.testing ? '测试中…' : '测试连接'}
                        </button>
                        {capTest?.result &&
                          (capTest.result.skipped ? (
                            <span className="st-foot-msg">未配置完整（Base、Key、模型三项都要填）</span>
                          ) : capTest.result.ok ? (
                            <span className="st-test-ok">
                              ✓ 连接成功{capTest.result.ms != null ? ` · ${capTest.result.ms}ms` : ''} · {capTest.result.detail}
                            </span>
                          ) : (
                            <span className="st-test-err">✗ {capTest.result.detail}</span>
                          ))}
                      </div>

                      {selectedCap === 'embed' && (
                        <div className="st-embed-foot">
                          <button
                            className="st-ghost-btn"
                            disabled={backfillBusy || !capActive}
                            title={!capActive ? '请先配置 Embedding 模型并保存' : ''}
                            onClick={() => void backfill()}
                          >
                            {backfillBusy ? '处理中…' : '补全历史碎片向量'}
                          </button>
                          {backfillMsg && <span className="st-foot-msg">{backfillMsg}</span>}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ================= 报告推送 ================= */}
            {tab === 'push' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">报告推送</div>
                    <div className="sm-pane-sub">
                      日报 / 周报生成后推送到已启用且已配置的飞书 / 钉钉 / 企业微信 / 邮箱通道，消息中附带公开报告链接。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {pushMsg && <span className="st-saved">{pushMsg}</span>}
                    <button className="dk-btn ghost" onClick={() => api.getPushSettings().then(applyPush).catch(() => undefined)}>
                      重新读取
                    </button>
                    <button className="dk-btn" disabled={pushSaving} onClick={() => void savePush()}>
                      {pushSaving ? '保存中…' : '保存推送设置'}
                    </button>
                  </div>
                </div>
                {pushErr && <div className="dk-error" style={{ marginBottom: 10 }}>{pushErr}</div>}

                <label className="sm-auto-row">
                  <input
                    type="checkbox"
                    checked={pushForm.auto}
                    onChange={(e) => patchPush('auto', e.target.checked)}
                  />
                  <span>
                    <b>到点自动生成并推送</b>
                    <i>开启后，到下方设定的时间会自动生成报告（每天=次日上午生成前一天日报 / 每周=生成当周周报），并推送到所有已配置的通道</i>
                  </span>
                </label>

                <div className="sm-schedule-row">
                  <span className="lab">
                    <Icon name="clock" size={13} sw={1.8} />
                    报告时间
                  </span>
                  <span className="every">{pushForm.schedule_day === 'daily' ? '每天' : '每周'}</span>
                  <select
                    value={pushForm.schedule_day}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPushMsg('');
                      setPushForm((f) => ({
                        ...f,
                        schedule_day: v,
                        // 切换模式时给一个合理的默认时间：每天=次日 06:00，每周=周日 20:00
                        schedule_time:
                          v === 'daily' && f.schedule_time === '20:00'
                            ? '06:00'
                            : v !== 'daily' && f.schedule_time === '06:00'
                              ? '20:00'
                              : f.schedule_time,
                      }));
                    }}
                  >
                    <option value="daily">每天</option>
                    <option value="1">周一</option>
                    <option value="2">周二</option>
                    <option value="3">周三</option>
                    <option value="4">周四</option>
                    <option value="5">周五</option>
                    <option value="6">周六</option>
                    <option value="7">周日</option>
                  </select>
                  <input
                    type="time"
                    value={pushForm.schedule_time}
                    onChange={(e) => patchPush('schedule_time', e.target.value)}
                  />
                  <span className="hint">
                    {pushForm.schedule_day === 'daily'
                      ? `每天 ${pushForm.schedule_time || '06:00'} 自动生成前一天的日报`
                      : `每周${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][Number(pushForm.schedule_day) % 7]} ${pushForm.schedule_time || '20:00'} 生成本周周报`}
                    ；开启上方开关时同步推送
                  </span>
                </div>

                <div className="sm-schedule-row">
                  <span className="lab">
                    <Icon name="refresh" size={13} sw={1.8} />
                    重温时间
                  </span>
                  <input
                    type="time"
                    value={pushForm.review_time || '06:00'}
                    onChange={(e) => patchPush('review_time', e.target.value)}
                  />
                  <span className="hint">
                    每天 {pushForm.review_time || '06:00'} 自动从昨天新增的知识/随想中精选 1–3 条「昨日重温」；周一特殊处理，回顾上周一至周日整周内容（上周重温）：先规则预筛，再由模型按语义与重要性梳理成结构化内容
                  </span>
                </div>

                <div className="sm-split">
                  <div className="sm-list">
                    {CHANNELS.map((ch) => {
                      const configured = pushChannelConfigured(ch.k);
                      const enabled = pushForm[`${ch.k}_enabled` as 'feishu_enabled' | 'dingtalk_enabled' | 'wecom_enabled' | 'email_enabled'];
                      return (
                        <button
                          key={ch.k}
                          className={'sm-list-item' + (selectedCh === ch.k ? ' on' : '')}
                          onClick={() => setSelectedCh(ch.k)}
                        >
                          <span className="st-icon sm" style={{ background: ch.soft, color: ch.color }}>
                            <Icon name={ch.icon} size={15} sw={1.8} />
                          </span>
                          <span className="txt">
                            <b>{ch.title}</b>
                            <i>{ch.desc}</i>
                          </span>
                          <span
                            className={'sm-dot' + (configured ? (enabled ? ' on' : ' off') : '')}
                            title={!configured ? '未配置' : enabled ? '已配置 · 参与推送' : '已配置 · 已停用推送'}
                          />
                        </button>
                      );
                    })}
                  </div>

                  <div className="sm-detail">
                    <div className="sm-detail-head">
                      <span className="st-icon" style={{ background: chMeta.soft, color: chMeta.color }}>
                        <Icon name={chMeta.icon} size={17} sw={1.8} />
                      </span>
                      <div className="sm-detail-title">
                        <b>{chMeta.title}</b>
                        <span>{chMeta.desc}</span>
                      </div>
                      <span className={'st-status' + (pushChannelConfigured(selectedCh) ? ' on' : '')}>
                        <i />
                        {pushChannelConfigured(selectedCh) ? '已配置' : '未配置'}
                      </span>
                    </div>
                    <label className="sm-enable-row">
                      <input
                        type="checkbox"
                        checked={pushForm[`${selectedCh}_enabled` as 'feishu_enabled' | 'dingtalk_enabled' | 'wecom_enabled' | 'email_enabled']}
                        onChange={(e) =>
                          patchPush(
                            `${selectedCh}_enabled` as 'feishu_enabled' | 'dingtalk_enabled' | 'wecom_enabled' | 'email_enabled',
                            e.target.checked,
                          )
                        }
                      />
                      <span>
                        <b>参与推送</b>
                        <i>关闭后该通道不会用于报告页「推送到平台」与到点自动推送</i>
                      </span>
                    </label>

                    {selectedCh === 'feishu' && (
                      <>
                        <label className="st-field">
                          <span>Webhook 地址</span>
                          <input
                            spellCheck={false}
                            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            value={pushForm.feishu_webhook}
                            onChange={(e) => patchPush('feishu_webhook', e.target.value)}
                          />
                        </label>
                        <label className="st-field">
                          <span>
                            签名密钥（可选）
                            {pushInfo?.feishu.secret_set && <em className="st-keychip">已保存 · {pushInfo.feishu.secret_masked}</em>}
                          </span>
                          <input
                            type="password"
                            autoComplete="off"
                            placeholder={pushInfo?.feishu.secret_set ? '留空保持不变' : '启用签名校验时填写'}
                            value={pushForm.feishu_secret}
                            onChange={(e) => patchPush('feishu_secret', e.target.value)}
                          />
                        </label>
                      </>
                    )}

                    {selectedCh === 'dingtalk' && (
                      <>
                        <label className="st-field">
                          <span>Webhook 地址</span>
                          <input
                            spellCheck={false}
                            placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                            value={pushForm.dingtalk_webhook}
                            onChange={(e) => patchPush('dingtalk_webhook', e.target.value)}
                          />
                        </label>
                        <label className="st-field">
                          <span>
                            加签密钥（可选）
                            {pushInfo?.dingtalk.secret_set && (
                              <em className="st-keychip">已保存 · {pushInfo.dingtalk.secret_masked}</em>
                            )}
                          </span>
                          <input
                            type="password"
                            autoComplete="off"
                            placeholder={pushInfo?.dingtalk.secret_set ? '留空保持不变' : '启用加签时填写 SEC 开头密钥'}
                            value={pushForm.dingtalk_secret}
                            onChange={(e) => patchPush('dingtalk_secret', e.target.value)}
                          />
                        </label>
                      </>
                    )}

                    {selectedCh === 'wecom' && (
                      <>
                        <label className="st-field">
                          <span>Webhook 地址</span>
                          <input
                            spellCheck={false}
                            placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                            value={pushForm.wecom_webhook}
                            onChange={(e) => patchPush('wecom_webhook', e.target.value)}
                          />
                        </label>
                        <div className="st-foot-msg" style={{ marginTop: 10, lineHeight: 1.7 }}>
                          个人微信没有官方推送接口，推荐使用企业微信群机器人（消息也可在企业微信 / 微信中查看）。
                        </div>
                      </>
                    )}

                    {selectedCh === 'email' && (
                      <>
                        <div className="st-push-two">
                          <label className="st-field">
                            <span>SMTP 主机</span>
                            <input
                              spellCheck={false}
                              placeholder="smtp.qq.com"
                              value={pushForm.email_host}
                              onChange={(e) => patchPush('email_host', e.target.value)}
                            />
                          </label>
                          <label className="st-field" style={{ width: 90, flexShrink: 0 }}>
                            <span>端口</span>
                            <input
                              placeholder="465"
                              value={pushForm.email_port}
                              onChange={(e) => patchPush('email_port', e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="st-push-two">
                          <label className="st-field">
                            <span>账号</span>
                            <input
                              spellCheck={false}
                              placeholder="you@example.com"
                              value={pushForm.email_user}
                              onChange={(e) => patchPush('email_user', e.target.value)}
                            />
                          </label>
                          <label className="st-field">
                            <span>
                              密码 / 授权码
                              {pushInfo?.email.pass_set && <em className="st-keychip">已保存</em>}
                            </span>
                            <input
                              type="password"
                              autoComplete="off"
                              placeholder={pushInfo?.email.pass_set ? '留空保持不变' : 'SMTP 授权码'}
                              value={pushForm.email_pass}
                              onChange={(e) => patchPush('email_pass', e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="st-push-two">
                          <label className="st-field">
                            <span>发件人（可选，默认同账号）</span>
                            <input
                              spellCheck={false}
                              placeholder="you@example.com"
                              value={pushForm.email_from}
                              onChange={(e) => patchPush('email_from', e.target.value)}
                            />
                          </label>
                          <label className="st-field">
                            <span>收件人（逗号分隔）</span>
                            <input
                              spellCheck={false}
                              placeholder="you@example.com"
                              value={pushForm.email_to}
                              onChange={(e) => patchPush('email_to', e.target.value)}
                            />
                          </label>
                        </div>
                      </>
                    )}

                    <div className="st-test-foot">
                      <button
                        className="st-ghost-btn"
                        disabled={!!chTest?.testing}
                        onClick={() => void testPush(selectedCh)}
                      >
                        {chTest?.testing ? '发送中…' : '发送测试消息'}
                      </button>
                      {chTest?.result &&
                        (chTest.result.ok ? (
                          <span className="st-test-ok">✓ {chTest.result.detail}</span>
                        ) : (
                          <span className="st-test-err">✗ {chTest.result.detail}</span>
                        ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ================= 存储 ================= */}
            {tab === 'storage' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">存储</div>
                    <div className="sm-pane-sub">
                      指定随记在本地电脑上的保存位置：开启自动保存后，每条碎片会以 Markdown 文件写入该目录。
                    </div>
                  </div>
                </div>
                {storageErr && <div className="dk-error" style={{ marginBottom: 10 }}>{storageErr}</div>}

                <div className="sm-storage-card">
                  <div className="sm-storage-h">
                    <Icon name="folder" size={15} sw={1.8} color="var(--pine)" />
                    随记保存位置
                    <span className={'sm-storage-badge' + (storageDir ? ' custom' : '')}>
                      {storageDir ? '自定义目录' : '默认目录'}
                    </span>
                  </div>
                  <div className="sm-storage-path" title={effectiveStorageDir || '加载中…'}>
                    {effectiveStorageDir || '加载中…'}
                  </div>
                  <div className="sm-storage-actions">
                    <button className="dk-btn ghost" onClick={() => void pickStorageDir()}>
                      选择目录…
                    </button>
                    {storageDir && (
                      <button className="dk-btn ghost" onClick={resetStorageDir}>
                        恢复默认
                      </button>
                    )}
                  </div>

                  <label className="sm-auto-row" style={{ marginTop: 12, marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={autoExport}
                      onChange={(e) => toggleAutoExport(e.target.checked)}
                    />
                    <span>
                      <b>新碎片自动保存为 Markdown</b>
                      <i>开启后，新记录（包括手机 / 宠物同步进来的）会自动写入上面的目录，已导出的不会重复写</i>
                    </span>
                  </label>
                </div>

                <div className="sm-storage-card">
                  <div className="sm-storage-h">
                    <Icon name="inbox" size={15} sw={1.8} color="var(--ink-2)" />
                    导出全部随记
                  </div>
                  <p className="sf-note" style={{ margin: '0 0 10px' }}>
                    把现有的 {fragments.filter((f) => !f.deleted_at && f.status === 'done').length} 条碎片全部导出为 Markdown
                    文件（带 frontmatter：归属、主题、标签、来源、时间），文件名按时间 + id 命名，重复导出会覆盖同名文件。
                  </p>
                  <div className="sm-storage-actions">
                    <button className="dk-btn" disabled={exporting} onClick={() => void exportAllNotes()}>
                      {exporting ? '导出中…' : '导出全部到该目录'}
                    </button>
                  </div>
                </div>

                {storageMsg && <div className="sf-ok" style={{ margin: '8px 2px 0' }}>{storageMsg}</div>}

                <div className="sm-storage-note">
                  <b>其他数据存在哪：</b>
                  <ul>
                    <li>离线缓存（用于断网浏览的 SQLite）在系统应用数据目录中</li>
                    <li>图片、语音等原文件保存在服务端的对象存储（MinIO / S3）</li>
                    <li>碎片、报告、长期记忆等结构化数据保存在服务端 PostgreSQL</li>
                  </ul>
                </div>
              </div>
            )}

            {/* ================= 外观 ================= */}
            {tab === 'theme' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">外观主题</div>
                    <div className="sm-pane-sub">
                      切换整体配色（背景、文字、主强调色与热力图）；四类归属色保持语义不变。选择后立即生效并记住。
                    </div>
                  </div>
                </div>
                <div className="theme-grid">
                  {THEMES.map((t) => {
                    const on = themeId === t.id;
                    const v = t.vars;
                    return (
                      <button
                        key={t.id}
                        className={'theme-card' + (on ? ' on' : '')}
                        onClick={() => {
                          applyTheme(t.id);
                          setThemeId(t.id);
                        }}
                      >
                        <div className="theme-preview" style={{ background: v['--paper'] }}>
                          <div className="tp-side" style={{ background: v['--side-bg'] }}>
                            <i style={{ background: v['--pine'] }} />
                            <i style={{ background: v['--ink-3'] }} />
                            <i style={{ background: v['--ink-3'] }} />
                          </div>
                          <div className="tp-main">
                            <div className="tp-card" style={{ background: v['--card'], borderColor: v['--line'] }}>
                              <i style={{ background: v['--ink'], width: '55%' }} />
                              <i style={{ background: v['--ink-3'], width: '85%' }} />
                              <i style={{ background: v['--ink-3'], width: '65%' }} />
                              <span className="tp-accent" style={{ background: v['--pine'] }} />
                            </div>
                            <div className="tp-card small" style={{ background: v['--card'], borderColor: v['--line'] }}>
                              <i style={{ background: v['--ink'], width: '45%' }} />
                              <i style={{ background: v['--ink-3'], width: '75%' }} />
                            </div>
                          </div>
                          <div className="tp-dots">
                            <i style={{ background: v['--cat-proj'] }} />
                            <i style={{ background: v['--cat-think'] }} />
                            <i style={{ background: v['--cat-know'] }} />
                            <i style={{ background: v['--cat-todo'] }} />
                          </div>
                        </div>
                        <div className="theme-meta">
                          <b>
                            {t.name}
                            {on && <span className="theme-on">✓ 使用中</span>}
                          </b>
                          <span>{t.desc}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ================= 长期记忆 ================= */}
            {tab === 'memory' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">长期记忆</div>
                    <div className="sm-pane-sub">
                      偏好、进行中的项目、约定等稳定信息；检索问答时作为背景注入，不作为引用依据。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {memMsg && <span className="st-saved">{memMsg}</span>}
                    <button
                      className="dk-btn ghost"
                      disabled={memBusy || !aiInfo?.active.llm}
                      title={!aiInfo?.active.llm ? '需要先配置对话模型并保存' : ''}
                      onClick={() => void extractMemories()}
                    >
                      <Icon name="spark" size={13} />
                      {memBusy ? '处理中…' : '从最近碎片提取'}
                    </button>
                  </div>
                </div>

                <div className="st-mem-list" style={{ marginTop: 0 }}>
                  {memories.length === 0 && (
                    <span className="st-foot-msg">
                      还没有长期记忆。可以手动添加一条，或配置对话模型后点右上角从最近碎片提取。
                    </span>
                  )}
                  {memories.map((m) => (
                    <span key={m.id} className="st-mem-chip">
                      <i>{memLabel(m.kind)}</i>
                      {m.content}
                      <button title="删除这条记忆" onClick={() => void removeMemory(m.id)}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>

                <div className="st-mem-add">
                  <select value={memKind} onChange={(e) => setMemKind(e.target.value as MemoryKind)}>
                    {MEM_KINDS.map((m) => (
                      <option key={m.k} value={m.k}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <input
                    placeholder="手动添加一条长期记忆，例如：我习惯用语音记录想法"
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void addMemory();
                    }}
                  />
                  <button className="st-ghost-btn" disabled={!memContent.trim() || memBusy} onClick={() => void addMemory()}>
                    添加
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
