import { useEffect, useState } from 'react';
import MainLibrary from './windows/MainLibrary';
import Pet from './windows/Pet';
import LoginPage, { type AuthStatus } from './components/LoginPage';
import { api, getToken, setDeviceId, setToken } from './lib/api';

/** 未登录且服务端开启 AUTH_REQUIRED 时，先展示全屏登录页 */
function MainGate() {
  const [gate, setGate] = useState<'checking' | 'login' | 'app'>('checking');
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [gateErr, setGateErr] = useState('');

  const check = async () => {
    setGate('checking');
    try {
      const st = await api.authStatus();
      setStatus(st);
      setGateErr('');
      setGate(st.auth_required && !getToken() ? 'login' : 'app');
    } catch (e) {
      setGateErr(e instanceof Error ? e.message : '无法连接服务器，请检查服务器地址');
      setGate('login');
    }
  };

  useEffect(() => {
    void check();
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null);
      setDeviceId(null);
      setGate('login');
    };
    const onLogout = () => {
      setGateErr('');
      setGate('login');
    };
    window.addEventListener('grainever-unauthorized', onUnauthorized);
    window.addEventListener('grainever-logout', onLogout);
    return () => {
      window.removeEventListener('grainever-unauthorized', onUnauthorized);
      window.removeEventListener('grainever-logout', onLogout);
    };
  }, []);

  if (gate === 'checking') {
    return (
      <div className="login-page">
        <div className="login-checking">正在连接服务器…</div>
      </div>
    );
  }
  if (gate === 'login') {
    return (
      <LoginPage
        status={status}
        initialError={gateErr}
        onLoggedIn={() => {
          setGateErr('');
          setGate('app');
        }}
        onServerChanged={() => check()}
        onSkipLocal={() => setGate('app')}
      />
    );
  }
  return <MainLibrary />;
}

/** 同一个 Vite 入口承载两类窗口：主窗口（沉淀库）与桌面宠物窗口（?window=pet） */
export default function App() {
  const isPet = new URLSearchParams(window.location.search).get('window') === 'pet';

  useEffect(() => {
    document.body.dataset.window = isPet ? 'pet' : 'main';
  }, [isPet]);

  return isPet ? <Pet /> : <MainGate />;
}
