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
