import type { Category } from '@grainever/core';

export interface ParsedInput {
  cat?: Category;
  topic?: string;
  project?: string;
  private?: boolean;
  content: string;
  raw: string;
}

const CAT_PREFIX: Record<string, Category> = {
  todo: 'todo',
  proj: 'proj',
  project: 'proj',
  know: 'know',
  knowledge: 'know',
  think: 'think',
  idea: 'think',
};

const PRIVATE_PREFIX = new Set(['private', 'privacy', 'priv', 'secret', 'p']);

const RESERVED_PROJECT_WORDS = new Set([
  'todo',
  'proj',
  'project',
  'know',
  'knowledge',
  'think',
  'idea',
  'private',
  'privacy',
  'priv',
  'secret',
  'p',
]);
const PROJECT_NAME_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

export const CAT_LABEL: Record<Category, string> = {
  proj: '项目',
  think: '随想',
  know: '知识',
  todo: '待办',
};

/**
 * 解析输入框开头的行内前缀指令，与桌面端保持一致：
 *   /todo 明天下午交方案
 *   /proj #发布 整理周报
 *   /privacy 账号密码备忘
 *   #项目名 内容
 */
export function parseCommandInput(input: string): ParsedInput {
  const raw = input;
  let rest = input.trimStart();
  let cat: Category | undefined;
  let topic: string | undefined;
  let project: string | undefined;
  let priv: boolean | undefined;

  for (let i = 0; i < 3; i++) {
    const slash = rest.match(/^\/([^\s/]+)[ \t]+/);
    if (slash) {
      const token = slash[1];
      const key = token.toLowerCase();
      if (PRIVATE_PREFIX.has(key) && !priv) {
        priv = true;
        rest = rest.slice(slash[0].length);
        continue;
      }
      const mapped = CAT_PREFIX[key];
      if (mapped && !cat) {
        cat = mapped;
        rest = rest.slice(slash[0].length);
        continue;
      }
      if (!project && !RESERVED_PROJECT_WORDS.has(key) && PROJECT_NAME_RE.test(token)) {
        project = token;
        rest = rest.slice(slash[0].length);
        continue;
      }
      break;
    }
    const hash = rest.match(/^#([^\s#]{1,24})[ \t]+/);
    if (hash && !topic) {
      topic = hash[1].trim();
      rest = rest.slice(hash[0].length);
      continue;
    }
    break;
  }

  return { cat, topic, project, private: priv, content: rest.trim(), raw };
}

export interface CommandOverride {
  cat?: Category;
  topic?: string;
  project?: string;
}

export function overrideOf(parsed: ParsedInput): CommandOverride | undefined {
  const override: CommandOverride = {};
  if (parsed.cat) override.cat = parsed.cat;
  if (parsed.topic) override.topic = parsed.topic;
  if (parsed.project) override.project = parsed.project;
  return Object.keys(override).length ? override : undefined;
}

export function describeCommand(parsed: ParsedInput): string {
  const parts: string[] = [];
  if (parsed.private) parts.push('私密');
  if (parsed.cat) parts.push(`归属：${CAT_LABEL[parsed.cat]}`);
  if (parsed.project) parts.push(`项目：${parsed.project}`);
  if (parsed.topic) parts.push(`主题：#${parsed.topic}`);
  return parts.join(' · ');
}
