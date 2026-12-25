import { useState } from 'react';
import { THEMES, applyTheme, getSavedTheme } from '../../lib/themes';

/** 外观主题设置 */
export default function ThemeSettingsTab() {
  const [themeId, setThemeId] = useState<string>(() => getSavedTheme());

  return (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">外观主题</div>
                    <div className="sm-pane-sub">
                      切换整体配色（背景、文字、主强调色与热力图）；四类归属色保持语义不变。选择后立即生效并记住。
                    </div>
                  </div>
                </div>
                <div className="theme-grid">
                  {THEMES.map((t) => {
                    const on = themeId === t.id;
                    const v = t.vars;
                    return (
                      <button
                        key={t.id}
                        className={'theme-card' + (on ? ' on' : '')}
                        onClick={() => {
                          applyTheme(t.id);
                          setThemeId(t.id);
                        }}
                      >
                        <div className="theme-preview" style={{ background: v['--paper'] }}>
                          <div className="tp-side" style={{ background: v['--side-bg'] }}>
                            <i style={{ background: v['--pine'] }} />
                            <i style={{ background: v['--ink-3'] }} />
                            <i style={{ background: v['--ink-3'] }} />
                          </div>
                          <div className="tp-main">
                            <div className="tp-card" style={{ background: v['--card'], borderColor: v['--line'] }}>
                              <i style={{ background: v['--ink'], width: '55%' }} />
                              <i style={{ background: v['--ink-3'], width: '85%' }} />
                              <i style={{ background: v['--ink-3'], width: '65%' }} />
                              <span className="tp-accent" style={{ background: v['--pine'] }} />
                            </div>
                            <div className="tp-card small" style={{ background: v['--card'], borderColor: v['--line'] }}>
                              <i style={{ background: v['--ink'], width: '45%' }} />
                              <i style={{ background: v['--ink-3'], width: '75%' }} />
                            </div>
                          </div>
                          <div className="tp-dots">
                            <i style={{ background: v['--cat-proj'] }} />
                            <i style={{ background: v['--cat-think'] }} />
                            <i style={{ background: v['--cat-know'] }} />
                            <i style={{ background: v['--cat-todo'] }} />
                          </div>
                        </div>
                        <div className="theme-meta">
                          <b>
                            {t.name}
                            {on && <span className="theme-on">✓ 使用中</span>}
                          </b>
                          <span>{t.desc}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
  );
}
