import { useEffect, useState } from 'react';
import { CATS, type Category, type Fragment } from '@grainever/core';
import { fileUrl, type LinkInfo, type ReviewDigest } from '../lib/api';
import { Icon } from './Icon';
import { TimePicker } from './TimePicker';
import { CatChip, CatPicker, catColorVar, fmtDate, fmtTime, kindMeta } from './ui';

/**
 * 碎片详情抽屉：点卡片展开查阅
 * 分区：媒体预览 / 总结（AI 摘要）/ 原文 / 关键实体 / 元信息 / 底部操作
 */
export default function FragmentDrawer({
  f,
  review,
  onClose,
  onSetCat,
  onEdit,
  onSetDueAt,
  onTogglePrivate,
  onToggleDone,
  onDelete,
}: {
  f: Fragment;
  review?: ReviewDigest | null;
  onClose: () => void;
  onSetCat: (cat: Category) => void;
  onEdit?: (text: string) => Promise<void>;
  onSetDueAt?: (iso: string | null) => void;
  onTogglePrivate?: () => void;
  onToggleDone?: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState('');
  const cat = f.cat ?? 'think';
  const c = CATS[cat];
  const catColor = catColorVar(cat);
  const km = kindMeta(f);
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const img = typeof meta.img === 'string' ? meta.img : '';
  const audio = typeof meta.audio === 'string' ? meta.audio : '';
  const link = meta.link && typeof meta.link === 'object' ? (meta.link as LinkInfo) : null;
  const pending = !!(meta.pending || meta.pendingUpdate);
  const pendingLabel = meta.pending ? '待同步（本地）' : meta.pendingUpdate ? '待同步（修改）' : '';

  const raw = (f.raw_text || f.content || '').trim();
  const summary = (f.summary ?? '').trim();
  const entities = f.entities ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editing]);

  useEffect(() => {
    setEditing(false);
    setDraft(raw);
    setEditErr('');
  }, [f.id]);

  const startEdit = () => {
    setDraft(raw);
    setEditErr('');
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!onEdit || savingEdit) return;
    const text = draft.trim();
    if (!text) {
      setEditErr('内容不能为空');
      return;
    }
    setSavingEdit(true);
    setEditErr('');
    try {
      await onEdit(text);
      setEditing(false);
    } catch (e) {
      setEditErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  };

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
              <img src={fileUrl(img)} alt="图片碎片" />
            </div>
          )}
          {f.kind === 'voice' && audio && (
            <div className="drawer-media drawer-audio">
              <audio controls preload="none" src={fileUrl(audio)} />
            </div>
          )}
          {f.kind === 'link' && link && (
            <div className="drawer-link">
              <span className="drawer-link-ic">
                <Icon name="link" size={16} />
              </span>
              <div>
                <div className="t">{link.title}</div>
                <div className="d">{link.domain}</div>
              </div>
            </div>
          )}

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
              <div className="row">
                <span className="k">主题</span>
                <span className="v">{f.topic ? `#${f.topic}` : '—'}</span>
              </div>
              <div className="row">
                <span className="k">标签</span>
                <span className="v">
                  {f.tags.length ? (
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
                  <span className="v drawer-url">{link.url}</span>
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
    </>
  );
}
