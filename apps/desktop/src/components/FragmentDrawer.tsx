import { useEffect, useRef, useState } from 'react';
import { CATS, hasMarkdownSyntax, type Category, type Fragment } from '@grainever/core';
import { fileUrl, type LinkInfo, type Project, type ReviewDigest } from '../lib/api';
import { Icon } from './Icon';
import { openExternalUrl } from '../lib/openUrl';
import { TimePicker } from './TimePicker';
import { MiniSelect } from './MiniSelect';
import { CatChip, CatPicker, catColorVar, fmtDate, fmtTime, isVoicePending, kindMeta } from './ui';
import Modal from './Modal';
import MarkdownView from './MarkdownView';

/**
 * 碎片详情抽屉：点卡片展开查阅
 * 分区：媒体预览 / 总结（AI 摘要）/ 原文 / 关键实体 / 元信息 / 底部操作
 */
export default function FragmentDrawer({
  f,
  review,
  onClose,
  onSetCat,
  projects,
  onSetProject,
  onSetTopic,
  onSetTags,
  onDismissProjectSuggestion,
  onEdit,
  onSetDueAt,
  onTogglePrivate,
  onToggleDone,
  asrEnabled,
  onRetranscribe,
  onOpenSettings,
  onDelete,
}: {
  f: Fragment;
  review?: ReviewDigest | null;
  onClose: () => void;
  onSetCat: (cat: Category) => void;
  projects?: Project[];
  onSetProject?: (projectId: string | null) => void;
  onSetTopic?: (topic: string | null) => void;
  onSetTags?: (tags: string[]) => void;
  onDismissProjectSuggestion?: () => void;
  onEdit?: (text: string) => Promise<void>;
  onSetDueAt?: (iso: string | null) => void;
  onTogglePrivate?: () => void;
  onToggleDone?: () => void;
  asrEnabled?: boolean;
  onRetranscribe?: () => Promise<number>;
  onOpenSettings?: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [bigMode, setBigMode] = useState<'edit' | 'split' | 'preview'>('preview');
  const bigTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const skipTopicBlurRef = useRef(false);
  const [topicDraft, setTopicDraft] = useState(f.topic ?? '');
  const [tagsDraft, setTagsDraft] = useState<string[]>(f.tags ?? []);
  const [tagInput, setTagInput] = useState('');
  const [draft, setDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState('');
  const [retranscribing, setRetranscribing] = useState(false);
  const [voiceMsg, setVoiceMsg] = useState('');
  const cat = f.cat ?? 'think';
  const c = CATS[cat];
  const catColor = catColorVar(cat);
  const km = kindMeta(f);
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const img = typeof meta.img === 'string' ? meta.img : '';
  const audio = typeof meta.audio === 'string' ? meta.audio : '';
  const link = meta.link && typeof meta.link === 'object' ? (meta.link as LinkInfo) : null;
  const extraLinks: LinkInfo[] = Array.isArray(meta.links)
    ? (meta.links as unknown[])
        .filter((x): x is LinkInfo => !!x && typeof x === 'object' && typeof (x as LinkInfo).url === 'string')
        .filter((x) => !link?.url || x.url !== link.url)
    : [];
  const fileHref = typeof meta.file === 'string' ? meta.file : '';
  const fileName = typeof meta.name === 'string' ? meta.name : '文件';
  const pending = !!(meta.pending || meta.pendingUpdate);
  const pendingLabel = meta.pending ? '待同步（本地）' : meta.pendingUpdate ? '待同步（修改）' : '';

  const raw = (f.raw_text || f.content || '').trim();
  const summary = (f.summary ?? '').trim();
  const entities = f.entities ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing && !viewerOpen && !expanded) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editing, viewerOpen, expanded]);

  useEffect(() => {
    setEditing(false);
    setViewerOpen(false);
    setExpanded(false);
    setBigMode('preview');
    setDraft(raw);
    setEditErr('');
  }, [f.id]);

  const startEdit = () => {
    setDraft(raw);
    setEditErr('');
    setEditing(true);
  };

  const persistEdit = async (): Promise<boolean> => {
    if (!onEdit || savingEdit) return false;
    const text = draft.trim();
    if (!text) {
      setEditErr('内容不能为空');
      return false;
    }
    setSavingEdit(true);
    setEditErr('');
    try {
      await onEdit(text);
      setEditing(false);
      return true;
    } catch (e) {
      setEditErr(e instanceof Error ? e.message : '保存失败');
      return false;
    } finally {
      setSavingEdit(false);
    }
  };

  const saveEdit = async () => {
    await persistEdit();
  };

  const openExpanded = () => {
    setDraft(raw);
    setEditErr('');
    setBigMode('preview');
    setExpanded(true);
  };

  const requestCloseExpanded = () => {
    if (draft.trim() !== raw.trim()) {
      if (!window.confirm('有未保存的修改，确定放弃吗？')) return;
    }
    setBigMode('preview');
    setExpanded(false);
    setDraft(raw);
    setEditErr('');
  };

  const saveExpanded = async () => {
    const ok = await persistEdit();
    if (ok) {
      setBigMode('preview');
      setExpanded(false);
    }
  };

  const insertMarkdown = (before: string, after: string, placeholder: string) => {
    const ta = bigTextareaRef.current;
    const start = ta?.selectionStart ?? draft.length;
    const end = ta?.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end) || placeholder;
    const next = draft.slice(0, start) + before + selected + after + draft.slice(end);
    setDraft(next);
    const selStart = start + before.length;
    const selEnd = selStart + selected.length;
    requestAnimationFrame(() => {
      const el = bigTextareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selStart, selEnd);
    });
  };

  const prefixLines = (prefix: string) => {
    const ta = bigTextareaRef.current;
    const start = ta?.selectionStart ?? draft.length;
    const end = ta?.selectionEnd ?? start;
    const lineStart = draft.lastIndexOf('\n', start - 1) + 1;
    const block = draft.slice(lineStart, end);
    const lines = block.split('\n');
    const changed = lines.map((l) => (l.startsWith(prefix) ? l : prefix + l)).join('\n');
    const next = draft.slice(0, lineStart) + changed + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      const el = bigTextareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(lineStart + prefix.length, lineStart + changed.length);
    });
  };

  const bigKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
      e.preventDefault();
      void saveExpanded();
      return;
    }
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'b') {
      e.preventDefault();
      insertMarkdown('**', '**', '粗体');
    } else if (k === 'i') {
      e.preventDefault();
      insertMarkdown('*', '*', '斜体');
    } else if (k === 'k') {
      e.preventDefault();
      insertMarkdown('[', '](https://)', '链接文字');
    } else if (e.key === '`') {
      e.preventDefault();
      insertMarkdown('`', '`', 'code');
    }
  };

  useEffect(() => {
    setTopicDraft(f.topic ?? '');
  }, [f.id, f.topic]);

  useEffect(() => {
    setTagsDraft(f.tags ?? []);
    setTagInput('');
  }, [f.id, f.tags]);

  const saveTopicValue = (raw: string) => {
    if (!onSetTopic) return;
    const next = raw.trim();
    if (next === (f.topic ?? '')) return;
    onSetTopic(next || null);
  };

  const addTagDraft = () => {
    if (!onSetTags) return;
    const t = tagInput.trim().replace(/^#+/, '');
    if (!t) return;
    setTagInput('');
    if (tagsDraft.some((x) => x.toLowerCase() === t.toLowerCase())) return;
    const next = [...tagsDraft, t];
    setTagsDraft(next);
    onSetTags(next);
  };

  const removeTagDraft = (tag: string) => {
    if (!onSetTags) return;
    const next = tagsDraft.filter((x) => x !== tag);
    setTagsDraft(next);
    onSetTags(next);
  };

  const projectSuggestion = (() => {
    if (f.project_id) return null;
    const meta = (f.meta ?? {}) as Record<string, unknown>;
    const raw = meta.project_suggestion;
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.project_id !== 'string' || typeof obj.name !== 'string') return null;
    return {
      project_id: obj.project_id,
      name: obj.name,
      reason: typeof obj.reason === 'string' ? obj.reason : '',
    };
  })();

  const dueLocalInput = (() => {
    if (!f.due_at) return '';
    const d = new Date(f.due_at);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  })();
  const dueDatePart = dueLocalInput ? dueLocalInput.slice(0, 10) : '';
  const dueTimePart = dueLocalInput ? dueLocalInput.slice(11, 16) : '09:00';

  const updateDue = (date: string, time: string) => {
    if (!onSetDueAt) return;
    if (!date) {
      onSetDueAt(null);
      return;
    }
    const [y, mo, da] = date.split('-').map(Number);
    const [hh, mm] = (time || '09:00').split(':').map(Number);
    const d = new Date(y, (mo || 1) - 1, da || 1, hh || 0, mm || 0, 0, 0);
    onSetDueAt(d.toISOString());
  };

  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="碎片详情">
        <header className="drawer-head">
          <div className="drawer-head-left" style={{ ['--strat-c' as string]: `var(--cat-${cat})` }}>
            <CatChip cat={cat} topic={f.topic} />
            {f.is_private && (
              <span className="private-chip">
                <Icon name="lock" size={10} sw={2} />
                私密
              </span>
            )}
            {pending && <span className="pending-badge">{pendingLabel || '待同步'}</span>}
          </div>
          <span className="drawer-time">
            {fmtDate(f.created_at)} {fmtTime(f.created_at)}
          </span>
          <button className="drawer-close" title="关闭（Esc）" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="drawer-body">
          {onTogglePrivate && (
            <div className={'drawer-privacy' + (f.is_private ? ' on' : '')}>
              <span className="ic">
                <Icon name="lock" size={14} sw={1.7} />
              </span>
              <div className="txt">
                <b>{f.is_private ? '私密保护已开启' : '私密内容保护'}</b>
                <span>
                  {f.is_private
                    ? '不调用 AI，不参与检索、问答、报告、重温与分享'
                    : '开启后不调用 AI，不进入检索 / 问答 / 报告 / 重温'}
                </span>
              </div>
              <button onClick={onTogglePrivate}>{f.is_private ? '取消私密' : '设为私密'}</button>
            </div>
          )}
          {f.kind === 'image' && img && (
            <div className="drawer-media">
              <button
                type="button"
                className="drawer-media-open"
                title="点击查看全图"
                onClick={() => setViewerOpen(true)}
              >
                <img src={fileUrl(img)} alt="图片碎片" />
                <span className="drawer-media-hint">
                  <Icon name="scan" size={11} sw={1.8} />
                  查看全图
                </span>
              </button>
            </div>
          )}
          {f.kind === 'voice' && audio && (
            <div className="drawer-media drawer-audio">
              <audio controls preload="none" src={fileUrl(audio)} />
            </div>
          )}
          {f.kind === 'voice' && isVoicePending(f) && (
            <div className="drawer-voice-pending">
              <div className="drawer-voice-pending-main">
                <span className="pending-badge voice-pending">
                  {f.status === 'processing' ? '转写中' : '待转写'}
                </span>
                <span>
                  {f.status === 'processing'
                    ? '正在识别这条语音，完成后会自动更新。'
                    : asrEnabled
                      ? '这条语音还没有转写出文字，可以重新转写。'
                      : '还没有配置语音识别（ASR）模型，配置后即可自动转写。'}
                </span>
              </div>
              <div className="drawer-voice-pending-actions">
                {asrEnabled ? (
                  <button
                    type="button"
                    className="dk-btn ghost"
                    disabled={retranscribing || f.status === 'processing'}
                    onClick={() => {
                      if (!onRetranscribe || retranscribing) return;
                      setRetranscribing(true);
                      setVoiceMsg('');
                      void onRetranscribe()
                        .then((queued) => {
                          setVoiceMsg(
                            queued > 0
                              ? '已提交重新转写，完成后会自动更新'
                              : '该语音没有可用的音频文件',
                          );
                        })
                        .catch((e) =>
                          setVoiceMsg(e instanceof Error ? e.message : '发起重新转写失败'),
                        )
                        .finally(() => setRetranscribing(false));
                    }}
                  >
                    {retranscribing ? '提交中…' : '重新转写'}
                  </button>
                ) : (
                  onOpenSettings && (
                    <button type="button" className="dk-btn" onClick={onOpenSettings}>
                      去配置 ASR
                    </button>
                  )
                )}
              </div>
              {voiceMsg && <div className="drawer-voice-msg">{voiceMsg}</div>}
            </div>
          )}
          {f.kind === 'file' && fileHref && (
            <div className="drawer-link">
              <span className="drawer-link-ic">
                <Icon name="file" size={16} />
              </span>
              <div>
                <a className="t" href={fileUrl(fileHref)} target="_blank" rel="noreferrer" download={fileName}>
                  {fileName}
                </a>
                <div className="d">文件 · 点击下载</div>
              </div>
            </div>
          )}
          {link && link.url && (
            <button
              type="button"
              className="drawer-link"
              data-link-url={link.url || undefined}
              title={link.url ? `打开原链接：${link.url}` : '网页链接'}
              disabled={!link.url}
              onClick={() => link.url && openExternalUrl(link.url)}
            >
              <span className="drawer-link-ic">
                <Icon name="link" size={16} />
              </span>
              <div className="drawer-link-main">
                <div className="t">{link.title || link.domain || link.url}</div>
                <div className="d">{link.url || link.domain}</div>
              </div>
              {link.url && (
                <span className="drawer-link-go">
                  打开
                  <Icon name="up" size={12} />
                </span>
              )}
            </button>
          )}
          {extraLinks.map((l) => (
            <button
              key={l.url}
              type="button"
              className="drawer-link"
              data-link-url={l.url}
              title={`打开原链接：${l.url}`}
              onClick={() => openExternalUrl(l.url)}
            >
              <span className="drawer-link-ic">
                <Icon name="link" size={16} />
              </span>
              <div className="drawer-link-main">
                <div className="t">{l.title || l.domain || l.url}</div>
                <div className="d">{l.url}</div>
              </div>
              <span className="drawer-link-go">
                打开
                <Icon name="up" size={12} />
              </span>
            </button>
          ))}

          {review && (review.title || review.summary || review.points?.length || review.questions?.length) && (
            <section className="drawer-sec drawer-review">
              <div className="drawer-sec-h">
                <Icon name="refresh" size={13} sw={1.8} color="var(--pine)" />
                重温梳理
                {review.source === 'llm' && <span className="review-ai">AI 梳理</span>}
              </div>
              {review.title && <div className="drawer-review-title">{review.title}</div>}
              {review.summary && <p className="drawer-review-summary">{review.summary}</p>}
              {review.points && review.points.length > 0 && (
                <ul className="drawer-review-points">
                  {review.points.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              )}
              {review.questions && review.questions.length > 0 && (
                <div className="drawer-review-questions">
                  <div className="q-label">想一想</div>
                  {review.questions.map((q, i) => (
                    <p key={i}>{q}</p>
                  ))}
                </div>
              )}
              {review.reason && (
                <div className="drawer-review-reason">
                  入选理由：{review.reason}
                  {typeof review.importance === 'number' ? ` · 重要性 ${review.importance}/5` : ''}
                </div>
              )}
            </section>
          )}

          <section className="drawer-sec">
            <div className="drawer-sec-h">
              <Icon name="spark" size={13} sw={1.7} color="var(--pine)" />
              总结
            </div>
            {summary ? (
              <p className="drawer-summary">{summary}</p>
            ) : (
              <p className="drawer-placeholder">
                暂无 AI 总结（未配置对话模型，或这条记录创建得比较早）
              </p>
            )}
          </section>

          <section className="drawer-sec">
            <div className="drawer-sec-h">
              <Icon name={km.icon} size={13} sw={1.7} color="var(--ink-2)" />
              {f.kind === 'voice' ? '转写原文' : f.kind === 'image' ? '图片原文 / OCR' : f.kind === 'link' ? '原文摘录' : '原文'}
              <div className="drawer-sec-actions">
                {link?.url && (
                  <button className="drawer-copy" onClick={() => openExternalUrl(link.url)}>
                    打开原链接
                  </button>
                )}
                {!editing && (
                  <button className="drawer-copy" onClick={openExpanded}>
                    展开
                  </button>
                )}
                {onEdit && !editing && (
                  <button className="drawer-copy" onClick={startEdit}>
                    编辑
                  </button>
                )}
                {!editing && (
                  <button className="drawer-copy" onClick={() => void copyRaw()}>
                    {copied ? '已复制' : '复制'}
                  </button>
                )}
              </div>
            </div>
            {editing ? (
              <div className="drawer-edit">
                <textarea
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="补充或修改这条碎片的内容…"
                  rows={8}
                  disabled={savingEdit}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void saveEdit();
                    if (e.key === 'Escape') {
                      setEditing(false);
                      setDraft(raw);
                      setEditErr('');
                    }
                  }}
                />
                {editErr && <div className="drawer-edit-err">{editErr}</div>}
                <div className="drawer-edit-foot">
                  <span className="drawer-edit-hint">保存后会按新内容重新生成摘要与标签；⌘/Ctrl + Enter 保存</span>
                  <div className="drawer-edit-actions">
                    <button
                      className="drawer-btn"
                      disabled={savingEdit}
                      onClick={() => {
                        setEditing(false);
                        setDraft(raw);
                        setEditErr('');
                      }}
                    >
                      取消
                    </button>
                    <button
                      className="drawer-btn primary"
                      disabled={savingEdit || !draft.trim()}
                      onClick={() => void saveEdit()}
                    >
                      {savingEdit ? '保存中…' : '保存修改'}
                    </button>
                  </div>
                </div>
              </div>
            ) : raw && hasMarkdownSyntax(raw) ? (
              <MarkdownView source={raw} className="drawer-raw" />
            ) : (
              <p className="drawer-raw">{raw || '（无原文）'}</p>
            )}
          </section>

          {entities.length > 0 && (
            <section className="drawer-sec">
              <div className="drawer-sec-h">
                <Icon name="tag" size={13} sw={1.7} color="var(--ink-2)" />
                关键实体
              </div>
              <div className="drawer-chips">
                {entities.map((e) => (
                  <span key={e} className="drawer-entity">
                    {e}
                  </span>
                ))}
              </div>
            </section>
          )}

          <section className="drawer-sec">
            <div className="drawer-sec-h">
              <Icon name="inbox" size={13} sw={1.7} color="var(--ink-2)" />
              信息
            </div>
            <div className="drawer-meta">
              <div className="row">
                <span className="k">归属</span>
                <span className="v" style={{ color: catColor, fontWeight: 600 }}>
                  {c.label}
                </span>
              </div>
              {onSetProject && (
                <div className="row">
                  <span className="k">项目</span>
                  <span className="v">
                    <div className="drawer-project-select">
                      <MiniSelect
                        value={f.project_id ?? ''}
                        options={[
                          { value: '', label: '未归属项目' },
                          ...(f.project_id &&
                          !(projects ?? []).some((p) => p.id === f.project_id)
                            ? [{ value: f.project_id, label: '当前项目' }]
                            : []),
                          ...(projects ?? []).map((p) => ({
                            value: p.id,
                            label: p.name,
                          })),
                        ]}
                        onChange={(v) => onSetProject(v || null)}
                      />
                    </div>
                  </span>
                </div>
              )}
              {onSetProject && projectSuggestion && (
                <div className="row drawer-suggest-row">
                  <span className="k" />
                  <span className="v drawer-project-suggest">
                    <span className="txt">
                      AI 建议归入「{projectSuggestion.name}」
                      {projectSuggestion.reason ? ` · ${projectSuggestion.reason}` : ''}
                    </span>
                    <span className="actions">
                      <button
                        type="button"
                        className="accept"
                        onClick={() => onSetProject(projectSuggestion.project_id)}
                      >
                        采用
                      </button>
                      <button
                        type="button"
                        className="ignore"
                        onClick={() => onDismissProjectSuggestion?.()}
                      >
                        忽略
                      </button>
                    </span>
                  </span>
                </div>
              )}
              <div className="row">
                <span className="k">主题</span>
                <span className="v">
                  {onSetTopic ? (
                    <input
                      className="drawer-topic-input"
                      value={topicDraft}
                      placeholder="未设置主题"
                      onChange={(e) => setTopicDraft(e.target.value)}
                      onBlur={(e) => {
                        if (skipTopicBlurRef.current) {
                          skipTopicBlurRef.current = false;
                          return;
                        }
                        saveTopicValue(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          (e.target as HTMLInputElement).blur();
                        }
                        if (e.key === 'Escape') {
                          skipTopicBlurRef.current = true;
                          setTopicDraft(f.topic ?? '');
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                    />
                  ) : f.topic ? (
                    `#${f.topic}`
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              <div className="row">
                <span className="k">标签</span>
                <span className="v">
                  {onSetTags ? (
                    <div className="drawer-tags-edit">
                      {tagsDraft.map((t) => (
                        <span key={t} className="tag drawer-tag-edit">
                          #{t}
                          <button
                            type="button"
                            title="移除标签"
                            onClick={() => removeTagDraft(t)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        className="drawer-tag-input"
                        value={tagInput}
                        placeholder={tagsDraft.length ? '+ 标签' : '+ 添加标签'}
                        onChange={(e) => setTagInput(e.target.value)}
                        onBlur={addTagDraft}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                            e.preventDefault();
                            addTagDraft();
                          }
                          if (e.key === 'Backspace' && !tagInput && tagsDraft.length) {
                            removeTagDraft(tagsDraft[tagsDraft.length - 1]);
                          }
                        }}
                      />
                    </div>
                  ) : f.tags.length ? (
                    f.tags.map((t) => (
                      <span key={t} className="tag" style={{ marginRight: 5 }}>
                        #{t}
                      </span>
                    ))
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              <div className="row">
                <span className="k">时限</span>
                <span className="v">
                  {f.due_label ? (
                    <span className="due-chip">{f.due_label}</span>
                  ) : f.cat === 'todo' && !f.done ? (
                    <span className="due-chip soft">待确认</span>
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              {f.cat === 'todo' && onSetDueAt && (
                <div className="row">
                  <span className="k">提醒时间</span>
                  <span className="v drawer-due-edit">
                    <div className="drawer-due-inline">
                      <input
                        type="date"
                        className="cal-dt-date drawer-due-date"
                        value={dueDatePart}
                        onChange={(e) => updateDue(e.target.value, dueTimePart)}
                      />
                      {f.due_at && (
                        <TimePicker
                          value={dueTimePart}
                          onChange={(t) => updateDue(dueDatePart, t)}
                        />
                      )}
                    </div>
                    {f.due_at && (
                      <button
                        type="button"
                        className="drawer-due-clear"
                        onClick={() => onSetDueAt(null)}
                      >
                        清除
                      </button>
                    )}
                  </span>
                </div>
              )}
              <div className="row">
                <span className="k">状态</span>
                <span className="v">{f.done ? '已完成' : '未完成'}</span>
              </div>
              <div className="row">
                <span className="k">来源</span>
                <span className="v">
                  <Icon name={km.icon} size={12} sw={1.6} style={{ display: 'inline-block', verticalAlign: -2, marginRight: 4 }} />
                  {km.label}
                  {f.source ? ` · ${f.source}` : ''}
                </span>
              </div>
              {link && (
                <div className="row">
                  <span className="k">链接</span>
                  <span className="v">
                    {link.url ? (
                      <button
                        type="button"
                        className="drawer-url-btn"
                        title="打开原链接"
                        onClick={() => openExternalUrl(link.url)}
                      >
                        {link.url}
                        <Icon name="up" size={11} />
                      </button>
                    ) : (
                      <span className="drawer-url">{link.domain}</span>
                    )}
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>

        <footer className="drawer-foot">
          <div className="drawer-cat">
            <span>归属</span>
            <CatPicker value={f.cat} onChange={onSetCat} size="md" />
          </div>
          <div className="drawer-actions">
            {f.cat === 'todo' ? (
              <button className="drawer-btn" onClick={onToggleDone}>
                <Icon name="check" size={13} sw={2} />
                {f.done ? '恢复待办' : '标记完成'}
              </button>
            ) : (
              <button className="drawer-btn" onClick={() => onSetCat('todo')}>
                <Icon name="check" size={13} sw={2} />
                转为待办
              </button>
            )}
            <button
              className={'drawer-btn danger' + (confirmDel ? ' confirm' : '')}
              title={confirmDel ? '再次点击确认删除' : '删除这条碎片（需二次确认）'}
              onClick={() => {
                if (!confirmDel) {
                  setConfirmDel(true);
                  window.setTimeout(() => setConfirmDel(false), 3000);
                } else {
                  setConfirmDel(false);
                  onDelete();
                }
              }}
              onMouseLeave={() => setConfirmDel(false)}
            >
              {confirmDel ? '确认删除？' : '删除'}
            </button>
          </div>
        </footer>
      </aside>
      {viewerOpen && img && (
        <Modal
          backdropClassName="image-viewer-backdrop"
          panelClassName="image-viewer-panel"
          ariaLabel="查看图片"
          onClose={() => setViewerOpen(false)}
        >
          <button
            type="button"
            className="image-viewer-close"
            title="关闭（Esc）"
            onClick={() => setViewerOpen(false)}
          >
            ×
          </button>
          <img src={fileUrl(img)} alt="图片碎片大图" />
        </Modal>
      )}
      {expanded && (
        <Modal
          backdropClassName="modal-backdrop md-big-backdrop"
          panelClassName="md-big-modal"
          ariaLabel="原文展开查看与编辑"
          onClose={requestCloseExpanded}
        >
          <div className="md-big-head">
            <div className="md-big-title">
              <Icon name={km.icon} size={14} sw={1.7} color="var(--ink-2)" />
              <span>
                {f.kind === 'voice'
                  ? '转写原文'
                  : f.kind === 'image'
                    ? '图片原文 / OCR'
                    : f.kind === 'link'
                      ? '原文摘录'
                      : '原文'}
              </span>
              <em className="num-mono">{draft.length} 字</em>
            </div>
            <div className="md-big-actions">
              {onEdit && (
                <div className="md-big-modes" role="tablist" aria-label="原文视图模式">
                  {(['edit', 'split', 'preview'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={bigMode === m}
                      className={bigMode === m ? 'on' : ''}
                      onClick={() => setBigMode(m)}
                    >
                      {m === 'edit' ? '编辑' : m === 'split' ? '分栏' : '预览'}
                    </button>
                  ))}
                </div>
              )}
              {draft.trim() !== raw.trim() && <span className="md-big-dirty">未保存</span>}
              <button type="button" className="drawer-copy" onClick={() => void copyRaw()}>
                {copied ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                className="drawer-close"
                title="关闭（Esc）"
                onClick={requestCloseExpanded}
              >
                ×
              </button>
            </div>
          </div>
          {bigMode !== 'preview' && (
            <div className="md-big-toolbar" role="toolbar" aria-label="Markdown 格式工具">
              {[
                { label: 'H2', title: '标题', run: () => prefixLines('## ') },
                { label: 'B', title: '粗体（⌘/Ctrl+B）', run: () => insertMarkdown('**', '**', '粗体'), bold: true },
                { label: 'I', title: '斜体（⌘/Ctrl+I）', run: () => insertMarkdown('*', '*', '斜体'), italic: true },
                { label: '`', title: '行内代码（⌘/Ctrl+`）', run: () => insertMarkdown('`', '`', 'code'), mono: true },
                { label: '代码块', title: '代码块', run: () => insertMarkdown('\n```\n', '\n```\n', 'code') },
                { label: '链接', title: '链接（⌘/Ctrl+K）', run: () => insertMarkdown('[', '](https://)', '链接文字') },
                { label: '列表', title: '无序列表', run: () => prefixLines('- ') },
                { label: '引用', title: '引用', run: () => prefixLines('> ') },
              ].map((b) => (
                <button
                  key={b.label}
                  type="button"
                  title={b.title}
                  onClick={b.run}
                  style={{
                    fontWeight: b.bold ? 700 : undefined,
                    fontStyle: b.italic ? 'italic' : undefined,
                    fontFamily: b.mono ? 'var(--font-mono)' : undefined,
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>
          )}
          {bigMode === 'preview' ? (
            <div className="md-big-body">
              {draft && hasMarkdownSyntax(draft) ? (
                <MarkdownView source={draft} />
              ) : (
                <p className="md-big-plain">{draft || '（无原文）'}</p>
              )}
            </div>
          ) : bigMode === 'edit' ? (
            <textarea
              ref={bigTextareaRef}
              className="md-big-editor-full"
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="使用 Markdown 编辑原文…"
              disabled={savingEdit}
              spellCheck={false}
              onKeyDown={bigKeyDown}
            />
          ) : (
            <div className="md-big-edit">
              <textarea
                ref={bigTextareaRef}
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="使用 Markdown 编辑原文…"
                disabled={savingEdit}
                spellCheck={false}
                onKeyDown={bigKeyDown}
              />
              <div className="md-big-preview">
                <div className="md-big-preview-h">实时预览</div>
                <div className="md-big-preview-body">
                  {draft.trim() ? (
                    <MarkdownView source={draft} />
                  ) : (
                    <span className="md-big-placeholder">（空内容）</span>
                  )}
                </div>
              </div>
            </div>
          )}
          {editErr && <div className="md-big-err">{editErr}</div>}
          {bigMode !== 'preview' && (
            <div className="md-big-foot">
              <span>
                ⌘/Ctrl+B 粗体 · I 斜体 · K 链接 · ` 行内代码 · S/Enter 保存 · 保存后会重新生成摘要与标签
              </span>
              <div className="md-big-foot-actions">
                <button
                  type="button"
                  className="drawer-btn"
                  disabled={savingEdit}
                  onClick={requestCloseExpanded}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="drawer-btn primary"
                  disabled={savingEdit || !draft.trim()}
                  onClick={() => void saveExpanded()}
                >
                  {savingEdit ? '保存中…' : '保存修改'}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
