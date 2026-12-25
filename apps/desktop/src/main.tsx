import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import './styles.css';
import './styles/index.css';
import { applyTheme, getSavedTheme } from './lib/themes';

// 宠物窗口需要在首帧前就把 html / body 标记为透明，避免出现纸色矩形底
const isPetWindow = new URLSearchParams(window.location.search).get('window') === 'pet';
if (isPetWindow) {
  document.documentElement.dataset.window = 'pet';
  document.body.dataset.window = 'pet';
}

applyTheme(getSavedTheme());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
