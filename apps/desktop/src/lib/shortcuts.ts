export type ShortcutId = 'pet' | 'commandPalette' | 'calendarNew' | 'calendarToday';
export type ShortcutMap = Record<ShortcutId, string>;

export interface ShortcutActionMeta {
  id: ShortcutId;
  label: string;
  desc: string;
  requireModifier: boolean;
  global?: boolean;
}

export const SHORTCUT_ACTIONS: ShortcutActionMeta[] = [
  {
    id: 'pet',
    label: '唤出 / 隐藏桌面宠物',
    desc: '全局快捷键，在其他应用里也能用',
    requireModifier: true,
    global: true,
  },
  {
    id: 'commandPalette',
    label: '打开命令面板',
    desc: '搜索、跳转页面、快捷操作',
    requireModifier: true,
  },
  {
    id: 'calendarNew',
    label: '日历：新建日程',
    desc: '在日历页打开新建日程 / 待办弹层',
    requireModifier: false,
  },
  {
    id: 'calendarToday',
    label: '日历：回到今天',
    desc: '在日历页快速回到今天',
    requireModifier: false,
  },
];

const STORAGE_KEY = 'grainever-shortcuts';
const isMacPlatform =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

export function defaultShortcuts(): ShortcutMap {
  return {
    pet: 'Alt+Space',
    commandPalette: isMacPlatform ? 'Meta+K' : 'Ctrl+K',
    calendarNew: 'N',
    calendarToday: 'T',
  };
}

const MODIFIER_TOKENS = new Set(['Meta', 'Ctrl', 'Alt', 'Shift']);

function normalizeToken(token: string): string {
  const t = token.trim();
  if (!t) return '';
  if (MODIFIER_TOKENS.has(t)) return t;
  if (t === ' ') return 'Space';
  if (t.toLowerCase() === 'space' || t.toLowerCase() === 'spacebar') return 'Space';
  if (t.toLowerCase() === 'esc') return 'Escape';
  if (t.length === 1) return t.toUpperCase();
  if (/^f\d+$/i.test(t)) return t.toUpperCase();
  return t;
}

export function normalizeShortcut(combo: string): string {
  return combo
    .split('+')
    .map(normalizeToken)
    .filter(Boolean)
    .join('+');
}

export function loadShortcuts(): ShortcutMap {
  const defaults = defaultShortcuts();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutId, unknown>>;
    const out: ShortcutMap = { ...defaults };
    for (const action of SHORTCUT_ACTIONS) {
      const value = parsed[action.id];
      if (typeof value === 'string' && value.trim()) out[action.id] = normalizeShortcut(value);
    }
    return out;
  } catch {
    return defaults;
  }
}

export function saveShortcuts(map: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event('grainever-shortcuts-changed'));
}

export function eventToShortcut(e: KeyboardEvent): string | null {
  if (MODIFIER_TOKENS.has(e.key) || ['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) {
    return null;
  }
  let key = e.key;
  if (key === ' ') key = 'Space';
  if (!key) return null;
  key = normalizeToken(key);
  if (!key) return null;
  const parts: string[] = [];
  if (e.metaKey) parts.push('Meta');
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, combo: string): boolean {
  const ev = eventToShortcut(e);
  if (!ev) return false;
  return ev.toLowerCase() === normalizeShortcut(combo).toLowerCase();
}

export function shortcutTokens(combo: string, modKey = isMacPlatform ? '⌘' : 'Ctrl'): string[] {
  return normalizeShortcut(combo)
    .split('+')
    .map((t) => {
      if (t === 'Meta') return isMacPlatform ? modKey : 'Meta';
      if (t === 'Ctrl') return isMacPlatform ? '⌃' : 'Ctrl';
      return t;
    });
}

export function shortcutLabel(combo: string, modKey = isMacPlatform ? '⌘' : 'Ctrl'): string {
  const tokens = shortcutTokens(combo, modKey);
  if (isMacPlatform) return tokens.join('');
  return tokens.join('+');
}

export function toTauriShortcut(combo: string): string {
  return normalizeShortcut(combo)
    .split('+')
    .map((t) => {
      if (t === 'Meta') return isMacPlatform ? 'Command' : 'Super';
      if (t === 'Ctrl') return 'Control';
      return t;
    })
    .join('+');
}

export function validateShortcut(
  id: ShortcutId,
  combo: string,
  map: ShortcutMap,
): string | null {
  const meta = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!meta) return '未知快捷键';
  const normalized = normalizeShortcut(combo);
  const tokens = normalized.split('+');
  const key = tokens[tokens.length - 1];
  const hasModifier = tokens.slice(0, -1).some((t) => MODIFIER_TOKENS.has(t));
  if (!key || MODIFIER_TOKENS.has(key)) return '请再按一个普通按键';
  if (meta.requireModifier && !hasModifier) {
    return '这个快捷键需要包含 ⌘ / Ctrl / Alt / Shift 等修饰键';
  }
  if (['Escape', 'Enter', 'Tab', 'Backspace', 'Delete'].includes(key)) {
    return '不能使用 Enter / Esc / Tab / 删除键作为快捷键';
  }
  if (!meta.requireModifier && !hasModifier) {
    const singleOk = key.length === 1 || /^F\d+$/.test(key) || key === 'Space';
    if (!singleOk) return '单键快捷键只支持字母、数字、F 键或空格';
  }
  for (const other of SHORTCUT_ACTIONS) {
    if (other.id === id) continue;
    if (normalizeShortcut(map[other.id]).toLowerCase() === normalized.toLowerCase()) {
      return `已经被「${other.label}」占用`;
    }
  }
  return null;
}
