import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { detectPlatform } from '../../lib/api';
import { Icon } from '../Icon';
import {
  SHORTCUT_ACTIONS,
  defaultShortcuts,
  eventToShortcut,
  loadShortcuts,
  saveShortcuts,
  shortcutTokens,
  toTauriShortcut,
  validateShortcut,
  type ShortcutId,
  type ShortcutMap,
} from '../../lib/shortcuts';

/** 快捷键设置 */
export default function ShortcutsSettingsTab() {
  const modKey = detectPlatform() === 'macos' ? '⌘' : 'Ctrl';
  const [shortcutMap, setShortcutMap] = useState<ShortcutMap>(() => loadShortcuts());
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutId | null>(null);
  const [shortcutMsg, setShortcutMsg] = useState('');
  const [shortcutErr, setShortcutErr] = useState('');

  useEffect(() => {
    if (!recordingShortcut) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingShortcut(null);
        setShortcutErr('');
        return;
      }
      const combo = eventToShortcut(e);
      if (!combo) return;
      const errMsg = validateShortcut(recordingShortcut, combo, shortcutMap);
      if (errMsg) {
        setShortcutErr(errMsg);
        return;
      }
      const id = recordingShortcut;
      void (async () => {
        if (id === 'pet') {
          try {
            await invoke('set_pet_global_shortcut', { shortcut: toTauriShortcut(combo) });
          } catch (e) {
            setShortcutErr(e instanceof Error ? e.message : '全局快捷键注册失败');
            return;
          }
        }
        const next = { ...shortcutMap, [id]: combo };
        saveShortcuts(next);
        setShortcutMap(next);
        setRecordingShortcut(null);
        setShortcutErr('');
        setShortcutMsg('快捷键已更新');
      })();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recordingShortcut, shortcutMap]);

  const resetShortcut = async (id: ShortcutId) => {
    setShortcutErr('');
    setShortcutMsg('');
    const def = defaultShortcuts()[id];
    if (id === 'pet') {
      try {
        await invoke('set_pet_global_shortcut', { shortcut: toTauriShortcut(def) });
      } catch (e) {
        setShortcutErr(e instanceof Error ? e.message : '全局快捷键恢复失败');
        return;
      }
    }
    const next = { ...shortcutMap, [id]: def };
    saveShortcuts(next);
    setShortcutMap(next);
    setRecordingShortcut(null);
    setShortcutMsg('已恢复默认快捷键');
  };

  return (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">快捷键</div>
                    <div className="sm-pane-sub">
                      桌面端常用键盘操作与录入栏行内指令；按键提示会随系统自动显示 ⌘ 或 Ctrl。
                    </div>
                  </div>
                </div>

                <div className="sm-storage-card shortcuts-card">
                  <div className="sm-storage-h">
                    <Icon name="keyboard" size={15} sw={1.8} color="var(--ink-2)" />
                    键盘快捷键
                    <span className="shortcut-edit-hint">点击「修改」后按下新组合键，Esc 取消</span>
                  </div>
                  {shortcutErr && <div className="dk-error" style={{ marginBottom: 8 }}>{shortcutErr}</div>}
                  {shortcutMsg && <div className="sf-ok" style={{ marginBottom: 8 }}>{shortcutMsg}</div>}
                  <div className="shortcut-list">
                    {SHORTCUT_ACTIONS.map((action) => {
                      const isRecording = recordingShortcut === action.id;
                      const tokens = shortcutTokens(shortcutMap[action.id], modKey);
                      return (
                        <div className="shortcut-row" key={action.id}>
                          <span className="shortcut-keys">
                            {isRecording ? (
                              <span className="shortcut-recording">请按下新快捷键…</span>
                            ) : (
                              tokens.map((k, i) => (
                                <span key={k + i}>
                                  {i > 0 && <em className="shortcut-plus">+</em>}
                                  <kbd>{k}</kbd>
                                </span>
                              ))
                            )}
                          </span>
                          <span className="shortcut-desc">
                            {action.label}
                            <i>{action.desc}</i>
                          </span>
                          <span className="shortcut-edit-actions">
                            {isRecording ? (
                              <button
                                type="button"
                                className="shortcut-edit-btn"
                                onClick={() => {
                                  setRecordingShortcut(null);
                                  setShortcutErr('');
                                }}
                              >
                                取消
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="shortcut-edit-btn"
                                onClick={() => {
                                  setRecordingShortcut(action.id);
                                  setShortcutErr('');
                                  setShortcutMsg('');
                                }}
                              >
                                修改
                              </button>
                            )}
                            <button
                              type="button"
                              className="shortcut-edit-btn ghost"
                              onClick={() => void resetShortcut(action.id)}
                            >
                              默认
                            </button>
                          </span>
                        </div>
                      );
                    })}
                    {[
                      { keys: ['Enter'], desc: '在录入栏发送碎片；Shift + Enter 换行（固定）' },
                      { keys: ['Esc'], desc: '关闭弹窗、设置、详情抽屉或命令面板（固定）' },
                    ].map((row) => (
                      <div className="shortcut-row fixed" key={row.desc}>
                        <span className="shortcut-keys">
                          {row.keys.map((k, i) => (
                            <span key={k + i}>
                              {i > 0 && <em className="shortcut-plus">+</em>}
                              <kbd>{k}</kbd>
                            </span>
                          ))}
                        </span>
                        <span className="shortcut-desc">{row.desc}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="sm-storage-card shortcuts-card">
                  <div className="sm-storage-h">
                    <Icon name="pen" size={15} sw={1.8} color="var(--ink-2)" />
                    录入栏行内指令
                  </div>
                  <div className="shortcut-list">
                    {[
                      { keys: ['/todo', '/proj', '/know', '/think'], desc: '指定碎片归属分类：待办 / 项目 / 知识 / 随想' },
                      { keys: ['/项目名'], desc: '直接归属到某个具体项目，例如 /GrainEver 今天的想法…；项目不存在会自动创建' },
                      { keys: ['/privacy', '/private', '/priv'], desc: '标记为私密内容，不调用 AI，归入隐私' },
                      { keys: ['#topic'], desc: '直接指定主题，例如 #读书笔记' },
                    ].map((row) => (
                      <div className="shortcut-row" key={row.desc}>
                        <span className="shortcut-keys">
                          {row.keys.map((k, i) => (
                            <span key={k + i}>
                              {i > 0 && <em className="shortcut-plus"> </em>}
                              <kbd>{k}</kbd>
                            </span>
                          ))}
                        </span>
                        <span className="shortcut-desc">{row.desc}</span>
                      </div>
                    ))}
                  </div>
                  <p className="sf-note" style={{ margin: '10px 0 0' }}>
                    行内指令写在碎片开头即可，例如：<code>/todo 明天下午三点给客户回电话</code> 或{' '}
                    <code>/GrainEver 今天关于同步架构的想法</code>；项目名不能与 todo、proj、think、private 等系统指令同词，敏感词规则命中时也会自动按私密处理。
                  </p>
                </div>
              </div>
  );
}
