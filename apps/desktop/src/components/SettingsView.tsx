import { useEffect, useMemo, useState } from 'react';
import {
  api,
  detectPlatform,
  type AiCap,
  type AiSettings,
  type CapTestResult,
  type Memory,
  type MemoryKind,
  type PushChannel,
  type PushSettings,
  type WechatBindCode,
  type WechatSettings,
} from '../lib/api';
import type { Fragment } from '@grainever/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from '@tauri-apps/plugin-autostart';
import { Icon, type IconName } from './Icon';
import { MiniSelect } from './MiniSelect';
import { invoke } from '@tauri-apps/api/core';
import {
  SHORTCUT_ACTIONS,
  defaultShortcuts,
  eventToShortcut,
  loadShortcuts,
  saveShortcuts,
  shortcutTokens,
  toTauriShortcut,
  validateShortcut,
  type ShortcutId,
  type ShortcutMap,
} from '../lib/shortcuts';
import { THEMES, applyTheme, getSavedTheme } from '../lib/themes';
import {
  getAutoExport,
  getDefaultStorageDir,
  getExportPrivate,
  getStorageDir,
  loadExportedIds,
  buildDiaryMarkdown,
  buildReportMarkdown,
  diaryFilename,
  notifyStorageChanged,
  reportFilename,
  saveExportedIds,
  setAutoExport,
  setExportPrivate,
  setStorageDir,
  writeExportFile,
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
  daily_time: string;
  weekly_day: string;
  weekly_time: string;
  push_daily_time: string;
  push_weekly_time: string;
  review_time: string;
  briefing_time: string;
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
  daily_time: '08:00',
  weekly_day: '5',
  weekly_time: '17:00',
  push_daily_time: '08:30',
  push_weekly_time: '17:30',
  review_time: '06:00',
  briefing_time: '07:00',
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

type Tab = 'ai' | 'sources' | 'schedule' | 'wechat' | 'storage' | 'theme' | 'shortcuts' | 'memory' | 'diary';

type WxChannelForm = {
  enabled: boolean;
  app_id: string;
  app_secret: string;
  token: string;
  allow_active_push: boolean;
};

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

  // ---- WeChat MP 消息源 ----
  const emptyWxForm = (): { sandbox: WxChannelForm; subscription: WxChannelForm } => ({
    sandbox: { enabled: false, app_id: '', app_secret: '', token: '', allow_active_push: true },
    subscription: { enabled: false, app_id: '', app_secret: '', token: '', allow_active_push: false },
  });
  const [wxInfo, setWxInfo] = useState<WechatSettings | null>(null);
  const [wxForm, setWxForm] = useState(emptyWxForm);
  const [wxLoading, setWxLoading] = useState(false);
  const [wxSaving, setWxSaving] = useState(false);
  const [wxMsg, setWxMsg] = useState('');
  const [wxErr, setWxErr] = useState('');
  const [wxBindBusy, setWxBindBusy] = useState('');
  const [wxBindCodes, setWxBindCodes] = useState<
    Partial<Record<'sandbox' | 'subscription', WechatBindCode>>
  >({});
  const applyWx = (s: WechatSettings) => {
    setWxInfo(s);
    setWxBindCodes({});
    setWxForm({
      sandbox: {
        enabled: s.sandbox.enabled,
        app_id: s.sandbox.app_id,
        app_secret: '',
        token: s.sandbox.token,
        allow_active_push: s.sandbox.allow_active_push,
      },
      subscription: {
        enabled: s.subscription.enabled,
        app_id: s.subscription.app_id,
        app_secret: '',
        token: s.subscription.token,
        allow_active_push: s.subscription.allow_active_push,
      },
    });
  };
  const patchWx = (
    ch: 'sandbox' | 'subscription',
    field: keyof WxChannelForm,
    value: boolean | string,
  ) => {
    setWxForm((f) => ({ ...f, [ch]: { ...f[ch], [field]: value } }));
    setWxMsg('');
  };
  const saveWechat = async () => {
    if (wxSaving) return;
    setWxSaving(true);
    setWxErr('');
    setWxMsg('');
    try {
      const res = await api.saveWechatSettings({
        sandbox: {
          enabled: wxForm.sandbox.enabled,
          app_id: wxForm.sandbox.app_id.trim(),
          app_secret: wxForm.sandbox.app_secret.trim() || undefined,
          token: wxForm.sandbox.token.trim(),
          allow_active_push: wxForm.sandbox.allow_active_push,
        },
        subscription: {
          enabled: wxForm.subscription.enabled,
          app_id: wxForm.subscription.app_id.trim(),
          app_secret: wxForm.subscription.app_secret.trim() || undefined,
          token: wxForm.subscription.token.trim(),
          allow_active_push: wxForm.subscription.allow_active_push,
        },
      });
      applyWx(res);
      setWxMsg('已保存并即时生效');
    } catch (e) {
      setWxErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setWxSaving(false);
    }
  };
  const reloadWechat = async () => {
    if (wxLoading || wxBindBusy) return;
    setWxLoading(true);
    setWxErr('');
    try {
      const res = await api.getWechatSettings();
      applyWx(res);
    } catch (e) {
      setWxErr(e instanceof Error ? e.message : '读取消息源配置失败');
    } finally {
      setWxLoading(false);
    }
  };
  const createBindCode = async (ch: 'sandbox' | 'subscription') => {
    if (wxBindBusy) return;
    setWxBindBusy(`code:${ch}`);
    setWxErr('');
    setWxMsg('');
    try {
      const res = await api.createWechatBindCode(ch);
      setWxBindCodes((m) => ({ ...m, [ch]: res }));
      setWxMsg('绑定码已生成，10 分钟内有效，只能使用一次');
    } catch (e) {
      setWxErr(e instanceof Error ? e.message : '生成绑定码失败');
    } finally {
      setWxBindBusy('');
    }
  };
  const unbindWechat = async (id: string) => {
    if (wxBindBusy) return;
    setWxBindBusy(`del:${id}`);
    setWxErr('');
    setWxMsg('');
    try {
      await api.deleteWechatBinding(id);
      const res = await api.getWechatSettings();
      setWxInfo(res);
      setWxMsg('已解除该微信的绑定');
    } catch (e) {
      setWxErr(e instanceof Error ? e.message : '解绑失败');
    } finally {
      setWxBindBusy('');
    }
  };
  useEffect(() => {
    if (tab !== 'wechat') return;
    let cancelled = false;
    setWxLoading(true);
    setWxErr('');
    setWxBindCodes({});
    api
      .getWechatSettings()
      .then((res) => {
        if (!cancelled) applyWx(res);
      })
      .catch((e) => {
        if (!cancelled) setWxErr(e instanceof Error ? e.message : '读取消息源配置失败');
      })
      .finally(() => {
        if (!cancelled) setWxLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab]);

  // ---- Storage ----
  const [storageDir, setStorageDirState] = useState<string>(() => getStorageDir());
  const [defaultDir, setDefaultDir] = useState('');
  const [autoExport, setAutoExportState] = useState<boolean>(() => getAutoExport());
  const [exportPrivate, setExportPrivateState] = useState<boolean>(() => getExportPrivate());
  const [storageMsg, setStorageMsg] = useState('');
  const [storageErr, setStorageErr] = useState('');
  const [exporting, setExporting] = useState(false);
  const [autostart, setAutostart] = useState(false);

  // ---- Theme ----
  const [themeId, setThemeId] = useState<string>(() => getSavedTheme());

  // ---- Memory ----
  const [memories, setMemories] = useState<Memory[]>([]);
  const [memKind, setMemKind] = useState<MemoryKind>('preference');
  const [memContent, setMemContent] = useState('');
  const [memBusy, setMemBusy] = useState(false);
  const [memMsg, setMemMsg] = useState('');

  // ---- Diary ----
  const [diaryEntry, setDiaryEntry] = useState(true);
  const [diaryPrivacyReady, setDiaryPrivacyReady] = useState<boolean | null>(null);
  const [diaryMsg, setDiaryMsg] = useState('');
  const [diaryErr, setDiaryErr] = useState('');

  // ---- Shortcuts ----
  const [shortcutMap, setShortcutMap] = useState<ShortcutMap>(() => loadShortcuts());
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutId | null>(null);
  const [shortcutMsg, setShortcutMsg] = useState('');
  const [shortcutErr, setShortcutErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!recordingShortcut) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingShortcut(null);
        setShortcutErr('');
        return;
      }
      const combo = eventToShortcut(e);
      if (!combo) return;
      const errMsg = validateShortcut(recordingShortcut, combo, shortcutMap);
      if (errMsg) {
        setShortcutErr(errMsg);
        return;
      }
      const id = recordingShortcut;
      void (async () => {
        if (id === 'pet') {
          try {
            await invoke('set_pet_global_shortcut', { shortcut: toTauriShortcut(combo) });
          } catch (e) {
            setShortcutErr(e instanceof Error ? e.message : '全局快捷键注册失败');
            return;
          }
        }
        const next = { ...shortcutMap, [id]: combo };
        saveShortcuts(next);
        setShortcutMap(next);
        setRecordingShortcut(null);
        setShortcutErr('');
        setShortcutMsg('快捷键已更新');
      })();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recordingShortcut, shortcutMap]);

  const resetShortcut = async (id: ShortcutId) => {
    setShortcutErr('');
    setShortcutMsg('');
    const def = defaultShortcuts()[id];
    if (id === 'pet') {
      try {
        await invoke('set_pet_global_shortcut', { shortcut: toTauriShortcut(def) });
      } catch (e) {
        setShortcutErr(e instanceof Error ? e.message : '全局快捷键恢复失败');
        return;
      }
    }
    const next = { ...shortcutMap, [id]: def };
    saveShortcuts(next);
    setShortcutMap(next);
    setRecordingShortcut(null);
    setShortcutMsg('已恢复默认快捷键');
  };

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
      daily_time: p.daily_time || '08:00',
      weekly_day: p.weekly_day || '5',
      weekly_time: p.weekly_time || '17:00',
      push_daily_time: p.push_daily_time || '08:30',
      push_weekly_time: p.push_weekly_time || '17:30',
      review_time: p.review_time || '06:00',
      briefing_time: p.briefing_time || '07:00',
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
      api.getDiarySettings().then((s) => setDiaryEntry(s.calendar_entry)).catch(() => undefined);
      api.privacyLockStatus().then((s) => setDiaryPrivacyReady(s.configured)).catch(() => undefined);
      api.listMemories().then(setMemories).catch(() => undefined);
      getDefaultStorageDir().then(setDefaultDir).catch(() => undefined);
      isAutostartEnabled().then(setAutostart).catch(() => undefined);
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

  const pushSourcesPayload = () => ({
    feishu: {
      webhook: pushForm.feishu_webhook,
      secret: pushForm.feishu_secret.trim() || undefined,
    },
    dingtalk: {
      webhook: pushForm.dingtalk_webhook,
      secret: pushForm.dingtalk_secret.trim() || undefined,
    },
    wecom: { webhook: pushForm.wecom_webhook },
    email: {
      host: pushForm.email_host,
      port: pushForm.email_port,
      user: pushForm.email_user,
      pass: pushForm.email_pass.trim() || undefined,
      from: pushForm.email_from,
      to: pushForm.email_to,
    },
  });

  const savePushSources = async () => {
    if (pushSaving) return;
    setPushSaving(true);
    setPushErr('');
    setPushMsg('');
    try {
      const res = await api.savePushSettings(pushSourcesPayload());
      applyPush(res);
      setPushMsg('推送源已保存');
    } catch (e) {
      setPushErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setPushSaving(false);
    }
  };

  const savePushSchedule = async () => {
    if (pushSaving) return;
    setPushSaving(true);
    setPushErr('');
    setPushMsg('');
    try {
      const res = await api.savePushSettings({
        auto: pushForm.auto,
        daily_time: pushForm.daily_time || '08:00',
        weekly_day: pushForm.weekly_day || '5',
        weekly_time: pushForm.weekly_time || '17:00',
        push_daily_time: pushForm.push_daily_time || '08:30',
        push_weekly_time: pushForm.push_weekly_time || '17:30',
        review_time: pushForm.review_time || '06:00',
        briefing_time: pushForm.briefing_time || '07:00',
        feishu: { enabled: pushForm.feishu_enabled },
        dingtalk: { enabled: pushForm.dingtalk_enabled },
        wecom: { enabled: pushForm.wecom_enabled },
        email: { enabled: pushForm.email_enabled },
      });
      applyPush(res);
      setPushMsg('报告计划已保存');
    } catch (e) {
      setPushErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setPushSaving(false);
    }
  };
  const changeDiaryEntry = async (enabled: boolean) => {
    setDiaryEntry(enabled);
    setDiaryMsg('');
    setDiaryErr('');
    try {
      const res = await api.saveDiarySettings({ calendar_entry: enabled });
      setDiaryEntry(res.calendar_entry);
      setDiaryMsg('日记设置已保存');
      onSaved();
    } catch (e) {
      setDiaryEntry(!enabled);
      setDiaryErr(e instanceof Error ? e.message : '保存失败');
    }
  };

  useEffect(() => {
    setPushMsg('');
    setPushErr('');
  }, [tab]);

  const testPush = async (channel: PushChannel) => {
    setPushTesting((t) => ({ ...t, [channel]: { testing: true } }));
    try {
      // 测试接口读取服务端已保存配置，这里先用当前表单内容自动保存，避免填了没保存导致误报未配置
      await api.savePushSettings(pushSourcesPayload());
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

  const toggleAutostart = async (next: boolean) => {
    setAutostart(next);
    setStorageErr('');
    try {
      if (next) await enableAutostart();
      else await disableAutostart();
      setAutostart(await isAutostartEnabled());
    } catch (err) {
      setAutostart(!next);
      setStorageErr('开机自启设置失败：' + String(err));
    }
  };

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

  const toggleExportPrivate = (on: boolean) => {
    setExportPrivate(on);
    setExportPrivateState(on);
    notifyStorageChanged();
    setStorageMsg(on ? '已开启：导出时会包含私密碎片' : '已关闭：导出时会跳过私密碎片');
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
      const list = fragments.filter(
        (f) => !f.deleted_at && f.status === 'done' && (exportPrivate || !f.is_private),
      );
      const exported = loadExportedIds();
      let fragOk = 0;
      let diaryOk = 0;
      let reportOk = 0;
      for (const f of list) {
        try {
          await writeNoteToDir(effectiveStorageDir, f);
          exported.add(f.id);
          fragOk++;
        } catch (e) {
          setStorageErr(
            `随记导出失败（已导出 ${fragOk} 条）：${e instanceof Error ? e.message : String(e)}`,
          );
          saveExportedIds(exported);
          setStorageMsg(`已导出 ${fragOk} 条随记`);
          return;
        }
      }
      saveExportedIds(exported);

      // 日记：属于私密内容，开启“同时导出私密内容”时才导出
      if (exportPrivate) {
        try {
          const diaries = await api.listDiaries('2000-01-01', '2100-12-31');
          const diaryList = diaries.filter(
            (d) => !!(d.title.trim() || d.content.trim() || d.mood),
          );
          for (const d of diaryList) {
            await writeExportFile(
              effectiveStorageDir,
              diaryFilename(d.day),
              buildDiaryMarkdown(d),
            );
            diaryOk++;
          }
        } catch (e) {
          setStorageErr(`日记导出失败：${e instanceof Error ? e.message : String(e)}`);
        }
      }

      // 报告：日报 + 周报
      try {
        const [daily, weekly] = await Promise.all([
          api.listReports('daily'),
          api.listReports('weekly'),
        ]);
        const reports = [...daily, ...weekly].sort(
          (a, b) => +new Date(b.generated_at) - +new Date(a.generated_at),
        );
        for (const r of reports) {
          await writeExportFile(
            effectiveStorageDir,
            reportFilename(r),
            buildReportMarkdown(r),
          );
          reportOk++;
        }
      } catch (e) {
        setStorageErr(`报告导出失败：${e instanceof Error ? e.message : String(e)}`);
      }

      const skippedDiary = !exportPrivate ? '（日记属于私密内容，已跳过）' : '';
      setStorageMsg(
        `已导出 ${fragOk} 条随记、${diaryOk} 篇日记、${reportOk} 份报告到「${effectiveStorageDir}」${skippedDiary}`,
      );
    } finally {
      setExporting(false);
    }
  };

  const modKey = detectPlatform() === 'macos' ? '⌘' : 'Ctrl';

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
              { k: 'sources', icon: 'send', label: '推送源' },
              { k: 'schedule', icon: 'calendar', label: '报告计划' },
              { k: 'wechat', icon: 'inbox', label: '消息源' },
              { k: 'storage', icon: 'folder', label: '存储' },
              { k: 'theme', icon: 'palette', label: '外观' },
              { k: 'shortcuts', icon: 'keyboard', label: '快捷键' },
              { k: 'memory', icon: 'bulb', label: '长期记忆' },
              { k: 'diary', icon: 'book', label: '日记' },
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
                      按账号独立保存：每个用户配置自己的服务商与 Key，保存后同一账号在桌面端 / 移动端登录都会共享这套模型配置。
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

            {/* ================= 推送源 ================= */}
            {tab === 'sources' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">推送源</div>
                    <div className="sm-pane-sub">
                      配置飞书 / 钉钉 / 企业微信 / 邮箱的发送凭据；配置完成后再到「报告计划」里绑定到自动推送。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {pushMsg && <span className="st-saved">{pushMsg}</span>}
                    <button className="dk-btn ghost" onClick={() => api.getPushSettings().then(applyPush).catch(() => undefined)}>
                      重新读取
                    </button>
                    <button className="dk-btn" disabled={pushSaving} onClick={() => void savePushSources()}>
                      {pushSaving ? '保存中…' : '保存推送源'}
                    </button>
                  </div>
                </div>
                {pushErr && <div className="dk-error" style={{ marginBottom: 10 }}>{pushErr}</div>}

                <div className="sm-split">
                  <div className="sm-list">
                    {CHANNELS.map((ch) => {
                      const configured = pushChannelConfigured(ch.k);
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
                          <span className={'sm-dot' + (configured ? ' on' : '')} title={configured ? '已配置' : '未配置'} />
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

            {/* ================= 报告计划 ================= */}
            {tab === 'schedule' && (() => {
              const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
              const weeklyLabel = `每周${weekdays[Number(pushForm.weekly_day) % 7]}`;
              const pushDailyTime = pushForm.push_daily_time || '08:30';
              const pushWeeklyTime = pushForm.push_weekly_time || '17:30';
              const dailyTime = pushForm.daily_time || '08:00';
              const weeklyTime = pushForm.weekly_time || '17:00';
              return (
                <div className="sm-pane">
                  <div className="sm-pane-head">
                    <div>
                      <div className="sm-pane-title">报告计划</div>
                      <div className="sm-pane-sub">
                        平台内报告生成与外部推送时间相互独立：到点先生成报告，再按推送时间发送到绑定推送源。
                      </div>
                    </div>
                    <div className="sm-pane-actions">
                      {pushMsg && <span className="st-saved">{pushMsg}</span>}
                      <button
                        className="dk-btn ghost"
                        onClick={() => api.getPushSettings().then(applyPush).catch(() => undefined)}
                      >
                        重新读取
                      </button>
                      <button className="dk-btn" disabled={pushSaving} onClick={() => void savePushSchedule()}>
                        {pushSaving ? '保存中…' : '保存报告计划'}
                      </button>
                    </div>
                  </div>
                  {pushErr && <div className="dk-error" style={{ marginBottom: 10 }}>{pushErr}</div>}

                  <div className="plan-grid">
                    <section className="plan-card">
                      <div className="plan-card-h">
                        <span className="plan-num num-mono">01</span>
                        <div>
                          <b>平台内报告生成</b>
                          <span>只生成到拾穗平台内，不影响外部推送</span>
                        </div>
                      </div>
                      <div className="sm-schedule-row plan-row">
                        <span className="lab">
                          <Icon name="calendar" size={13} sw={1.8} />
                          日报
                        </span>
                        <span className="every">每天</span>
                        <input
                          type="time"
                          value={pushForm.daily_time || '08:00'}
                          onChange={(e) => patchPush('daily_time', e.target.value)}
                        />
                      </div>
                      <div className="plan-desc">
                        每天 {pushForm.daily_time || '08:00'} 自动生成前一天的日报（仅平台内，可在报告页手动重新生成）
                      </div>

                      <div className="sm-schedule-row plan-row">
                        <span className="lab">
                          <Icon name="chart" size={13} sw={1.8} />
                          周报
                        </span>
                        <span className="every">每周</span>
                        <select
                          value={pushForm.weekly_day || '5'}
                          onChange={(e) => patchPush('weekly_day', e.target.value)}
                        >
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
                          value={pushForm.weekly_time || '17:00'}
                          onChange={(e) => patchPush('weekly_time', e.target.value)}
                        />
                      </div>
                      <div className="plan-desc">
                        {weeklyLabel} {pushForm.weekly_time || '17:00'} 自动生成本周周报（仅平台内，可在报告页手动重新生成）
                      </div>

                      <div className="plan-divider" />

                      <div className="sm-schedule-row plan-row">
                        <span className="lab">
                          <Icon name="refresh" size={13} sw={1.8} />
                          重温生成
                        </span>
                        <input
                          type="time"
                          value={pushForm.review_time || '06:00'}
                          onChange={(e) => patchPush('review_time', e.target.value)}
                        />
                      </div>
                      <div className="plan-desc">
                        每天 {pushForm.review_time || '06:00'} 从昨天新增的知识/随想中精选 1–3 条「昨日重温」；周一回顾上周一至周日整周内容，由模型梳理成结构化要点与思考问题
                      </div>

                      <div className="plan-divider" />

                      <div className="sm-schedule-row plan-row">
                        <span className="lab">
                          <Icon name="sun" size={13} sw={1.8} />
                          今日小笺
                        </span>
                        <input
                          type="time"
                          value={pushForm.briefing_time || '07:00'}
                          onChange={(e) => patchPush('briefing_time', e.target.value)}
                        />
                      </div>
                      <div className="plan-desc">
                        每天 {pushForm.briefing_time || '07:00'} 综合近三日碎片、日程与待办生成今日小结、知识追问和陪伴提示；当天没有日程时展示在日历右侧
                      </div>
                    </section>

                    <section className={'plan-card' + (pushForm.auto ? ' on' : '')}>
                      <div className="plan-card-h">
                        <span className="plan-num num-mono">02</span>
                        <div>
                          <b>外部推送</b>
                          <span>按独立时间把已生成报告发送到绑定推送源</span>
                        </div>
                      </div>
                      <label className="sm-auto-row plan-auto">
                        <input
                          type="checkbox"
                          checked={pushForm.auto}
                          onChange={(e) => patchPush('auto', e.target.checked)}
                        />
                        <span>
                          <b>到点自动推送到外部渠道</b>
                          <i>推送时间独立于报告生成时间；关闭后只有报告页手动推送才会发送</i>
                        </span>
                      </label>
                      <div className={'plan-push-scope' + (pushForm.auto ? '' : ' off')}>
                        <div className="plan-push-scope-h">沿用的报告周期与独立推送时间</div>
                        <div className="sm-schedule-row plan-row">
                          <span className="plan-push-tag">日报</span>
                          <span className="plan-push-cycle">
                            每天 {dailyTime} 生成
                          </span>
                          <span className="plan-push-arrow">→</span>
                          <input
                            type="time"
                            value={pushDailyTime}
                            onChange={(e) => patchPush('push_daily_time', e.target.value)}
                          />
                          <span className="plan-push-cycle">推送昨日日报</span>
                        </div>
                        <div className="sm-schedule-row plan-row">
                          <span className="plan-push-tag">周报</span>
                          <span className="plan-push-cycle">
                            {weeklyLabel} {weeklyTime} 生成
                          </span>
                          <span className="plan-push-arrow">→</span>
                          <input
                            type="time"
                            value={pushWeeklyTime}
                            onChange={(e) => patchPush('push_weekly_time', e.target.value)}
                          />
                          <span className="plan-push-cycle">推送本周周报</span>
                        </div>
                        <div className="plan-desc">
                          {pushForm.auto
                            ? '沿用上方日报 / 周报生成周期，日报与周报的推送时间可分别设置；若推送时间早于生成时间，会在报告生成完成后补推'
                            : '自动推送已关闭，开启后按以上时间发送；当前只有报告页手动「推送到平台」才会发送'}
                        </div>
                      </div>

                      <div className="plan-bind-h">
                        绑定推送源 <span>仅已配置的源可勾选</span>
                      </div>
                      <div className="plan-bind-chips">
                        {CHANNELS.map((ch) => {
                          const configured = pushChannelConfigured(ch.k);
                          const enabled =
                            pushForm[
                              `${ch.k}_enabled` as 'feishu_enabled' | 'dingtalk_enabled' | 'wecom_enabled' | 'email_enabled'
                            ];
                          return (
                            <div
                              key={ch.k}
                              role="button"
                              tabIndex={configured ? 0 : -1}
                              className={
                                'plan-bind-chip' + (!configured ? ' disabled' : enabled ? ' on' : '')
                              }
                              title={
                                !configured
                                  ? '该推送源尚未配置，请先到「推送源」完成配置'
                                  : enabled
                                    ? '点击取消绑定'
                                    : '点击绑定该推送源'
                              }
                              onClick={() => {
                                if (!configured) return;
                                patchPush(
                                  `${ch.k}_enabled` as
                                    | 'feishu_enabled'
                                    | 'dingtalk_enabled'
                                    | 'wecom_enabled'
                                    | 'email_enabled',
                                  !enabled,
                                );
                              }}
                              onKeyDown={(e) => {
                                if (!configured) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  patchPush(
                                    `${ch.k}_enabled` as
                                      | 'feishu_enabled'
                                      | 'dingtalk_enabled'
                                      | 'wecom_enabled'
                                      | 'email_enabled',
                                    !enabled,
                                  );
                                }
                              }}
                            >
                              <span className="plan-bind-mark" aria-hidden>
                                {configured && enabled && <Icon name="check" size={10} sw={2.6} />}
                              </span>
                              <span>{ch.title}</span>
                              {!configured && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedCh(ch.k);
                                    setTab('sources');
                                  }}
                                >
                                  去配置
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  </div>
                </div>
              );
            })()}

            {/* ================= 微信消息源 ================= */}
            {tab === 'wechat' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">微信消息源</div>
                    <div className="sm-pane-sub">
                      绑定微信公众号回调（明文 XML + SHA1 验签）：测试号支持智能客服主动回执，个人订阅号用被动 XML 秒回确认；消息统一进入碎片并异步加工。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {wxMsg && <span className="st-saved">{wxMsg}</span>}
                    <button
                      className="dk-btn"
                      disabled={
                        wxSaving ||
                        wxLoading ||
                        (!!wxInfo &&
                          wxInfo.sandbox.is_owner === false &&
                          wxInfo.subscription.is_owner === false)
                      }
                      title={
                        wxInfo &&
                        wxInfo.sandbox.is_owner === false &&
                        wxInfo.subscription.is_owner === false
                          ? '只有消息源配置归属账号可以修改配置'
                          : ''
                      }
                      onClick={() => void saveWechat()}
                    >
                      {wxSaving ? '保存中…' : '保存消息源配置'}
                    </button>
                  </div>
                </div>
                {wxErr && <div className="dk-error" style={{ marginBottom: 10 }}>{wxErr}</div>}
                <div className="wx-grid">
                  {(['sandbox', 'subscription'] as const).map((ch) => {
                    const info = wxInfo?.[ch];
                    const form = wxForm[ch];
                    const isSandbox = ch === 'sandbox';
                    const bindings = info?.bindings || [];
                    const bindCode = wxBindCodes[ch];
                    const bindExpire = bindCode?.expires_at ? new Date(bindCode.expires_at) : null;
                    const bindExpireText =
                      bindExpire && !Number.isNaN(bindExpire.getTime())
                        ? `有效期至 ${bindExpire.toLocaleTimeString('zh-CN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : '10 分钟内有效';
                    return (
                      <section className={'wx-card' + (form.enabled ? ' on' : '')} key={ch}>
                        <div className="wx-card-h">
                          <div>
                            <b>{isSandbox ? '测试号' : '个人订阅号'}</b>
                            <span className="num-mono">{isSandbox ? 'SANDBOX' : 'SUBSCRIPTION'}</span>
                          </div>
                          <label className="wx-switch">
                            <input
                              type="checkbox"
                              checked={form.enabled}
                              onChange={(e) => patchWx(ch, 'enabled', e.target.checked)}
                            />
                            启用
                          </label>
                        </div>
                        <div className="wx-field">
                          <span>回调 URL</span>
                          <code>{info?.callback_url || '保存并配置公网地址后生成'}</code>
                        </div>
                        <label className="wx-field">
                          <span>AppID</span>
                          <input
                            spellCheck={false}
                            placeholder={isSandbox ? '测试号 appID' : '订阅号 AppID'}
                            value={form.app_id}
                            onChange={(e) => patchWx(ch, 'app_id', e.target.value)}
                          />
                        </label>
                        <label className="wx-field">
                          <span>AppSecret</span>
                          <input
                            type="password"
                            spellCheck={false}
                            placeholder={
                              info?.app_secret_set
                                ? `${info.app_secret_masked}（留空保持不变）`
                                : '微信后台 AppSecret'
                            }
                            value={form.app_secret}
                            onChange={(e) => patchWx(ch, 'app_secret', e.target.value)}
                          />
                        </label>
                        <label className="wx-field">
                          <span>Token</span>
                          <input
                            spellCheck={false}
                            placeholder={
                              info?.is_owner === false
                                ? '仅配置归属账号可查看和修改'
                                : isSandbox
                                  ? '如 grainever_sandbox'
                                  : '如 grainever_sub'
                            }
                            value={form.token}
                            onChange={(e) => patchWx(ch, 'token', e.target.value)}
                          />
                        </label>
                        <label className="wx-active-row">
                          <input
                            type="checkbox"
                            checked={form.allow_active_push}
                            onChange={(e) => patchWx(ch, 'allow_active_push', e.target.checked)}
                          />
                          <span>
                            <b>允许主动推送（客服消息）</b>
                            <i>
                              {isSandbox
                                ? '开启：先回 success，AI 加工完成后主动推送摘要 / 分类 / 标签。'
                                : '个人订阅号没有客服消息权限，建议关闭；关闭时同步回一条被动 XML 确认。'}
                            </i>
                          </span>
                        </label>
                        <div className="wx-bind-box">
                          <div className="wx-bind-head">
                            <span>
                              已绑定微信
                              {bindings.length > 0 && <em>{bindings.length}</em>}
                            </span>
                            <div className="wx-bind-actions">
                              <button
                                type="button"
                                className="dk-btn ghost"
                                disabled={!info?.enabled || !!wxBindBusy || wxLoading}
                                title={info?.enabled ? '' : '请先启用并保存消息源配置'}
                                onClick={() => void createBindCode(ch)}
                              >
                                {wxBindBusy === `code:${ch}`
                                  ? '生成中…'
                                  : bindCode
                                    ? '重新生成绑定码'
                                    : '生成绑定码'}
                              </button>
                              <button
                                type="button"
                                className="dk-btn ghost"
                                disabled={wxLoading || !!wxBindBusy}
                                onClick={() => void reloadWechat()}
                              >
                                {wxLoading ? '读取中…' : '重新读取'}
                              </button>
                            </div>
                          </div>
                          {bindings.length > 0 ? (
                            <div className="wx-bind-list">
                              {bindings.map((b) => (
                                <span className="wx-bind-item" key={b.id}>
                                  <span className="num-mono">{b.openid_masked}</span>
                                  <button
                                    type="button"
                                    disabled={!!wxBindBusy}
                                    onClick={() => void unbindWechat(b.id)}
                                  >
                                    {wxBindBusy === `del:${b.id}` ? '解绑中…' : '解绑'}
                                  </button>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div className="wx-bind-empty">
                              {info?.routing_mode === 'legacy'
                                ? '还没有任何微信绑定；此时未绑定发送者的消息暂由配置归属账号接收。'
                                : '当前账号还没有绑定微信。'}
                            </div>
                          )}
                          {bindCode && (
                            <div className="wx-bind-code-row">
                              <div>
                                用要绑定的微信给{isSandbox ? '测试号' : '个人订阅号'}发送：
                                <code>绑定 {bindCode.display_code || bindCode.code}</code>
                              </div>
                              <span>
                                {bindExpireText}，只能使用一次；当前绑定码只对「
                                {isSandbox ? '测试号' : '个人订阅号'}
                                」有效。发送后微信会回复绑定结果，绑定成功后点「重新读取」刷新列表。
                              </span>
                            </div>
                          )}
                        </div>
                        <div className="wx-foot">
                          配置归属账号：{info?.bind_user_id || '保存后自动关联当前登录账号'}
                          {info?.is_owner === false ? '（当前仅可查看，绑定微信不受影响）' : ''}
                        </div>
                      </section>
                    );
                  })}
                </div>
                <div className="wx-note">
                  提示：微信服务器要求公网 HTTPS 回调地址；如果当前显示的是 127.0.0.1，请先把服务部署到公网并配置 PUBLIC_BASE_URL。多用户路由按发送者 openid 查绑定表分发；还未有任何绑定微信时，兼容旧逻辑由配置归属账号接收。测试号需在微信后台开启「接收语音识别结果」，语音消息才能直接拿到转写文本。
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
                      管理本地 Markdown 导出目录、导出方式与系统启动，并查看各类数据实际存放位置。
                    </div>
                  </div>
                </div>
                {storageErr && <div className="dk-error" style={{ marginBottom: 10 }}>{storageErr}</div>}

                <div className="sm-storage-card storage-block">
                  <div className="sm-storage-h">
                    <Icon name="folder" size={15} sw={1.8} color="var(--pine)" />
                    本地 Markdown 导出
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
                    <span className="storage-tree-note">目录结构：根目录随记 · 日记/ · 报告/</span>
                  </div>

                  <div className="storage-divider" />
                  <div className="storage-subh">自动导出</div>
                  <div className="storage-options">
                    <label className="sm-auto-row storage-opt">
                      <input
                        type="checkbox"
                        checked={autoExport}
                        onChange={(e) => toggleAutoExport(e.target.checked)}
                      />
                      <span>
                        <b>新碎片自动保存为 Markdown</b>
                        <i>新碎片（含手机 / 宠物同步）会自动写入上面的目录，已导出的不会重复写；日记与报告请用下方手动导出</i>
                      </span>
                    </label>
                    <label className="sm-auto-row storage-opt">
                      <input
                        type="checkbox"
                        checked={exportPrivate}
                        onChange={(e) => toggleExportPrivate(e.target.checked)}
                      />
                      <span>
                        <b>同时导出私密内容</b>
                        <i>默认关闭：自动导出和手动导出都会跳过私密碎片与日记；开启后会写成明文 Markdown，请注意本机文件安全</i>
                      </span>
                    </label>
                  </div>

                  <div className="storage-divider" />
                  <div className="storage-export-row">
                    <div>
                      <div className="storage-subh">手动导出全部</div>
                      <p className="sf-note" style={{ margin: '4px 0 0' }}>
                        当前将导出{' '}
                        <b className="num-mono">
                          {
                            fragments.filter(
                              (f) =>
                                !f.deleted_at &&
                                f.status === 'done' &&
                                (exportPrivate || !f.is_private),
                            ).length
                          }
                        </b>{' '}
                        条碎片，以及日记与已生成的日报 / 周报
                        {exportPrivate ? '（包含私密碎片与日记）' : '（不含私密碎片与日记）'}；重复导出会覆盖同名文件。
                      </p>
                    </div>
                    <button
                      className="dk-btn"
                      disabled={exporting}
                      onClick={() => void exportAllNotes()}
                    >
                      {exporting ? '导出中…' : '导出全部到该目录'}
                    </button>
                  </div>
                  {storageMsg && <div className="sf-ok" style={{ marginTop: 2 }}>{storageMsg}</div>}
                </div>

                <div className="sm-storage-card storage-block">
                  <div className="sm-storage-h">
                    <Icon name="spark" size={15} sw={1.8} color="var(--ink-2)" />
                    系统启动
                  </div>
                  <label className="sm-auto-row storage-opt" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={autostart}
                      onChange={(e) => void toggleAutostart(e.target.checked)}
                    />
                    <span>
                      <b>开机自启</b>
                      <i>登录系统后在后台驻留托盘，不自动弹出主窗口；可按全局快捷键唤出宠物</i>
                    </span>
                  </label>
                </div>

                <div className="sm-storage-note storage-where">
                  <b>数据存放位置</b>
                  <div className="storage-where-grid">
                    <div>
                      <span>本地导出</span>
                      <em>{effectiveStorageDir || '未设置'}</em>
                    </div>
                    <div>
                      <span>离线缓存</span>
                      <em>系统应用数据目录中的 SQLite 缓存，用于断网浏览</em>
                    </div>
                    <div>
                      <span>结构化数据</span>
                      <em>服务端 PostgreSQL：碎片、日记、项目、日历、报告、长期记忆</em>
                    </div>
                    <div>
                      <span>附件文件</span>
                      <em>服务端对象存储 MinIO / S3：图片、语音等原文件</em>
                    </div>
                  </div>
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

            {/* ================= 快捷键 ================= */}
            {tab === 'shortcuts' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">快捷键</div>
                    <div className="sm-pane-sub">
                      桌面端常用键盘操作与录入栏行内指令；按键提示会随系统自动显示 ⌘ 或 Ctrl。
                    </div>
                  </div>
                </div>

                <div className="sm-storage-card shortcuts-card">
                  <div className="sm-storage-h">
                    <Icon name="keyboard" size={15} sw={1.8} color="var(--ink-2)" />
                    键盘快捷键
                    <span className="shortcut-edit-hint">点击「修改」后按下新组合键，Esc 取消</span>
                  </div>
                  {shortcutErr && <div className="dk-error" style={{ marginBottom: 8 }}>{shortcutErr}</div>}
                  {shortcutMsg && <div className="sf-ok" style={{ marginBottom: 8 }}>{shortcutMsg}</div>}
                  <div className="shortcut-list">
                    {SHORTCUT_ACTIONS.map((action) => {
                      const isRecording = recordingShortcut === action.id;
                      const tokens = shortcutTokens(shortcutMap[action.id], modKey);
                      return (
                        <div className="shortcut-row" key={action.id}>
                          <span className="shortcut-keys">
                            {isRecording ? (
                              <span className="shortcut-recording">请按下新快捷键…</span>
                            ) : (
                              tokens.map((k, i) => (
                                <span key={k + i}>
                                  {i > 0 && <em className="shortcut-plus">+</em>}
                                  <kbd>{k}</kbd>
                                </span>
                              ))
                            )}
                          </span>
                          <span className="shortcut-desc">
                            {action.label}
                            <i>{action.desc}</i>
                          </span>
                          <span className="shortcut-edit-actions">
                            {isRecording ? (
                              <button
                                type="button"
                                className="shortcut-edit-btn"
                                onClick={() => {
                                  setRecordingShortcut(null);
                                  setShortcutErr('');
                                }}
                              >
                                取消
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="shortcut-edit-btn"
                                onClick={() => {
                                  setRecordingShortcut(action.id);
                                  setShortcutErr('');
                                  setShortcutMsg('');
                                }}
                              >
                                修改
                              </button>
                            )}
                            <button
                              type="button"
                              className="shortcut-edit-btn ghost"
                              onClick={() => void resetShortcut(action.id)}
                            >
                              默认
                            </button>
                          </span>
                        </div>
                      );
                    })}
                    {[
                      { keys: ['Enter'], desc: '在录入栏发送碎片；Shift + Enter 换行（固定）' },
                      { keys: ['Esc'], desc: '关闭弹窗、设置、详情抽屉或命令面板（固定）' },
                    ].map((row) => (
                      <div className="shortcut-row fixed" key={row.desc}>
                        <span className="shortcut-keys">
                          {row.keys.map((k, i) => (
                            <span key={k + i}>
                              {i > 0 && <em className="shortcut-plus">+</em>}
                              <kbd>{k}</kbd>
                            </span>
                          ))}
                        </span>
                        <span className="shortcut-desc">{row.desc}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="sm-storage-card shortcuts-card">
                  <div className="sm-storage-h">
                    <Icon name="pen" size={15} sw={1.8} color="var(--ink-2)" />
                    录入栏行内指令
                  </div>
                  <div className="shortcut-list">
                    {[
                      { keys: ['/todo', '/proj', '/know', '/think'], desc: '指定碎片归属分类：待办 / 项目 / 知识 / 随想' },
                      { keys: ['/项目名'], desc: '直接归属到某个具体项目，例如 /GrainEver 今天的想法…；项目不存在会自动创建' },
                      { keys: ['/privacy', '/private', '/priv'], desc: '标记为私密内容，不调用 AI，归入隐私' },
                      { keys: ['#topic'], desc: '直接指定主题，例如 #读书笔记' },
                    ].map((row) => (
                      <div className="shortcut-row" key={row.desc}>
                        <span className="shortcut-keys">
                          {row.keys.map((k, i) => (
                            <span key={k + i}>
                              {i > 0 && <em className="shortcut-plus"> </em>}
                              <kbd>{k}</kbd>
                            </span>
                          ))}
                        </span>
                        <span className="shortcut-desc">{row.desc}</span>
                      </div>
                    ))}
                  </div>
                  <p className="sf-note" style={{ margin: '10px 0 0' }}>
                    行内指令写在碎片开头即可，例如：<code>/todo 明天下午三点给客户回电话</code> 或{' '}
                    <code>/GrainEver 今天关于同步架构的想法</code>；项目名不能与 todo、proj、think、private 等系统指令同词，敏感词规则命中时也会自动按私密处理。
                  </p>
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
                  <MiniSelect
                    value={memKind}
                    options={MEM_KINDS.map((m) => ({ value: m.k, label: m.label }))}
                    onChange={(v) => setMemKind(v as MemoryKind)}
                  />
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

            {/* ================= 日记 ================= */}
            {tab === 'diary' && (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">日记</div>
                    <div className="sm-pane-sub">
                      日记按天保存，使用隐私密码保护，标题和正文都会在服务端加密保存。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {diaryMsg && <span className="st-saved">{diaryMsg}</span>}
                  </div>
                </div>
                {diaryErr && <div className="dk-error" style={{ marginBottom: 10 }}>{diaryErr}</div>}
                <label className="sm-auto-row" style={{ marginTop: 4, marginBottom: 0 }}>
                  <input
                    type="checkbox"
                    checked={diaryEntry}
                    onChange={(e) => void changeDiaryEntry(e.target.checked)}
                  />
                  <span>
                    <b>在日历右侧显示日记入口</b>
                    <i>
                      关闭后，日历右侧不再显示「写日记」按钮，月视图也不再显示日记日期圆点；仍可从左侧「日记」进入。
                    </i>
                  </span>
                </label>
                <div className="sm-storage-note" style={{ marginTop: 16 }}>
                  <b>日记隐私保护：</b>
                  <ul>
                    <li>进入隐私（日记 / 私密碎片）时验证一次隐私密码，切换两者无需重复验证；</li>
                    <li>
                      {diaryPrivacyReady === false
                        ? '当前还没有设置隐私密码，首次进入日记页时会引导设置。'
                        : diaryPrivacyReady === true
                          ? '当前已设置隐私密码。'
                          : '正在检查隐私密码状态…'}
                    </li>
                    <li>所有日记标题和正文都会在服务端加密保存；离开隐私或重启应用后自动重新锁定。</li>
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
