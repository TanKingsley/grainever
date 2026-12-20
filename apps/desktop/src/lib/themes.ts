export interface ThemeDef {
  id: string;
  name: string;
  desc: string;
  vars: Record<string, string>;
  preview: { paper: string; card: string; accent: string; ink: string };
  dark?: boolean;
}

/** 多套主题：只调整中性色/主强调色/背景层次，四类归属色保持语义不变 */
export const THEMES: ThemeDef[] = [
  {
    id: 'paper',
    name: '沉积纸感',
    desc: '原版 · 冷调纸白 + 松绿',
    preview: { paper: '#F2F3EE', card: '#FFFFFF', accent: '#2F5D4A', ink: '#22302A' },
    vars: {
      '--paper': '#F2F3EE',
      '--card': '#FFFFFF',
      '--ink': '#22302A',
      '--ink-2': '#56655D',
      '--ink-3': '#8E9B93',
      '--line': '#E3E7DF',
      '--pine': '#2F5D4A',
      '--pine-soft': '#E6EFE9',
      '--side-bg': '#ECEFE8',
      '--side-bg-2': '#E9EDE5',
      '--chip-bg': '#EEF1EB',
      '--track': '#E7EAE3',
      '--heat-0': '#E8EAE3',
      '--heat-1': '#C9DCCE',
      '--heat-2': '#93B8A3',
      '--heat-3': '#578C70',
    },
  },
  {
    id: 'mist',
    name: '雾霭蓝',
    desc: '冷静清透 · 靛蓝 + 薄雾灰',
    preview: { paper: '#F1F4F7', card: '#FFFFFF', accent: '#2E5F8C', ink: '#1D2A36' },
    vars: {
      '--paper': '#F1F4F7',
      '--card': '#FFFFFF',
      '--ink': '#1D2A36',
      '--ink-2': '#4E5F70',
      '--ink-3': '#8A98A8',
      '--line': '#E0E7EE',
      '--pine': '#2E5F8C',
      '--pine-soft': '#E4EEF8',
      '--side-bg': '#E8EEF4',
      '--side-bg-2': '#E4EBF2',
      '--chip-bg': '#EAF0F5',
      '--track': '#E3E9EF',
      '--heat-0': '#E6ECF2',
      '--heat-1': '#C4D6E8',
      '--heat-2': '#8FB4D6',
      '--heat-3': '#4C7FB4',
    },
  },
  {
    id: 'sand',
    name: '暖沙陶',
    desc: '温润纸黄 + 陶土橘',
    preview: { paper: '#F6F1E8', card: '#FFFDF9', accent: '#A45F35', ink: '#322A21' },
    vars: {
      '--paper': '#F6F1E8',
      '--card': '#FFFDF9',
      '--ink': '#322A21',
      '--ink-2': '#6B5E4F',
      '--ink-3': '#A19685',
      '--line': '#E8DFD1',
      '--pine': '#A45F35',
      '--pine-soft': '#F4E6D8',
      '--side-bg': '#F0E9DC',
      '--side-bg-2': '#EDE5D6',
      '--chip-bg': '#F1EBDF',
      '--track': '#EBE3D4',
      '--heat-0': '#EDE5D5',
      '--heat-1': '#E5C7AA',
      '--heat-2': '#D49B6B',
      '--heat-3': '#B9723F',
    },
  },
  {
    id: 'teal',
    name: '松烟青',
    desc: '石墨灰 + 深松青',
    preview: { paper: '#F3F4F4', card: '#FFFFFF', accent: '#2C636E', ink: '#1E2426' },
    vars: {
      '--paper': '#F3F4F4',
      '--card': '#FFFFFF',
      '--ink': '#1E2426',
      '--ink-2': '#536065',
      '--ink-3': '#8D999D',
      '--line': '#E2E6E7',
      '--pine': '#2C636E',
      '--pine-soft': '#E3EFF1',
      '--side-bg': '#E9EDEE',
      '--side-bg-2': '#E5EAEB',
      '--chip-bg': '#EBEFEF',
      '--track': '#E4E9EA',
      '--heat-0': '#E6EAEB',
      '--heat-1': '#C2D6DA',
      '--heat-2': '#89B4BC',
      '--heat-3': '#46818C',
    },
  },
  {
    id: 'plum',
    name: '藕荷紫',
    desc: '柔和藕粉灰 + 黛紫',
    preview: { paper: '#F5F2F6', card: '#FFFFFF', accent: '#6D4C8C', ink: '#2A2331' },
    vars: {
      '--paper': '#F5F2F6',
      '--card': '#FFFFFF',
      '--ink': '#2A2331',
      '--ink-2': '#5D5367',
      '--ink-3': '#9A92A3',
      '--line': '#E7E2EB',
      '--pine': '#6D4C8C',
      '--pine-soft': '#EEE7F5',
      '--side-bg': '#EEEAF1',
      '--side-bg-2': '#EAE5EE',
      '--chip-bg': '#EFEBF2',
      '--track': '#E9E4ED',
      '--heat-0': '#EBE6EF',
      '--heat-1': '#D6C5E4',
      '--heat-2': '#B494CE',
      '--heat-3': '#8A61AF',
    },
  },
  {
    id: 'dark',
    name: '夜墨',
    desc: '暗黑 · 墨绿夜底 + 松石青',
    dark: true,
    preview: { paper: '#151A17', card: '#1F2622', accent: '#5FA98A', ink: '#E8EDE7' },
    vars: {
      '--paper': '#151A17',
      '--card': '#1F2622',
      '--ink': '#E8EDE7',
      '--ink-2': '#AEB9B1',
      '--ink-3': '#7C8981',
      '--line': '#2E3832',
      '--pine': '#5FA98A',
      '--pine-soft': '#243A31',
      '--side-bg': '#1B211D',
      '--side-bg-2': '#171C19',
      '--chip-bg': '#2A332D',
      '--track': '#232B26',
      '--heat-0': '#232B26',
      '--heat-1': '#2F4A3E',
      '--heat-2': '#3F7259',
      '--heat-3': '#5FA98A',
    },
  },
  {
    id: 'night',
    name: '深蓝夜',
    desc: '暗黑 · 午夜蓝底 + 星蓝',
    dark: true,
    preview: { paper: '#10151E', card: '#18202C', accent: '#6C9EE8', ink: '#E6EBF2' },
    vars: {
      '--paper': '#10151E',
      '--card': '#18202C',
      '--ink': '#E6EBF2',
      '--ink-2': '#A8B4C4',
      '--ink-3': '#738094',
      '--line': '#2A3444',
      '--pine': '#6C9EE8',
      '--pine-soft': '#1E2C42',
      '--side-bg': '#141A24',
      '--side-bg-2': '#11161F',
      '--chip-bg': '#232D3C',
      '--track': '#1D2634',
      '--heat-0': '#1D2634',
      '--heat-1': '#273A58',
      '--heat-2': '#3F5F90',
      '--heat-3': '#6C9EE8',
    },
  },
];

const KEY = 'grainever-theme';

export function getSavedTheme(): string {
  try {
    const id = localStorage.getItem(KEY);
    if (id && THEMES.some((t) => t.id === id)) return id;
  } catch {
    /* 忽略 */
  }
  return 'paper';
}

export function applyTheme(id: string) {
  const t = THEMES.find((x) => x.id === id) ?? THEMES[0];
  const root = document.documentElement;
  root.setAttribute('data-theme', t.id);
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
  try {
    localStorage.setItem(KEY, t.id);
  } catch {
    /* 忽略 */
  }
}
