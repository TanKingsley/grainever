import { useEffect, useState } from 'react';
import { CATS, type Category, type Fragment } from '@grainever/core';
import { fileUrl, type LinkInfo, type ReviewDigest } from '../lib/api';
import { Icon } from './Icon';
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
  onTogglePrivate,
  onToggleDone,
  onDelete,
}: {
  f: Fragment;
  review?: ReviewDigest | null;
  onClose: () => void;
  onSetCat: (cat: Category) => void;
  onTogglePrivate?: () => void;
  onToggleDone: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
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
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
              <button className="drawer-copy" onClick={() => void copyRaw()}>
                {copied ? '已复制' : '复制'}
              </button>
            </div>
            <p className="drawer-raw">{raw || '（无原文）'}</p>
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
