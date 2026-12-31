import type { ReactNode } from 'react';
import { parseMarkdown, type MdInline } from '@grainever/core';
import { openExternalUrl } from '../lib/openUrl';

function renderInline(nodes: MdInline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text':
        return <span key={i}>{n.text}</span>;
      case 'code':
        return (
          <code className="md-inline-code" key={i}>
            {n.text}
          </code>
        );
      case 'strong':
        return <strong key={i}>{renderInline(n.children)}</strong>;
      case 'em':
        return <em key={i}>{renderInline(n.children)}</em>;
      case 'del':
        return <del key={i}>{renderInline(n.children)}</del>;
      case 'link':
        return (
          <a
            key={i}
            href={n.href}
            className="md-link"
            title={n.href}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openExternalUrl(n.href);
            }}
          >
            {renderInline(n.children)}
          </a>
        );
      default:
        return null;
    }
  });
}

export default function MarkdownView({
  source,
  className = '',
}: {
  source: string;
  className?: string;
}) {
  const blocks = parseMarkdown(source);
  return (
    <div className={`md-content ${className}`.trim()}>
      {blocks.map((b, i) => {
        if (b.type === 'heading') {
          const level = Math.min(6, Math.max(1, b.level));
          const Tag = `h${level}` as keyof JSX.IntrinsicElements;
          return (
            <Tag key={i} className={`md-h md-h${level}`}>
              {renderInline(b.children)}
            </Tag>
          );
        }
        if (b.type === 'paragraph') {
          return (
            <p key={i} className="md-p">
              {renderInline(b.children)}
            </p>
          );
        }
        if (b.type === 'code') {
          return (
            <pre key={i} className="md-code" data-lang={b.lang || undefined}>
              <code>{b.text}</code>
            </pre>
          );
        }
        if (b.type === 'quote') {
          return (
            <blockquote key={i} className="md-quote">
              {renderInline(b.children)}
            </blockquote>
          );
        }
        if (b.type === 'hr') {
          return <hr key={i} className="md-hr" />;
        }
        if (b.type === 'list') {
          const ListTag = b.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={i} className="md-list">
              {b.items.map((item, j) => (
                <li
                  key={j}
                  className={'md-li' + (item.checked !== null ? ' md-task' : '')}
                  style={{ marginLeft: item.depth * 16 }}
                >
                  {renderInline(item.children)}
                </li>
              ))}
            </ListTag>
          );
        }
        if (b.type === 'table') {
          return (
            <div key={i} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {b.header.map((cell, j) => (
                      <th key={j}>{renderInline(cell)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, j) => (
                        <td key={j}>{renderInline(cell)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
