import { useEffect, useRef, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { api, type Project } from '../lib/api';
import { Icon } from './Icon';

type ProjectChatMessage = {
  role: 'user' | 'assistant';
  text: string;
  sources?: Fragment[];
  source?: string;
};

function cleanChatText(text: string) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,4}\s*/gm, '')
    .replace(/`([^`]+)`/g, '$1');
}

/** 项目问答面板：按项目加载历史、追问、清空与来源碎片跳转 */
export default function ProjectChatPanel({
  projectId,
  project,
  onOpenFragment,
}: {
  projectId: string;
  project: Project | null;
  onOpenFragment: (id: string) => void;
}) {
  const projectName = project?.name ?? '项目';
  const projectColor = project?.color ?? 'var(--pine)';

  const [chats, setChats] = useState<Record<string, ProjectChatMessage[]>>({});
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const messages = chats[projectId] ?? [];

  useEffect(() => {
    setInput('');
    setErr('');
    setCollapsed(false);
    setClearConfirm(false);
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .listProjectChat(projectId)
      .then((rows) => {
        if (cancelled) return;
        const list: ProjectChatMessage[] = rows.map((r) => ({
          role: r.role === 'assistant' ? 'assistant' : 'user',
          text: r.content,
          sources: Array.isArray(r.sources) ? r.sources : [],
          source: r.answer_source ?? undefined,
        }));
        setChats((prev) => ({ ...prev, [projectId]: list }));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [projectId, busy, messages.length]);

  const clearChat = async () => {
    if (busy) return;
    if (!clearConfirm) {
      setClearConfirm(true);
      window.setTimeout(() => setClearConfirm(false), 3000);
      return;
    }
    try {
      await api.clearProjectChat(projectId);
      setChats((prev) => ({ ...prev, [projectId]: [] }));
      setClearConfirm(false);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '清空历史失败');
    }
  };

  const ask = async (preset?: string) => {
    const q = (preset ?? input).trim();
    if (!q || busy || loading) return;
    setInput('');
    setErr('');
    setBusy(true);
    setChats((prev) => ({
      ...prev,
      [projectId]: [...(prev[projectId] ?? []), { role: 'user', text: q }],
    }));
    try {
      const res = await api.ask(q, projectId);
      setChats((prev) => ({
        ...prev,
        [projectId]: [
          ...(prev[projectId] ?? []),
          {
            role: 'assistant',
            text: res.answer,
            sources: res.hits?.slice(0, 4) ?? [],
            source: res.answer_source,
          },
        ],
      }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '项目问答失败');
    } finally {
      setBusy(false);
    }
  };

  return (
<aside className={'project-chat' + (collapsed ? ' collapsed' : '')}>
                    {collapsed ? (
                      <button
                        type="button"
                        className="pc-collapsed-btn"
                        title="展开项目问答"
                        onClick={() => setCollapsed(false)}
                      >
                        <Icon name="spark" size={14} sw={1.7} />
                        <span>项目问答</span>
                      </button>
                    ) : (
                      <>
                    <div className="pc-head">
                      <div className="pc-head-row">
                        <div className="pc-title">
                          <span className="dot" style={{ background: projectColor }} />
                          项目问答
                        </div>
                        <span className="pc-head-actions">
                          {messages.length > 0 && (
                            <button
                              type="button"
                              className={
                                'pc-clear-btn' + (clearConfirm ? ' confirm' : '')
                              }
                              title="清空项目问答历史"
                              onClick={() => void clearChat()}
                            >
                              {clearConfirm ? '确认清空？' : '清空'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="pc-collapse-btn"
                            title="收起项目问答"
                            onClick={() => setCollapsed(true)}
                          >
                            收起
                          </button>
                        </span>
                      </div>
                      <div className="pc-sub">{projectName}</div>
                    </div>
                    <div className="pc-quick">
                      {['总结这个项目', '最近在推进什么？', '还有哪些未解决的问题？'].map((q) => (
                        <button
                          key={q}
                          type="button"
                          disabled={busy || loading}
                          onClick={() => void ask(q)}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                    <div className="pc-messages">
                      {loading ? (
                        <div className="pc-empty">
                          <Icon name="spark" size={18} sw={1.6} />
                          <b>正在加载项目问答历史…</b>
                        </div>
                      ) : messages.length === 0 ? (
                        <div className="pc-empty">
                          <Icon name="spark" size={18} sw={1.6} />
                          <b>问问关于「{projectName}」的事</b>
                          <span>可以让我总结进展、整理结论、找未解决的问题，回答只基于这个项目里的碎片。</span>
                        </div>
                      ) : (
                        messages.map((m, idx) => (
                          <div
                            key={idx}
                            className={'pc-msg ' + (m.role === 'user' ? 'user' : 'assistant')}
                          >
                            <div className="pc-bubble">{m.role === 'assistant' ? cleanChatText(m.text) : m.text}</div>
                            {m.role === 'assistant' && m.sources && m.sources.length > 0 && (
                              <div className="pc-sources">
                                {m.source === 'llm' && <span className="pc-src-tag">AI 归纳</span>}
                                {m.sources.map((f) => (
                                  <button
                                    key={f.id}
                                    type="button"
                                    className="pc-source"
                                    onClick={() => onOpenFragment(f.id)}
                                    title="查看这条碎片"
                                  >
                                    {f.summary || f.content}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                      {busy && (
                        <div className="pc-msg assistant">
                          <div className="pc-bubble pc-thinking">正在翻看这个项目的碎片…</div>
                        </div>
                      )}
                      {err && <div className="pc-err">{err}</div>}
                      <div ref={endRef} />
                    </div>
                    <div className="pc-input">
                      <textarea
                        rows={1}
                        value={input}
                        disabled={loading}
                        placeholder="针对这个项目提问，例如：总结一下目前的结论…"
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void ask();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="cal-primary-btn"
                        disabled={!input.trim() || busy || loading}
                        onClick={() => void ask()}
                      >
                        {busy ? '思考中…' : '发送'}
                      </button>
                    </div>
                      </>
                    )}
                  </aside>
  );
}
