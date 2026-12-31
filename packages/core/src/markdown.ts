// 安全、零依赖的轻量 Markdown 解析器：输出结构化 AST，由各端用原生组件渲染（不拼接 HTML）
export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MdInline[] }
  | { type: 'em'; children: MdInline[] }
  | { type: 'del'; children: MdInline[] }
  | { type: 'link'; href: string; children: MdInline[] };

export type MdListItem = {
  depth: number;
  checked: boolean | null;
  children: MdInline[];
};

export type MdBlock =
  | { type: 'heading'; level: number; children: MdInline[] }
  | { type: 'paragraph'; children: MdInline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; children: MdInline[] }
  | { type: 'list'; ordered: boolean; items: MdListItem[] }
  | { type: 'table'; header: MdInline[][]; rows: MdInline[][][] }
  | { type: 'hr' };

const SAFE_URL_RE = /^https?:\/\//i;

function isEscaped(src: string, idx: number): boolean {
  let n = 0;
  for (let i = idx - 1; i >= 0 && src[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

function findClosing(src: string, marker: string, from: number): number {
  let idx = src.indexOf(marker, from);
  while (idx !== -1) {
    if (!isEscaped(src, idx)) return idx;
    idx = src.indexOf(marker, idx + marker.length);
  }
  return -1;
}

function pushText(out: MdInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

function findBracketClose(src: string, start: number): number {
  let level = 0;
  for (let i = start; i < src.length; i++) {
    if (isEscaped(src, i)) continue;
    if (src[i] === '[') level++;
    else if (src[i] === ']') {
      level--;
      if (level === 0) return i;
    }
  }
  return -1;
}

function parseLinkAt(
  src: string,
  start: number,
  depth: number,
): { href: string; children: MdInline[]; end: number } | null {
  if (src[start] !== '[') return null;
  const close = findBracketClose(src, start);
  if (close === -1 || src[close + 1] !== '(') return null;
  let p = close + 2;
  let level = 1;
  while (p < src.length) {
    if (isEscaped(src, p)) {
      p++;
      continue;
    }
    if (src[p] === '(') level++;
    else if (src[p] === ')') {
      level--;
      if (level === 0) break;
    }
    p++;
  }
  if (level !== 0) return null;
  let href = src.slice(close + 2, p).trim();
  const titleMatch = href.match(/^(\S+)\s+["'][^"']*["']$/);
  if (titleMatch) href = titleMatch[1];
  if (!SAFE_URL_RE.test(href)) return null;
  const label = src.slice(start + 1, close);
  return { href, children: parseInline(label, depth + 1), end: p + 1 };
}

function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}\[\]()#+\-.!~>]/.test(src[i + 1])) {
      pushText(out, src[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 0;
      while (src[i + ticks] === '`') ticks++;
      const marker = '`'.repeat(ticks);
      const end = findClosing(src, marker, i + ticks);
      if (end !== -1) {
        let code = src.slice(i + ticks, end);
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
          code = code.slice(1, -1);
        }
        out.push({ type: 'code', text: code });
        i = end + ticks;
        continue;
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      const link = parseLinkAt(src, i + 1, depth);
      if (link) {
        out.push({
          type: 'link',
          href: link.href,
          children: link.children.length ? link.children : [{ type: 'text', text: '图片' }],
        });
        i = link.end;
        continue;
      }
    }
    if (ch === '[') {
      const link = parseLinkAt(src, i, depth);
      if (link) {
        out.push({ type: 'link', href: link.href, children: link.children });
        i = link.end;
        continue;
      }
    }
    if (ch === '<') {
      const end = src.indexOf('>', i + 1);
      if (end !== -1) {
        const url = src.slice(i + 1, end).trim();
        if (SAFE_URL_RE.test(url)) {
          out.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
          i = end + 1;
          continue;
        }
      }
    }
    if (depth < 5 && (ch === '*' || ch === '_' || ch === '~')) {
      const double = src[i + 1] === ch;
      if (double && ch !== '~') {
        const marker = ch + ch;
        const end = findClosing(src, marker, i + 2);
        if (end !== -1 && end > i + 2) {
          out.push({ type: 'strong', children: parseInline(src.slice(i + 2, end), depth + 1) });
          i = end + 2;
          continue;
        }
      }
      if (double && ch === '~') {
        const end = findClosing(src, '~~', i + 2);
        if (end !== -1 && end > i + 2) {
          out.push({ type: 'del', children: parseInline(src.slice(i + 2, end), depth + 1) });
          i = end + 2;
          continue;
        }
      }
      if (ch !== '~') {
        if (ch === '_' && i > 0 && /[A-Za-z0-9]/.test(src[i - 1])) {
          pushText(out, ch);
          i += 1;
          continue;
        }
        const end = findClosing(src, ch, i + 1);
        if (
          end !== -1 &&
          end > i + 1 &&
          !(ch === '_' && end + 1 < src.length && /[A-Za-z0-9]/.test(src[end + 1]))
        ) {
          out.push({ type: 'em', children: parseInline(src.slice(i + 1, end), depth + 1) });
          i = end + 1;
          continue;
        }
      }
    }
    pushText(out, ch);
    i += 1;
  }
  return out;
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !isEscaped(row, row.length - 1)) row = row.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < row.length; i++) {
    if (isEscaped(row, i)) {
      cur += row[i];
      continue;
    }
    if (row[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += row[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s{0,3}(```|~~~)\s*([\w.+-]*)\s*$/;

function isBlockStart(line: string, next?: string): boolean {
  if (!line.trim()) return true;
  if (HEADING_RE.test(line) || FENCE_RE.test(line) || HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line) || LIST_RE.test(line)) return true;
  if (line.includes('|') && next && TABLE_SEP_RE.test(next)) return true;
  return false;
}

export function hasMarkdownSyntax(text: string): boolean {
  if (!text) return false;
  return (
    /(^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s?|```|~~~|(?:[-*_]\s*){3,}(?:$|\n))/.test(text) ||
    /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\n]+\))/.test(text)
  );
}

export function parseMarkdown(source: string): MdBlock[] {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE_RE);
    if (fence) {
      const mark = fence[1];
      const lang = fence[2] || '';
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(mark)) {
        body.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, text: body.join('\n') });
      continue;
    }
    const heading = line.match(HEADING_RE);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseInline(heading[2]),
      });
      i++;
      continue;
    }
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }
    if (QUOTE_RE.test(line)) {
      const parts: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(QUOTE_RE);
        if (!m) break;
        parts.push(m[1]);
        i++;
      }
      blocks.push({ type: 'quote', children: parseInline(parts.join('\n')) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const header = splitTableRow(line).map((c) => parseInline(c));
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const cells = splitTableRow(lines[i]);
        const width = header.length;
        while (cells.length < width) cells.push('');
        rows.push(cells.slice(0, width).map((c) => parseInline(c)));
        i++;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    const listMatch = line.match(LIST_RE);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]);
      const items: MdListItem[] = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_RE);
        if (!m) {
          // 缩进续行并入上一个列表项
          if (items.length && lines[i].trim() && /^\s+/.test(lines[i]) && !isBlockStart(lines[i])) {
            const last = items[items.length - 1];
            last.children.push({ type: 'text', text: `\n${lines[i].trim()}` });
            i++;
            continue;
          }
          break;
        }
        const indent = m[1].replace(/\t/g, '  ').length;
        const depth = Math.min(2, Math.floor(indent / 2));
        let content = m[3];
        let checked: boolean | null = null;
        const task = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          checked = task[1].toLowerCase() === 'x';
          content = task[2];
        }
        const inline = parseInline(content);
        if (checked !== null) inline.unshift({ type: 'text', text: checked ? '☑ ' : '☐ ' });
        items.push({ depth, checked, children: inline });
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    // 普通段落：收集连续非块级行
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
  }
  return blocks;
}
