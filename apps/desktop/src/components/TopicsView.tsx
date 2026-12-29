import { useEffect, useMemo, useState } from 'react';
import { CATS, type Category, type Fragment } from '@grainever/core';
import { api, fileUrl } from '../lib/api';
import { Icon } from './Icon';
import { fmtDate, fmtTime, StratBar } from './ui';

/**
 * 主题页：按主题聚合碎片并做汇总分析
 * 左侧主题列表（数量 / 分类 / 最近时间 / 摘要首行），右侧主题详情（构成条、AI 主题综述、待办、时间脉络、最早起点）
 */
export default function TopicsView({
  fragments,
  aiEnabled,
  avatarUrl,
  displayName,
  onOpenAuth,
  onOpen,
  onMerged,
}: {
  fragments: Fragment[];
  aiEnabled: boolean;
  avatarUrl?: string | null;
  displayName?: string | null;
  onOpenAuth?: () => void;
  onOpen: (f: Fragment) => void;
  onMerged?: () => Promise<void> | void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<Record<string, { summary: string; updated_at: string }>>({});
  const [summarizing, setSummarizing] = useState(false);
  const [err, setErr] = useState('');
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTarget, setMergeTarget] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeErr, setMergeErr] = useState('');
  const [mergeNotice, setMergeNotice] = useState('');
  const [suggestions, setSuggestions] = useState<
    { source: string; target: string; reason: string }[]
  >([]);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestErr, setSuggestErr] = useState('');
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [looseOpen, setLooseOpen] = useState(false);

  const stats = useMemo(() => {
    const map = new Map<string, Fragment[]>();
    for (const f of fragments) {
      if (f.is_private || !f.topic) continue;
      const arr = map.get(f.topic) ?? [];
      arr.push(f);
      map.set(f.topic, arr);
    }
    const weekAgo = Date.now() - 7 * 86400000;
    return [...map.entries()]
      .map(([topic, items]) => {
        const sorted = [...items].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
        const counts: Record<Category, number> = { proj: 0, think: 0, know: 0, todo: 0 };
        for (const it of items) if (it.cat) counts[it.cat]++;
        return {
          topic,
          items: sorted,
          counts,
          lastAt: sorted[0].created_at,
          firstAt: sorted[sorted.length - 1].created_at,
          recent7: items.filter((i) => +new Date(i.created_at) >= weekAgo).length,
          pendingTodos: sorted.filter((i) => i.cat === 'todo' && !i.done),
        };
      })
      .sort((a, b) => b.items.length - a.items.length || +new Date(b.lastAt) - +new Date(a.lastAt));
  }, [fragments]);

  const mainStats = useMemo(() => stats.filter((s) => s.items.length > 1), [stats]);
  const looseStats = useMemo(() => stats.filter((s) => s.items.length <= 1), [stats]);

  useEffect(() => {
    const loadSummaries = () => {
      api
        .listTopicSummaries()
        .then((list) => {
          const m: Record<string, { summary: string; updated_at: string }> = {};
          for (const s of list) m[s.topic] = { summary: s.summary, updated_at: s.updated_at };
          setSummaries(m);
        })
        .catch(() => undefined);
    };
    loadSummaries();
    const onSync = () => loadSummaries();
    window.addEventListener('grainever-data-sync', onSync);
    return () => window.removeEventListener('grainever-data-sync', onSync);
  }, []);

  useEffect(() => {
    if (selected && stats.some((s) => s.topic === selected)) return;
    setSelected((mainStats[0] ?? stats[0])?.topic ?? null);
  }, [stats, mainStats, selected]);

  useEffect(() => {
    if (mainStats.length === 0 && looseStats.length > 0) setLooseOpen(true);
  }, [mainStats.length, looseStats.length]);

  const cur = stats.find((s) => s.topic === selected) ?? null;
  const sm = cur ? summaries[cur.topic] : undefined;

  useEffect(() => {
    setMergeOpen(false);
    setMergeTarget('');
    setMergeErr('');
  }, [cur?.topic]);

  const openMerge = () => {
    if (!cur || merging) return;
    const firstOther = stats.find((s) => s.topic !== cur.topic)?.topic ?? '';
    setMergeTarget(firstOther);
    setMergeErr('');
    setMergeNotice('');
    setMergeOpen(true);
  };

  const mergePair = async (source: string, target: string) => {
    const res = await api.mergeTopics(source, target);
    setSummaries((m) => {
      const next = { ...m };
      delete next[source];
      delete next[res.target];
      return next;
    });
    setSuggestions((prev) =>
      prev.filter(
        (x) => x.source !== source && x.target !== source && x.source !== res.target,
      ),
    );
    setMergeNotice(`已将「${source}」的 ${res.moved} 条碎片合并到「${res.target}」`);
    setSelected(res.target);
    await onMerged?.();
    return res;
  };

  const doMerge = async () => {
    if (!cur || merging) return;
    const target = mergeTarget.trim().replace(/^#+/, '');
    if (!target) {
      setMergeErr('请选择或输入目标主题');
      return;
    }
    if (target.toLowerCase() === cur.topic.toLowerCase()) {
      setMergeErr('不能合并到同一个主题');
      return;
    }
    setMerging(true);
    setMergeErr('');
    setMergeNotice('');
    try {
      await mergePair(cur.topic, target);
      setMergeOpen(false);
    } catch (e) {
      setMergeErr(e instanceof Error ? e.message : '合并主题失败');
    } finally {
      setMerging(false);
    }
  };

  const loadSuggestions = async () => {
    if (suggesting) return;
    setSuggestOpen(true);
    setSuggestErr('');
    if (!aiEnabled) {
      setSuggestErr('尚未配置对话模型，请先到「设置 → AI 模型」配置后保存');
      return;
    }
    setSuggesting(true);
    try {
      const res = await api.topicMergeSuggestions();
      setSuggestions(res.merges);
      if (!res.merges.length) setSuggestErr('暂时没有明显重复的主题');
    } catch (e) {
      setSuggestErr(e instanceof Error ? e.message : '获取合并建议失败');
    } finally {
      setSuggesting(false);
    }
  };

  const applySuggestion = async (s: { source: string; target: string; reason: string }) => {
    if (merging) return;
    setMerging(true);
    setSuggestErr('');
    try {
      await mergePair(s.source, s.target);
    } catch (e) {
      setSuggestErr(e instanceof Error ? e.message : '合并主题失败');
    } finally {
      setMerging(false);
    }
  };

  const applyAllSuggestions = async () => {
    if (merging || !suggestions.length) return;
    setMerging(true);
    setSuggestErr('');
    let ok = 0;
    const failed: string[] = [];
    for (const s of [...suggestions]) {
      try {
        const res = await api.mergeTopics(s.source, s.target);
        ok += 1;
        setSummaries((m) => {
          const next = { ...m };
          delete next[s.source];
          delete next[res.target];
          return next;
        });
        setSelected(res.target);
      } catch (e) {
        failed.push(`${s.source}→${s.target}`);
      }
    }
    setSuggestions([]);
    if (ok > 0) {
      setMergeNotice(`已合并 ${ok} 组重复主题`);
      await onMerged?.();
    }
    if (failed.length) setSuggestErr(`部分未合并：${failed.join('、')}`);
    setMerging(false);
  };

  const quickPrompts = useMemo(() => {
    if (!cur) return [];
    const contentChars = cur.items.reduce((n, f) => n + (f.content || '').length, 0);
    if (cur.items.length < 2 || (cur.items.length < 3 && contentChars < 80)) return [];
    const prompts: string[] = [];
    if (cur.pendingTodos.length > 0) prompts.push('提炼下一步行动');
    if (cur.counts.proj > 0) prompts.push('梳理进展脉络');
    if (cur.counts.know > 0) prompts.push('归纳关键要点');
    if (prompts.length === 0) prompts.push('梳理进展脉络');
    if (prompts.length < 2) prompts.push('回看想法变化');
    return Array.from(new Set(prompts)).slice(0, 3);
  }, [cur]);

  const generateSummary = async (focus?: string) => {
    if (!cur || summarizing) return;
    if (!aiEnabled) {
      setErr('尚未配置对话模型，请先到「设置 → AI 模型」配置后保存');
      return;
    }
    setSummarizing(true);
    setErr('');
    try {
      const res = await api.summarizeTopic(cur.topic, focus);
      setSummaries((m) => ({
        ...m,
        [res.topic]: { summary: res.summary, updated_at: res.updated_at },
      }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成主题综述失败');
    } finally {
      setSummarizing(false);
    }
  };

  const heuristic = cur
    ? `「${cur.topic}」下共有 ${cur.items.length} 条碎片，以 ${(Object.keys(CATS) as Category[])
        .filter((k) => cur.counts[k] > 0)
        .map((k) => `${CATS[k].label} ${cur.counts[k]} 条`)
        .join('、')}为主；时间从 ${fmtDate(cur.firstAt)} 到 ${fmtDate(cur.lastAt)}，近 7 天新增 ${cur.recent7} 条。最近一条：${
        cur.items[0].summary || cur.items[0].content
      }`
    : '';

  const oldest = cur ? cur.items[cur.items.length - 1] : null;

  const timelineGroups = useMemo(() => {
    if (!cur) return [];
    const map = new Map<string, { date: string; items: Fragment[] }>();
    for (const f of cur.items) {
      const d = fmtDate(f.created_at);
      const g = map.get(d) ?? { date: d, items: [] };
      g.items.push(f);
      map.set(d, g);
    }
    return [...map.values()];
  }, [cur]);

  return (
    <>
      <div className="dk-top topics-top">
        <div className="topics-head-main">
          <div className="topics-kicker">TOPICS · 主题索引</div>
          <div className="topics-title-row">
            <h1>主题</h1>
            <div className="topics-sub">按主题聚合碎片，汇总构成、进展与要点</div>
            <span className="topics-count">
              共 <b className="num-mono">{stats.length}</b> 个主题
            </span>
          </div>
        </div>
        <div className="topics-head-right">
          <div className="dk-avatar" onClick={onOpenAuth} style={{ cursor: 'pointer' }} title="账户与个人资料">{avatarUrl ? <img className="dk-avatar-img" src={fileUrl(avatarUrl)} alt="头像" /> : (displayName || '拾').slice(0, 1)}</div>
        </div>
      </div>

      {err && <div className="dk-error">{err}</div>}

      <div className="topics-body">
        <aside className="topics-side">
          <div className="tps-head">
            <span>主题</span>
            <span className="tps-head-n num-mono">{stats.length}</span>
          </div>
          <div className="tps-list">
            {stats.length === 0 && (
              <div className="dk-empty" style={{ padding: '28px 8px' }}>
                <span className="dk-empty-ic">
                  <Icon name="tag" size={20} color="var(--ink-3)" />
                </span>
                <span className="dk-empty-title">还没有主题</span>
                <span className="dk-empty-sub">记几条碎片后，AI 会把同类内容归到同一个主题下</span>
              </div>
            )}
            {mainStats.map((s) => {
              const on = s.topic === selected;
              return (
                <button
                  key={s.topic}
                  className={'tps-item' + (on ? ' on' : '')}
                  onClick={() => setSelected(s.topic)}
                >
                  <span className="tps-hash">#</span>
                  <b className="tps-name">{s.topic}</b>
                  <span className="tps-n num-mono">{s.items.length}</span>
                </button>
              );
            })}
            {looseStats.length > 0 && (
              <button
                type="button"
                className="tps-loose-toggle"
                onClick={() => setLooseOpen((v) => !v)}
                title="只出现过一次的主题默认收纳在零散里"
              >
                <Icon name={looseOpen ? 'chev' : 'chev'} size={11} sw={2} style={{ transform: looseOpen ? 'rotate(90deg)' : 'none' }} />
                <span>零散 · 单条主题</span>
                <span className="tps-n num-mono">{looseStats.length}</span>
              </button>
            )}
            {looseOpen &&
              looseStats.map((s) => {
                const on = s.topic === selected;
                return (
                  <button
                    key={s.topic}
                    className={'tps-item tps-item--loose' + (on ? ' on' : '')}
                    onClick={() => setSelected(s.topic)}
                  >
                    <span className="tps-hash">#</span>
                    <b className="tps-name">{s.topic}</b>
                    <span className="tps-n num-mono">{s.items.length}</span>
                  </button>
                );
              })}
          </div>
        </aside>

        <div className="topics-main dk-scroll">
          {cur ? (
            <>
              <div className="tp-detail-head">
                <div className="tp-detail-kicker">主题档案 · DOSSIER</div>
                <h2 className="title">
                  <span className="hash">#</span>
                  {cur.topic}
                </h2>
                <div className="meta">
                  <span>
                    <b className="num-mono">{cur.items.length}</b> 条碎片
                  </span>
                  <span className="sep" />
                  <span>
                    {fmtDate(cur.firstAt)} — {fmtDate(cur.lastAt)}
                  </span>
                  <span className="sep" />
                  <span>
                    近 7 天新增 <b className="num-mono">{cur.recent7}</b> 条
                  </span>
                  <button
                    type="button"
                    className="tp-merge-link"
                    onClick={() => void loadSuggestions()}
                    disabled={suggesting}
                    title={aiEnabled ? '让 AI 找出可合并的重复主题' : '需要先配置对话模型'}
                  >
                    {suggesting ? '分析中…' : 'AI 合并建议'}
                  </button>
                  <button
                    type="button"
                    className="tp-merge-link"
                    onClick={openMerge}
                    title="手动把同义或重复主题合并到另一个主题下"
                  >
                    合并主题…
                  </button>
                </div>
                {mergeNotice && <div className="tp-merge-notice">{mergeNotice}</div>}
                {suggestOpen && (
                  <div className="tp-merge-panel tp-suggest-panel">
                    <div className="tp-merge-row">
                      <span>AI 合并建议</span>
                      <span className="grow" />
                      {suggestions.length > 0 && (
                        <button
                          type="button"
                          className="dk-btn"
                          disabled={merging}
                          onClick={() => void applyAllSuggestions()}
                        >
                          {merging ? '合并中…' : '全部合并'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="dk-btn ghost"
                        onClick={() => setSuggestOpen(false)}
                      >
                        关闭
                      </button>
                    </div>
                    {suggestErr && <div className="tp-merge-hint">{suggestErr}</div>}
                    {suggestions.map((s) => (
                      <div className="tp-suggest-row" key={`${s.source}->${s.target}`}>
                        <span className="tp-suggest-pair">
                          <b>#{s.source}</b> → <b>#{s.target}</b>
                        </span>
                        {s.reason && <span className="tp-suggest-reason">{s.reason}</span>}
                        <button
                          type="button"
                          className="dk-btn ghost"
                          disabled={merging}
                          onClick={() => void applySuggestion(s)}
                        >
                          合并
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {mergeOpen && (
                  <div className="tp-merge-panel">
                    <div className="tp-merge-row">
                      <span>将 #{cur.topic} 合并到</span>
                      <input
                        list="topic-merge-options"
                        value={mergeTarget}
                        placeholder="选择已有主题，或输入新主题名"
                        disabled={merging}
                        onChange={(e) => setMergeTarget(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void doMerge();
                          if (e.key === 'Escape') setMergeOpen(false);
                        }}
                      />
                      <datalist id="topic-merge-options">
                        {stats
                          .filter((s) => s.topic !== cur.topic)
                          .map((s) => (
                            <option key={s.topic} value={s.topic} />
                          ))}
                      </datalist>
                      <button
                        type="button"
                        className="dk-btn"
                        disabled={merging || !mergeTarget.trim()}
                        onClick={() => void doMerge()}
                      >
                        {merging ? '合并中…' : '确认合并'}
                      </button>
                      <button
                        type="button"
                        className="dk-btn ghost"
                        disabled={merging}
                        onClick={() => setMergeOpen(false)}
                      >
                        取消
                      </button>
                    </div>
                    <div className="tp-merge-hint">
                      合并后源主题下的碎片全部改归目标主题，旧主题名会作为别名保留，后续 AI 打标优先复用目标主题；两侧主题综述缓存会失效，需要时重新生成。
                    </div>
                    {mergeErr && <div className="dk-error">{mergeErr}</div>}
                  </div>
                )}
              </div>

              <div className="tp-grid">
                <div className="tp-card tp-breakdown">
                  <div className="tp-card-h">构成</div>
                  <StratBar
                    counts={[
                      cur.counts.proj,
                      cur.counts.think,
                      cur.counts.know,
                      cur.counts.todo,
                    ]}
                    height={8}
                  />
                  <div className="tp-legend">
                    {(Object.keys(CATS) as Category[]).map((k) => (
                      <span key={k}>
                        <i style={{ background: `var(--cat-${k})` }} />
                        {CATS[k].label} <b>{cur.counts[k]}</b>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="tp-card tp-stat">
                  <div className="tp-card-h">概览</div>
                  <div className="tp-stats">
                    <div>
                      <b>{cur.items.length}</b>
                      <span>碎片</span>
                    </div>
                    <div>
                      <b>{cur.recent7}</b>
                      <span>近 7 天</span>
                    </div>
                    <div>
                      <b>{cur.pendingTodos.length}</b>
                      <span>待办</span>
                    </div>
                    <div>
                      <b>{Math.max(1, Math.round((Date.now() - +new Date(cur.firstAt)) / 86400000))}</b>
                      <span>天数跨度</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="tp-card tp-summary">
                <div className="tp-card-h">
                  <Icon name="spark" size={14} sw={1.7} color="var(--pine)" />
                  主题综述
                  {sm && <span className="more">{fmtDate(sm.updated_at)} 更新</span>}
                  <button
                    className="tp-gen-btn"
                    disabled={summarizing}
                    title={!aiEnabled ? '需要先在设置里配置对话模型' : ''}
                    onClick={() => void generateSummary()}
                  >
                    {summarizing ? '生成中…' : sm ? '重新综述' : '生成综述'}
                  </button>
                </div>
                {sm ? (
                  <div className="tp-summary-text">{sm.summary}</div>
                ) : (
                  <>
                    <div className="tp-summary-text heuristic">{heuristic}</div>
                    <div className="tp-hint">
                      {aiEnabled ? '尚未生成 AI 综述，当前为规则汇总。' : '未配置对话模型，当前为规则汇总。'}
                    </div>
                  </>
                )}
                {quickPrompts.length > 0 && (
                  <div className="tp-quick-row">
                    <span className="tp-quick-hint">快捷提问</span>
                    {quickPrompts.map((p) => (
                      <button
                        key={p}
                        className="tp-quick"
                        disabled={summarizing || !aiEnabled}
                        title={!aiEnabled ? '需要先配置对话模型' : `让 AI 侧重「${p}」重新综述`}
                        onClick={() => void generateSummary(p)}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {cur.pendingTodos.length > 0 && (
                <div className="tp-card">
                  <div className="tp-card-h">
                    <Icon name="check" size={14} sw={1.9} color="var(--cat-todo)" />
                    该主题下的待办
                  </div>
                  <div className="tp-todos">
                    {cur.pendingTodos.map((t) => (
                      <button key={t.id} className="tp-todo-row" onClick={() => onOpen(t)}>
                        <span className="tp-todo-dot" />
                        <span className="tp-todo-t">{t.summary || t.content}</span>
                        {t.due_label && <span className="tp-todo-due">{t.due_label}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="tp-card">
                <div className="tp-card-h">
                  <Icon name="list" size={14} sw={1.7} color="var(--ink-2)" />
                  时间脉络
                  <span className="more">点击查看碎片详情</span>
                </div>
                <div className="tp-timeline">
                  {timelineGroups.map((g) => (
                    <div className="tp-tl-group" key={g.date}>
                      <div className="tp-tl-date">
                        <span className="num-mono">{g.date}</span>
                        <em>{g.items.length} 条</em>
                      </div>
                      <div className="tp-tl-items">
                        {g.items.map((f) => {
                          const cat = f.cat ?? 'think';
                          return (
                            <button
                              key={f.id}
                              className="tp-tl-row"
                              title={CATS[cat].label}
                              onClick={() => onOpen(f)}
                            >
                              <span className="tp-tl-dot" style={{ background: `var(--cat-${cat})` }} />
                              <span className="tp-tl-text">{f.summary || f.content}</span>
                              <span className="tp-tl-time num-mono">{fmtTime(f.created_at)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {oldest && (
                <div className="tp-card tp-origin">
                  <div className="tp-card-h">
                    <Icon name="clock" size={14} sw={1.7} color="var(--ink-2)" />
                    最早的起点
                  </div>
                  <div className="tp-origin-quote">「{oldest.summary || oldest.content}」</div>
                  <div className="tp-origin-meta">{fmtDate(oldest.created_at)}</div>
                </div>
              )}
            </>
          ) : (
            <div className="dk-empty">
              <span className="dk-empty-ic">
                <Icon name="tag" size={22} color="var(--ink-3)" />
              </span>
              <span className="dk-empty-title">选择一个主题查看汇总</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
