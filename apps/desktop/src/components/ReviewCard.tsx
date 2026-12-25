import { useEffect, useState } from 'react';
import { CATS, type Category } from '@grainever/core';
import { api, type ReviewDigest, type ReviewItem } from '../lib/api';

const VALID_CATS: Category[] = ['proj', 'think', 'know', 'todo'];

/**
 * 昨日间隔重温：由定时任务按设定时间为昨天生成 1–3 条精选（优先有实体、从未点击过的知识/随想），
 * 支持「留着」延后 7 天再回看 /「已掌握」永久退出重温池。
 */
export default function ReviewCard({
  onOpen,
}: {
  onOpen?: (id: string, review?: ReviewDigest | null) => void;
}) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [day, setDay] = useState('');
  const [periodKind, setPeriodKind] = useState<'daily' | 'weekly'>('daily');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .reviewDaily()
        .then((res) => {
          if (cancelled) return;
          setItems(res.items ?? []);
          setDay(res.day ?? '');
          setPeriodKind(res.period_kind === 'weekly' ? 'weekly' : 'daily');
          setRangeStart(res.range_start ?? '');
          setRangeEnd(res.range_end ?? '');
        })
        .catch(() => undefined);
    };
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const act = async (id: string, action: 'later' | 'mastered' | 'worth') => {
    if (busy) return;
    setBusy(id + action);
    setErr('');
    try {
      await api.reviewFeedback(id, action);
      setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  if (!items.length) return null;

  const isWeekly = periodKind === 'weekly';
  const title = isWeekly ? '上周重温' : '昨日重温';
  const dateLabel = isWeekly && rangeStart && rangeEnd
    ? `${rangeStart.slice(5)}–${rangeEnd.slice(5)}`
    : day
      ? day.slice(5)
      : '';

  return (
    <section className="review-card" aria-label={title}>
      <div className="review-head">
        <b>{title}</b>
        {dateLabel && <span className="review-day num-mono">{dateLabel}</span>}
        <span className="review-count num-mono">{items.length}/3</span>
      </div>
      <div className="review-list">
        {items.map((it) => {
          const cat: Category = VALID_CATS.includes(it.cat as Category)
            ? (it.cat as Category)
            : 'think';
          const label = CATS[cat]?.label ?? '随想';
          const digest = it.review && typeof it.review === 'object' ? it.review : null;
          const title = digest?.title?.trim();
          const recap = digest?.summary?.trim() || it.summary || it.content;
          return (
            <article className="review-item" key={it.id}>
              <button
                className="review-item-main"
                title="查看完整重温梳理"
                onClick={() => onOpen?.(it.id, digest)}
              >
                <span className="review-meta">
                  <i style={{ background: `var(--cat-${cat})` }} />
                  <span style={{ color: `var(--cat-${cat})` }}>{label}</span>
                  {it.topic && <em>#{it.topic}</em>}
                  {it.carried_over && <span className="review-due">到期回顾</span>}
                  {digest?.source === 'llm' && <span className="review-ai">AI 梳理</span>}
                </span>
                {title && <span className="review-title">{title}</span>}
                <span className="review-text">{recap}</span>
              </button>
              <div className="review-actions">
                <button
                  className="review-btn"
                  disabled={!!busy}
                  title="7 天后再提醒我回看"
                  onClick={() => void act(it.id, 'later')}
                >
                  {busy === it.id + 'later' ? '…' : '留着'}
                </button>
                <button
                  className="review-btn primary"
                  disabled={!!busy}
                  title="已掌握，不再进入重温池"
                  onClick={() => void act(it.id, 'mastered')}
                >
                  {busy === it.id + 'mastered' ? '…' : '已掌握'}
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {err && <div className="review-err">{err}</div>}
    </section>
  );
}
