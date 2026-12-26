export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function dayStart(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function dayLabel(d: Date) {
  const now = new Date();
  const diff = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  if (diff === 0) return `今天 · ${md}`;
  if (diff === 1) return `昨天 · ${md}`;
  const year = d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : '';
  return `${year}${md}`;
}

export function fmtFullTime(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function dayPad2(n: number) {
  return String(n).padStart(2, '0');
}

export function localDayStr(d: Date) {
  return `${d.getFullYear()}-${dayPad2(d.getMonth() + 1)}-${dayPad2(d.getDate())}`;
}

export function parseLocalDay(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

export function shiftLocalDay(day: string, delta: number) {
  const d = parseLocalDay(day);
  d.setDate(d.getDate() + delta);
  return localDayStr(d);
}

export function diaryDayLabel(day: string) {
  const d = parseLocalDay(day);
  const today = localDayStr(new Date());
  const yesterday = shiftLocalDay(today, -1);
  const base = `${d.getMonth() + 1}月${d.getDate()}日 · ${WEEKDAYS[d.getDay()]}`;
  if (day === today) return `今天 · ${base}`;
  if (day === yesterday) return `昨天 · ${base}`;
  if (d.getFullYear() !== new Date().getFullYear()) return `${d.getFullYear()}年${base}`;
  return base;
}

export function fmtClock(iso: string) {
  const d = new Date(iso);
  return `${dayPad2(d.getHours())}:${dayPad2(d.getMinutes())}`;
}

export function fmtFileSize(bytes: number) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
