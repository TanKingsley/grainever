import { useEffect, useState } from 'react';
import { api, clearPrivacyToken, setPrivacyToken } from '../lib/api';
import { Icon } from './Icon';

type LockPhase = 'loading' | 'setup' | 'locked' | 'error';

/** 隐私统一解锁门：日记与私密碎片共用一次验证 */
export default function PrivacyLockGate({ onUnlocked }: { onUnlocked: () => void }) {
  const [phase, setPhase] = useState<LockPhase>('loading');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = async () => {
    setPhase('loading');
    setErr('');
    try {
      const r = await api.privacyLockStatus();
      setPhase(r.configured ? 'locked' : 'setup');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '无法获取隐私锁状态');
      setPhase('error');
    }
  };

  useEffect(() => {
    clearPrivacyToken();
    void load();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr('');
    if (phase === 'setup') {
      if (pw.length < 6) {
        setErr('隐私密码至少 6 位');
        return;
      }
      if (pw !== pw2) {
        setErr('两次输入的密码不一致');
        return;
      }
      setBusy(true);
      try {
        const res = await api.setupPrivacyLock({ new_password: pw });
        if (res.privacy_token) setPrivacyToken(res.privacy_token);
        setPw('');
        setPw2('');
        onUnlocked();
      } catch (e2) {
        setErr(e2 instanceof Error ? e2.message : '设置隐私密码失败');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!pw) {
      setErr('请输入隐私密码');
      return;
    }
    setBusy(true);
    try {
      const res = await api.verifyPrivacyLock(pw);
      if (res.privacy_token) setPrivacyToken(res.privacy_token);
      setPw('');
      onUnlocked();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '解锁失败');
    } finally {
      setBusy(false);
    }
  };

  if (phase === 'loading') {
    return (
      <div className="privacy-lock-wrap">
        <div className="privacy-lock-card privacy-lock-loading">正在检查隐私锁…</div>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="privacy-lock-wrap">
        <div className="privacy-lock-card">
          <span className="privacy-lock-icon">
            <Icon name="lock" size={22} sw={1.7} />
          </span>
          <h2>隐私暂时无法打开</h2>
          <p>无法确认隐私密码状态：{err || '请确认服务端已启动'}</p>
          <button type="button" className="privacy-lock-submit" onClick={() => void load()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  const setup = phase === 'setup';
  return (
    <div className="privacy-lock-wrap">
      <div className="privacy-lock-card">
        <span className="privacy-lock-icon">
          <Icon name="lock" size={22} sw={1.7} />
        </span>
        <h2>{setup ? '设置隐私密码' : '隐私已锁定'}</h2>
        <p>
          {setup
            ? '首次使用隐私，请先设置一个独立的隐私密码（至少 6 位），用于保护日记与私密碎片。'
            : '输入隐私密码后查看日记与私密碎片。'}
        </p>
        <form className="privacy-lock-form" onSubmit={(e) => void submit(e)}>
          <input
            type="password"
            autoFocus
            autoComplete={setup ? 'new-password' : 'current-password'}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder={setup ? '设置隐私密码（至少 6 位）' : '输入隐私密码'}
            disabled={busy}
          />
          {setup && (
            <input
              type="password"
              autoComplete="new-password"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              placeholder="再次输入确认"
              disabled={busy}
            />
          )}
          {err && <div className="privacy-lock-err">{err}</div>}
          <button type="submit" className="privacy-lock-submit" disabled={busy}>
            {busy ? '验证中…' : setup ? '设置并进入' : '解锁'}
          </button>
        </form>
        <p className="privacy-lock-note">
          隐私密码独立于账户密码；离开隐私或重启应用后会自动重新锁定。
        </p>
      </div>
    </div>
  );
}
