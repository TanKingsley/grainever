import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (k: string) => store.get(k) ?? null),
      setItem: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      removeItem: vi.fn(async (k: string) => {
        store.delete(k);
      }),
    },
  };
});

import { describeCommand, overrideOf, parseCommandInput } from '../commands';
import { fmtFileSize } from '../format';
import {
  defaultMonthForYear,
  dueToneOf,
  MIN_MONTH_KEY,
  monthKeyOf,
  monthRange,
  monthsForYear,
  shiftMonthKey,
} from '../logic';
import {
  getStorageScope,
  loadPendingQueue,
  savePendingQueue,
  setStorageScope,
} from '../offline';

describe('commands parser', () => {
  it('parses /todo prefix', () => {
    const p = parseCommandInput('/todo 明天交方案');
    expect(p.cat).toBe('todo');
    expect(p.content).toBe('明天交方案');
    expect(overrideOf(p)).toEqual({ cat: 'todo' });
    expect(describeCommand(p)).toContain('待办');
  });

  it('parses project + topic prefixes', () => {
    const p = parseCommandInput('/proj #发布 整理周报');
    expect(p.cat).toBe('proj');
    expect(p.topic).toBe('发布');
    expect(p.content).toBe('整理周报');
    expect(overrideOf(p)).toEqual({ cat: 'proj', topic: '发布' });
  });

  it('parses /privacy prefix', () => {
    const p = parseCommandInput('/privacy 账号密码备忘');
    expect(p.private).toBe(true);
    expect(p.content).toBe('账号密码备忘');
    expect(describeCommand(p)).toBe('私密');
  });

  it('leaves ordinary text unchanged', () => {
    const p = parseCommandInput('普通文本');
    expect(p.content).toBe('普通文本');
    expect(overrideOf(p)).toBeUndefined();
  });
});

describe('month helpers', () => {
  it('formats local month keys', () => {
    expect(monthKeyOf(new Date(2026, 11, 27))).toBe('2026-12');
    expect(monthKeyOf(new Date(2027, 0, 3))).toBe('2027-01');
  });

  it('computes month ranges starting at local midnight', () => {
    const { from, to } = monthRange('2026-12');
    expect(new Date(from).getTime()).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
    expect(new Date(to).getTime()).toBe(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
  });

  it('shifts months across year boundaries', () => {
    expect(shiftMonthKey('2026-12', -1)).toBe('2026-11');
    expect(shiftMonthKey('2026-12', 1)).toBe('2027-01');
  });

  it('starts from 2026-12 and disables unavailable months', () => {
    expect(MIN_MONTH_KEY).toBe('2026-12');
    expect(monthsForYear(2026, 2026, 12)).toEqual([12]);
    expect(monthsForYear(2027, 2027, 3)).toEqual([3, 2, 1]);
    expect(defaultMonthForYear(2026, 2027, 3)).toBe(12);
    expect(defaultMonthForYear(2027, 2027, 3)).toBe(3);
  });
});

describe('todo due tone', () => {
  const now = new Date(2026, 11, 27, 10, 0, 0);
  const iso = (y: number, m: number, d: number) => new Date(y, m - 1, d, 9, 0, 0).toISOString();

  it('marks done items as none', () => {
    expect(dueToneOf({ done: true, due_at: iso(2026, 12, 20) }, now)).toBe('none');
  });

  it('classifies overdue / today / tomorrow / future', () => {
    expect(dueToneOf({ done: false, due_at: iso(2026, 12, 26) }, now)).toBe('overdue');
    expect(dueToneOf({ done: false, due_at: iso(2026, 12, 27) }, now)).toBe('today');
    expect(dueToneOf({ done: false, due_at: iso(2026, 12, 28) }, now)).toBe('soon');
    expect(dueToneOf({ done: false, due_at: iso(2027, 1, 2) }, now)).toBe('normal');
  });

  it('handles missing or invalid due dates', () => {
    expect(dueToneOf({ done: false, due_at: null }, now)).toBe('normal');
    expect(dueToneOf({ done: false, due_at: 'not-a-date' }, now)).toBe('normal');
  });
});

describe('offline storage scope', () => {
  it('isolates queue storage per server and account scope', async () => {
    setStorageScope('https://example.com::user-a');
    expect(getStorageScope()).toBe('https:__example_com::user-a');
    await savePendingQueue([
      { id: '1', content: '离线一条', created_at: '2026-12-27T00:00:00Z' },
    ]);
    await expect(loadPendingQueue()).resolves.toHaveLength(1);

    setStorageScope('https://example.com::user-b');
    await expect(loadPendingQueue()).resolves.toHaveLength(0);

    setStorageScope('https://example.com::user-a');
    await expect(loadPendingQueue()).resolves.toMatchObject([
      { id: '1', content: '离线一条' },
    ]);
  });
});

describe('format helpers', () => {
  it('formats file sizes', () => {
    expect(fmtFileSize(0)).toBe('');
    expect(fmtFileSize(512)).toBe('512 B');
    expect(fmtFileSize(1536)).toBe('1.5 KB');
    expect(fmtFileSize(2 * 1024 * 1024)).toBe('2.0 MB');
  });
});
