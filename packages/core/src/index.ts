// 拾穗 · 前后端共享的数据模型（字段与 apps/server 的 fragments 表一一对应）

export type Category = 'proj' | 'think' | 'know' | 'todo';
export type FragmentKind = 'voice' | 'text' | 'image' | 'link' | 'file';
export type FragmentStatus = 'processing' | 'done' | 'failed';

export const CATS: Record<Category, { label: string; color: string; soft: string; icon: string }> = {
  proj: { label: '项目', color: '#4C5E9C', soft: '#EAEDF6', icon: 'folder' },
  think: { label: '随想', color: '#A8752C', soft: '#F5EDDD', icon: 'bulb' },
  know: { label: '知识', color: '#2F7A68', soft: '#E4F0EC', icon: 'book' },
  todo: { label: '待办', color: '#BF5B3F', soft: '#F7E8E2', icon: 'check' },
};

export interface Fragment {
  id: string;
  user_id: string;
  device_id: string | null;
  kind: FragmentKind;
  status: FragmentStatus;
  raw_text: string;
  content: string;
  summary: string | null;
  entities: string[];
  cat: Category | null;
  topic: string | null;
  tags: string[];
  project_id?: string | null;
  due_at: string | null;
  due_label: string | null;
  done: boolean;
  source: string;
  meta: Record<string, unknown>;
  is_private: boolean;
  client_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateFragmentInput {
  client_id?: string;
  kind: FragmentKind;
  raw_text?: string;
  content: string;
  source?: string;
  meta?: Record<string, unknown>;
  /** 私密内容：跳过 AI 加工、向量化，不进入检索/报告/重温 */
  is_private?: boolean;
  /** 创建时直接指定结构化到期/提醒时间 */
  due_at?: string | null;
  /** 创建时直接指定所属项目 */
  project_id?: string | null;
}

export interface UpdateFragmentInput {
  content?: string;
  raw_text?: string;
  cat?: Category;
  topic?: string;
  tags?: string[];
  done?: boolean;
  due_label?: string | null;
  due_at?: string | null;
  project_id?: string | null;
  is_private?: boolean;
  /** 乐观锁：本次修改基于的 updated_at */
  base_updated_at?: string | null;
}

export * from './markdown';
