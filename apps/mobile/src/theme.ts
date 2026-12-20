import { CATS, type Category } from '@grainever/core';

export const T = {
  paper: '#F3F4F0',
  card: '#FDFDFB',
  ink: '#26332D',
  ink2: '#5C6B63',
  ink3: '#96A29A',
  line: '#E3E6DF',
  pine: '#33604F',
  pineSoft: '#E7EFE9',
  cats: CATS,
};

export function catColor(cat: Category | null) {
  return cat ? T.cats[cat].color : T.ink3;
}

export function catLabel(cat: Category | null) {
  return cat ? T.cats[cat].label : '未分类';
}

export function fmtTime(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
