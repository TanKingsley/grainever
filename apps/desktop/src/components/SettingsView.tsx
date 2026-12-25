import { lazy, Suspense, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { Icon, type IconName } from './Icon';
import Modal from './Modal';

const WeChatSettingsTab = lazy(() => import('./settings/WeChatSettingsTab'));
const ThemeSettingsTab = lazy(() => import('./settings/ThemeSettingsTab'));
const ShortcutsSettingsTab = lazy(() => import('./settings/ShortcutsSettingsTab'));
const MemorySettingsTab = lazy(() => import('./settings/MemorySettingsTab'));
const DiarySettingsTab = lazy(() => import('./settings/DiarySettingsTab'));
const StorageSettingsTab = lazy(() => import('./settings/StorageSettingsTab'));
const AiSettingsTab = lazy(() => import('./settings/AiSettingsTab'));
const PushSettingsTab = lazy(() => import('./settings/PushSettingsTab'));

type Tab = 'ai' | 'sources' | 'schedule' | 'wechat' | 'storage' | 'theme' | 'shortcuts' | 'memory' | 'diary';

/**
 * 设置弹窗：居中浮窗 + 左侧 Tab（AI 模型 / 报告推送 / 长期记忆）
 * AI 模型与推送通道都改为「左侧能力列表 + 右侧单一表单」，不再平铺全部配置。
 */
export default function SettingsView({
  fragments,
  onClose,
  onSaved,
}: {
  fragments: Fragment[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [tab, setTab] = useState<Tab>('ai');
  const [visitedTabs, setVisitedTabs] = useState<Set<Tab>>(() => new Set<Tab>(['ai']));
  const [aiEnabled, setAiEnabled] = useState(false);

  const selectTab = (next: Tab) => {
    setTab(next);
    setVisitedTabs((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };

  return (
    <Modal
      backdropClassName="modal-backdrop settings-backdrop"
      panelClassName="settings-modal"
      ariaLabel="设置"
      onClose={onClose}
    >
        <header className="sm-head">
          <Icon name="settings" size={16} color="var(--pine)" />
          <span className="t">设置</span>
          <button className="sm-close" onClick={onClose} title="关闭（Esc）">
            ×
          </button>
        </header>

        <div className="sm-body">
          <nav className="sm-tabs">
            {([
              { k: 'ai', icon: 'spark', label: 'AI 模型' },
              { k: 'sources', icon: 'send', label: '推送源' },
              { k: 'schedule', icon: 'calendar', label: '报告计划' },
              { k: 'wechat', icon: 'inbox', label: '消息源' },
              { k: 'storage', icon: 'folder', label: '存储' },
              { k: 'theme', icon: 'palette', label: '外观' },
              { k: 'shortcuts', icon: 'keyboard', label: '快捷键' },
              { k: 'memory', icon: 'bulb', label: '长期记忆' },
              { k: 'diary', icon: 'book', label: '日记' },
            ] as { k: Tab; icon: IconName; label: string }[]).map((t) => (
              <button key={t.k} className={'sm-tab' + (tab === t.k ? ' on' : '')} onClick={() => selectTab(t.k)}>
                <Icon name={t.icon} size={15} sw={1.7} />
                {t.label}
              </button>
            ))}
            <div className="sm-tab-foot">配置保存在服务端 · 保存后即时生效</div>
          </nav>

          <div className="sm-content">
            {/* 已访问的 Tab 保持挂载，切换时不会丢失未保存表单 */}
            {visitedTabs.has('ai') && (
              <div hidden={tab !== 'ai'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <AiSettingsTab onSaved={onSaved} onActiveChange={setAiEnabled} />
                </Suspense>
              </div>
            )}

            {(visitedTabs.has('sources') || visitedTabs.has('schedule')) && (
              <div hidden={tab !== 'sources' && tab !== 'schedule'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <PushSettingsTab
                    mode={tab === 'schedule' ? 'schedule' : 'sources'}
                    onGoSources={() => selectTab('sources')}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('wechat') && (
              <div hidden={tab !== 'wechat'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <WeChatSettingsTab />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('storage') && (
              <div hidden={tab !== 'storage'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <StorageSettingsTab fragments={fragments} />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('theme') && (
              <div hidden={tab !== 'theme'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <ThemeSettingsTab />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('shortcuts') && (
              <div hidden={tab !== 'shortcuts'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <ShortcutsSettingsTab />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('memory') && (
              <div hidden={tab !== 'memory'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <MemorySettingsTab aiEnabled={aiEnabled} />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('diary') && (
              <div hidden={tab !== 'diary'} className="sm-tab-panel">
                <Suspense fallback={<div className="lazy-view-loading">加载中…</div>}>
                  <DiarySettingsTab onSaved={onSaved} />
                </Suspense>
              </div>
            )}
          </div>
        </div>
    </Modal>
  );
}
