/** 常用节假日标记（离线静态表，公历日期） */
const HOLIDAYS: Record<string, string> = {
  // 2025
  '2025-01-01': '元旦',
  '2025-01-29': '春节',
  '2025-04-04': '清明节',
  '2025-05-01': '劳动节',
  '2025-05-31': '端午节',
  '2025-10-01': '国庆节',
  '2025-10-06': '中秋节',
  // 2026
  '2026-01-01': '元旦',
  '2026-02-17': '春节',
  '2026-04-05': '清明节',
  '2026-05-01': '劳动节',
  '2026-06-19': '端午节',
  '2026-09-25': '中秋节',
  '2026-10-01': '国庆节',
  // 2027
  '2027-01-01': '元旦',
  '2027-02-06': '春节',
  '2027-04-05': '清明节',
  '2027-05-01': '劳动节',
  '2027-06-09': '端午节',
  '2027-09-15': '中秋节',
  '2027-10-01': '国庆节',
};

export function holidayLabel(date: Date): string | null {
  const p = (n: number) => String(n).padStart(2, '0');
  const key = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return HOLIDAYS[key] ?? null;
}

export function isWeekend(date: Date): boolean {
  const d = date.getDay();
  return d === 0 || d === 6;
}
