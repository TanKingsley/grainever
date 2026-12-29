import type { Fragment } from '@grainever/core';

export const MIN_YEAR = 2026;
export const MIN_MONTH_KEY = '2026-12';
export const MIN_START_MONTH = 12;

export function padMonth(m: number) {
  return String(m).padStart(2, '0');
}

export function monthKeyOf(iso: string | Date) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${padMonth(d.getMonth() + 1)}`;
}

export function monthLabelOf(key: string) {
  const [y, m] = key.split('-');
  return `${y}年${Number(m)}月`;
}

export function monthRange(key: string) {
  const [y, m] = key.split('-').map(Number);
  return {
    from: new Date(y, m - 1, 1, 0, 0, 0, 0).toISOString(),
    to: new Date(y, m, 1, 0, 0, 0, 0).toISOString(),
  };
}

export function shiftMonthKey(key: string, delta: number) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${padMonth(d.getMonth() + 1)}`;
}

export function defaultMonthForYear(year: number, currentYear: number, currentMonthNum: number) {
  if (year === MIN_YEAR) return MIN_START_MONTH;
  if (year === currentYear) return currentMonthNum;
  return 1;
}

export function monthsForYear(year: number, currentYear: number, currentMonthNum: number) {
  const from = year === MIN_YEAR ? MIN_START_MONTH : 1;
  const to = year === currentYear ? currentMonthNum : 12;
  const out: number[] = [];
  for (let m = to; m >= from; m--) out.push(m);
  return out;
}

export function startOfLocalDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export type DueTone = 'overdue' | 'today' | 'soon' | 'normal' | 'none';

export function dueToneOf(t: Pick<Fragment, 'done' | 'due_at'>, now: Date = new Date()): DueTone {
  if (t.done) return 'none';
  if (!t.due_at) return 'normal';
  const d = new Date(t.due_at);
  if (Number.isNaN(d.getTime())) return 'normal';
  const diff = Math.round((startOfLocalDay(d) - startOfLocalDay(now)) / 86400000);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'soon';
  return 'normal';
}

/** 语音碎片是否还没有转写文本（占位文案或处理中） */
export function isVoicePendingFragment(f: {
  kind: string;
  status?: string;
  content?: string | null;
  meta?: Record<string, unknown> | null;
}): boolean {
  if (f.kind !== 'voice') return false;
  const meta = f.meta ?? {};
  if (!meta.audio && !meta.audioKey) return false;
  if (f.status === 'processing') return true;
  return /待配置 ASR 转写|正在转写语音|语音已保存/.test(f.content ?? '');
}
