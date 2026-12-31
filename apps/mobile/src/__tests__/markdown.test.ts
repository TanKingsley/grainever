import { describe, expect, it } from 'vitest';
import { hasMarkdownSyntax, parseMarkdown } from '@grainever/core';

describe('markdown parser', () => {
  it('detects markdown and ignores plain text', () => {
    expect(hasMarkdownSyntax('普通随记，没有格式')).toBe(false);
    expect(hasMarkdownSyntax('## 标题\n- 列表项')).toBe(true);
    expect(hasMarkdownSyntax('这里有 **加粗** 和 `code`')).toBe(true);
  });

  it('parses headings, lists, code, quotes and inline styles', () => {
    const md = [
      '## 标题',
      '',
      '- **重点**：支持 `inline`',
      '- [x] 已完成',
      '',
      '> 引用内容',
      '',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');
    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'list', 'quote', 'code']);
    const list = blocks[1] as Extract<(typeof blocks)[number], { type: 'list' }>;
    expect(list.items).toHaveLength(2);
    expect(list.items[1].checked).toBe(true);
    const code = blocks[3] as Extract<(typeof blocks)[number], { type: 'code' }>;
    expect(code.lang).toBe('ts');
    expect(code.text).toBe('const x = 1;');
  });

  it('does not treat hashtags or snake_case as markdown', () => {
    expect(parseMarkdown('#todo 写代码 api_key').map((b) => b.type)).toEqual(['paragraph']);
    const blocks = parseMarkdown('## 标题\n[链接](https://example.com)');
    const heading = blocks[0] as Extract<(typeof blocks)[number], { type: 'heading' }>;
    expect(heading.children[0]).toMatchObject({ type: 'text', text: '标题' });
    const para = blocks[1] as Extract<(typeof blocks)[number], { type: 'paragraph' }>;
    expect(para.children[0]).toMatchObject({ type: 'link', href: 'https://example.com' });
  });

  it('drops unsafe link protocols', () => {
    const blocks = parseMarkdown('[x](javascript:alert(1))');
    const para = blocks[0] as Extract<(typeof blocks)[number], { type: 'paragraph' }>;
    expect(para.children.some((c) => c.type === 'link')).toBe(false);
  });
});
