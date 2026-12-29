import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import Constants from 'expo-constants';
import {
  api,
  extractInviteToken,
  type AuthStatus,
  type MeResponse,
  getApiBase,
  loadToken,
  setApiBase,
  setToken,
  testServer,
} from '../api';
import { T, type FontChoice, type ThemeChoice } from '../theme';
import { s } from '../styles';
import BrandLogo from '../components/BrandLogo';

/* ---------------- 全屏登录页 ---------------- */
export function LoginScreen({
  status,
  initialError,
  onLoggedIn,
  onServerChanged,
  onSkipLocal,
  themeChoice,
  onThemeChoice,
}: {
  status: AuthStatus | null;
  initialError?: string;
  onLoggedIn: () => void | Promise<void>;
  onServerChanged: () => void | Promise<void>;
  onSkipLocal?: () => void;
  themeChoice: ThemeChoice;
  onThemeChoice: (c: ThemeChoice) => void;
}) {
  const [mode, setMode] = useState<'password' | 'register' | 'reset'>('password');
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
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
    const t = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const finish = async (r: { token: string }) => {
    await setToken(r.token);
    await onLoggedIn();
  };

  const sendCode = async () => {
    if (!target.trim() || sending || cooldown > 0) return;
    if (status && !status.email_otp_enabled && !status.dev_mode) {
      setErr('当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱重置密码');
      return;
    }
    setSending(true);
    setErr('');
    setNotice('');
    try {
      const r = await api.requestPasswordReset(target.trim());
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

  const submit = async () => {
    if (busy) return;
    if (!target.trim()) {
      setErr(
        mode === 'register' || mode === 'reset' ? '请输入邮箱地址' : '请输入邮箱、手机号或用户名',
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
          return;
        }
        if (password.length < 6) {
          setErr('新密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的新密码不一致');
          return;
        }
        await api.confirmPasswordReset({
          target: target.trim(),
          code: code.trim(),
          new_password: password,
        });
        setMode('password');
        setPassword('');
        setRegConfirm('');
        setCode('');
        setCooldown(0);
        setNotice('密码已重置，请使用新密码登录');
      } else if (mode === 'register') {
        const inviteToken = extractInviteToken(inviteInput);
        if (!inviteToken) {
          setErr('请输入邀请码或邀请链接');
          return;
        }
        if (password.length < 6) {
          setErr('密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的密码不一致');
          return;
        }
        const r = await api.registerPassword({
          target: target.trim(),
          password,
          invite_token: inviteToken,
        });
        await finish(r);
      } else {
        if (!password) {
          setErr('请输入密码');
          return;
        }
        const r = await api.loginPassword(target.trim(), password);
        await finish(r);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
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
      const v = await testServer(serverDraft);
      await setApiBase(v);
      setServerDraft(getApiBase());
      setShowServer(false);
      setServerMsg(`已连接到 ${getApiBase()}`);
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

  return (
    <SafeAreaView style={s.loginRoot}>
      <StatusBar
        barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
        backgroundColor={T.paper}
      />
      <ScrollView
        contentContainerStyle={s.loginScroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={s.loginBrand}>
          <View style={s.loginBrandRow}>
            <BrandLogo size={42} />
            <View>
              <Text style={s.loginBrandName}>拾穗</Text>
              <Text style={s.loginBrandSub}>GRAINEVER · 碎片沉淀助手</Text>
            </View>
          </View>
          <Text style={s.loginTagline}>{'把随手丢下的碎片，\n沉淀成随时可取的记忆。'}</Text>
          <Text style={s.loginBrandDesc}>
            登录后，桌面端、手机端与微信消息源共享同一个云端碎片库；所有内容按账号隔离。
          </Text>
        </View>

        <View style={s.loginCard}>
          <Text style={s.loginCardTitle}>
            {mode === 'register' ? '创建你的账号' : mode === 'reset' ? '找回密码' : '登录拾穗'}
          </Text>
          {mode === 'reset' ? (
            <TouchableOpacity
              style={s.loginBackBtn}
              onPress={() => {
                setMode('password');
                setErr('');
                setNotice('');
                setCode('');
                setCooldown(0);
              }}
            >
              <Text style={s.loginBackText}>← 返回密码登录</Text>
            </TouchableOpacity>
          ) : (
            <View style={s.modalTabs}>
              {(
                [
                  ['password', '密码登录'],
                  ['register', '注册账号'],
                ] as const
              ).map(([k, label]) => (
                <TouchableOpacity
                  key={k}
                  style={[s.modalTab, mode === k && s.modalTabOn]}
                  onPress={() => {
                    setMode(k);
                    setErr('');
                    setNotice('');
                  }}
                >
                  <Text style={[s.modalTabText, mode === k && s.modalTabTextOn]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <TextInput
            style={s.modalInput}
            placeholder={
              mode === 'reset' || mode === 'register' ? '邮箱地址' : '邮箱、手机号或用户名'
            }
            placeholderTextColor={T.ink3}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType={mode === 'reset' || mode === 'register' ? 'email-address' : 'default'}
            value={target}
            onChangeText={setTarget}
            editable={!busy}
          />

          {mode === 'reset' ? (
            <>
              <View style={s.modalRow}>
                <TextInput
                  style={[s.modalInput, { flex: 1, marginBottom: 0 }]}
                  placeholder="6 位验证码"
                  placeholderTextColor={T.ink3}
                  keyboardType="number-pad"
                  value={code}
                  onChangeText={setCode}
                  editable={!busy}
                />
                <TouchableOpacity
                  style={[
                    s.ghostBtn,
                    (sending || cooldown > 0 || emailDisabled || !target.trim()) && {
                      opacity: 0.45,
                    },
                  ]}
                  disabled={sending || cooldown > 0 || emailDisabled || !target.trim() || busy}
                  onPress={() => void sendCode()}
                >
                  <Text style={s.ghostBtnText}>
                    {sending ? '发送中…' : cooldown > 0 ? `${cooldown}s` : '获取验证码'}
                  </Text>
                </TouchableOpacity>
              </View>
              {emailDisabled ? (
                <Text style={s.hint}>
                  当前服务器尚未配置邮件发送（SMTP），暂无法通过邮箱找回密码，请联系管理员配置。
                </Text>
              ) : null}
              <TextInput
                style={s.modalInput}
                placeholder="新密码（至少 6 位）"
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={password}
                onChangeText={setPassword}
                editable={!busy}
              />
              <TextInput
                style={s.modalInput}
                placeholder="再次输入新密码"
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={regConfirm}
                onChangeText={setRegConfirm}
                editable={!busy}
              />
            </>
          ) : (
            <>
              {mode === 'register' ? (
                <TextInput
                  style={s.modalInput}
                  placeholder="邀请码 / 邀请链接"
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={inviteInput}
                  onChangeText={setInviteInput}
                  editable={!busy}
                />
              ) : null}
              {mode === 'password' ? (
                <TouchableOpacity
                  style={s.loginForgotBtn}
                  onPress={() => {
                    setMode('reset');
                    setPassword('');
                    setRegConfirm('');
                    setCode('');
                    setErr('');
                    setNotice('');
                  }}
                >
                  <Text style={s.loginForgotText}>忘记密码？</Text>
                </TouchableOpacity>
              ) : null}
              <TextInput
                style={s.modalInput}
                placeholder={mode === 'register' ? '设置密码（至少 6 位）' : '输入密码'}
                placeholderTextColor={T.ink3}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={password}
                onChangeText={setPassword}
                editable={!busy}
              />
              {mode === 'register' ? (
                <TextInput
                  style={s.modalInput}
                  placeholder="再次输入密码"
                  placeholderTextColor={T.ink3}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={regConfirm}
                  onChangeText={setRegConfirm}
                  editable={!busy}
                />
              ) : null}
              {mode === 'register' ? (
                <Text style={s.hint}>当前采用邀请制注册：请粘贴邀请邮件中的链接或邀请码。</Text>
              ) : null}
            </>
          )}

          {err ? <Text style={s.hintErr}>{err}</Text> : null}
          {notice ? <Text style={s.hintOk}>{notice}</Text> : null}

          <TouchableOpacity
            style={[s.primaryBtn, busy && { opacity: 0.55 }]}
            disabled={busy}
            onPress={() => void submit()}
          >
            <Text style={s.primaryBtnText}>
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
            </Text>
          </TouchableOpacity>

          <View style={s.serverCard}>
            <View style={s.serverHead}>
              <Text style={s.serverLabel}>服务器</Text>
              <Text style={s.serverUrl} numberOfLines={1}>
                {getApiBase()}
              </Text>
              <TouchableOpacity
                style={s.smallBtn}
                onPress={() => {
                  setShowServer((v) => !v);
                  setServerDraft(getApiBase());
                  setServerErr('');
                }}
              >
                <Text style={s.smallBtnText}>{showServer ? '收起' : '修改'}</Text>
              </TouchableOpacity>
            </View>
            {showServer ? (
              <>
                <TextInput
                  style={s.modalInput}
                  placeholder="https://api.example.com"
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={serverDraft}
                  onChangeText={setServerDraft}
                  editable={!serverBusy}
                />
                <View style={s.modalRow}>
                  <TouchableOpacity
                    style={[s.primaryBtn, (serverBusy || !serverDraft.trim()) && { opacity: 0.55 }]}
                    disabled={serverBusy || !serverDraft.trim()}
                    onPress={() => void saveServer()}
                  >
                    <Text style={s.primaryBtnText}>{serverBusy ? '检测中…' : '保存并测试'}</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : null}
            {serverMsg ? <Text style={s.hintOk}>{serverMsg}</Text> : null}
            {serverErr ? <Text style={s.hintErr}>{serverErr}</Text> : null}
          </View>

          {status && !status.auth_required && onSkipLocal ? (
            <TouchableOpacity style={s.loginSkipBtn} onPress={onSkipLocal}>
              <Text style={s.loginSkipText}>不登录，继续以本地单用户模式使用</Text>
            </TouchableOpacity>
          ) : null}

          <ThemeSetting choice={themeChoice} onChange={onThemeChoice} />

          <Text style={s.loginFoot}>
            本地单用户服务（AUTH_REQUIRED=false）无需登录；公网服务请注册或登录账号。
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/* ---------------- 外观设置 ---------------- */
export function ThemeSetting({
  choice,
  onChange,
  fontChoice,
  onFontChoice,
}: {
  choice: ThemeChoice;
  onChange: (c: ThemeChoice) => void;
  fontChoice?: FontChoice;
  onFontChoice?: (c: FontChoice) => void;
}) {
  const opts: [ThemeChoice, string][] = [
    ['system', '跟随系统'],
    ['light', '浅色'],
    ['dark', '深色'],
  ];
  return (
    <View style={s.appearanceCard}>
      <View style={s.pushLabelRow}>
        <Feather name="sun" size={13} color={T.ink2} />
        <Text style={s.serverLabel}>外观</Text>
      </View>
      <View style={s.appearanceRow}>
        {opts.map(([k, label]) => {
          const active = choice === k;
          return (
            <TouchableOpacity
              key={k}
              style={[s.appearanceChip, active && s.appearanceChipOn]}
              onPress={() => onChange(k)}
              activeOpacity={0.8}
            >
              <Text style={[s.appearanceChipText, active && s.appearanceChipTextOn]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {fontChoice && onFontChoice ? (
        <>
          <View style={s.pushLabelRow}>
            <Feather name="type" size={13} color={T.ink2} />
            <Text style={s.serverLabel}>字体大小</Text>
          </View>
          <View style={s.appearanceRow}>
            {(
              [
                ['normal', '标准'],
                ['large', '大号'],
              ] as const
            ).map(([k, label]) => {
              const active = fontChoice === k;
              return (
                <TouchableOpacity
                  key={k}
                  style={[s.appearanceChip, active && s.appearanceChipOn]}
                  onPress={() => onFontChoice(k)}
                  activeOpacity={0.8}
                >
                  <Text style={[s.appearanceChipText, active && s.appearanceChipTextOn]}>
                    {label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );
}

/* ---------------- 登录 ---------------- */
export function LoginModal({
  visible,
  onClose,
  onLoggedIn,
  onLogout,
  onOpenPrivacy,
  onOpenAiConfig,
  cacheCount,
  pendingCount,
  onClearLocal,
  themeChoice,
  onThemeChoice,
  pushEnabled,
  pushBusy,
  pushMsg,
  onTogglePush,
  fontChoice,
  onFontChoice,
}: {
  visible: boolean;
  onClose: () => void;
  onLoggedIn: () => void | Promise<void>;
  onLogout: () => void | Promise<void>;
  onOpenPrivacy: () => void;
  onOpenAiConfig: () => void;
  cacheCount: number;
  pendingCount: number;
  onClearLocal: () => void;
  themeChoice: ThemeChoice;
  onThemeChoice: (c: ThemeChoice) => void;
  pushEnabled: boolean;
  pushBusy: boolean;
  pushMsg: string;
  onTogglePush: () => void;
  fontChoice: FontChoice;
  onFontChoice: (c: FontChoice) => void;
}) {
  const [mode, setMode] = useState<'password' | 'register' | 'otp'>('password');
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [code, setCode] = useState('');
  const [hint, setHint] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [serverDraft, setServerDraft] = useState(getApiBase());
  const [showServer, setShowServer] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [serverErr, setServerErr] = useState('');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [meLoading, setMeLoading] = useState(false);
  const [accountPanel, setAccountPanel] = useState<'profile' | 'password' | null>(null);
  const [editName, setEditName] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');

  useEffect(() => {
    if (visible) {
      void loadToken().then((t) => setHasToken(!!t));
      setErr('');
      setHint('');
      setServerDraft(getApiBase());
      setServerErr('');
      setAccountPanel(null);
      setProfileMsg('');
      setProfileErr('');
      setPwMsg('');
      setPwErr('');
      setCurPw('');
      setNewPw('');
      setConfirmPw('');
    }
  }, [visible]);

  useEffect(() => {
    if (!visible || !hasToken) return;
    let alive = true;
    setMeLoading(true);
    api
      .getMe()
      .then((r) => {
        if (!alive) return;
        setMe(r);
        setEditName(r.user.display_name || r.user.username || '');
      })
      .catch(() => {
        /* 加载账户资料失败不阻塞其他设置 */
      })
      .finally(() => {
        if (alive) setMeLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [visible, hasToken]);

  const saveProfile = async () => {
    if (profileBusy) return;
    const name = editName.trim();
    if (!name) {
      setProfileErr('昵称不能为空');
      return;
    }
    setProfileBusy(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      const r = await api.updateProfile({ display_name: name });
      setMe(r);
      setProfileMsg('昵称已更新');
    } catch (e) {
      setProfileErr(e instanceof Error ? e.message : '保存昵称失败');
    } finally {
      setProfileBusy(false);
    }
  };

  const savePassword = async () => {
    if (pwBusy) return;
    if (me?.has_password && !curPw) {
      setPwErr('请输入当前密码');
      return;
    }
    if (newPw.length < 6) {
      setPwErr('新密码至少 6 位');
      return;
    }
    if (newPw !== confirmPw) {
      setPwErr('两次输入的新密码不一致');
      return;
    }
    setPwBusy(true);
    setPwErr('');
    setPwMsg('');
    try {
      await api.changePassword({
        current_password: me?.has_password ? curPw : undefined,
        new_password: newPw,
      });
      setCurPw('');
      setNewPw('');
      setConfirmPw('');
      setMe((prev) => (prev ? { ...prev, has_password: true } : prev));
      setPwMsg('登录密码已修改');
    } catch (e) {
      setPwErr(e instanceof Error ? e.message : '修改密码失败');
    } finally {
      setPwBusy(false);
    }
  };

  const finish = async (r: { token: string }) => {
    await setToken(r.token);
    await onLoggedIn();
  };

  const sendCode = async () => {
    if (!target.trim() || busy) return;
    setBusy(true);
    setErr('');
    setHint('');
    try {
      const r = await api.requestOtp(target.trim());
      if (r.dev_code) {
        setCode(r.dev_code);
        setHint('开发模式：验证码已自动填入');
      } else {
        setHint('验证码已发送（当前服务端尚未接入短信/邮件发送时可能收不到，可改用密码登录/注册）');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!target.trim()) {
      setErr(mode === 'register' ? '请输入邮箱地址' : '请输入邮箱、手机号或用户名');
      return;
    }
    setBusy(true);
    setErr('');
    setHint('');
    try {
      if (mode === 'otp') {
        if (!code.trim()) {
          setErr('请输入验证码');
          return;
        }
        const r = await api.verifyOtp(target.trim(), code.trim());
        await finish(r);
      } else if (mode === 'register') {
        const inviteToken = extractInviteToken(inviteInput);
        if (!inviteToken) {
          setErr('请输入邀请码或邀请链接');
          return;
        }
        if (password.length < 6) {
          setErr('密码至少 6 位');
          return;
        }
        if (password !== regConfirm) {
          setErr('两次输入的密码不一致');
          return;
        }
        const r = await api.registerPassword({
          target: target.trim(),
          password,
          invite_token: inviteToken,
        });
        await finish(r);
      } else {
        if (!password) {
          setErr('请输入密码');
          return;
        }
        const r = await api.loginPassword(target.trim(), password);
        await finish(r);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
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
      const v = await testServer(serverDraft);
      await setApiBase(v);
      setServerDraft(v);
      setShowServer(false);
      setServerMsg(`已连接到 ${v}`);
      if (hasToken) {
        await setToken(null);
        setHasToken(false);
        await onLogout();
      }
    } catch (e) {
      setServerErr(e instanceof Error ? e.message : '无法连接该服务器');
    } finally {
      setServerBusy(false);
    }
  };

  const serverBlock = (
    <View style={s.serverCard}>
      <View style={s.serverHead}>
        <Text style={s.serverLabel}>服务器</Text>
        <Text style={s.serverUrl} numberOfLines={1}>
          {getApiBase()}
        </Text>
        <TouchableOpacity
          style={s.smallBtn}
          onPress={() => {
            setShowServer((v) => !v);
            setServerDraft(getApiBase());
            setServerErr('');
          }}
        >
          <Text style={s.smallBtnText}>{showServer ? '收起' : '修改'}</Text>
        </TouchableOpacity>
      </View>
      {showServer ? (
        <>
          <TextInput
            style={s.modalInput}
            placeholder="https://api.example.com"
            placeholderTextColor={T.ink3}
            autoCapitalize="none"
            autoCorrect={false}
            value={serverDraft}
            onChangeText={setServerDraft}
          />
          {hasToken ? <Text style={s.hint}>切换服务器会退出当前登录</Text> : null}
          <View style={s.modalRow}>
            <TouchableOpacity
              style={s.primaryBtn}
              disabled={serverBusy}
              onPress={() => void saveServer()}
            >
              <Text style={s.primaryBtnText}>{serverBusy ? '检测中…' : '保存并测试'}</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}
      {serverMsg ? <Text style={s.hintOk}>{serverMsg}</Text> : null}
      {serverErr ? <Text style={s.hintErr}>{serverErr}</Text> : null}
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.modalBackdrop} onPress={onClose}>
        <Pressable style={s.modalCard} onPress={(e) => e.stopPropagation()}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={s.modalContent}
            showsVerticalScrollIndicator={false}
          >
            <Text style={s.modalTitle}>{hasToken ? '账户设置' : '登录拾穗'}</Text>
            {hasToken ? (
              <>
                <View style={s.accountProfileCard}>
                  <View style={s.accountProfileAvatar}>
                    <Feather name="user" size={18} color={T.pine} />
                  </View>
                  <View style={s.accountRowMain}>
                    <Text style={s.accountRowTitle}>
                      {meLoading && !me
                        ? '加载账户信息…'
                        : me?.user.display_name || me?.user.username || '拾穗用户'}
                    </Text>
                    <Text style={s.accountRowSub}>
                      {me?.user.email || me?.user.phone || me?.user.username || '已登录当前服务器'}
                    </Text>
                  </View>
                  <View style={s.accountProfileActions}>
                    <TouchableOpacity
                      style={s.smallBtn}
                      onPress={() => {
                        setAccountPanel(accountPanel === 'profile' ? null : 'profile');
                        setProfileErr('');
                        setProfileMsg('');
                      }}
                    >
                      <Text style={s.smallBtnText}>昵称</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={s.smallBtn}
                      onPress={() => {
                        setAccountPanel(accountPanel === 'password' ? null : 'password');
                        setPwErr('');
                        setPwMsg('');
                      }}
                    >
                      <Text style={s.smallBtnText}>密码</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {accountPanel === 'profile' ? (
                  <View style={s.localCard}>
                    <Text style={s.aiFieldLabel}>显示昵称</Text>
                    <TextInput
                      style={s.modalInput}
                      value={editName}
                      onChangeText={setEditName}
                      placeholder="输入新的昵称"
                      placeholderTextColor={T.ink3}
                      editable={!profileBusy}
                    />
                    {profileMsg ? <Text style={s.hintOk}>{profileMsg}</Text> : null}
                    {profileErr ? <Text style={s.hintErr}>{profileErr}</Text> : null}
                    <View style={s.detailActions}>
                      <TouchableOpacity
                        style={s.ghostBtn}
                        disabled={profileBusy}
                        onPress={() => setAccountPanel(null)}
                      >
                        <Text style={s.ghostBtnText}>取消</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[s.primaryBtn, profileBusy && { opacity: 0.5 }]}
                        disabled={profileBusy}
                        onPress={() => void saveProfile()}
                      >
                        <Text style={s.primaryBtnText}>{profileBusy ? '保存中…' : '保存昵称'}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}

                {accountPanel === 'password' ? (
                  <View style={s.localCard}>
                    <Text style={s.aiFieldLabel}>修改登录密码</Text>
                    {me?.has_password ? (
                      <TextInput
                        style={s.modalInput}
                        value={curPw}
                        onChangeText={setCurPw}
                        placeholder="当前密码"
                        placeholderTextColor={T.ink3}
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!pwBusy}
                      />
                    ) : null}
                    <TextInput
                      style={s.modalInput}
                      value={newPw}
                      onChangeText={setNewPw}
                      placeholder="新密码（至少 6 位）"
                      placeholderTextColor={T.ink3}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!pwBusy}
                    />
                    <TextInput
                      style={s.modalInput}
                      value={confirmPw}
                      onChangeText={setConfirmPw}
                      placeholder="再次输入新密码"
                      placeholderTextColor={T.ink3}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!pwBusy}
                    />
                    {pwMsg ? <Text style={s.hintOk}>{pwMsg}</Text> : null}
                    {pwErr ? <Text style={s.hintErr}>{pwErr}</Text> : null}
                    <View style={s.detailActions}>
                      <TouchableOpacity
                        style={s.ghostBtn}
                        disabled={pwBusy}
                        onPress={() => setAccountPanel(null)}
                      >
                        <Text style={s.ghostBtnText}>取消</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[s.primaryBtn, pwBusy && { opacity: 0.5 }]}
                        disabled={pwBusy}
                        onPress={() => void savePassword()}
                      >
                        <Text style={s.primaryBtnText}>{pwBusy ? '保存中…' : '修改密码'}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}

                <ThemeSetting
                  choice={themeChoice}
                  onChange={onThemeChoice}
                  fontChoice={fontChoice}
                  onFontChoice={onFontChoice}
                />
                <TouchableOpacity style={s.accountRow} activeOpacity={0.8} onPress={onOpenPrivacy}>
                  <View style={[s.accountIcon, { backgroundColor: T.pineSoft }]}>
                    <Feather name="lock" size={16} color={T.pine} />
                  </View>
                  <View style={s.accountRowMain}>
                    <Text style={s.accountRowTitle}>隐私空间</Text>
                    <Text style={s.accountRowSub}>查看私密碎片与日记，需验证隐私密码</Text>
                  </View>
                  <Feather name="chevron-right" size={17} color={T.ink3} />
                </TouchableOpacity>
                <TouchableOpacity style={s.accountRow} activeOpacity={0.8} onPress={onOpenAiConfig}>
                  <View style={[s.accountIcon, { backgroundColor: T.warningSoft }]}>
                    <Feather name="cpu" size={16} color={T.warning} />
                  </View>
                  <View style={s.accountRowMain}>
                    <Text style={s.accountRowTitle}>AI 模型配置</Text>
                    <Text style={s.accountRowSub}>对话 / Embedding / ASR / 视觉，与桌面端共享</Text>
                  </View>
                  <Feather name="chevron-right" size={17} color={T.ink3} />
                </TouchableOpacity>
                <View style={s.localCard}>
                  <View style={s.cardTop}>
                    <View style={s.pushLabelRow}>
                      <Feather name="bell" size={13} color={T.ink2} />
                      <Text style={s.serverLabel}>移动端推送</Text>
                    </View>
                    <TouchableOpacity style={s.smallBtn} disabled={pushBusy} onPress={onTogglePush}>
                      <Text style={s.smallBtnText}>
                        {pushBusy ? '处理中…' : pushEnabled ? '关闭' : '开启'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={s.hint}>
                    {pushEnabled
                      ? '已开启：日报 / 周报生成后自动推送到本机，需系统允许通知。'
                      : '开启后可在本机接收日报 / 周报推送提醒（需 EAS 配置 FCM 并使用真机）。'}
                  </Text>
                  {pushMsg ? <Text style={s.hintOk}>{pushMsg}</Text> : null}
                </View>
                <View style={s.localCard}>
                  <Text style={s.hint}>
                    本地缓存 {cacheCount} 条 · 待同步 {pendingCount} 条
                  </Text>
                  {cacheCount > 0 || pendingCount > 0 ? (
                    <TouchableOpacity style={s.clearLocalBtn} onPress={onClearLocal}>
                      <Text style={s.clearLocalText}>清除本地缓存与待发送队列</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
                <Text style={s.hint}>
                  拾穗移动端 v{Constants.expoConfig?.version ?? '0.1.0'}
                  {Constants.expoConfig?.android?.versionCode
                    ? ` · 构建 ${Constants.expoConfig.android.versionCode}`
                    : ''}
                </Text>
                {serverBlock}
                <View style={s.modalRow}>
                  <TouchableOpacity style={s.ghostBtn} onPress={onClose}>
                    <Text style={s.ghostBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.primaryBtn} onPress={() => void onLogout()}>
                    <Text style={s.primaryBtnText}>退出登录</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <>
                <View style={s.modalTabs}>
                  {(
                    [
                      ['password', '密码登录'],
                      ['register', '注册账号'],
                      ['otp', '验证码'],
                    ] as const
                  ).map(([k, label]) => (
                    <TouchableOpacity
                      key={k}
                      style={[s.modalTab, mode === k && s.modalTabOn]}
                      onPress={() => {
                        setMode(k);
                        setErr('');
                        setHint('');
                      }}
                    >
                      <Text style={[s.modalTabText, mode === k && s.modalTabTextOn]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TextInput
                  style={s.modalInput}
                  placeholder={mode === 'register' ? 'you@example.com' : '邮箱 / 手机号 / 用户名'}
                  placeholderTextColor={T.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={target}
                  onChangeText={setTarget}
                />
                {mode === 'register' ? (
                  <TextInput
                    style={s.modalInput}
                    placeholder="邀请码 / 邀请链接"
                    placeholderTextColor={T.ink3}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={inviteInput}
                    onChangeText={setInviteInput}
                  />
                ) : null}
                {mode === 'otp' ? (
                  <View style={s.modalRow}>
                    <TextInput
                      style={[s.modalInput, { flex: 1, marginBottom: 0 }]}
                      placeholder="6 位验证码"
                      placeholderTextColor={T.ink3}
                      keyboardType="number-pad"
                      value={code}
                      onChangeText={setCode}
                    />
                    <TouchableOpacity
                      style={s.ghostBtn}
                      disabled={busy}
                      onPress={() => void sendCode()}
                    >
                      <Text style={s.ghostBtnText}>获取验证码</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <>
                    <TextInput
                      style={s.modalInput}
                      placeholder={mode === 'register' ? '设置密码（至少 6 位）' : '输入密码'}
                      placeholderTextColor={T.ink3}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={password}
                      onChangeText={setPassword}
                    />
                    {mode === 'register' ? (
                      <TextInput
                        style={s.modalInput}
                        placeholder="再次输入密码"
                        placeholderTextColor={T.ink3}
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={regConfirm}
                        onChangeText={setRegConfirm}
                      />
                    ) : null}
                  </>
                )}
                {hint ? <Text style={s.hintOk}>{hint}</Text> : null}
                {err ? <Text style={s.hintErr}>{err}</Text> : null}
                <ThemeSetting choice={themeChoice} onChange={onThemeChoice} />
                {serverBlock}
                <View style={s.modalRow}>
                  <TouchableOpacity style={s.ghostBtn} onPress={onClose}>
                    <Text style={s.ghostBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.primaryBtn}
                    disabled={busy}
                    onPress={() => void submit()}
                  >
                    <Text style={s.primaryBtnText}>
                      {busy
                        ? mode === 'register'
                          ? '注册中…'
                          : '处理中…'
                        : mode === 'register'
                          ? '注册并登录'
                          : '登录'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
