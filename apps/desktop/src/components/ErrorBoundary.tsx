import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  hasError: boolean;
  message: string;
}

/** 顶层错误边界：渲染异常时给出可恢复界面，避免整个窗口白屏 */
export default class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string | number; compact?: boolean },
  State
> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[GrainEver] 渲染异常:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: { resetKey?: string | number }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className={'app-crash' + (this.props.compact ? ' compact' : '')}>
        <h1>页面遇到了一点问题</h1>
        <p>{this.state.message || '未知渲染错误'}</p>
        <div className="app-crash-actions">
          <button type="button" className="dk-btn" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      </div>
    );
  }
}
