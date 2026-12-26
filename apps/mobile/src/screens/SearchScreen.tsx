import React, { useEffect, useState } from 'react';
import {
  Image,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { Fragment } from '@grainever/core';
import { api, fileUrl } from '../api';
import { clearSearchHistory, loadSearchHistory, saveSearchHistory } from '../offline';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import FragmentDetailModal from '../components/FragmentDetailModal';
import { ImageLightbox, VoicePlayer } from '../components/Media';
import FileAttachment from '../components/FileAttachment';
import { SkeletonList } from '../components/Feedback';

/* ---------------- 检索 ---------------- */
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
    setLoading(true);
    try {
      const res = await api.ask(text);
      setAnswer(res.answer);
      setHits(res.hits.filter((h) => !h.is_private));
      setAsked(true);
    } catch (e) {
      setAnswer(e instanceof Error ? e.message : '检索失败');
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
                <TouchableOpacity
                  key={h}
                  style={s.historyChip}
                  onPress={() => void run(h)}
                  activeOpacity={0.8}
                >
                  <Text style={s.historyChipText} numberOfLines={1}>
                    {h}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ) : null}
        {loading ? <SkeletonList rows={2} /> : null}
        {!loading && asked && answer ? (
          <View style={s.answerCard}>
            <Text style={s.answerLabel}>拾穗的回答 · 基于你的原文</Text>
            <Text style={s.answerText}>{answer}</Text>
          </View>
        ) : null}
        {!loading && hits.length > 0 ? (
          <Text style={s.searchHitsHint}>命中 {hits.length} 条，点击卡片查看详情或编辑</Text>
        ) : null}
        {!loading && hits.map((h) => (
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
            <Text style={s.cardText}>{h.content}</Text>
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

