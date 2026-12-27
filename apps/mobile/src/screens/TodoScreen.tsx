import React, { useRef, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Fragment } from '@grainever/core';
import { fmtTime, T } from '../theme';
import { s } from '../styles';
import FragmentDetailModal from '../components/FragmentDetailModal';
import { EmptyState } from '../components/Feedback';
import DateTimeField from '../components/DateTimeField';
import { tapHaptic } from '../haptics';
import { dueToneOf } from '../logic';

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDateStr = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const QUICK_DATES = [
  { label: '今天', offset: 0 },
  { label: '明天', offset: 1 },
  { label: '后天', offset: 2 },
  { label: '下周', offset: 7 },
];

const TODO_FILTERS: { key: 'all' | 'overdue' | 'today'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'overdue', label: '已逾期' },
  { key: 'today', label: '今天' },
];

/* ---------------- 待办 ---------------- */
export default function TodoScreen({
  fragments,
  onToggle,
  onAddTodo,
  onUpdate,
  onDelete,
  onRefresh,
}: {
  fragments: Fragment[];
  onToggle: (t: Fragment) => void | Promise<void>;
  onAddTodo: (content: string, dueAt?: string | null) => Promise<'ok' | 'queued'>;
  onUpdate: (f: Fragment) => void;
  onDelete: (id: string) => Promise<void>;
  onRefresh: () => void | Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState('');
  const [selected, setSelected] = useState<Fragment | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('09:00');
  const [sortMode, setSortMode] = useState<'due' | 'created'>('due');
  const [filter, setFilter] = useState<'all' | 'overdue' | 'today'>('all');
  const [clearingDone, setClearingDone] = useState(false);
  const [confirmClearDone, setConfirmClearDone] = useState(false);
  const inputRef = useRef<TextInput>(null);

  const todos = fragments.filter((f) => f.cat === 'todo');
  const pendingAll = todos
    .filter((t) => !t.done)
    .sort((a, b) => {
      if (sortMode === 'created') {
        return +new Date(b.created_at) - +new Date(a.created_at);
      }
      const da = a.due_at ? +new Date(a.due_at) : Number.MAX_SAFE_INTEGER;
      const db = b.due_at ? +new Date(b.due_at) : Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  const pending = pendingAll.filter((t) => {
    if (filter === 'all') return true;
    const tone = dueToneOf(t);
    return filter === 'overdue' ? tone === 'overdue' : tone === 'today';
  });
  const done = todos.filter((t) => t.done);

  const quickDateFor = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return localDateStr(d);
  };

  const applyQuickDate = (offset: number) => {
    setDueDate(quickDateFor(offset));
    if (!dueTime) setDueTime('09:00');
    setAddErr('');
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const submit = async () => {
    const content = draft.trim();
    if (!content || adding) return;
    let dueAt: string | null = null;
    if (dueDate.trim()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim())) {
        setAddErr('日期格式应为 YYYY-MM-DD');
        return;
      }
      const [y, m, d] = dueDate.trim().split('-').map(Number);
      const mt = (dueTime || '09:00').trim().match(/^(\d{1,2}):(\d{2})$/);
      const hh = mt ? Number(mt[1]) : 9;
      const mm = mt ? Number(mt[2]) : 0;
      const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
      if (Number.isNaN(dt.getTime())) {
        setAddErr('截止时间无效');
        return;
      }
      dueAt = dt.toISOString();
    }
    setAdding(true);
    setAddErr('');
    try {
      const r = await onAddTodo(content, dueAt);
      setDraft('');
      setDueDate('');
      setDueTime('09:00');
      if (r === 'queued') setAddErr('当前离线，已加入待同步队列，联网后自动同步');
    } catch (e) {
      setAddErr(e instanceof Error ? e.message : '添加待办失败');
    } finally {
      setAdding(false);
    }
  };

  const clearDone = async () => {
    if (clearingDone || !done.length) return;
    setClearingDone(true);
    try {
      for (const t of done) {
        try {
          await onDelete(t.id);
        } catch {
          /* 单条失败继续处理其余，App 会提示错误 */
        }
      }
      setShowDone(false);
    } finally {
      setClearingDone(false);
      setConfirmClearDone(false);
    }
  };

  const row = (t: Fragment, last: boolean) => {
    const tone = dueToneOf(t);
    const badge =
      tone === 'overdue'
        ? '已逾期'
        : tone === 'today'
          ? '今天'
          : tone === 'soon'
            ? '明天'
            : '';
    return (
      <View key={t.id} style={[s.todoRow, !last && s.todoRowDivider]}>
        <TouchableOpacity
          style={s.todoRowMain}
          activeOpacity={0.75}
          onPress={() => {
            tapHaptic();
            void onToggle(t);
          }}
        >
          <View style={[s.todoCheck, t.done && s.todoCheckOn]}>
            {t.done ? <Feather name="check" size={13} color="#fff" /> : null}
          </View>
          <View style={s.todoMain}>
            <Text style={[s.todoText, t.done && s.todoTextDone]}>{t.content}</Text>
            <View style={s.todoMetaRow}>
              {badge ? (
                <Text
                  style={[
                    s.todoDueBadge,
                    tone === 'overdue' && s.todoDueBadgeOverdue,
                    tone === 'today' && s.todoDueBadgeToday,
                    tone === 'soon' && s.todoDueBadgeSoon,
                  ]}
                >
                  {badge}
                </Text>
              ) : null}
              <Text
                style={[
                  s.todoMeta,
                  tone === 'overdue' && { color: T.danger },
                  tone === 'today' && { color: T.warning },
                ]}
                numberOfLines={1}
              >
                {t.due_label || (t.due_at ? fmtTime(t.due_at) : '未设时间')}
                {t.topic ? ` · #${t.topic}` : ''}
              </Text>
            </View>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          style={s.todoMoreBtn}
          onPress={() => setSelected(t)}
          accessibilityLabel="待办详情"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <Feather name="edit-2" size={14} color={T.ink3} />
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <View style={s.flex}>
      <ScrollView
        contentContainerStyle={{ padding: 14, gap: 12 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={T.pine}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.resolve(onRefresh()).finally(() => setRefreshing(false));
            }}
          />
        }
      >
        <View style={s.listHead}>
          <Text style={s.sectionTitle}>待办</Text>
          <Text style={s.reviewSub}>{pendingAll.length} 条未完成</Text>
        </View>
        <View style={s.todoAddRow}>
          <TextInput
            ref={inputRef}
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
        <View style={s.todoQuickRow}>
          <Text style={s.todoQuickLabel}>快捷日期</Text>
          {QUICK_DATES.map((q) => {
            const active = dueDate === quickDateFor(q.offset);
            return (
              <TouchableOpacity
                key={q.label}
                style={[
                  s.historyChip,
                  active && { backgroundColor: T.pineSoft, borderColor: T.pineBorder },
                ]}
                activeOpacity={0.8}
                onPress={() => applyQuickDate(q.offset)}
              >
                <Text
                  style={[
                    s.historyChipText,
                    active && { color: T.pine, fontWeight: '700' },
                  ]}
                >
                  {q.label}
                </Text>
              </TouchableOpacity>
            );
          })}
          {dueDate ? (
            <TouchableOpacity
              style={s.todoDueClearBtn}
              onPress={() => setDueDate('')}
              accessibilityLabel="清除截止日期"
            >
              <Feather name="x" size={14} color={T.ink3} />
            </TouchableOpacity>
          ) : null}
        </View>
        <View style={s.todoDueRow}>
          <View style={s.flex}>
            <Text style={s.aiFieldLabel}>截止日期（可选）</Text>
            <DateTimeField
              mode="date"
              value={dueDate}
              onChange={(v) => {
                setDueDate(v);
                if (v && !dueTime) setDueTime('09:00');
              }}
              disabled={adding}
            />
          </View>
          {dueDate ? (
            <View style={{ width: 112 }}>
              <Text style={s.aiFieldLabel}>提醒时间</Text>
              <DateTimeField
                mode="time"
                value={dueTime}
                onChange={setDueTime}
                disabled={adding}
              />
            </View>
          ) : null}
        </View>
        {addErr ? <Text style={s.hintErr}>{addErr}</Text> : null}

        <View style={s.todoToolbar}>
          <View style={s.todoFilterRow}>
            {TODO_FILTERS.map((opt) => {
              const on = filter === opt.key;
              const count =
                opt.key === 'all'
                  ? pendingAll.length
                  : pendingAll.filter((t) => dueToneOf(t) === opt.key).length;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[s.todoFilterChip, on && s.todoFilterChipOn]}
                  activeOpacity={0.8}
                  onPress={() => {
                    tapHaptic();
                    setFilter(opt.key);
                  }}
                >
                  <Text style={[s.todoFilterText, on && s.todoFilterTextOn]}>
                    {opt.label}
                    {count > 0 ? ` ${count}` : ''}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <TouchableOpacity
            style={s.todoSortBtn}
            activeOpacity={0.75}
            onPress={() => {
              tapHaptic();
              setSortMode((v) => (v === 'due' ? 'created' : 'due'));
            }}
          >
            <Feather name="arrow-down" size={12} color={T.ink2} />
            <Text style={s.todoSortText}>
              {sortMode === 'due' ? '按截止时间' : '按创建时间'}
            </Text>
          </TouchableOpacity>
        </View>

        {pendingAll.length === 0 && done.length === 0 ? (
          <View style={s.card}>
            <EmptyState
              icon="check-square"
              title="还没有待办"
              hint="在上方添加一条并选择截止日期；也可以直接输入“明天下午三点回电话”"
            />
          </View>
        ) : null}
        {pendingAll.length > 0 && pending.length === 0 ? (
          <View style={s.card}>
            <EmptyState
              icon="filter"
              title={filter === 'overdue' ? '没有已逾期的待办' : '今天没有到期的待办'}
              hint="可以切回全部待办继续查看"
              actionLabel="查看全部待办"
              onAction={() => setFilter('all')}
            />
          </View>
        ) : null}
        {pending.length > 0 ? (
          <View style={[s.card, s.todoCard]}>
            {pending.map((t, i) => row(t, i === pending.length - 1))}
          </View>
        ) : null}
        {done.length > 0 ? (
          <View style={{ gap: 8 }}>
            <View style={s.todoDoneRow}>
              <TouchableOpacity
                style={s.todoDoneHead}
                activeOpacity={0.75}
                onPress={() => {
                  tapHaptic();
                  setShowDone((v) => !v);
                }}
              >
                <Text style={s.todoGroupTitle}>已完成 · {done.length}</Text>
                <Feather
                  name={showDone ? 'chevron-down' : 'chevron-right'}
                  size={17}
                  color={T.ink3}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={s.todoClearDoneBtn}
                disabled={clearingDone}
                onPress={() => {
                  if (!confirmClearDone) {
                    setConfirmClearDone(true);
                    setTimeout(() => setConfirmClearDone(false), 3000);
                    return;
                  }
                  void clearDone();
                }}
              >
                <Text
                  style={[
                    s.todoClearDoneText,
                    confirmClearDone && { color: T.danger, fontWeight: '700' },
                  ]}
                >
                  {clearingDone ? '清空中…' : confirmClearDone ? '确认清空？' : '清空已完成'}
                </Text>
              </TouchableOpacity>
            </View>
            {showDone ? (
              <View style={[s.card, s.todoCard]}>
                {done.slice(0, 20).map((t, i, arr) => row(t, i === arr.length - 1))}
              </View>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      <FragmentDetailModal
        fragment={selected}
        onClose={() => setSelected(null)}
        onDelete={onDelete}
        onUpdated={(f) => {
          onUpdate(f);
          setSelected(f);
        }}
      />
    </View>
  );
}
