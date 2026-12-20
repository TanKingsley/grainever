import { useEffect, useState } from 'react';
import { CATS, type Category, type Fragment } from '@grainever/core';
import { fileUrl, type LinkInfo } from '../lib/api';
import { Icon } from './Icon';
import { CatChip, fmtDate, fmtTime, kindMeta } from './ui';

/**
 * 碎片详情抽屉：点卡片展开查阅
 * 分区：媒体预览 / 总结（AI 摘要）/ 原文 / 关键实体 / 元信息 / 底部操作
 */
export default function FragmentDrawer({
  f,
  onClose,
  onSetCat,
  onToggleDone,
  onDelete,
}: {
  f: Fragment;
  onClose: () => void;
  onSetCat: (cat: Category) => void;
  onToggleDone: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const cat = f.cat ?? 'think';
  const c = CATS[cat];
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
          <div className="drawer-head-left" style={{ ['--strat-c' as string]: c.color }}>
            <CatChip cat={cat} topic={f.topic} />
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

          <section className="drawer-sec">
            <div className="drawer-sec-h">
              <Icon name="spark" size={13} sw={1.7} color="#33604F" />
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
              <Icon name={km.icon} size={13} sw={1.7} color="#5C6B63" />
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
                <Icon name="tag" size={13} sw={1.7} color="#5C6B63" />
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
              <Icon name="inbox" size={13} sw={1.7} color="#5C6B63" />
              信息
            </div>
            <div className="drawer-meta">
              <div className="row">
                <span className="k">归属</span>
                <span className="v" style={{ color: c.color, fontWeight: 600 }}>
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
          <label className="drawer-cat">
            <span>归属</span>
            <select
              value={f.cat ?? ''}
              onChange={(e) => {
                const v = e.target.value as Category;
                if (v) onSetCat(v);
              }}
            >
              {!f.cat && (
                <option value="" disabled>
                  未分类
                </option>
              )}
              {(Object.keys(CATS) as Category[]).map((k) => (
                <option key={k} value={k}>
                  {CATS[k].label}
                </option>
              ))}
            </select>
          </label>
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
