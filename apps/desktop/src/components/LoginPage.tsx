import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { api, detectPlatform, extractInviteToken, getApiBase, getDeviceId, setApiBase, setDeviceId, setToken } from '../lib/api';
import { cacheClear } from '../lib/db';
import { Icon } from './Icon';
import { Logo } from './ui';

export interface AuthStatus {
  auth_required: boolean;
  email_otp_enabled: boolean;
  sms_otp_enabled: boolean;
  dev_mode?: boolean;
}

type Mode = 'password' | 'register' | 'reset';

function PasswordInput({
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="login-password">
      <input
        className="login-input login-input-password"
        type={visible ? 'text' : 'password'}
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
      <button
        type="button"
        className="login-eye"
        tabIndex={-1}
        aria-label={visible ? '隐藏密码' : '显示密码'}
        title={visible ? '隐藏密码' : '显示密码'}
        onClick={() => setVisible((v) => !v)}
      >
        <Icon name={visible ? 'eye-off' : 'eye'} size={15} sw={1.7} />
      </button>
    </div>
  );
}

/**
 * 公网模式下的全屏登录 / 欢迎页：
 * 密码登录、密码注册、邮箱验证码登录，以及服务器地址配置。
 */
export default function LoginPage({
  status,
  initialError,
  onLoggedIn,
  onServerChanged,
  onSkipLocal,
}: {
  status: AuthStatus | null;
  initialError?: string;
  onLoggedIn: () => void;
  onServerChanged: () => void | Promise<void>;
  onSkipLocal?: () => void;
}) {
  const [mode, setMode] = useState<Mode>('password');
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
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
    const t = window.setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  useEffect(() => {
    // 切换到需要登录的服务器后，重新同步状态时清理旧提示
    setServerDraft(getApiBase());
  }, [status]);

  const finishLogin = async (r: { token: string; device_id?: string }) => {
    setToken(r.token);
    if (r.device_id) setDeviceId(r.device_id);
    await cacheClear();
    onLoggedIn();
  };

  const sendCode = async () => {
    const t = target.trim();
    if (!t || sending || cooldown > 0) return;
    if (status && !status.email_otp_enabled && !status.dev_mode) {
      setErr('当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱重置密码');
      return;
    }
    setSending(true);
    setErr('');
    setNotice('');
    try {
      const r = await api.requestPasswordReset(t);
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

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const t = target.trim();
    if (!t) {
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
          setBusy(false);
          return;
        }
        if (password.length < 6) {
          setErr('新密码至少 6 位');
          setBusy(false);
          return;
        }
        if (password !== confirmPw) {
          setErr('两次输入的新密码不一致');
          setBusy(false);
          return;
        }
        await api.confirmPasswordReset({
          target: t,
          code: code.trim(),
          new_password: password,
        });
        setMode('password');
        setPassword('');
        setConfirmPw('');
        setCode('');
        setCooldown(0);
        setNotice('密码已重置，请使用新密码登录');
      } else if (mode === 'register') {
        const inviteToken = extractInviteToken(inviteInput);
        if (!inviteToken) {
          setErr('请输入邀请码或邀请链接');
          setBusy(false);
          return;
        }
        if (password.length < 6) {
          setErr('密码至少 6 位');
          setBusy(false);
          return;
        }
        if (password !== confirmPw) {
          setErr('两次输入的密码不一致');
          setBusy(false);
          return;
        }
        const r = await api.registerPassword({
          target: t,
          password,
          invite_token: inviteToken,
          device_name: '拾穗桌面端',
          platform: detectPlatform(),
          device_id: getDeviceId() ?? undefined,
        });
        await finishLogin(r);
      } else {
        if (!password) {
          setErr('请输入密码');
          setBusy(false);
          return;
        }
        const r = await api.loginPassword({
          target: t,
          password,
          device_name: '拾穗桌面端',
          platform: detectPlatform(),
          device_id: getDeviceId() ?? undefined,
        });
        await finishLogin(r);
      }
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '操作失败');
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
      const v = serverDraft.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(v)) {
        throw new Error('服务器地址需要以 http:// 或 https:// 开头');
      }
      const res = await fetch(v + '/health');
      if (!res.ok) throw new Error(`服务器健康检查失败（${res.status}）`);
      setApiBase(v);
      setServerDraft(getApiBase());
      setServerMsg(`已连接到 ${getApiBase()}`);
      setShowServer(false);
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
  const title =
    mode === 'register' ? '创建你的账号' : mode === 'reset' ? '找回密码' : '登录拾穗';
  const siteUrl = (() => {
    try {
      return new URL(getApiBase()).origin;
    } catch {
      return 'https://grainever.huggingbe.cn';
    }
  })();
  const openSite = () => {
    void invoke('open_external_url', { url: siteUrl }).catch(() => {
      window.open(siteUrl, '_blank', 'noopener,noreferrer');
    });
  };

  return (
    <div className="login-page">
      <div className="login-shell">
        <section className="login-brand">
          <div className="login-brand-logo">
            <Logo size={46} />
            <div>
              <div className="login-brand-name">拾穗</div>
              <div className="login-brand-sub">GrainEver</div>
            </div>
          </div>
          <h1>把随手丢下的碎片，<br />沉淀成随时可取的记忆。</h1>
          <p className="login-brand-desc">
            语音、文字、图片、链接与微信消息统一收进你的云端碎片库，由 AI 归类、串联主题，并在合适的时候再次被看见。
          </p>
          <ul className="login-features">
            <li><Icon name="spark" size={15} sw={1.7} /> AI 自动归类、摘要与主题综述</li>
            <li><Icon name="search" size={15} sw={1.7} /> 关键词 + 语义检索问答</li>
            <li><Icon name="chart" size={15} sw={1.7} /> 日报 / 周报、重温与外部推送</li>
            <li><Icon name="lock" size={15} sw={1.7} /> 私密内容本地规则拦截，不进入 AI</li>
          </ul>
          <div className="login-brand-foot">桌面端 · 移动端 · 微信消息源 · 同一账号同步</div>
        </section>

        <section className="login-card">
          <div className="login-card-head">
            <div>
              <div className="login-kicker">WELCOME BACK</div>
              <h2>{title}</h2>
            </div>
            <span className="login-server-badge" title={getApiBase()}>
              <Icon name="link" size={12} sw={1.8} />
              {(() => {
                try {
                  return new URL(getApiBase()).host;
                } catch {
                  return getApiBase();
                }
              })()}
            </span>
          </div>

          {mode === 'reset' ? (
            <button
              type="button"
              className="login-back"
              onClick={() => {
                setMode('password');
                setErr('');
                setNotice('');
                setCode('');
                setCooldown(0);
              }}
            >
              ← 返回密码登录
            </button>
          ) : (
            <div className="login-tabs" role="tablist">
              {(
                [
                  ['password', '密码登录'],
                  ['register', '注册账号'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={mode === k}
                  className={'login-tab' + (mode === k ? ' on' : '')}
                  onClick={() => {
                    setMode(k);
                    setErr('');
                    setNotice('');
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <form className="login-form" onSubmit={(e) => void submit(e)}>
            <label className="login-label">
              {mode === 'reset' || mode === 'register'
                ? '邮箱地址'
                : '邮箱、手机号或用户名'}
            </label>
            <input
              className="login-input"
              autoFocus
              autoCapitalize="none"
              autoCorrect="off"
              placeholder={mode === 'reset' || mode === 'register' ? 'you@example.com' : '邮箱 / 手机号 / 用户名'}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy}
            />

            {mode === 'password' && (
              <>
                <label className="login-label">密码</label>
                <PasswordInput
                  autoComplete="current-password"
                  placeholder="输入密码"
                  value={password}
                  onChange={setPassword}
                  disabled={busy}
                />
                <div className="login-forgot-row">
                  <button
                    type="button"
                    className="login-forgot"
                    onClick={() => {
                      setMode('reset');
                      setPassword('');
                      setConfirmPw('');
                      setCode('');
                      setErr('');
                      setNotice('');
                    }}
                  >
                    忘记密码？
                  </button>
                </div>
              </>
            )}

            {mode === 'register' && (
              <>
                <label className="login-label">邀请码 / 邀请链接</label>
                <input
                  className="login-input"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="粘贴邀请邮件中的链接或邀请码"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  disabled={busy}
                />
                <label className="login-label">设置密码</label>
                <PasswordInput
                  autoComplete="new-password"
                  placeholder="至少 6 位"
                  value={password}
                  onChange={setPassword}
                  disabled={busy}
                />
                <label className="login-label">确认密码</label>
                <PasswordInput
                  autoComplete="new-password"
                  placeholder="再次输入密码"
                  value={confirmPw}
                  onChange={setConfirmPw}
                  disabled={busy}
                />
                <div className="login-hint">
                  当前采用邀请制注册：请向已有用户索取邀请，或直接打开邀请邮件中的网页完成注册。
                </div>
              </>
            )}

            {mode === 'reset' && (
              <>
                <label className="login-label">邮箱验证码</label>
                <div className="login-code-row">
                  <input
                    className="login-input"
                    inputMode="numeric"
                    placeholder="6 位验证码"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="login-code-btn"
                    disabled={sending || cooldown > 0 || !target.trim() || emailDisabled || busy}
                    onClick={() => void sendCode()}
                  >
                    {sending ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重试` : '获取验证码'}
                  </button>
                </div>
                {emailDisabled && (
                  <div className="login-hint">
                    当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱找回密码，请联系管理员配置。
                  </div>
                )}
                <label className="login-label">新密码</label>
                <PasswordInput
                  autoComplete="new-password"
                  placeholder="至少 6 位"
                  value={password}
                  onChange={setPassword}
                  disabled={busy}
                />
                <label className="login-label">确认新密码</label>
                <PasswordInput
                  autoComplete="new-password"
                  placeholder="再次输入新密码"
                  value={confirmPw}
                  onChange={setConfirmPw}
                  disabled={busy}
                />
              </>
            )}

            {err && <div className="login-msg err">{err}</div>}
            {notice && <div className="login-msg ok">{notice}</div>}

            <button type="submit" className="login-submit" disabled={busy}>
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
            </button>
          </form>

          <div className="login-server">
            <div className="login-server-head">
              <span className="login-label">服务器</span>
              <code className="login-server-url">{getApiBase()}</code>
              <button
                type="button"
                className="login-server-edit"
                onClick={() => {
                  setShowServer((v) => !v);
                  setServerDraft(getApiBase());
                  setServerErr('');
                }}
              >
                {showServer ? '收起' : '修改'}
              </button>
            </div>
            {showServer && (
              <>
                <div className="login-code-row">
                  <input
                    className="login-input"
                    placeholder="https://api.example.com"
                    value={serverDraft}
                    onChange={(e) => setServerDraft(e.target.value)}
                    disabled={serverBusy}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void saveServer();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="login-code-btn"
                    disabled={serverBusy || !serverDraft.trim()}
                    onClick={() => void saveServer()}
                  >
                    {serverBusy ? '检测中…' : '保存并测试'}
                  </button>
                </div>
                {serverMsg && <div className="login-msg ok">{serverMsg}</div>}
                {serverErr && <div className="login-msg err">{serverErr}</div>}
              </>
            )}
          </div>

          {status && !status.auth_required && onSkipLocal && (
            <button type="button" className="login-skip" onClick={onSkipLocal}>
              不登录，继续以本地单用户模式使用
            </button>
          )}

          <div className="login-foot">
            <span>登录后所有碎片、主题、报告与设置都按账号隔离；本地单用户服务（AUTH_REQUIRED=false）无需登录。</span>
            <button type="button" className="login-site-link" onClick={openSite}>
              <Icon name="link" size={11} sw={1.8} />
              访问官网 · 下载客户端
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
