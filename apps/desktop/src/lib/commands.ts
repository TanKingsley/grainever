import type { Category } from '@grainever/core';

export interface ParsedInput {
  /** 用户通过前缀显式指定的归属 */
  cat?: Category;
  /** 用户通过 #前缀 显式指定的主题 */
  topic?: string;
  /** 用户通过 /项目名 前缀显式指定的项目 */
  project?: string;
  /** 用户通过 /privacy 等前缀显式指定私密 */
  private?: boolean;
  /** 去掉前缀命令后的正文 */
  content: string;
  /** 原始输入 */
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

export const RESERVED_PROJECT_WORDS = new Set([
  'todo', 'proj', 'project', 'know', 'knowledge', 'think', 'idea',
  'private', 'privacy', 'priv', 'secret', 'p',
]);
const PROJECT_NAME_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

export const CAT_LABEL: Record<Category, string> = {
  proj: '项目',
  think: '随想',
  know: '知识',
  todo: '待办',
};

/**
 * 解析输入框开头的行内前缀指令：
 *   /todo 明天下午交方案
 *   /proj #发布 整理周报
 *   /privacy 账号密码备忘
 *   #项目名 内容
 * 前缀必须位于最开头、后面跟空格/Tab，避免误伤 Markdown 标题或普通 # 话题。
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
      if (
        !project &&
        !RESERVED_PROJECT_WORDS.has(key) &&
        PROJECT_NAME_RE.test(token)
      ) {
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

/** 构造后端识别的 meta.override 字段（无覆盖时返回空对象） */
export function overrideMeta(parsed: ParsedInput): { override?: { cat?: Category; topic?: string; project?: string } } {
  const override: { cat?: Category; topic?: string; project?: string } = {};
  if (parsed.cat) override.cat = parsed.cat;
  if (parsed.topic) override.topic = parsed.topic;
  if (parsed.project) override.project = parsed.project;
  return Object.keys(override).length ? { override } : {};
}

export function describeOverride(parsed: ParsedInput): string {
  const parts: string[] = [];
  if (parsed.private) parts.push('私密');
  if (parsed.cat) parts.push(`归属：${CAT_LABEL[parsed.cat]}`);
  if (parsed.project) parts.push(`项目：${parsed.project}`);
  if (parsed.topic) parts.push(`主题：#${parsed.topic}`);
  return parts.join(' · ');
}

/**
 * 高信号敏感词规则（本地检测，仅用于自动开启隐私防火墙，不调用模型）。
 * 与后端 privacy 规则保持一致；命中即按私密处理。
 */
const SENSITIVE_RULES: { label: string; words: string[] }[] = [
  { label: '密码/凭证', words: ['密码', '口令', 'password', 'passcode', '验证码', 'api key', 'apikey', 'api_key', 'secret', '私钥', '密钥', 'token', 'access key'] },
  { label: '财务信息', words: ['银行卡', '卡号', '信用卡', '工资', '薪资', '收入', '余额', '转账', '支付宝', '微信支付', '收款码', '支付密码', '发票', '税务', '公积金', '社保'] },
  { label: '身份证件', words: ['身份证', '护照', '驾驶证', '证件号', '手机号', '住址'] },
  { label: '医疗健康', words: ['病历', '诊断', '处方', '用药', '体检报告', '化验单', '过敏史', '医保'] },
];

export function detectSensitiveKeywords(text: string): string | null {
  const t = text.toLowerCase();
  if (!t.trim()) return null;
  for (const rule of SENSITIVE_RULES) {
    for (const w of rule.words) {
      if (t.includes(w.toLowerCase())) return w;
    }
  }
  return null;
}

export interface SlashProject {
  id: string;
  name: string;
  color?: string;
  aliases?: string[];
}

export type SlashSuggestionKind = 'command' | 'project' | 'create';

export interface SlashSuggestion {
  key: string;
  kind: SlashSuggestionKind;
  /** 选中后插入的完整前缀（含 /） */
  token: string;
  label: string;
  desc: string;
  color?: string;
}

export interface SlashTokenRange {
  start: number;
  end: number;
  query: string;
}

export const SLASH_COMMANDS: { token: string; label: string; desc: string }[] = [
  { token: '/todo', label: '待办', desc: '可带时间提醒' },
  { token: '/proj', label: '项目', desc: '项目进展' },
  { token: '/think', label: '随想', desc: '随想' },
  { token: '/know', label: '知识', desc: '知识积累' },
  { token: '/privacy', label: '私密', desc: '不调用 AI，不进入检索/报告' },
];

/**
 * 找到光标所在的 /前缀 token（仅当它位于输入开头的指令区域，前面只有完整前缀时返回）。
 */
export function findSlashToken(text: string, cursor: number): SlashTokenRange | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, pos);
  const m = before.match(/(?:^|[ \t\n])(\/[^\s/]*)$/);
  if (!m) return null;
  const rawToken = m[1];
  const start = before.length - rawToken.length;
  const prefixBefore = text.slice(0, start);
  if (prefixBefore.trim()) {
    const parsed = parseCommandInput(prefixBefore);
    if (parsed.content) return null;
  }
  const tail = text.slice(pos);
  const tailMatch = tail.match(/^[^\s]*/);
  const end = pos + (tailMatch ? tailMatch[0].length : 0);
  return { start, end, query: rawToken.slice(1) };
}

/** 根据当前 / 查询串生成指令 + 项目候选 */
export function slashSuggestionsFor(query: string, projects: SlashProject[] = []): SlashSuggestion[] {
  const q = query.trim().toLowerCase();
  const out: SlashSuggestion[] = [];

  for (const c of SLASH_COMMANDS) {
    const key = c.token.slice(1);
    if (!q || key.includes(q) || c.label.toLowerCase().includes(q)) {
      out.push({
        key: `command:${c.token}`,
        kind: 'command',
        token: c.token,
        label: c.token,
        desc: `${c.label}${c.label === c.desc ? '' : ' · ' + c.desc}`,
      });
    }
  }

  const matchedProjects = projects
    .filter((p) => /^[\p{L}\p{N}_-]{1,32}$/u.test(p.name))
    .filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.aliases?.some((a) => a.toLowerCase().includes(q)),
    )
    .sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return aStarts - bStarts || a.name.localeCompare(b.name);
    })
    .slice(0, 8);
  for (const p of matchedProjects) {
    const aliases = p.aliases?.filter(Boolean).slice(0, 2).join(' / ');
    out.push({
      key: `project:${p.id}`,
      kind: 'project',
      token: `/${p.name}`,
      label: p.name,
      desc: aliases ? `项目 · 别名 ${aliases}` : '项目',
      color: p.color,
    });
  }

  if (
    q &&
    /^[\p{L}\p{N}_-]{1,32}$/u.test(query.trim()) &&
    !RESERVED_PROJECT_WORDS.has(q) &&
    !projects.some((p) => p.name.toLowerCase() === q)
  ) {
    out.push({
      key: `create:${query.trim()}`,
      kind: 'create',
      token: `/${query.trim()}`,
      label: `新建项目「${query.trim()}」`,
      desc: '',
    });
  }
  return out;
}

/** 选中候选项：替换当前 /token 并自动补一个空格，返回新文本和光标位置 */
export function applySlashSuggestion(
  text: string,
  range: SlashTokenRange,
  token: string,
): { text: string; cursor: number } {
  const rest = text.slice(range.end).replace(/^[ \t]+/, '');
  const inserted = `${token} `;
  return {
    text: text.slice(0, range.start) + inserted + rest,
    cursor: range.start + inserted.length,
  };
}
