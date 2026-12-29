import React, { useEffect, useState } from 'react';
import { Image, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Fragment } from '@grainever/core';
import { api, fileUrl } from '../api';
import { clearSearchHistory, loadSearchHistory, saveSearchHistory } from '../offline';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import { tapHaptic } from '../haptics';
import FragmentDetailModal from '../components/FragmentDetailModal';
import { ImageLightbox, VoicePlayer } from '../components/Media';
import FileAttachment from '../components/FileAttachment';
import LinkAttachment from '../components/LinkAttachment';
import { EmptyState, SkeletonList } from '../components/Feedback';

/* ---------------- 检索 ---------------- */
const SEARCH_SUGGESTIONS = ['上周记了什么？', '这个月有哪些待办？', '我最近在想什么？'];

function renderHighlighted(text: string, query: string) {
  const terms = query
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (!terms.length) return text;
  const lower = terms.map((t) => t.toLowerCase());
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
  return parts.map((part, i) =>
    lower.includes(part.toLowerCase()) ? (
      <Text key={i} style={s.searchHitMark}>
        {part}
      </Text>
    ) : (
      part
    ),
  );
}
export default function SearchScreen({
  onBack,
  onDelete,
  onUpdate,
}: {
  onBack: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdate: (f: Fragment) => void;
}) {
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState('');
  const [mode, setMode] = useState('');
  const [hits, setHits] = useState<Fragment[]>([]);
  const [asked, setAsked] = useState(false);
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [selected, setSelected] = useState<Fragment | null>(null);
  const [history, setHistory] = useState<string[]>([]);

  useEffect(() => {
    void loadSearchHistory().then((items) => {
      if (items.length) setHistory(items);
    });
  }, []);

  const remember = (text: string) => {
    setHistory((prev) => {
      const next = [text, ...prev.filter((x) => x !== text)].slice(0, 10);
      void saveSearchHistory(next);
      return next;
    });
  };

  const run = async (queryOverride?: string) => {
    const text = (queryOverride ?? q).trim();
    if (!text || loading) return;
    if (queryOverride !== undefined) setQ(text);
    remember(text);
    tapHaptic();
    setLoading(true);
    try {
      const res = await api.ask(text);
      setAnswer(res.answer);
      setMode(
        res.search_mode === 'hybrid' || (res.semantic && res.search_mode !== 'keyword_no_vectors')
          ? '语义+关键词'
          : res.search_mode === 'keyword_no_vectors'
            ? '关键词（向量待生成）'
            : '关键词',
      );
      setHits(res.hits.filter((h) => !h.is_private));
      setAsked(true);
    } catch (e) {
      setAnswer(e instanceof Error ? e.message : '检索失败');
      setMode('');
      setHits([]);
      setAsked(true);
    } finally {
      setLoading(false);
    }
  };

  const clearHistory = () => {
    setHistory([]);
    void clearSearchHistory();
  };

  const removeHistory = (item: string) => {
    setHistory((prev) => {
      const next = prev.filter((x) => x !== item);
      void saveSearchHistory(next);
      return next;
    });
  };

  return (
    <View style={s.flex}>
      <View style={s.searchPageHead}>
        <TouchableOpacity style={s.searchBackBtn} onPress={onBack}>
          <Text style={s.searchBackText}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={s.searchPageTitle}>检索</Text>
        <View style={{ width: 44 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={s.searchBar}>
          <TextInput
            style={s.searchInput}
            placeholder="问问过去的自己…"
            placeholderTextColor={T.ink3}
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => void run()}
            returnKeyType="search"
          />
          <TouchableOpacity style={s.searchBtn} onPress={() => void run()}>
            <Text style={s.searchBtnText}>{loading ? '…' : '问'}</Text>
          </TouchableOpacity>
        </View>
        {history.length > 0 ? (
          <View style={s.card}>
            <View style={s.cardTop}>
              <Text style={s.sectionTitle}>最近搜索</Text>
              <TouchableOpacity onPress={clearHistory}>
                <Text style={s.clearHistoryText}>清空</Text>
              </TouchableOpacity>
            </View>
            <View style={s.historyChips}>
              {history.map((h) => (
                <View key={h} style={s.historyChipWrap}>
                  <TouchableOpacity
                    style={s.historyChipMain}
                    onPress={() => void run(h)}
                    activeOpacity={0.8}
                  >
                    <Text style={s.historyChipText} numberOfLines={1}>
                      {h}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.historyChipRemove}
                    onPress={() => removeHistory(h)}
                    accessibilityLabel={`删除历史 ${h}`}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  >
                    <Feather name="x" size={11} color={T.ink3} />
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          </View>
        ) : null}
        {!asked && !loading ? (
          <View style={s.card}>
            <Text style={s.sectionTitle}>试试这样问</Text>
            <View style={s.historyChips}>
              {SEARCH_SUGGESTIONS.map((item) => (
                <TouchableOpacity
                  key={item}
                  style={s.historyChip}
                  onPress={() => void run(item)}
                  activeOpacity={0.8}
                >
                  <Text style={s.historyChipText}>{item}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ) : null}
        {loading ? <SkeletonList rows={2} /> : null}
        {!loading && asked && answer ? (
          <View style={s.answerCard}>
            <Text style={s.answerLabel}>拾穗的回答 · 基于你的原文{mode ? ` · ${mode}` : ''}</Text>
            <Text style={s.answerText}>{answer}</Text>
            {hits.length > 0 ? (
              <View style={s.searchAnswerSources}>
                <Text style={s.searchAnswerSourcesLabel}>引用来源 · 点击查看原文</Text>
                {hits.slice(0, 5).map((h, idx) => (
                  <TouchableOpacity
                    key={h.id}
                    style={s.searchSourceChip}
                    activeOpacity={0.75}
                    onPress={() => setSelected(h)}
                  >
                    <Text style={s.searchSourceNum}>[{idx + 1}]</Text>
                    <Text style={s.searchSourceText} numberOfLines={1}>
                      {catLabel(h.cat)} · {h.content}
                    </Text>
                    <Feather name="chevron-right" size={13} color={T.ink3} />
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
        {!loading && asked && hits.length === 0 ? (
          <View style={s.card}>
            <EmptyState
              icon="search"
              title="没有找到相关碎片"
              hint="换个关键词试试，或者先去「记录」记一条；也可以点击上方最近搜索"
            />
          </View>
        ) : null}
        {!loading && hits.length > 0 ? (
          <Text style={s.searchHitsHint}>命中 {hits.length} 条，点击卡片查看详情或编辑</Text>
        ) : null}
        {!loading &&
          hits.map((h) => (
            <TouchableOpacity
              key={h.id}
              style={s.card}
              activeOpacity={0.85}
              onPress={() => setSelected(h)}
            >
              <View style={s.cardTop}>
                <View style={s.chip}>
                  <View style={[s.dot, { backgroundColor: catColor(h.cat) }]} />
                  <Text style={[s.chipText, { color: catColor(h.cat) }]}>{catLabel(h.cat)}</Text>
                </View>
                <Text style={s.cardTime}>{fmtTime(h.created_at)}</Text>
              </View>
              {h.kind === 'image' && typeof h.meta?.img === 'string' ? (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setViewerUri(fileUrl(h.meta.img as string))}
                >
                  <Image source={{ uri: fileUrl(h.meta.img as string) }} style={s.cardImg} />
                </TouchableOpacity>
              ) : null}
              {h.kind === 'voice' && typeof h.meta?.audio === 'string' ? (
                <VoicePlayer src={fileUrl(h.meta.audio as string)} />
              ) : null}
              {h.kind === 'file' ? <FileAttachment meta={h.meta} /> : null}
              {h.meta?.link ? <LinkAttachment meta={h.meta} /> : null}
              <Text style={s.cardText}>{renderHighlighted(h.content, q)}</Text>
            </TouchableOpacity>
          ))}
      </ScrollView>
      <FragmentDetailModal
        fragment={selected}
        onClose={() => setSelected(null)}
        onDelete={async (id) => {
          await onDelete(id);
          setHits((xs) => xs.filter((x) => x.id !== id));
        }}
        onUpdated={(f) => {
          onUpdate(f);
          setHits((xs) => xs.map((x) => (x.id === f.id ? f : x)));
        }}
      />
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
    </View>
  );
}
