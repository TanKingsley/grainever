import { useEffect, useState } from 'react';
import { api, type PushChannel, type PushSettings } from '../../lib/api';
import { Icon, type IconName } from '../Icon';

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


const CHANNELS: { k: PushChannel; title: string; desc: string; icon: IconName; color: string; soft: string }[] = [
  { k: 'feishu', title: '飞书', desc: '自定义机器人 Webhook（卡片消息）', icon: 'send', color: '#3370FF', soft: '#E8EEFF' },
  { k: 'dingtalk', title: '钉钉', desc: '自定义机器人 Webhook（Markdown）', icon: 'send', color: '#1E90FF', soft: '#E5F2FF' },
  { k: 'wecom', title: '企业微信', desc: '群机器人 Webhook（Markdown）', icon: 'send', color: '#2F7A68', soft: '#E4F0EC' },
  { k: 'email', title: '邮箱', desc: 'SMTP 发送 HTML 版完整报告', icon: 'inbox', color: '#A8752C', soft: '#F5EDDD' },
];


/** 推送源与报告计划设置：共享表单状态，切换 Tab 时不丢未保存内容 */
export default function PushSettingsTab({
  mode,
  onGoSources,
}: {
  mode: 'sources' | 'schedule';
  onGoSources: () => void;
}) {
  const [pushInfo, setPushInfo] = useState<PushSettings | null>(null);
  const [pushForm, setPushForm] = useState<PushForm>(emptyPushForm);
  const [selectedCh, setSelectedCh] = useState<PushChannel>('feishu');
  const [pushSaving, setPushSaving] = useState(false);
  const [pushMsg, setPushMsg] = useState('');
  const [pushErr, setPushErr] = useState('');
  const [pushTesting, setPushTesting] = useState<
    Partial<Record<PushChannel, { testing: boolean; result?: { ok: boolean; detail: string } }>>
  >({});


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
  useEffect(() => {
    setPushMsg('');
    setPushErr('');
  }, [mode]);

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

  const chMeta = CHANNELS.find((c) => c.k === selectedCh)!;
  const chTest = pushTesting[selectedCh];


  useEffect(() => {
    api.getPushSettings().then(applyPush).catch(() => undefined);
  }, []);

  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
              const weeklyLabel = `每周${weekdays[Number(pushForm.weekly_day) % 7]}`;
              const pushDailyTime = pushForm.push_daily_time || '08:30';
              const pushWeeklyTime = pushForm.push_weekly_time || '17:30';
              const dailyTime = pushForm.daily_time || '08:00';
              const weeklyTime = pushForm.weekly_time || '17:00';

  return (
    <>
      {mode === 'sources' && (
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
      {mode === 'schedule' && (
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
                                    onGoSources();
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

      )}
    </>
  );
}
