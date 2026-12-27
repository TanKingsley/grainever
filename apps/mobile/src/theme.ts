import AsyncStorage from '@react-native-async-storage/async-storage';
import { CATS, type Category } from '@grainever/core';

export type ThemeMode = 'light' | 'dark';
export type ThemeChoice = 'system' | ThemeMode;
export type FontChoice = 'normal' | 'large';

export interface Palette {
  mode: ThemeMode;
  paper: string;
  card: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  pine: string;
  pineSolid: string;
  pineSoft: string;
  pineBorder: string;
  cats: typeof CATS;
  danger: string;
  dangerSolid: string;
  dangerSoft: string;
  dangerBorder: string;
  dangerStrong: string;
  dangerBright: string;
  warning: string;
  warningSolid: string;
  warningSoft: string;
  warningBorder: string;
  warningText: string;
  pendingBg: string;
  neutralBg: string;
  neutralMid: string;
  neutralStrong: string;
  neutralMuted: string;
  borderStrong: string;
  imageBg: string;
  backdrop: string;
}

const DARK_CATS: typeof CATS = {
  proj: { ...CATS.proj, color: '#95A9E6', soft: '#252C42' },
  think: { ...CATS.think, color: '#D9B16E', soft: '#3A3020' },
  know: { ...CATS.know, color: '#72BEA8', soft: '#1E332C' },
  todo: { ...CATS.todo, color: '#E38D77', soft: '#3A2722' },
};

export const LIGHT_PALETTE: Palette = {
  mode: 'light',
  paper: '#F3F4F0',
  card: '#FDFDFB',
  ink: '#26332D',
  ink2: '#5C6B63',
  ink3: '#96A29A',
  line: '#E3E6DF',
  pine: '#33604F',
  pineSolid: '#33604F',
  pineSoft: '#E7EFE9',
  pineBorder: '#D8E4DC',
  cats: CATS,
  danger: '#BF5B3F',
  dangerSolid: '#BF5B3F',
  dangerSoft: '#F7E8E2',
  dangerBorder: '#F0D5CA',
  dangerStrong: '#B3473E',
  dangerBright: '#D1544A',
  warning: '#A8752C',
  warningSolid: '#A8752C',
  warningSoft: '#F5EDDD',
  warningBorder: '#D9C7A7',
  warningText: '#8A6223',
  pendingBg: '#FBF6EC',
  neutralBg: '#EEF0EA',
  neutralMid: '#E8EAE4',
  neutralStrong: '#F1F0EB',
  neutralMuted: '#CDD3CB',
  borderStrong: '#C4CABF',
  imageBg: '#E9ECE7',
  backdrop: 'rgba(38,51,45,0.32)',
};

export const DARK_PALETTE: Palette = {
  mode: 'dark',
  paper: '#121815',
  card: '#1B231F',
  ink: '#E8EEE9',
  ink2: '#AAB8B0',
  ink3: '#8A9A91',
  line: '#2C3732',
  pine: '#82BBA3',
  pineSolid: '#3D7562',
  pineSoft: '#1F2E28',
  pineBorder: '#344C42',
  cats: DARK_CATS,
  danger: '#E58D77',
  dangerSolid: '#A84D3B',
  dangerSoft: '#392621',
  dangerBorder: '#57382F',
  dangerStrong: '#D26A5E',
  dangerBright: '#E07A6D',
  warning: '#D6A65D',
  warningSolid: '#8A642A',
  warningSoft: '#362E1F',
  warningBorder: '#5E4E33',
  warningText: '#E5BF80',
  pendingBg: '#282419',
  neutralBg: '#29322D',
  neutralMid: '#343D38',
  neutralStrong: '#343D38',
  neutralMuted: '#54615A',
  borderStrong: '#5B6861',
  imageBg: '#1F2622',
  backdrop: 'rgba(0,0,0,0.58)',
};

/** 可变主题对象：避免大规模改造所有组件，渲染前由根组件切换 */
export const T: Palette = { ...LIGHT_PALETTE };

export function applyThemeMode(mode: ThemeMode) {
  Object.assign(T, mode === 'dark' ? DARK_PALETTE : LIGHT_PALETTE);
}

const THEME_KEY = 'grainever-theme-choice';
const FONT_KEY = 'grainever-font-choice';

export async function loadThemeChoice(): Promise<ThemeChoice> {
  try {
    const saved = await AsyncStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    /* 忽略 */
  }
  return 'system';
}

export async function saveThemeChoice(choice: ThemeChoice) {
  try {
    await AsyncStorage.setItem(THEME_KEY, choice);
  } catch {
    /* 忽略 */
  }
}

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

export async function loadFontChoice(): Promise<FontChoice> {
  try {
    const saved = await AsyncStorage.getItem(FONT_KEY);
    if (saved === 'normal' || saved === 'large') return saved;
  } catch {
    /* 忽略 */
  }
  return 'normal';
}

export async function saveFontChoice(choice: FontChoice) {
  try {
    await AsyncStorage.setItem(FONT_KEY, choice);
  } catch {
    /* 忽略 */
  }
}
