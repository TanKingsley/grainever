import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  SectionList,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Category, Fragment } from '@grainever/core';
import { CATS } from '@grainever/core';
import { fileUrl } from '../api';
import { dayLabel, WEEKDAYS } from '../format';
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
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [selected, setSelected] = useState<Fragment | null>(null);
  const [swipeBusyId, setSwipeBusyId] = useState<string | null>(null);

  const monthsInData = useMemo(() => {
    const set = new Set<string>();
    for (const f of fragments) set.add(monthKeyOf(f.created_at));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [fragments]);

  useEffect(() => {
    if (monthFilter !== 'all' && !monthsInData.includes(monthFilter)) {
      setMonthFilter('all');
    }
  }, [monthFilter, monthsInData]);

  const monthBase = useMemo(
    () =>
      monthFilter === 'all'
        ? fragments
        : fragments.filter((f) => monthKeyOf(f.created_at) === monthFilter),
    [fragments, monthFilter],
  );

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

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: monthBase.length };
    for (const f of monthBase) {
      const k = f.cat ?? 'none';
      m[k] = (m[k] ?? 0) + 1;
    }
    return m;
  }, [monthBase]);

  const deleteBySwipe = async (id: string) => {
    if (swipeBusyId) return;
    setSwipeBusyId(id);
    try {
      await onDelete(id);
    } catch {
      /* App 全局 Toast 已提示 */
    } finally {
      setSwipeBusyId(null);
    }
  };

  if (loading && !fragments.length && !queue.length) {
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

      {monthsInData.length > 0 ? (
        <View style={s.tlMonthWrap}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.tlMonthRow}
          >
            <TouchableOpacity
              style={[s.tlMonthChip, monthFilter === 'all' && s.tlMonthChipOn]}
              onPress={() => setMonthFilter('all')}
            >
              <Text style={[s.tlMonthText, monthFilter === 'all' && s.tlMonthTextOn]}>
                全部月份
              </Text>
            </TouchableOpacity>
            {monthsInData.map((m) => {
              const on = monthFilter === m;
              return (
                <TouchableOpacity
                  key={m}
                  style={[s.tlMonthChip, on && s.tlMonthChipOn]}
                  onPress={() => setMonthFilter(m)}
                >
                  <Text style={[s.tlMonthText, on && s.tlMonthTextOn]}>
                    {monthLabelOf(m)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <SectionList
        sections={sections}
        keyExtractor={(f) => f.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 20 }}
        refreshing={loading}
        onRefresh={onRefresh}
        ItemSeparatorComponent={() => <View style={s.tlCardGap} />}
        ListHeaderComponent={<PendingHeader queue={queue} />}
        ListEmptyComponent={
          <Text style={s.emptyText}>
            {filter === 'all' && monthFilter === 'all'
              ? '还没有碎片，去「记录」记一条。'
              : '当前筛选下还没有碎片。'}
          </Text>
        }
        ListFooterComponent={
          filtered.length === 0 ? null : loadingMore ? (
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
          <View style={s.tlDayHead}>
            <Text style={s.tlDayTitle}>{section.title}</Text>
            <Text style={s.tlDaySub}>
              {section.sub} · {section.data.length} 条
            </Text>
          </View>
        )}
        renderItem={({ item }) => (
          <SwipeRow
            onDelete={() => void deleteBySwipe(item.id)}
            disabled={swipeBusyId === item.id}
          >
            <TouchableOpacity
              style={s.card}
              activeOpacity={0.85}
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
                <Text style={s.cardTime}>
                  {new Date(item.created_at).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </Text>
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
        )}
      />

      <FragmentDetailModal
        fragment={selected}
        onClose={() => setSelected(null)}
        onDelete={onDelete}
        onUpdated={onUpdate}
      />
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
    </View>
  );
}
