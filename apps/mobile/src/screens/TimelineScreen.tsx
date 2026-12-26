import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  SectionList,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Category, Fragment } from '@grainever/core';
import { CATS } from '@grainever/core';
import { api, fileUrl } from '../api';
import { dayLabel, fmtClock, WEEKDAYS } from '../format';
import type { PendingTextItem } from '../offline';
import { catColor, catLabel, T } from '../theme';
import { s } from '../styles';
import FragmentDetailModal from '../components/FragmentDetailModal';
import { ImageLightbox, VoicePlayer } from '../components/Media';
import FileAttachment from '../components/FileAttachment';
import SwipeRow from '../components/SwipeRow';
import { SkeletonList } from '../components/Feedback';

const TL_FILTERS: { key: 'all' | Category; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'think', label: CATS.think.label },
  { key: 'know', label: CATS.know.label },
  { key: 'proj', label: CATS.proj.label },
  { key: 'todo', label: CATS.todo.label },
];

function monthKeyOf(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabelOf(key: string) {
  const [y, m] = key.split('-');
  return `${y}年${Number(m)}月`;
}

function monthRange(key: string) {
  const [y, m] = key.split('-').map(Number);
  return {
    from: new Date(y, m - 1, 1, 0, 0, 0, 0).toISOString(),
    to: new Date(y, m, 1, 0, 0, 0, 0).toISOString(),
  };
}

function shiftMonthKey(key: string, delta: number) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const MIN_YEAR = 2026;
const MIN_MONTH_KEY = '2026-12';
const MIN_START_MONTH = 12;

function padMonth(m: number) {
  return String(m).padStart(2, '0');
}

function defaultMonthForYear(year: number, currentYear: number, currentMonthNum: number) {
  if (year === MIN_YEAR) return MIN_START_MONTH;
  if (year === currentYear) return currentMonthNum;
  return 1;
}

function monthsForYear(year: number, currentYear: number, currentMonthNum: number) {
  const from = year === MIN_YEAR ? MIN_START_MONTH : 1;
  const to = year === currentYear ? currentMonthNum : 12;
  const out: number[] = [];
  for (let m = to; m >= from; m--) out.push(m);
  return out;
}

function PendingHeader({ queue }: { queue: PendingTextItem[] }) {
  if (!queue.length) return null;
  return (
    <View style={s.pendingSection}>
      <View style={s.tlDayHead}>
        <Text style={s.tlDayTitle}>待同步 · {queue.length}</Text>
        <Text style={s.tlDaySub}>联网后自动上传</Text>
      </View>
      {queue.map((p) => (
        <View key={p.id} style={[s.card, s.pendingCard]}>
          <View style={s.cardTop}>
            <View style={s.chip}>
              <Feather
                name={
                  p.kind === 'voice'
                    ? 'mic'
                    : p.kind === 'image'
                      ? 'image'
                      : p.kind === 'file'
                        ? 'file-text'
                        : 'edit-3'
                }
                size={12}
                color={T.warning}
              />
              <Text style={[s.chipText, { color: T.warning }]}>
                {p.kind === 'voice'
                  ? '语音'
                  : p.kind === 'image'
                    ? '图片'
                    : p.kind === 'file'
                      ? '文件'
                      : '文字'}{' '}
                · 待同步
              </Text>
            </View>
            {p.last_error ? <Text style={s.pendingErrorTag}>同步失败</Text> : null}
          </View>
          {p.kind === 'image' && p.uri ? (
            <Image source={{ uri: p.uri }} style={s.cardImg} />
          ) : null}
          {p.content || p.name ? (
            <Text style={s.cardText} numberOfLines={4}>
              {p.content || p.name}
            </Text>
          ) : null}
          {p.kind === 'file' && p.name && p.content && p.content !== p.name ? (
            <Text style={s.cardText} numberOfLines={2}>
              {p.name}
            </Text>
          ) : null}
          {p.last_error ? (
            <Text style={s.pendingErrorText} numberOfLines={2}>
              {p.last_error}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

export default function TimelineScreen({
  fragments,
  loading,
  onRefresh,
  onDelete,
  onUpdate,
  hasMore,
  loadingMore,
  onLoadMore,
  queue,
}: {
  fragments: Fragment[];
  loading: boolean;
  onRefresh: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdate: (f: Fragment) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  queue: PendingTextItem[];
}) {
  const currentMonth = useMemo(() => monthKeyOf(new Date().toISOString()), []);
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [monthFilter, setMonthFilter] = useState<string>(currentMonth);
  const [monthFragments, setMonthFragments] = useState<Fragment[]>(() =>
    fragments.filter((f) => monthKeyOf(f.created_at) === currentMonth),
  );
  const [monthLoading, setMonthLoading] = useState(false);
  const [monthErr, setMonthErr] = useState('');
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickYear, setPickYear] = useState(() => Number(monthKeyOf(new Date().toISOString()).slice(0, 4)));
  const [pickMonth, setPickMonth] = useState(() => Number(monthKeyOf(new Date().toISOString()).slice(5, 7)));
  const [selected, setSelected] = useState<Fragment | null>(null);
  const [swipeBusyId, setSwipeBusyId] = useState<string | null>(null);
  const [dayToggled, setDayToggled] = useState<Record<string, boolean>>({});
  const monthSeq = useRef(0);
  const fragmentsRef = useRef(fragments);
  fragmentsRef.current = fragments;

  const loadMonth = useCallback(async (m: string) => {
    const seq = ++monthSeq.current;
    setMonthLoading(true);
    setMonthErr('');
    const { from, to } = monthRange(m);
    try {
      const list = await api.listFragments({ from, to, limit: 1000 });
      if (seq !== monthSeq.current) return;
      setMonthFragments(
        list.filter((f) => !f.is_private && monthKeyOf(f.created_at) === m),
      );
    } catch (e) {
      if (seq !== monthSeq.current) return;
      setMonthErr(e instanceof Error ? e.message : '加载该月份失败');
      setMonthFragments(
        fragmentsRef.current.filter((f) => monthKeyOf(f.created_at) === m),
      );
    } finally {
      if (seq === monthSeq.current) setMonthLoading(false);
    }
  }, []);

  useEffect(() => {
    setDayToggled({});
    if (monthFilter === 'all') {
      monthSeq.current += 1;
      setMonthLoading(false);
      setMonthErr('');
      return;
    }
    void loadMonth(monthFilter);
  }, [monthFilter, loadMonth]);

  const currentYear = Number(currentMonth.slice(0, 4));
  const currentMonthNum = Number(currentMonth.slice(5, 7));
  const monthsForPickYear = useMemo(
    () => monthsForYear(pickYear, currentYear, currentMonthNum),
    [pickYear, currentYear, currentMonthNum],
  );

  const openMonthPicker = () => {
    if (monthFilter !== 'all') {
      setPickYear(Number(monthFilter.slice(0, 4)));
      setPickMonth(Number(monthFilter.slice(5, 7)));
    } else {
      setPickYear(currentYear);
      setPickMonth(currentMonthNum);
    }
    setMonthPickerOpen(true);
  };

  const goPrevMonth = () => {
    const base = monthFilter === 'all' ? currentMonth : monthFilter;
    const next = shiftMonthKey(base, -1);
    if (next < MIN_MONTH_KEY) return;
    setPickYear(Number(next.slice(0, 4)));
    setPickMonth(Number(next.slice(5, 7)));
    setMonthFilter(next);
  };

  const goNextMonth = () => {
    if (monthFilter === 'all' || monthFilter >= currentMonth) return;
    const next = shiftMonthKey(monthFilter, 1);
    setPickYear(Number(next.slice(0, 4)));
    setPickMonth(Number(next.slice(5, 7)));
    setMonthFilter(next);
  };

  const canGoPrev =
    (monthFilter === 'all' ? currentMonth : monthFilter) > MIN_MONTH_KEY;
  const canGoNext = monthFilter !== 'all' && monthFilter < currentMonth;

  const monthBase = monthFilter === 'all' ? fragments : monthFragments;

  const filtered = useMemo(() => {
    const list = filter === 'all' ? monthBase : monthBase.filter((f) => f.cat === filter);
    return [...list].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  }, [monthBase, filter]);

  const sections = useMemo(() => {
    const out: { key: string; title: string; sub: string; data: Fragment[] }[] = [];
    for (const f of filtered) {
      const d = new Date(f.created_at);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      let sec = out[out.length - 1];
      if (!sec || sec.key !== key) {
        sec = { key, title: dayLabel(d), sub: WEEKDAYS[d.getDay()], data: [] };
        out.push(sec);
      }
      sec.data.push(f);
    }
    return out;
  }, [filtered]);

  const defaultOpenDays = monthFilter === 'all' || monthFilter === currentMonth ? 2 : 1;
  const visibleSections = useMemo(
    () =>
      sections.map((sec, idx) => {
        const open = dayToggled[sec.key] ?? idx < defaultOpenDays;
        return { ...sec, open, total: sec.data.length, data: open ? sec.data : [] };
      }),
    [sections, dayToggled, defaultOpenDays],
  );

  const toggleDay = (key: string, currentOpen: boolean) => {
    setDayToggled((prev) => ({ ...prev, [key]: !currentOpen }));
  };

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: monthBase.length };
    for (const f of monthBase) {
      const k = f.cat ?? 'none';
      m[k] = (m[k] ?? 0) + 1;
    }
    return m;
  }, [monthBase]);

  const handleDelete = async (id: string) => {
    await onDelete(id);
    setMonthFragments((prev) => prev.filter((f) => f.id !== id));
  };

  const handleUpdate = (f: Fragment) => {
    onUpdate(f);
    setMonthFragments((prev) => prev.map((x) => (x.id === f.id ? f : x)));
  };

  const deleteBySwipe = async (id: string) => {
    if (swipeBusyId) return;
    setSwipeBusyId(id);
    try {
      await handleDelete(id);
    } catch {
      /* App 全局 Toast 已提示 */
    } finally {
      setSwipeBusyId(null);
    }
  };

  const handleRefresh = () => {
    onRefresh();
    if (monthFilter !== 'all') void loadMonth(monthFilter);
  };

  if (
    ((monthFilter === 'all' && loading) || (monthFilter !== 'all' && monthLoading)) &&
    !monthBase.length &&
    !queue.length
  ) {
    return <SkeletonList rows={4} />;
  }

  return (
    <View style={s.flex}>
      <View style={s.tlFilterWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.tlFilters}
        >
          {TL_FILTERS.map((opt) => {
            const active = filter === opt.key;
            const count = counts[opt.key] ?? 0;
            return (
              <TouchableOpacity
                key={opt.key}
                style={[s.tlFilterChip, active && s.tlFilterChipOn]}
                onPress={() => setFilter(opt.key)}
                activeOpacity={0.8}
              >
                {opt.key !== 'all' ? (
                  <View
                    style={[
                      s.dot,
                      { backgroundColor: active ? '#fff' : catColor(opt.key) },
                    ]}
                  />
                ) : null}
                <Text style={[s.tlFilterText, active && s.tlFilterTextOn]}>
                  {opt.label}
                  {count > 0 ? ` ${count}` : ''}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      <View style={s.tlMonthBar}>
        <TouchableOpacity
          style={[s.tlMonthArrow, !canGoPrev && { opacity: 0.3 }]}
          onPress={goPrevMonth}
          disabled={!canGoPrev}
          accessibilityLabel="上个月"
        >
          <Feather name="chevron-left" size={17} color={T.ink2} />
        </TouchableOpacity>
        <TouchableOpacity
          style={s.tlMonthSelector}
          onPress={openMonthPicker}
          activeOpacity={0.8}
          accessibilityLabel="选择月份"
        >
          <Text style={s.tlMonthSelectorText}>
            {monthFilter === 'all' ? '全部月份' : monthLabelOf(monthFilter)}
          </Text>
          <Feather name="chevron-down" size={15} color={T.ink2} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[s.tlMonthArrow, !canGoNext && { opacity: 0.3 }]}
          onPress={goNextMonth}
          disabled={!canGoNext}
          accessibilityLabel="下个月"
        >
          <Feather name="chevron-right" size={17} color={T.ink2} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            s.tlMonthAllBtn,
            monthFilter === 'all' && s.tlMonthAllBtnOn,
          ]}
          onPress={() => setMonthFilter('all')}
          activeOpacity={0.8}
        >
          <Text
            style={[
              s.tlMonthAllText,
              monthFilter === 'all' && s.tlMonthAllTextOn,
            ]}
          >
            全部
          </Text>
        </TouchableOpacity>
      </View>

      {monthErr ? (
        <View style={s.monthErrRow}>
          <Text style={s.monthErrText} numberOfLines={2}>
            {monthErr}
          </Text>
          {monthFilter !== 'all' ? (
            <TouchableOpacity
              style={s.smallBtn}
              onPress={() => void loadMonth(monthFilter)}
            >
              <Text style={s.smallBtnText}>重试</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      <SectionList
        sections={visibleSections}
        keyExtractor={(f) => f.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 20 }}
        refreshing={loading || (monthFilter !== 'all' && monthLoading)}
        onRefresh={handleRefresh}
        ListHeaderComponent={<PendingHeader queue={queue} />}
        ListEmptyComponent={
          <Text style={s.emptyText}>
            {monthFilter !== 'all'
              ? `${monthLabelOf(monthFilter)}还没有记录`
              : filter === 'all'
                ? '还没有碎片，去「记录」记一条。'
                : '当前筛选下还没有碎片。'}
          </Text>
        }
        ListFooterComponent={
          filtered.length === 0 ? null : monthFilter !== 'all' ? (
            monthLoading ? (
              <View style={s.tlFooter}>
                <ActivityIndicator size="small" color={T.pine} />
                <Text style={s.tlFooterText}>正在加载该月份…</Text>
              </View>
            ) : (
              <Text style={s.tlFooterText}>
                {monthLabelOf(monthFilter)} · 共 {filtered.length} 条
              </Text>
            )
          ) : loadingMore ? (
            <View style={s.tlFooter}>
              <ActivityIndicator size="small" color={T.pine} />
              <Text style={s.tlFooterText}>正在加载更早的碎片…</Text>
            </View>
          ) : hasMore ? (
            <TouchableOpacity style={s.loadMoreBtn} onPress={onLoadMore} activeOpacity={0.8}>
              <Text style={s.loadMoreText}>加载更早的碎片</Text>
            </TouchableOpacity>
          ) : (
            <Text style={s.tlFooterText}>已加载全部碎片</Text>
          )
        }
        renderSectionHeader={({ section }) => (
          <TouchableOpacity
            style={s.tlDayRow}
            activeOpacity={0.75}
            onPress={() => toggleDay(section.key, section.open)}
          >
            <View style={s.tlDayRail}>
              <View style={s.tlRailLine} />
              <View style={[s.tlDayMarker, section.open && { backgroundColor: T.pine }]} />
            </View>
            <View style={s.tlDayHeadInner}>
              <View style={s.tlDayTextCol}>
                <Text style={[s.tlDayTitle, section.open && { color: T.pine }]}>
                  {section.title}
                </Text>
                <Text style={s.tlDaySub}>
                  {section.sub} · {section.total} 条
                  {section.open ? '' : ' · 点击展开'}
                </Text>
              </View>
              <Feather
                name={section.open ? 'chevron-down' : 'chevron-right'}
                size={18}
                color={section.open ? T.pine : T.ink3}
              />
            </View>
          </TouchableOpacity>
        )}
        renderItem={({ item }) => (
          <View style={s.tlItemRow}>
            <View style={s.tlRail}>
              <View style={s.tlRailLine} />
              <Text style={s.tlRailTime}>{fmtClock(item.created_at)}</Text>
              <View style={[s.tlRailDot, { backgroundColor: catColor(item.cat) }]} />
            </View>
            <View style={s.tlCardCol}>
              <SwipeRow
                flat
                onDelete={() => void deleteBySwipe(item.id)}
                disabled={swipeBusyId === item.id}
              >
                <TouchableOpacity
                  style={s.tlFlatRow}
                  activeOpacity={0.78}
                  onPress={() => setSelected(item)}
                >
                  <View style={s.cardTop}>
                    <View style={s.chip}>
                      <View style={[s.dot, { backgroundColor: catColor(item.cat) }]} />
                      <Text style={[s.chipText, { color: catColor(item.cat) }]}>
                        {catLabel(item.cat)}
                        {item.topic ? ` · #${item.topic}` : ''}
                      </Text>
                    </View>
                  </View>
                  {item.kind === 'image' && typeof item.meta?.img === 'string' && (
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => setViewerUri(fileUrl(item.meta.img as string))}
                    >
                      <Image source={{ uri: fileUrl(item.meta.img) }} style={s.cardImg} />
                    </TouchableOpacity>
                  )}
                  {item.kind === 'voice' && typeof item.meta?.audio === 'string' && (
                    <VoicePlayer src={fileUrl(item.meta.audio)} />
                  )}
                  {item.kind === 'file' ? <FileAttachment meta={item.meta} /> : null}
                  <Text style={s.cardText} numberOfLines={4}>
                    {item.content}
                  </Text>
                  <View style={s.cardFoot}>
                    {item.tags.slice(0, 3).map((t) => (
                      <Text key={t} style={s.tag}>
                        #{t}
                      </Text>
                    ))}
                    <Text style={s.src}>{item.source}</Text>
                  </View>
                </TouchableOpacity>
              </SwipeRow>
            </View>
          </View>
        )}
      />

      <FragmentDetailModal
        fragment={selected}
        onClose={() => setSelected(null)}
        onDelete={handleDelete}
        onUpdated={handleUpdate}
      />
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />

      <Modal
        visible={monthPickerOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setMonthPickerOpen(false)}
      >
        <View style={s.sheetBackdrop}>
          <Pressable
            style={s.sheetDismiss}
            onPress={() => setMonthPickerOpen(false)}
          />
          <View style={s.detailSheet}>
            <View style={s.detailHandle} />
            <View style={s.detailHead}>
              <Text style={s.detailTitle}>选择月份</Text>
              <TouchableOpacity
                style={s.detailClose}
                onPress={() => setMonthPickerOpen(false)}
              >
                <Text style={s.detailCloseText}>×</Text>
              </TouchableOpacity>
            </View>

            <View style={s.monthYearNav}>
              <TouchableOpacity
                style={[
                  s.monthYearArrow,
                  pickYear <= MIN_YEAR && { opacity: 0.25 },
                ]}
                disabled={pickYear <= MIN_YEAR}
                onPress={() => setPickYear((y) => y - 1)}
              >
                <Feather name="chevron-left" size={17} color={T.ink2} />
              </TouchableOpacity>
              <Text style={s.monthYearTitle}>{pickYear}年</Text>
              <TouchableOpacity
                style={[
                  s.monthYearArrow,
                  pickYear >= currentYear && { opacity: 0.25 },
                ]}
                disabled={pickYear >= currentYear}
                onPress={() => setPickYear((y) => y + 1)}
              >
                <Feather name="chevron-right" size={17} color={T.ink2} />
              </TouchableOpacity>
            </View>

            <View style={s.monthGrid}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                const key = `${pickYear}-${padMonth(m)}`;
                const enabled = monthsForPickYear.includes(m);
                const on = monthFilter !== 'all' && monthFilter === key;
                const isCurrent = pickYear === currentYear && m === currentMonthNum;
                return (
                  <TouchableOpacity
                    key={m}
                    style={[
                      s.monthCell,
                      on && s.monthCellOn,
                      !enabled && s.monthCellDisabled,
                    ]}
                    disabled={!enabled}
                    activeOpacity={0.8}
                    onPress={() => {
                      setPickMonth(m);
                      setMonthFilter(key);
                      setMonthPickerOpen(false);
                    }}
                  >
                    <Text
                      style={[
                        s.monthCellText,
                        on && s.monthCellTextOn,
                        isCurrent && !on && { color: T.pine, fontWeight: '700' },
                      ]}
                    >
                      {m}月
                    </Text>
                    {isCurrent ? (
                      <View
                        style={[
                          s.monthCellDot,
                          on && { backgroundColor: '#fff' },
                        ]}
                      />
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={s.monthPickerNote}>项目自 2026年12月 开始记录</Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}
