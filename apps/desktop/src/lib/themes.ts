export interface ThemeDef {
  id: string;
  name: string;
  desc: string;
  vars: Record<string, string>;
  preview: { paper: string; card: string; accent: string; ink: string };
  dark?: boolean;
}

type Palette = {
  canvas: string;
  rail: string;
  railRight: string;
  surface: string;
  surfaceSolid: string;
  dock: string;
  dock2: string;
  ink: string;
  ink2: string;
  ink3: string;
  hairline: string;
  hairlineStrong: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  chip: string;
  track: string;
  checkBorder: string;
  hover: string;
  heat: [string, string, string, string];
  proj: [string, string];
  think: [string, string];
  know: [string, string];
  todo: [string, string];
  seal: string;
  dark: boolean;
};

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [31, 36, 33];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function alpha(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function buildVars(p: Palette): Record<string, string> {
  const shadow1 = p.dark
    ? '0 1px 2px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.22)'
    : '0 1px 2px rgba(24, 32, 28, 0.05), 0 2px 8px rgba(24, 32, 28, 0.04)';
  const shadow2 = p.dark
    ? '0 8px 24px rgba(0, 0, 0, 0.38)'
    : '0 6px 20px rgba(24, 32, 28, 0.09)';
  const shadowLift = p.dark
    ? '0 12px 34px rgba(0, 0, 0, 0.45)'
    : '0 10px 30px rgba(24, 32, 28, 0.12)';
  const shadowFloat = p.dark
    ? '0 18px 42px -16px rgba(0, 0, 0, 0.55), 0 1px 0 rgba(255, 255, 255, 0.05)'
    : '0 18px 42px -16px rgba(31, 36, 33, 0.18), 0 1px 0 rgba(255, 255, 255, 0.55)';
  return {
    // v0.2 语义 token
    '--bg-canvas': p.canvas,
    '--bg-rail': p.rail,
    '--bg-rail-right': p.railRight,
    '--bg-surface': p.surface,
    '--bg-surface-solid': p.surfaceSolid,
    '--bg-dock': p.dock,
    '--bg-dock-2': p.dock2,
    '--bg-hover': p.hover,
    '--bg-ai-tint': `linear-gradient(135deg, ${alpha(p.accent, p.dark ? 0.16 : 0.08)}, ${alpha(
      p.think[0],
      p.dark ? 0.1 : 0.06,
    )})`,
    '--glass-inset': p.dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.65)',
    '--glass-ring': p.dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.4)',
    '--ink-primary': p.ink,
    '--ink-secondary': p.ink2,
    '--ink-muted': p.ink3,
    '--hairline': p.hairline,
    '--hairline-strong': p.hairlineStrong,
    '--cat-project': p.proj[0],
    '--cat-thought': p.think[0],
    '--cat-knowledge': p.know[0],
    '--cat-todo': p.todo[0],
    '--seal-vermilion': p.seal,
    '--seal': p.seal,
    '--shadow-float': shadowFloat,
    '--shadow-rail': `inset -1px 0 0 ${p.hairline}`,
    // 兼容旧 token（旧样式自动跟随主题）
    '--paper': p.canvas,
    '--card': p.surfaceSolid,
    '--ink': p.ink,
    '--ink-2': p.ink2,
    '--ink-3': p.ink3,
    '--line': p.hairline,
    '--pine': p.accent,
    '--pine-soft': p.accentSoft,
    '--on-accent': p.onAccent,
    '--side-bg': p.rail,
    '--side-bg-2': p.canvas,
    '--chip-bg': p.chip,
    '--track': p.track,
    '--check-border': p.checkBorder,
    '--heat-0': p.heat[0],
    '--heat-1': p.heat[1],
    '--heat-2': p.heat[2],
    '--heat-3': p.heat[3],
    '--cat-proj': p.proj[0],
    '--cat-proj-soft': p.proj[1],
    '--cat-think': p.think[0],
    '--cat-think-soft': p.think[1],
    '--cat-know': p.know[0],
    '--cat-know-soft': p.know[1],
    '--cat-todo-soft': p.todo[1],
    '--proj': p.proj[0],
    '--proj-soft': p.proj[1],
    '--think': p.think[0],
    '--think-soft': p.think[1],
    '--know': p.know[0],
    '--know-soft': p.know[1],
    '--todo': p.todo[0],
    '--todo-soft': p.todo[1],
    '--focus-ring': `0 0 0 3px ${alpha(p.accent, p.dark ? 0.28 : 0.16)}`,
    '--shadow-1': shadow1,
    '--shadow-2': shadow2,
    '--shadow-lift': shadowLift,
  };
}

function theme(
  id: string,
  name: string,
  desc: string,
  p: Palette,
): ThemeDef {
  return {
    id,
    name,
    desc,
    dark: p.dark,
    preview: { paper: p.canvas, card: p.surfaceSolid, accent: p.accent, ink: p.ink },
    vars: buildVars(p),
  };
}

/** 5 套风格差异明显的完整主题：每套都覆盖全部语义 token 与旧变量别名 */
export const THEMES: ThemeDef[] = [
  theme('paper', '温润纸墨', '默认 · 温润纸底 + 松绿矿物色', {
    canvas: '#F3EFE6',
    rail: 'rgba(235, 229, 217, 0.84)',
    railRight: 'rgba(255, 253, 249, 0.48)',
    surface: 'rgba(255, 253, 249, 0.9)',
    surfaceSolid: '#FFFDF9',
    dock: 'rgba(255, 253, 249, 0.96)',
    dock2: 'rgba(248, 243, 234, 0.92)',
    ink: '#1F2421',
    ink2: '#58605B',
    ink3: '#8A918C',
    hairline: 'rgba(31, 36, 33, 0.09)',
    hairlineStrong: 'rgba(31, 36, 33, 0.18)',
    accent: '#2F6B5F',
    accentSoft: '#E4EDE8',
    onAccent: '#FFFFFF',
    chip: '#ECE7DC',
    track: '#E6E0D4',
    checkBorder: '#C8C1B4',
    hover: 'rgba(255, 253, 249, 0.55)',
    heat: ['#E8E2D6', '#C6D8CF', '#88B1A0', '#38715F'],
    proj: ['#3B5B73', '#E6ECF1'],
    think: ['#B5763A', '#F4E9DC'],
    know: ['#2F6B5F', '#E2EFEC'],
    todo: ['#9E473A', '#F5E6E2'],
    seal: '#A8382B',
    dark: false,
  }),
  theme('mist', '雾蓝灰', '冷调雾蓝纸底 + 钢青蓝强调', {
    canvas: '#EAF0F6',
    rail: 'rgba(222, 232, 242, 0.86)',
    railRight: 'rgba(248, 251, 255, 0.5)',
    surface: 'rgba(249, 252, 255, 0.9)',
    surfaceSolid: '#F9FCFF',
    dock: 'rgba(249, 252, 255, 0.96)',
    dock2: 'rgba(235, 243, 250, 0.94)',
    ink: '#17232F',
    ink2: '#4B5B6C',
    ink3: '#7C8B9C',
    hairline: 'rgba(23, 35, 47, 0.09)',
    hairlineStrong: 'rgba(23, 35, 47, 0.18)',
    accent: '#2E618F',
    accentSoft: '#DCEAF6',
    onAccent: '#FFFFFF',
    chip: '#DCE6F1',
    track: '#D4E0EC',
    checkBorder: '#B7C7D6',
    hover: 'rgba(249, 252, 255, 0.6)',
    heat: ['#DCE6F0', '#B5CCE3', '#7FAAD2', '#3E7DB3'],
    proj: ['#3E5C9C', '#E2E8F4'],
    think: ['#A36C32', '#F1E6D7'],
    know: ['#2C716C', '#DDEDEA'],
    todo: ['#B2524A', '#F5E1DF'],
    seal: '#B23A2A',
    dark: false,
  }),
  theme('sand', '暖米褐', '暖陶赤米纸 + 赤陶棕强调', {
    canvas: '#F2E4D2',
    rail: 'rgba(232, 214, 192, 0.86)',
    railRight: 'rgba(255, 248, 238, 0.5)',
    surface: 'rgba(255, 248, 239, 0.9)',
    surfaceSolid: '#FFF8EE',
    dock: 'rgba(255, 248, 239, 0.96)',
    dock2: 'rgba(244, 232, 216, 0.94)',
    ink: '#2D2218',
    ink2: '#6B5644',
    ink3: '#9C8975',
    hairline: 'rgba(45, 34, 24, 0.1)',
    hairlineStrong: 'rgba(45, 34, 24, 0.2)',
    accent: '#A4552D',
    accentSoft: '#F5E0D0',
    onAccent: '#FFF9F2',
    chip: '#EBDBC7',
    track: '#E4D3BD',
    checkBorder: '#C9B7A2',
    hover: 'rgba(255, 248, 238, 0.6)',
    heat: ['#E9DAC6', '#D6BB9A', '#BE8B5F', '#9A5A33'],
    proj: ['#59639A', '#E6E6F1'],
    think: ['#A56A2A', '#F4E5D0'],
    know: ['#4C7957', '#E1EDE1'],
    todo: ['#B54935', '#F6DDD4'],
    seal: '#A8382B',
    dark: false,
  }),
  theme('dark', '夜墨', '暗黑 · 墨炭夜底 + 松石青', {
    canvas: '#111513',
    rail: 'rgba(20, 25, 22, 0.9)',
    railRight: 'rgba(255, 255, 255, 0.025)',
    surface: 'rgba(28, 35, 31, 0.88)',
    surfaceSolid: '#1B221E',
    dock: 'rgba(28, 35, 31, 0.97)',
    dock2: 'rgba(20, 25, 22, 0.96)',
    ink: '#ECF1ED',
    ink2: '#B5BFB8',
    ink3: '#7E8A83',
    hairline: 'rgba(236, 241, 237, 0.09)',
    hairlineStrong: 'rgba(236, 241, 237, 0.2)',
    accent: '#5FB391',
    accentSoft: '#203A30',
    onAccent: '#0D1511',
    chip: '#252E29',
    track: '#202824',
    checkBorder: '#47534C',
    hover: 'rgba(255, 255, 255, 0.045)',
    heat: ['#202824', '#2D473C', '#407A60', '#63B993'],
    proj: ['#8EA4EA', '#27324C'],
    think: ['#D8A868', '#392F20'],
    know: ['#5DB9A1', '#1D3931'],
    todo: ['#E38B71', '#3D2923'],
    seal: '#D26854',
    dark: true,
  }),
  theme('night', '深蓝夜', '暗黑 · 午夜靛蓝 + 星云钴蓝', {
    canvas: '#0C1120',
    rail: 'rgba(15, 21, 37, 0.92)',
    railRight: 'rgba(255, 255, 255, 0.02)',
    surface: 'rgba(22, 30, 48, 0.88)',
    surfaceSolid: '#161E30',
    dock: 'rgba(22, 30, 48, 0.97)',
    dock2: 'rgba(15, 21, 37, 0.96)',
    ink: '#E9EEF8',
    ink2: '#A9B5CB',
    ink3: '#738199',
    hairline: 'rgba(233, 238, 248, 0.09)',
    hairlineStrong: 'rgba(233, 238, 248, 0.2)',
    accent: '#7B8FF5',
    accentSoft: '#232D55',
    onAccent: '#0A1020',
    chip: '#1E283C',
    track: '#182134',
    checkBorder: '#44526B',
    hover: 'rgba(255, 255, 255, 0.05)',
    heat: ['#192235', '#26375A', '#425D96', '#7B8FF5'],
    proj: ['#9D8DEF', '#2D2A54'],
    think: ['#DDB06A', '#3A3021'],
    know: ['#59BFC7', '#1C3A40'],
    todo: ['#E98B8B', '#3D262E'],
    seal: '#D8645C',
    dark: true,
  }),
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
  root.dataset.dark = t.dark ? '1' : '0';
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
  try {
    localStorage.setItem(KEY, t.id);
  } catch {
    /* 忽略 */
  }
}
