import React, { useState } from 'react';
import { ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Fragment } from '@grainever/core';
import { fmtTime, T } from '../theme';
import { s } from '../styles';

/* ---------------- 待办 ---------------- */
export default function TodoScreen({
  fragments,
  onToggle,
  onAddTodo,
}: {
  fragments: Fragment[];
  onToggle: (t: Fragment) => void | Promise<void>;
  onAddTodo: (content: string) => Promise<'ok' | 'queued'>;
}) {
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState('');

  const todos = fragments.filter((f) => f.cat === 'todo');
  const pending = todos
    .filter((t) => !t.done)
    .sort((a, b) => {
      const da = a.due_at ? +new Date(a.due_at) : Number.MAX_SAFE_INTEGER;
      const db = b.due_at ? +new Date(b.due_at) : Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  const done = todos.filter((t) => t.done);

  const submit = async () => {
    const content = draft.trim();
    if (!content || adding) return;
    setAdding(true);
    setAddErr('');
    try {
      const r = await onAddTodo(content);
      setDraft('');
      if (r === 'queued') setAddErr('当前离线，已加入待同步队列，联网后自动同步');
    } catch (e) {
      setAddErr(e instanceof Error ? e.message : '添加待办失败');
    } finally {
      setAdding(false);
    }
  };

  const row = (t: Fragment, last: boolean) => (
    <TouchableOpacity
      key={t.id}
      style={[s.todoRow, !last && s.todoRowDivider]}
      activeOpacity={0.75}
      onPress={() => void onToggle(t)}
    >
      <View style={[s.todoCheck, t.done && s.todoCheckOn]}>
        {t.done ? <Feather name="check" size={13} color="#fff" /> : null}
      </View>
      <View style={s.todoMain}>
        <Text style={[s.todoText, t.done && s.todoTextDone]}>{t.content}</Text>
        <Text style={s.todoMeta}>
          {t.due_label || (t.due_at ? fmtTime(t.due_at) : '未设时间')}
          {t.topic ? ` · #${t.topic}` : ''}
        </Text>
      </View>
    </TouchableOpacity>
  );

  return (
    <ScrollView
      contentContainerStyle={{ padding: 14, gap: 12 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={s.listHead}>
        <Text style={s.sectionTitle}>待办</Text>
        <Text style={s.reviewSub}>{pending.length} 条未完成</Text>
      </View>
      <View style={s.todoAddRow}>
        <TextInput
          style={s.todoAddInput}
          placeholder="添加待办，如：明天下午三点回电话"
          placeholderTextColor={T.ink3}
          value={draft}
          onChangeText={(t) => {
            setDraft(t);
            if (addErr) setAddErr('');
          }}
          onSubmitEditing={() => void submit()}
          returnKeyType="done"
          editable={!adding}
        />
        <TouchableOpacity
          style={[s.todoAddBtn, (!draft.trim() || adding) && { opacity: 0.45 }]}
          disabled={!draft.trim() || adding}
          onPress={() => void submit()}
        >
          <Text style={s.todoAddBtnText}>{adding ? '…' : '添加'}</Text>
        </TouchableOpacity>
      </View>
      {addErr ? <Text style={s.hintErr}>{addErr}</Text> : null}
      {pending.length === 0 && done.length === 0 ? (
        <View style={s.card}>
          <Text style={s.emptyText}>还没有待办，直接在上方添加，或在记录里使用 /todo。</Text>
        </View>
      ) : null}
      {pending.length > 0 ? (
        <View style={[s.card, s.todoCard]}>
          {pending.map((t, i) => row(t, i === pending.length - 1))}
        </View>
      ) : null}
      {done.length > 0 ? (
        <View style={{ gap: 8 }}>
          <Text style={s.todoGroupTitle}>已完成 · {done.length}</Text>
          <View style={[s.card, s.todoCard]}>
            {done.slice(0, 20).map((t, i, arr) => row(t, i === arr.length - 1))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

