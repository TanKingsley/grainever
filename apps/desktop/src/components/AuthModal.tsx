import { useEffect, useRef, useState } from 'react';
import { api, getToken, setDeviceId, setToken, type MeResponse } from '../lib/api';
import { cacheClear } from '../lib/db';
import { Icon } from './Icon';

/**
 * 账户登录弹窗：邮箱 / 手机号验证码登录（开发模式下验证码直接回显）
 * 登录状态存在 localStorage 的 token 里，退出时清空本地缓存。
 */
export default function AuthModal({
  me,
  onClose,
  onChanged,
}: {
  me: MeResponse | null;
  onClose: () => void;
  onChanged: (me: MeResponse | null) => void;
}) {
  const [target, setTarget] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState('');
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (devCode) codeRef.current?.focus();
  }, [devCode]);

  const sendCode = async () => {
    const t = target.trim();
    if (!t || sending) return;
    setSending(true);
    setError('');
    setNotice('');
    try {
      const r = await api.requestOtp(t);
      if (r.dev_code) {
        setDevCode(r.dev_code);
        setCode(r.dev_code);
        setNotice('开发模式：验证码已自动填入');
      } else {
        setNotice('验证码已发送，请查收');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const verify = async () => {
    const t = target.trim();
    const c = code.trim();
    if (!t || !c || verifying) return;
    setVerifying(true);
    setError('');
    try {
      const r = await api.verifyOtp({
        target: t,
        code: c,
        device_name: '拾穗桌面端',
        platform: 'macos',
      });
      setToken(r.token);
      setDeviceId(r.device_id);
      await cacheClear();
      const info = await api.me().catch(() => null);
      if (info) onChanged(info);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setVerifying(false);
    }
  };

  const logout = async () => {
    setToken(null);
    setDeviceId(null);
    await cacheClear();
    onChanged(null);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
        <div className="auth-head">
          <Icon name="spark" size={16} color="#33604F" />
          <span className="t">{me ? '账户' : '登录拾穗'}</span>
          <span className="x" onClick={onClose}>
            Esc
          </span>
        </div>

        {me ? (
          <div className="auth-body">
            <div className="auth-row">
              <span className="k">账号</span>
              <span className="v">{me.user.email || me.user.phone || me.user.display_name || me.user.id}</span>
            </div>
            <div className="auth-row">
              <span className="k">昵称</span>
              <span className="v">{me.user.display_name || '—'}</span>
            </div>
            <div className="auth-row">
              <span className="k">设备</span>
              <span className="v">
                {me.devices.map((d) => (
                  <span key={d.id} className="tag" style={{ marginRight: 6 }}>
                    {d.name} · {d.platform}
                  </span>
                ))}
              </span>
            </div>
            {!me.auth_required && (
              <div className="auth-note">当前服务端未强制登录（AUTH_REQUIRED=false），未登录时使用开发账号的数据。</div>
            )}
            <div className="auth-actions">
              <button className="dk-btn ghost" onClick={() => void logout()}>
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <div className="auth-body">
            <label className="auth-label">邮箱或手机号</label>
            <div className="auth-field">
              <input
                autoFocus
                placeholder="you@example.com 或 手机号"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void sendCode();
                  if (e.key === 'Escape') onClose();
                }}
              />
              <button className="dk-btn" disabled={!target.trim() || sending} onClick={() => void sendCode()}>
                {sending ? '发送中…' : '获取验证码'}
              </button>
            </div>

            <label className="auth-label">验证码</label>
            <div className="auth-field">
              <input
                ref={codeRef}
                placeholder="6 位验证码"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void verify();
                  if (e.key === 'Escape') onClose();
                }}
              />
              <button className="dk-btn" disabled={!target.trim() || !code.trim() || verifying} onClick={() => void verify()}>
                {verifying ? '登录中…' : '登录'}
              </button>
            </div>

            {notice && <div className="auth-note ok">{notice}</div>}
            {error && <div className="auth-note err">{error}</div>}
            <div className="auth-note">
              登录后数据按账号隔离；开发模式（AUTH_DEV_MODE=true）下验证码直接回显，上线前需对接短信 / 邮件通道。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
