import { useEffect, useMemo, useState } from 'react';
import { api, type AiCap, type AiSettings, type CapTestResult, type EmbeddingStatus } from '../../lib/api';
import { Icon, type IconName } from '../Icon';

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

type AiForm = Record<AiCap, { base: string; model: string; key: string }>;
const emptyAiForm: AiForm = {
  chat: { base: '', model: '', key: '' },
  embed: { base: '', model: '', key: '' },
  asr: { base: '', model: '', key: '' },
  vision: { base: '', model: '', key: '' },
};



/** AI 模型设置：四类能力独立配置、测试与向量补全 */
export default function AiSettingsTab({
  onSaved,
  onActiveChange,
}: {
  onSaved: () => void;
  onActiveChange?: (llm: boolean) => void;
}) {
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
  const [embedStatus, setEmbedStatus] = useState<EmbeddingStatus | null>(null);
  const [retranscribeBusy, setRetranscribeBusy] = useState(false);
  const [retranscribeMsg, setRetranscribeMsg] = useState('');


    const applyAi = (s: AiSettings) => {
    const f: AiForm = { ...emptyAiForm };
    for (const c of CAPS) f[c.k] = { base: s.providers[c.k].base ?? '', model: s.providers[c.k].model ?? '', key: '' };
    setAiInfo(s);
    setAiForm(f);
    setAiBaseline(JSON.stringify(f));
  };


  const loadEmbedStatus = async () => {
    try {
      setEmbedStatus(await api.embeddingsStatus());
    } catch {
      setEmbedStatus(null);
    }
  };

  const loadAi = async () => {
    setAiLoading(true);
    try {
      applyAi(await api.getAiSettings());
      setAiErr('');
      await loadEmbedStatus();
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : '加载失败');
    } finally {
      setAiLoading(false);
    }
  };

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
      setBackfillMsg('');
      await loadEmbedStatus();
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

  const retranscribeVoice = async () => {
    if (retranscribeBusy) return;
    setRetranscribeBusy(true);
    setRetranscribeMsg('');
    try {
      const r = await api.retranscribeVoice();
      setRetranscribeMsg(
        r.queued > 0 ? `已加入后台重转写队列：${r.queued} 条语音` : '没有需要重新转写的历史占位语音',
      );
    } catch (e) {
      setRetranscribeMsg(e instanceof Error ? e.message : '发起重转写失败');
    } finally {
      setRetranscribeBusy(false);
    }
  };

  const backfill = async () => {
    if (backfillBusy) return;
    setBackfillBusy(true);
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
          prev ? { ...prev, embedded: prev.embedded + r.embedded, pending: r.remaining, stale: r.stale } : prev,
        );
        if (r.embedded === 0) break;
      }
      const final = await api.embeddingsStatus().catch(() => null);
      if (final) setEmbedStatus(final);
      if (remaining > 0) {
        setBackfillMsg(
          `已生成 ${embeddedTotal} 条向量，仍有 ${remaining} 条未完成${failedTotal > 0 ? `（失败 ${failedTotal} 条）` : ''}，可稍后重试`,
        );
      } else {
        setBackfillMsg(`完成：本次生成 ${embeddedTotal} 条向量${failedTotal > 0 ? `，失败 ${failedTotal} 条` : ''}`);
      }
    } catch (e) {
      setBackfillMsg(e instanceof Error ? e.message : '补全失败');
    } finally {
      setBackfillBusy(false);
    }
  };



  useEffect(() => {
    void loadAi();
  }, []);

  useEffect(() => {
    onActiveChange?.(!!aiInfo?.active.llm);
  }, [aiInfo?.active.llm, onActiveChange]);

  const capMeta = CAPS.find((c) => c.k === selectedCap)!;
  const capP = aiInfo?.providers[selectedCap];
  const capActive = !!aiInfo?.active[capMeta.activeKey];
  const capTest = capTests[selectedCap];

  return (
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

                      {selectedCap === 'asr' && (
                        <div className="st-embed-foot">
                          <button
                            className="st-ghost-btn"
                            disabled={retranscribeBusy || !capActive}
                            title={!capActive ? '请先配置 ASR 模型并保存' : ''}
                            onClick={() => void retranscribeVoice()}
                          >
                            {retranscribeBusy ? '处理中…' : '重新转写历史占位语音'}
                          </button>
                          {retranscribeMsg && <span className="st-foot-msg">{retranscribeMsg}</span>}
                        </div>
                      )}

                      {selectedCap === 'embed' && (
                        <div className="st-embed-foot" style={{ flexWrap: 'wrap' }}>
                          <button
                            className="st-ghost-btn"
                            disabled={backfillBusy || !capActive}
                            title={!capActive ? '请先配置 Embedding 模型并保存' : ''}
                            onClick={() => void backfill()}
                          >
                            {backfillBusy ? '处理中…' : '补全 / 重建历史碎片向量'}
                          </button>
                          {embedStatus && (
                            <span className="st-foot-msg">
                              {!embedStatus.configured
                                ? '保存 Embedding 配置后可用'
                                : embedStatus.stale > 0
                                  ? `当前模型「${embedStatus.model}」：已向量化 ${embedStatus.embedded}/${embedStatus.total} 条，检测到 ${embedStatus.stale} 条旧模型向量需重建`
                                  : `当前模型「${embedStatus.model}」：已向量化 ${embedStatus.embedded}/${embedStatus.total} 条${embedStatus.pending > 0 ? `，待补全 ${embedStatus.pending} 条` : '，已全部就绪'}${embedStatus.backend === 'pgvector' ? '（pgvector 索引）' : ''}`}
                            </span>
                          )}
                          {backfillMsg && <span className="st-foot-msg">{backfillMsg}</span>}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
  );
}
