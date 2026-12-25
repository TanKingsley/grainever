import { useEffect, useState } from 'react';
import { api, type WechatBindCode, type WechatSettings } from '../../lib/api';

type WxChannelForm = {
  enabled: boolean;
  app_id: string;
  app_secret: string;
  token: string;
  allow_active_push: boolean;
};

/** 微信消息源设置：通道配置、配置归属保护、多用户绑定码管理 */
export default function WeChatSettingsTab() {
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
          allow_active_push: false,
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
  }, []);

  return (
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
                            {!isSandbox && <span className="wx-mode-tag">仅被动回复</span>}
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
                        <label className={'wx-active-row' + (!isSandbox ? ' disabled' : '')}>
                          <input
                            type="checkbox"
                            checked={isSandbox ? form.allow_active_push : false}
                            disabled={!isSandbox}
                            onChange={(e) => patchWx(ch, 'allow_active_push', e.target.checked)}
                          />
                          <span>
                            <b>允许主动推送（客服消息）</b>
                            <i>
                              {isSandbox
                                ? '开启：先回 success，AI 加工完成后主动推送摘要 / 分类 / 标签；关闭时回到被动 XML 回复。'
                                : '个人订阅号没有客服消息 / 模板消息权限，固定为被动回复，不会开启主动推送。'}
                            </i>
                          </span>
                        </label>
                        <div className="wx-cap-note">
                          {isSandbox ? (
                            <>
                              测试号：支持客服消息主动回执；语音转写需在测试号后台开启「接收语音识别结果」；管理员本人微信若无法私信，请用另一个微信关注并发送绑定码。
                            </>
                          ) : (
                            <>
                              个人订阅号限制：没有客服消息与模板消息权限，AI 整理结果只在桌面端显示；语音消息无法获取微信转写结果；管理员微信不能给自己发私信，请用另一个微信关注后发送绑定码；绑定码只对「个人订阅号」通道有效。
                            </>
                          )}
                        </div>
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
  );
}
