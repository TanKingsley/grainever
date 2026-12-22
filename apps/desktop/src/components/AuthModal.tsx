import { useEffect, useRef, useState } from 'react';
import { api, detectPlatform, fileUrl, getApiBase, setApiBase, setDeviceId, setToken, type MeResponse } from '../lib/api';
import { cacheClear } from '../lib/db';
import { Icon } from './Icon';

/**
 * 账户弹窗：
 * - 未登录：验证码登录 / 账号密码登录
 * - 已登录：头像上传、昵称修改、设置/修改密码、设备与退出登录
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
  const [loginMode, setLoginMode] = useState<'otp' | 'password' | 'register'>('otp');
  const [target, setTarget] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [showServer, setShowServer] = useState(false);
  const [serverDraft, setServerDraft] = useState(getApiBase());
  const [serverBusy, setServerBusy] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [serverErr, setServerErr] = useState('');
  const [devCode, setDevCode] = useState('');
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);

  // 已登录：资料 / 密码表单
  const [displayName, setDisplayName] = useState(me?.user.display_name ?? '');
  const [savingName, setSavingName] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const avatarRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (devCode) codeRef.current?.focus();
  }, [devCode]);

  useEffect(() => {
    setDisplayName(me?.user.display_name ?? '');
  }, [me?.user.display_name]);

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

  const finishLogin = async (r: { token: string; device_id: string }) => {
    setToken(r.token);
    setDeviceId(r.device_id);
    await cacheClear();
    const info = await api.me().catch(() => null);
    if (info) onChanged(info);
    onClose();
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
        platform: detectPlatform(),
      });
      await finishLogin(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setVerifying(false);
    }
  };

  const loginWithPassword = async () => {
    const t = target.trim();
    if (!t || !password || verifying) return;
    setVerifying(true);
    setError('');
    try {
      const r = await api.loginPassword({
        target: t,
        password,
        device_name: '拾穗桌面端',
        platform: detectPlatform(),
      });
      await finishLogin(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setVerifying(false);
    }
  };

  const registerWithPassword = async () => {
    const t = target.trim();
    if (!t || !password || verifying) return;
    if (password.length < 6) {
      setError('密码至少 6 位');
      return;
    }
    if (password !== regConfirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setVerifying(true);
    setError('');
    try {
      const r = await api.registerPassword({
        target: t,
        password,
        device_name: '拾穗桌面端',
        platform: detectPlatform(),
      });
      await finishLogin(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : '注册失败');
    } finally {
      setVerifying(false);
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
      setShowServer(false);
      if (me) {
        setToken(null);
        setDeviceId(null);
        await cacheClear();
        window.dispatchEvent(new CustomEvent('grainever-logout'));
        onChanged(null);
        setServerMsg('服务器已切换，请重新登录');
      } else {
        setServerMsg(`已连接到 ${getApiBase()}`);
      }
      setError('');
      setNotice('');
    } catch (e) {
      setServerErr(e instanceof Error ? e.message : '无法连接该服务器');
    } finally {
      setServerBusy(false);
    }
  };

  const serverSection = (
    <div className="auth-server">
      <div className="auth-server-head">
        <span className="auth-label">服务器</span>
        <code className="auth-server-url">{getApiBase()}</code>
        <button
          type="button"
          className="auth-mini-btn ghost"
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
          <div className="auth-field">
            <input
              placeholder="https://api.example.com"
              value={serverDraft}
              onChange={(e) => setServerDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveServer();
                if (e.key === 'Escape') onClose();
              }}
            />
            <button className="dk-btn" disabled={serverBusy || !serverDraft.trim()} onClick={() => void saveServer()}>
              {serverBusy ? '检测中…' : '保存并测试'}
            </button>
          </div>
          {me && <div className="auth-inline-hint">切换服务器会退出当前账号，需要用新服务器上的账号重新登录。</div>}
        </>
      )}
      {serverMsg && <div className="auth-note ok">{serverMsg}</div>}
      {serverErr && <div className="auth-note err">{serverErr}</div>}
    </div>
  );

  const logout = async () => {
    setToken(null);
    setDeviceId(null);
    await cacheClear();
    // 通知登录门禁切回登录页（即使当前是 AUTH_REQUIRED=false 的本地模式）
    window.dispatchEvent(new CustomEvent('grainever-logout'));
    onChanged(null);
    onClose();
  };

  const refreshMe = async () => {
    const info = await api.me().catch(() => null);
    if (info) onChanged(info);
    return info;
  };

  const onPickAvatar = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || avatarBusy) return;
    if (!file.type.startsWith('image/')) {
      setProfileErr('请选择图片文件作为头像');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileErr('头像图片不能超过 5MB');
      return;
    }
    setAvatarBusy(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      const up = await api.uploadFile(file, file.name);
      const info = await api.updateProfile({ avatar_url: up.url });
      onChanged(info);
      setProfileMsg('头像已更新');
    } catch (err) {
      setProfileErr('头像上传失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async () => {
    if (!me?.user.avatar_url || avatarBusy) return;
    setAvatarBusy(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      const info = await api.updateProfile({ avatar_url: '' });
      onChanged(info);
      setProfileMsg('头像已移除');
    } catch (err) {
      setProfileErr('移除头像失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setAvatarBusy(false);
    }
  };

  const saveName = async () => {
    const name = displayName.trim();
    if (!name || savingName || name === (me?.user.display_name ?? '')) return;
    setSavingName(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      const info = await api.updateProfile({ display_name: name });
      onChanged(info);
      setProfileMsg('昵称已更新');
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : '昵称保存失败');
    } finally {
      setSavingName(false);
    }
  };

  const savePassword = async () => {
    if (pwBusy) return;
    if (newPw.length < 6) {
      setProfileErr('新密码至少 6 位');
      return;
    }
    if (newPw !== confirmPw) {
      setProfileErr('两次输入的新密码不一致');
      return;
    }
    if (me?.has_password && !curPw) {
      setProfileErr('请输入当前密码');
      return;
    }
    setPwBusy(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      await api.changePassword({
        ...(me?.has_password ? { current_password: curPw } : {}),
        new_password: newPw,
      });
      await refreshMe();
      setCurPw('');
      setNewPw('');
      setConfirmPw('');
      setProfileMsg(me?.has_password ? '密码已修改' : '密码已设置，下次可直接用密码登录');
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : '密码保存失败');
    } finally {
      setPwBusy(false);
    }
  };

  const avatar = me?.user.avatar_url ?? '';
  const accountLabel = me?.user.email || me?.user.phone || me?.user.display_name || me?.user.id || '';
  const initial = (me?.user.display_name || accountLabel || '拾').slice(0, 1).toUpperCase();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
        <div className="auth-head">
          <Icon name="spark" size={16} color="var(--pine)" />
          <span className="t">{me ? '账户设置' : '登录拾穗'}</span>
          <span className="x" onClick={onClose}>
            Esc
          </span>
        </div>

        {me ? (
          <div className="auth-body auth-account">
            <div className="auth-profile">
              <div className="auth-avatar">
                {avatar ? (
                  <img src={fileUrl(avatar)} alt="头像" />
                ) : (
                  <span>{initial}</span>
                )}
              </div>
              <div className="auth-profile-main">
                <b>{me.user.display_name || '未设置昵称'}</b>
                <span>{accountLabel}</span>
              </div>
              <input
                ref={avatarRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => void onPickAvatar(e)}
              />
              <div className="auth-avatar-ops">
                <button
                  className="auth-mini-btn"
                  disabled={avatarBusy}
                  onClick={() => avatarRef.current?.click()}
                >
                  {avatarBusy ? '上传中…' : avatar ? '更换头像' : '上传头像'}
                </button>
                {avatar && (
                  <button
                    className="auth-mini-btn ghost"
                    disabled={avatarBusy}
                    onClick={() => void removeAvatar()}
                  >
                    移除
                  </button>
                )}
              </div>
            </div>

            <div className="auth-section">
              <label className="auth-label">昵称</label>
              <div className="auth-field">
                <input
                  value={displayName}
                  maxLength={32}
                  placeholder="给自己起个名字"
                  onChange={(e) => setDisplayName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveName();
                  }}
                />
                <button
                  className="dk-btn"
                  disabled={
                    !displayName.trim() ||
                    savingName ||
                    displayName.trim() === (me.user.display_name ?? '')
                  }
                  onClick={() => void saveName()}
                >
                  {savingName ? '保存中…' : '保存'}
                </button>
              </div>
            </div>

            <div className="auth-section">
              <div className="auth-section-head">
                <label className="auth-label">{me.has_password ? '修改密码' : '设置密码'}</label>
                <span className="auth-inline-hint">
                  {me.has_password ? '修改后可用新密码登录' : '设置后支持账号 + 密码登录'}
                </span>
              </div>
              {me.has_password && (
                <div className="auth-field">
                  <input
                    type="password"
                    placeholder="当前密码"
                    autoComplete="current-password"
                    value={curPw}
                    onChange={(e) => setCurPw(e.target.value)}
                  />
                </div>
              )}
              <div className="auth-field">
                <input
                  type="password"
                  placeholder="新密码（至少 6 位）"
                  autoComplete="new-password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                />
              </div>
              <div className="auth-field">
                <input
                  type="password"
                  placeholder="确认新密码"
                  autoComplete="new-password"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void savePassword();
                  }}
                />
              </div>
              <div className="auth-actions">
                <button
                  className="dk-btn"
                  disabled={pwBusy || !newPw || !confirmPw || (me.has_password ? !curPw : false)}
                  onClick={() => void savePassword()}
                >
                  {pwBusy ? '保存中…' : me.has_password ? '修改密码' : '设置密码'}
                </button>
              </div>
            </div>

            {profileMsg && <div className="auth-note ok">{profileMsg}</div>}
            {profileErr && <div className="auth-note err">{profileErr}</div>}

            <div className="auth-section auth-meta">
              <div className="auth-row">
                <span className="k">账号</span>
                <span className="v">{accountLabel}</span>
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
            </div>
            {!me.auth_required && (
              <div className="auth-note">当前服务端未强制登录（AUTH_REQUIRED=false），未登录时使用开发账号的数据。</div>
            )}
            {serverSection}
            <div className="auth-actions auth-logout-row">
              <button className="dk-btn ghost" onClick={() => void logout()}>
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <div className="auth-body">
            <div className="auth-tabs">
              <span
                className={loginMode === 'otp' ? 'on' : ''}
                onClick={() => {
                  setLoginMode('otp');
                  setError('');
                  setNotice('');
                }}
              >
                验证码登录
              </span>
              <span
                className={loginMode === 'password' ? 'on' : ''}
                onClick={() => {
                  setLoginMode('password');
                  setError('');
                  setNotice('');
                }}
              >
                密码登录
              </span>
              <span
                className={loginMode === 'register' ? 'on' : ''}
                onClick={() => {
                  setLoginMode('register');
                  setError('');
                  setNotice('');
                }}
              >
                注册账号
              </span>
            </div>

            <label className="auth-label">邮箱或手机号</label>
            <div className="auth-field">
              <input
                autoFocus
                placeholder="you@example.com 或 手机号"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (loginMode === 'otp') void sendCode();
                    else if (loginMode === 'password') void loginWithPassword();
                    else void registerWithPassword();
                  }
                  if (e.key === 'Escape') onClose();
                }}
              />
              {loginMode === 'otp' ? (
                <button className="dk-btn" disabled={!target.trim() || sending} onClick={() => void sendCode()}>
                  {sending ? '发送中…' : '获取验证码'}
                </button>
              ) : null}
            </div>

            {loginMode === 'otp' ? (
              <>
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
                  <button
                    className="dk-btn"
                    disabled={!target.trim() || !code.trim() || verifying}
                    onClick={() => void verify()}
                  >
                    {verifying ? '登录中…' : '登录'}
                  </button>
                </div>
              </>
            ) : loginMode === 'password' ? (
              <>
                <label className="auth-label">密码</label>
                <div className="auth-field">
                  <input
                    type="password"
                    placeholder="输入密码"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void loginWithPassword();
                      if (e.key === 'Escape') onClose();
                    }}
                  />
                  <button
                    className="dk-btn"
                    disabled={!target.trim() || !password || verifying}
                    onClick={() => void loginWithPassword()}
                  >
                    {verifying ? '登录中…' : '登录'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <label className="auth-label">设置密码</label>
                <div className="auth-field">
                  <input
                    type="password"
                    placeholder="密码（至少 6 位）"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void registerWithPassword();
                      if (e.key === 'Escape') onClose();
                    }}
                  />
                </div>
                <label className="auth-label">确认密码</label>
                <div className="auth-field">
                  <input
                    type="password"
                    placeholder="再次输入密码"
                    autoComplete="new-password"
                    value={regConfirm}
                    onChange={(e) => setRegConfirm(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void registerWithPassword();
                      if (e.key === 'Escape') onClose();
                    }}
                  />
                  <button
                    className="dk-btn"
                    disabled={!target.trim() || !password || !regConfirm || verifying}
                    onClick={() => void registerWithPassword()}
                  >
                    {verifying ? '注册中…' : '注册并登录'}
                  </button>
                </div>
              </>
            )}

            {notice && <div className="auth-note ok">{notice}</div>}
            {error && <div className="auth-note err">{error}</div>}
            {serverSection}
            <div className="auth-note">
              登录后所有碎片、主题、报告、记忆与账户资料都按账号隔离；首次使用可直接注册账号，也可以先连接自己的服务器地址。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
