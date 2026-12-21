export interface ThemeDef {
  id: string;
  name: string;
  desc: string;
  vars: Record<string, string>;
  preview: { paper: string; card: string; accent: string; ink: string };
  dark?: boolean;
}

const SHADOW_LIGHT: Record<string, string> = {
  '--shadow-1': '0 1px 2px rgba(24, 32, 28, 0.05), 0 2px 8px rgba(24, 32, 28, 0.04)',
  '--shadow-2': '0 6px 20px rgba(24, 32, 28, 0.09)',
  '--shadow-lift': '0 10px 30px rgba(24, 32, 28, 0.12)',
};

const SHADOW_DARK: Record<string, string> = {
  '--shadow-1': '0 1px 2px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.22)',
  '--shadow-2': '0 8px 24px rgba(0, 0, 0, 0.38)',
  '--shadow-lift': '0 12px 34px rgba(0, 0, 0, 0.45)',
};

/** 精心调过的主题：每套都定义完整的语义色（纸底/卡片/文字/线/强调/四类归属色/热力/阴影） */
export const THEMES: ThemeDef[] = [
  {
    id: 'paper',
    name: '温润纸墨',
    desc: '默认 · 温润纸底 + 松绿矿物色',
    preview: { paper: '#F3EFE6', card: '#FFFDF9', accent: '#2F6B5F', ink: '#1F2421' },
    vars: {
      '--paper': '#F3EFE6',
      '--card': '#FFFDF9',
      '--ink': '#1F2421',
      '--ink-2': '#58605B',
      '--ink-3': '#8A918C',
      '--line': 'rgba(31, 36, 33, 0.09)',
      '--check-border': '#C8C1B4',
      '--pine': '#2F6B5F',
      '--pine-soft': '#E4EDE8',
      '--on-accent': '#FFFFFF',
      '--side-bg': '#EEE9DE',
      '--side-bg-2': '#EAE4D7',
      '--chip-bg': '#ECE7DC',
      '--track': '#E6E0D4',
      '--heat-0': '#E8E2D6',
      '--heat-1': '#C6D8CF',
      '--heat-2': '#88B1A0',
      '--heat-3': '#38715F',
      '--cat-proj': '#3B5B73',
      '--cat-proj-soft': '#E6ECF1',
      '--cat-think': '#B5763A',
      '--cat-think-soft': '#F4E9DC',
      '--cat-know': '#2F6B5F',
      '--cat-know-soft': '#E2EFEC',
      '--cat-todo': '#9E473A',
      '--cat-todo-soft': '#F5E6E2',
      ...SHADOW_LIGHT,
    },
  },
  {
    id: 'mist',
    name: '雾蓝灰',
    desc: '冷调中性纸灰 + 沉稳靛蓝',
    preview: { paper: '#F4F6F8', card: '#FFFFFF', accent: '#2D5F8A', ink: '#1B2530' },
    vars: {
      '--paper': '#F4F6F8',
      '--card': '#FFFFFF',
      '--ink': '#1B2530',
      '--ink-2': '#4E5C6B',
      '--ink-3': '#8A96A3',
      '--line': '#E1E7ED',
      '--check-border': '#BFC9D3',
      '--pine': '#2D5F8A',
      '--pine-soft': '#E6EFF7',
      '--on-accent': '#FFFFFF',
      '--side-bg': '#ECF0F4',
      '--side-bg-2': '#E8EDF2',
      '--chip-bg': '#EDF1F5',
      '--track': '#E5EAF0',
      '--heat-0': '#E8EDF2',
      '--heat-1': '#C6D8E9',
      '--heat-2': '#91B6D7',
      '--heat-3': '#4F82B6',
      '--cat-proj': '#4A63A8',
      '--cat-proj-soft': '#E8ECF7',
      '--cat-think': '#A0723A',
      '--cat-think-soft': '#F3EDE3',
      '--cat-know': '#2E7468',
      '--cat-know-soft': '#E4F0EE',
      '--cat-todo': '#B96048',
      '--cat-todo-soft': '#F6EAE6',
      ...SHADOW_LIGHT,
    },
  },
  {
    id: 'sand',
    name: '暖米褐',
    desc: '暖调中性米纸 + 焦糖棕',
    preview: { paper: '#F6F3EC', card: '#FFFEFB', accent: '#9C5F36', ink: '#2E2820' },
    vars: {
      '--paper': '#F6F3EC',
      '--card': '#FFFEFB',
      '--ink': '#2E2820',
      '--ink-2': '#655B4E',
      '--ink-3': '#9B9183',
      '--line': '#E7E0D4',
      '--check-border': '#C8C0B2',
      '--pine': '#9C5F36',
      '--pine-soft': '#F3E7DB',
      '--on-accent': '#FFFFFF',
      '--side-bg': '#F0EBE0',
      '--side-bg-2': '#ECE6D9',
      '--chip-bg': '#F0EBE1',
      '--track': '#EAE4D8',
      '--heat-0': '#EDE7DB',
      '--heat-1': '#E2CFB6',
      '--heat-2': '#CFA67F',
      '--heat-3': '#AC774A',
      '--cat-proj': '#56628F',
      '--cat-proj-soft': '#ECEDF2',
      '--cat-think': '#A56A2A',
      '--cat-think-soft': '#F5EBDD',
      '--cat-know': '#3D7A62',
      '--cat-know-soft': '#E6F0EA',
      '--cat-todo': '#B5543A',
      '--cat-todo-soft': '#F7E8E2',
      ...SHADOW_LIGHT,
    },
  },
  {
    id: 'dark',
    name: '夜墨',
    desc: '暗黑 · 墨绿夜底 + 松石青',
    dark: true,
    preview: { paper: '#141917', card: '#1E2521', accent: '#63AD8D', ink: '#E9EEE9' },
    vars: {
      '--paper': '#141917',
      '--card': '#1E2521',
      '--ink': '#E9EEE9',
      '--ink-2': '#AEB9B1',
      '--ink-3': '#7A8880',
      '--line': '#2C3631',
      '--check-border': '#4A564F',
      '--pine': '#63AD8D',
      '--pine-soft': '#223A31',
      '--on-accent': '#0F1713',
      '--side-bg': '#1A211D',
      '--side-bg-2': '#161C19',
      '--chip-bg': '#28322C',
      '--track': '#222A26',
      '--heat-0': '#222A26',
      '--heat-1': '#2F4A3E',
      '--heat-2': '#437A60',
      '--heat-3': '#63AD8D',
      '--cat-proj': '#8CA0E6',
      '--cat-proj-soft': '#2A3147',
      '--cat-think': '#D7A55E',
      '--cat-think-soft': '#3A3122',
      '--cat-know': '#5FB89F',
      '--cat-know-soft': '#213B34',
      '--cat-todo': '#E28A70',
      '--cat-todo-soft': '#3F2A24',
      ...SHADOW_DARK,
    },
  },
  {
    id: 'night',
    name: '深蓝夜',
    desc: '暗黑 · 午夜蓝底 + 星蓝',
    dark: true,
    preview: { paper: '#0F141C', card: '#171F2B', accent: '#6FA3EC', ink: '#E8EDF4' },
    vars: {
      '--paper': '#0F141C',
      '--card': '#171F2B',
      '--ink': '#E8EDF4',
      '--ink-2': '#A6B3C4',
      '--ink-3': '#748196',
      '--line': '#293444',
      '--check-border': '#45536A',
      '--pine': '#6FA3EC',
      '--pine-soft': '#1C2B43',
      '--on-accent': '#0D1520',
      '--side-bg': '#131A24',
      '--side-bg-2': '#10161F',
      '--chip-bg': '#212C3B',
      '--track': '#1B2432',
      '--heat-0': '#1B2432',
      '--heat-1': '#273A58',
      '--heat-2': '#40618F',
      '--heat-3': '#6FA3EC',
      '--cat-proj': '#8BA4EC',
      '--cat-proj-soft': '#252F49',
      '--cat-think': '#D9B06E',
      '--cat-think-soft': '#3A3225',
      '--cat-know': '#63BFA7',
      '--cat-know-soft': '#1F3A35',
      '--cat-todo': '#E6937B',
      '--cat-todo-soft': '#3E2A25',
      ...SHADOW_DARK,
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
