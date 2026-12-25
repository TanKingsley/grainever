import type { Fragment } from '@grainever/core';

export type ProjectSuggestion = { project_id: string; name: string; reason?: string };

/** 从碎片 meta 中读取 AI 给出的项目建议 */
export function getProjectSuggestion(f: Fragment): ProjectSuggestion | null {
  if (f.project_id) return null;
  const meta = (f.meta ?? {}) as Record<string, unknown>;
  const raw = meta.project_suggestion;
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.project_id !== 'string' || typeof s.name !== 'string') return null;
  return {
    project_id: s.project_id,
    name: s.name,
    reason: typeof s.reason === 'string' ? s.reason : undefined,
  };
}
