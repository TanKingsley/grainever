import { useEffect, useState } from 'react';
import { api, detectPlatform, getApiBase, setApiBase, setDeviceId, setToken } from '../lib/api';
import { cacheClear } from '../lib/db';
import { Icon } from './Icon';
import { Logo } from './ui';

export interface AuthStatus {
  auth_required: boolean;
  email_otp_enabled: boolean;
  sms_otp_enabled: boolean;
}

type Mode = 'password' | 'register' | 'email';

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
    if (status && !status.email_otp_enabled) {
      setErr('当前服务器尚未配置邮件发送（SMTP），请使用密码登录或注册');
      return;
    }
    setSending(true);
    setErr('');
    setNotice('');
    try {
      const r = await api.requestOtp(t);
      if (r.dev_code) {
        setCode(r.dev_code);
        setNotice('开发模式：验证码已自动填入');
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
      setErr(mode === 'email' ? '请输入邮箱地址' : '请输入邮箱或手机号');
      return;
    }
    setBusy(true);
    setErr('');
    setNotice('');
    try {
      if (mode === 'email') {
        if (!code.trim()) {
          setErr('请输入邮箱验证码');
          setBusy(false);
          return;
        }
        const r = await api.verifyOtp({
          target: t,
          code: code.trim(),
          device_name: '拾穗桌面端',
          platform: detectPlatform(),
        });
        await finishLogin(r);
      } else if (mode === 'register') {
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
          device_name: '拾穗桌面端',
          platform: detectPlatform(),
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

  const emailDisabled = !status?.email_otp_enabled;
  const title =
    mode === 'register' ? '创建你的账号' : mode === 'email' ? '用邮箱验证码登录' : '登录拾穗';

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

          <div className="login-tabs" role="tablist">
            {(
              [
                ['password', '密码登录'],
                ['register', '注册账号'],
                ['email', '邮箱验证码'],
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

          <form className="login-form" onSubmit={(e) => void submit(e)}>
            <label className="login-label">
              {mode === 'email' ? '邮箱地址' : '邮箱或手机号'}
            </label>
            <input
              className="login-input"
              autoFocus
              autoCapitalize="none"
              autoCorrect="off"
              placeholder={mode === 'email' ? 'you@example.com' : 'you@example.com 或手机号'}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy}
            />

            {mode === 'password' && (
              <>
                <label className="login-label">密码</label>
                <input
                  className="login-input"
                  type="password"
                  autoComplete="current-password"
                  placeholder="输入密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
              </>
            )}

            {mode === 'register' && (
              <>
                <label className="login-label">设置密码</label>
                <input
                  className="login-input"
                  type="password"
                  autoComplete="new-password"
                  placeholder="至少 6 位"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
                <label className="login-label">确认密码</label>
                <input
                  className="login-input"
                  type="password"
                  autoComplete="new-password"
                  placeholder="再次输入密码"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  disabled={busy}
                />
              </>
            )}

            {mode === 'email' && (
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
                    当前服务器尚未配置邮件发送（SMTP），请使用密码登录或注册。
                  </div>
                )}
              </>
            )}

            {err && <div className="login-msg err">{err}</div>}
            {notice && <div className="login-msg ok">{notice}</div>}

            <button type="submit" className="login-submit" disabled={busy}>
              {busy
                ? mode === 'register'
                  ? '注册中…'
                  : '请稍候…'
                : mode === 'register'
                  ? '注册并进入'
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
            登录后所有碎片、主题、报告与设置都按账号隔离；本地单用户服务（AUTH_REQUIRED=false）无需登录。
          </div>
        </section>
      </div>
    </div>
  );
}
