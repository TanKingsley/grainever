import { useEffect, useMemo, useState } from 'react';
import { CATS, type Fragment } from '@grainever/core';
import { api } from '../lib/api';
import { Icon } from './Icon';
import { fmtDate } from './ui';

const PRIVACY_RULES: { label: string; words: string[] }[] = [
  {
    label: '密码 / 凭证',
    words: ['密码', '口令', 'password', 'passcode', '验证码', 'api key', 'secret', '私钥', '密钥', 'token'],
  },
  {
    label: '财务信息',
    words: ['银行卡', '信用卡', '工资', '薪资', '余额', '转账', '支付宝', '微信支付', '支付密码', '发票', '税务', '公积金', '社保'],
  },
  {
    label: '身份证件',
    words: ['身份证', '护照', '驾驶证', '证件号', '手机号', '住址'],
  },
  {
    label: '医疗健康',
    words: ['病历', '诊断', '处方', '用药', '体检报告', '化验单', '过敏史', '医保'],
  },
];

const PROTECTED_SCOPES = [
  '不进入碎片',
  '不调用 AI 模型',
  '不生成语义向量',
  '不进入检索 / 问答',
  '不进入日报 / 周报 / 推送 / 分享',
  '不进入重温池',
];

const BOUNDARY_NOTES = [
  '隐私判断在本地完成，不经模型；标记发生在入库时，后台加工第一道闸门直接跳过模型与外部抓取',
  '事后设为私密时，会清理该碎片的向量、主题综述缓存、重温记录以及创建之后生成的历史报告',
  '取消私密后会回到碎片，但不会自动补跑之前跳过的 AI 加工与向量化',
  '启用私密之前已经发给外部模型的历史请求无法撤回，但之后不会再被新请求携带',
];

type LockPhase = 'loading' | 'setup' | 'locked' | 'unlocked' | 'error';

/**
 * 隐私页：进入需验证独立的隐私密码；私密碎片只在这里出现，不进入碎片、AI、检索与报告。
 */
export default function PrivacyView({
  fragments,
  onOpen,
  onChanged,
  unlocked,
  onLockNow,
}: {
  fragments: Fragment[];
  onOpen: (f: Fragment) => void;
  onChanged: () => void;
  unlocked?: boolean;
  onLockNow?: () => void;
}) {
  const [phase, setPhase] = useState<LockPhase>(() => (unlocked ? 'unlocked' : 'loading'));
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [lockBusy, setLockBusy] = useState(false);
  const [lockErr, setLockErr] = useState('');

  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const loadLockStatus = async () => {
    setPhase('loading');
    setLockErr('');
    try {
      const r = await api.privacyLockStatus();
      setPhase(r.configured ? 'locked' : 'setup');
    } catch (e) {
      setLockErr(e instanceof Error ? e.message : '无法获取隐私锁状态');
      setPhase('error');
    }
  };

  useEffect(() => {
    if (unlocked) {
      setPhase('unlocked');
      return;
    }
    void loadLockStatus();
  }, [unlocked]);

  const privates = useMemo(
    () =>
      fragments
        .filter((f) => f.is_private && !f.deleted_at)
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)),
    [fragments],
  );

  const submitLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockBusy) return;
    setLockErr('');
    if (phase === 'setup') {
      if (pw.length < 6) {
        setLockErr('隐私密码至少 6 位');
        return;
      }
      if (pw !== pw2) {
        setLockErr('两次输入的密码不一致');
        return;
      }
      setLockBusy(true);
      try {
        await api.setupPrivacyLock({ new_password: pw });
        setPw('');
        setPw2('');
        setPhase('unlocked');
      } catch (e2) {
        setLockErr(e2 instanceof Error ? e2.message : '设置隐私密码失败');
      } finally {
        setLockBusy(false);
      }
      return;
    }
    if (!pw) {
      setLockErr('请输入隐私密码');
      return;
    }
    setLockBusy(true);
    try {
      await api.verifyPrivacyLock(pw);
      setPw('');
      setPhase('unlocked');
    } catch (e2) {
      setLockErr(e2 instanceof Error ? e2.message : '解锁失败');
    } finally {
      setLockBusy(false);
    }
  };

  const lockNow = () => {
    setMsg('');
    setErr('');
    setPw('');
    setPw2('');
    setLockErr('');
    setConfirmId(null);
    if (onLockNow) onLockNow();
    else setPhase('locked');
  };

  const cancelPrivate = async (f: Fragment) => {
    if (busy) return;
    setBusy(f.id);
    setErr('');
    setMsg('');
    try {
      await api.updateFragment(f.id, { is_private: false, base_updated_at: f.updated_at });
      setConfirmId(null);
      setMsg('已取消私密：该碎片会回到时间线（不会自动补跑 AI 加工）');
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '取消私密失败');
    } finally {
      setBusy(null);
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
          <p>无法确认隐私密码状态：{lockErr || '请确认服务端已启动'}</p>
          <button type="button" className="privacy-lock-submit" onClick={() => void loadLockStatus()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (phase !== 'unlocked') {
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
              ? '首次使用隐私，请先设置一个独立的隐私密码（至少 6 位）。'
              : '输入隐私密码后查看和管理你的私密碎片。'}
          </p>
          <form className="privacy-lock-form" onSubmit={(e) => void submitLock(e)}>
            <input
              type="password"
              autoFocus
              autoComplete={setup ? 'new-password' : 'current-password'}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder={setup ? '设置隐私密码（至少 6 位）' : '输入隐私密码'}
              disabled={lockBusy}
            />
            {setup && (
              <input
                type="password"
                autoComplete="new-password"
                value={pw2}
                onChange={(e) => setPw2(e.target.value)}
                placeholder="再次输入确认"
                disabled={lockBusy}
              />
            )}
            {lockErr && <div className="privacy-lock-err">{lockErr}</div>}
            <button type="submit" className="privacy-lock-submit" disabled={lockBusy}>
              {lockBusy ? '验证中…' : setup ? '设置并进入' : '解锁'}
            </button>
          </form>
          <p className="privacy-lock-note">
            隐私密码独立于账户密码，仅保存在本地服务端；离开本页或重启应用后会自动重新锁定。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="privacy-page">
      {err && <div className="dk-error" style={{ marginBottom: 10 }}>{err}</div>}
      {msg && <div className="sf-ok" style={{ margin: '0 0 10px' }}>{msg}</div>}

      <section className="privacy-hero">
        <div className="privacy-hero-h">
          <span className="privacy-shield">
            <Icon name="lock" size={17} sw={1.8} />
          </span>
          <div className="privacy-hero-txt">
            <b>私密内容保护已启用</b>
            <span>本地规则 + 显式开关；命中后不调用任何模型，不生成派生数据，也不会出现在碎片里</span>
          </div>
          <span className="privacy-info">
            <span
              className="privacy-info-btn"
              tabIndex={0}
              role="button"
              aria-label="敏感词规则与保护边界"
            >
              <Icon name="info" size={15} sw={1.8} />
            </span>
            <div className="privacy-info-pop" role="tooltip">
              <div className="privacy-pop-h">敏感词规则</div>
              {PRIVACY_RULES.map((g) => (
                <div className="privacy-pop-rule" key={g.label}>
                  <span className="privacy-pop-label">{g.label}</span>
                  <span className="privacy-pop-words">{g.words.join(' · ')}</span>
                </div>
              ))}
              <div className="privacy-pop-note">
                也可在输入框使用 <code>/privacy</code>、<code>/private</code>、<code>/priv</code>{' '}
                前缀，或点击输入栏锁形按钮手动设为私密。
              </div>
              <div className="privacy-pop-h privacy-pop-h2">保护边界</div>
              <ul className="privacy-pop-list">
                {BOUNDARY_NOTES.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          </span>
          <span className="privacy-count">
            <b className="num-mono">{privates.length}</b> 条私密碎片
          </span>
          <button type="button" className="privacy-lock-now" onClick={lockNow} title="立即锁定隐私页">
            <Icon name="lock" size={12} sw={1.8} />
            锁定
          </button>
        </div>
        <div className="privacy-scope-grid">
          {PROTECTED_SCOPES.map((t) => (
            <span className="privacy-scope-chip" key={t}>
              <Icon name="check" size={10} sw={2.4} />
              {t}
            </span>
          ))}
        </div>
      </section>

      <section className="privacy-section privacy-card">
        <div className="privacy-section-h">
          <b>我的私密碎片</b>
          <span>{privates.length} 条</span>
        </div>
        {!privates.length ? (
          <div className="privacy-empty">
            还没有私密碎片。输入或复制敏感内容时命中规则，或在输入栏打开锁形按钮即可自动归入这里。
          </div>
        ) : (
          <div className="privacy-list">
            {privates.map((f) => {
              const cat = f.cat ?? 'think';
              const meta = (f.meta ?? {}) as Record<string, unknown>;
              const ruleHit = typeof meta.private_rule === 'string' ? meta.private_rule : '';
              const confirming = confirmId === f.id;
              return (
                <div className="privacy-item" key={f.id}>
                  <span
                    className="privacy-item-dot"
                    style={{ background: `var(--cat-${cat})` }}
                  />
                  <button
                    type="button"
                    className="privacy-item-main privacy-item-open"
                    onClick={() => onOpen(f)}
                    title="打开详情"
                  >
                    <div className="privacy-item-meta">
                      <span style={{ color: `var(--cat-${cat})` }}>
                        {CATS[cat]?.label ?? '随想'}
                      </span>
                      {f.topic && <em>#{f.topic}</em>}
                      {ruleHit && <span className="privacy-rule-hit">规则命中</span>}
                      <time className="num-mono">{fmtDate(f.created_at)}</time>
                    </div>
                    <div className="privacy-item-text">{f.summary || f.content || '（无内容）'}</div>
                  </button>
                  <button
                    className={'privacy-unlock' + (confirming ? ' confirm' : '')}
                    disabled={busy === f.id}
                    title={confirming ? '再次点击确认取消私密' : '取消该碎片的私密标记'}
                    onClick={() => {
                      if (!confirming) {
                        setConfirmId(f.id);
                        window.setTimeout(
                          () => setConfirmId((cur) => (cur === f.id ? null : cur)),
                          3000,
                        );
                      } else {
                        void cancelPrivate(f);
                      }
                    }}
                    onMouseLeave={() => {
                      if (confirming) setConfirmId(null);
                    }}
                  >
                    {busy === f.id ? '处理中…' : confirming ? '确认取消？' : '取消私密'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
