import React from 'react';
import { Linking, ScrollView, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { parseMarkdown, type MdBlock, type MdInline } from '@grainever/core';
import { T } from '../theme';

function openLink(href: string) {
  if (!/^https?:\/\//i.test(href)) return;
  void Linking.openURL(href).catch(() => undefined);
}

function renderInline(nodes: MdInline[], keyPrefix: string): React.ReactNode {
  return nodes.map((n, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (n.type) {
      case 'text':
        return n.text;
      case 'code':
        return (
          <Text key={key} style={styles.inlineCode}>
            {n.text}
          </Text>
        );
      case 'strong':
        return (
          <Text key={key} style={styles.bold}>
            {renderInline(n.children, key)}
          </Text>
        );
      case 'em':
        return (
          <Text key={key} style={styles.italic}>
            {renderInline(n.children, key)}
          </Text>
        );
      case 'del':
        return (
          <Text key={key} style={styles.del}>
            {renderInline(n.children, key)}
          </Text>
        );
      case 'link':
        return (
          <Text key={key} style={styles.link} onPress={() => openLink(n.href)}>
            {renderInline(n.children, key)}
          </Text>
        );
      default:
        return null;
    }
  });
}

function renderBlock(b: MdBlock, i: number, compact: boolean, baseStyle?: StyleProp<TextStyle>) {
  const key = `b-${i}`;
  if (b.type === 'heading') {
    const size = b.level <= 1 ? 17 : b.level === 2 ? 15.5 : b.level === 3 ? 14.5 : 13.5;
    return (
      <Text key={key} style={[styles.base, baseStyle, styles.heading, { fontSize: size }]}>
        {renderInline(b.children, key)}
      </Text>
    );
  }
  if (b.type === 'paragraph') {
    return (
      <Text key={key} style={[styles.base, baseStyle, styles.paragraph]}>
        {renderInline(b.children, key)}
      </Text>
    );
  }
  if (b.type === 'code') {
    const text = compact
      ? b.text.split('\n').slice(0, 4).join('\n') + (b.text.split('\n').length > 4 ? '\n…' : '')
      : b.text;
    return (
      <ScrollView
        key={key}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.codeBlock}
        contentContainerStyle={styles.codeBlockInner}
      >
        <Text style={styles.codeText}>{text || ' '}</Text>
      </ScrollView>
    );
  }
  if (b.type === 'quote') {
    return (
      <View key={key} style={styles.quote}>
        <Text style={[styles.base, baseStyle, styles.quoteText]}>
          {renderInline(b.children, key)}
        </Text>
      </View>
    );
  }
  if (b.type === 'hr') {
    return <View key={key} style={styles.hr} />;
  }
  if (b.type === 'list') {
    const items = compact ? b.items.slice(0, 4) : b.items;
    return (
      <View key={key} style={styles.list}>
        {items.map((item, j) => {
          const marker = item.checked !== null ? '' : b.ordered ? `${j + 1}.` : '•';
          return (
            <View key={`${key}-${j}`} style={[styles.listRow, { marginLeft: item.depth * 12 }]}>
              {marker ? <Text style={[styles.base, styles.marker]}>{marker}</Text> : null}
              <Text style={[styles.base, baseStyle, styles.listText]}>
                {renderInline(item.children, `${key}-${j}`)}
              </Text>
            </View>
          );
        })}
        {compact && b.items.length > 4 ? (
          <Text style={[styles.base, styles.more]}>… 共 {b.items.length} 项</Text>
        ) : null}
      </View>
    );
  }
  if (b.type === 'table') {
    const rows = compact ? b.rows.slice(0, 3) : b.rows;
    return (
      <ScrollView
        key={key}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tableWrap}
      >
        <View>
          <View style={styles.tableRow}>
            {b.header.map((cell, j) => (
              <View key={`h-${j}`} style={styles.tableCell}>
                <Text style={[styles.base, styles.bold]}>{renderInline(cell, `${key}-h-${j}`)}</Text>
              </View>
            ))}
          </View>
          {rows.map((row, r) => (
            <View key={`r-${r}`} style={styles.tableRow}>
              {row.map((cell, j) => (
                <View key={`c-${r}-${j}`} style={styles.tableCell}>
                  <Text style={[styles.base, baseStyle]}>{renderInline(cell, `${key}-${r}-${j}`)}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  }
  return null;
}

export default function MarkdownText({
  source,
  style,
  compact = false,
}: {
  source: string;
  style?: StyleProp<TextStyle>;
  compact?: boolean;
}) {
  const blocks = parseMarkdown(source);
  const visible = compact ? blocks.slice(0, 3) : blocks;
  return <View style={styles.root}>{visible.map((b, i) => renderBlock(b, i, compact, style))}</View>;
}

const styles = {
  root: { gap: 4 },
  base: { fontSize: 13, lineHeight: 20, color: T.ink },
  paragraph: { marginBottom: 2 },
  heading: { fontWeight: '700' as const, color: T.ink, marginTop: 4, lineHeight: 24 },
  bold: { fontWeight: '700' as const },
  italic: { fontStyle: 'italic' as const },
  del: { textDecorationLine: 'line-through' as const },
  link: { color: T.pine, textDecorationLine: 'underline' as const },
  inlineCode: {
    fontFamily: T.mode === 'dark' ? 'Menlo' : 'Courier',
    fontSize: 12,
    color: T.pine,
    backgroundColor: T.pineSoft,
    paddingHorizontal: 3,
    borderRadius: 3,
  },
  codeBlock: {
    borderWidth: 1,
    borderColor: T.line,
    borderRadius: 8,
    backgroundColor: T.paper,
  },
  codeBlockInner: { padding: 8 },
  codeText: {
    fontFamily: T.mode === 'dark' ? 'Menlo' : 'Courier',
    fontSize: 11.5,
    lineHeight: 17,
    color: T.ink2,
  },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: T.line,
    paddingLeft: 8,
  },
  quoteText: { color: T.ink2 },
  hr: { height: 1, backgroundColor: T.line, marginVertical: 6 },
  list: { gap: 3 },
  listRow: { flexDirection: 'row' as const, alignItems: 'flex-start' as const, gap: 5 },
  marker: { color: T.ink3, minWidth: 14 },
  listText: { flex: 1 },
  more: { fontSize: 11, color: T.ink3 },
  tableWrap: { borderWidth: 1, borderColor: T.line, borderRadius: 6 },
  tableRow: { flexDirection: 'row' as const },
  tableCell: {
    minWidth: 90,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: T.line,
  },
};
