import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import type { Category, Fragment } from '@grainever/core';
import { api, getApiBase, type ReviewItem, type WeeklyReport } from '../api';
import { WEEKDAYS } from '../format';
import { catColor, catLabel, T } from '../theme';
import { s } from '../styles';
import { EmptyState, ErrorRetry, SkeletonList } from '../components/Feedback';
import FragmentDetailModal from '../components/FragmentDetailModal';

/* ---------------- 重温 ---------------- */
export function ReviewScreen({ syncTick = 0 }: { syncTick?: number }) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [day, setDay] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const res = await api.reviewDaily();
      setItems(res.items ?? []);
      setDay(res.day ?? null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载重温失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, syncTick]);

  const act = async (id: string, action: 'later' | 'mastered') => {
    if (busy) return;
    setBusy(`${id}:${action}`);
    setErr('');
    try {
      await api.reviewFeedback(id, action);
      setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  if (loading && items.length === 0) {
    return <SkeletonList rows={3} />;
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: 14, gap: 12 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={T.pine}
          onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      <View style={s.reviewHead}>
        <View>
          <Text style={s.sectionTitle}>昨日重温</Text>
          <Text style={s.reviewSub}>
            {day ? `${day} 的碎片精选` : '每天从昨天新增的知识 / 随想中精选'}
          </Text>
        </View>
        <TouchableOpacity style={s.ghostBtn} disabled={loading} onPress={() => void load()}>
          <Text style={s.ghostBtnText}>{loading ? '刷新中…' : '刷新'}</Text>
        </TouchableOpacity>
      </View>

      {err ? <ErrorRetry message={err} onRetry={() => void load()} /> : null}

      {!loading && items.length === 0 ? (
        <View style={s.card}>
          <EmptyState
            icon="repeat"
            title="今天没有可重温的碎片"
            hint="昨天沉淀的知识 / 随想会出现在这里；也可以点右上角刷新"
          />
        </View>
      ) : null}

      {items.map((it) => {
        const digest = it.review && typeof it.review === 'object' ? it.review : null;
        const title = digest?.title?.trim();
        const text = digest?.summary?.trim() || it.summary || it.content;
        const cat = (it.cat ?? 'think') as Category;
        return (
          <View key={it.id} style={s.card}>
            <View style={s.cardTop}>
              <View style={s.chip}>
                <View style={[s.dot, { backgroundColor: catColor(cat) }]} />
                <Text style={[s.chipText, { color: catColor(cat) }]}>
                  {catLabel(cat)}
                  {it.topic ? ` · #${it.topic}` : ''}
                </Text>
              </View>
              {it.carried_over ? <Text style={s.reviewDue}>到期回顾</Text> : null}
            </View>
            {title ? <Text style={s.reviewTitle}>{title}</Text> : null}
            <Text style={s.cardText}>{text}</Text>
            {digest?.questions && digest.questions.length > 0 ? (
              <Text style={s.reviewQuestion}>想一想：{digest.questions[0]}</Text>
            ) : null}
            <View style={s.reviewActions}>
              <TouchableOpacity
                style={[s.ghostBtn, busy ? { opacity: 0.55 } : null]}
                disabled={!!busy}
                onPress={() => void act(it.id, 'later')}
              >
                <Text style={s.ghostBtnText}>{busy === `${it.id}:later` ? '处理中…' : '留着'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.primaryBtn, busy ? { opacity: 0.55 } : null]}
                disabled={!!busy}
                onPress={() => void act(it.id, 'mastered')}
              >
                <Text style={s.primaryBtnText}>
                  {busy === `${it.id}:mastered` ? '处理中…' : '已掌握'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

/* ---------------- 报告（默认日报） ---------------- */
export function ReportScreen({
  onDelete,
  onUpdate,
  syncTick = 0,
}: {
  onDelete: (id: string) => Promise<void>;
  onUpdate: (f: Fragment) => void;
  syncTick?: number;
}) {
  const [reportType, setReportType] = useState<'daily' | 'weekly'>('daily');
  const [reports, setReports] = useState<WeeklyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<Fragment | null>(null);
  const [sourceBusy, setSourceBusy] = useState<string | null>(null);
  const [sourceErr, setSourceErr] = useState('');
  const [periodPickerOpen, setPeriodPickerOpen] = useState(false);

  useEffect(() => {
    setSelectedId(null);
  }, [reportType]);

  const openSource = async (id: string) => {
    if (sourceBusy) return;
    setSourceBusy(id);
    setSourceErr('');
    try {
      const f = await api.getFragment(id);
      if (f.is_private) {
        setSourceErr('该来源为私密内容，无法在报告中打开');
        return;
      }
      setSelectedSource(f);
    } catch (e) {
      setSourceErr(e instanceof Error ? e.message : '打开来源碎片失败');
    } finally {
      setSourceBusy(null);
    }
  };

  const pad = (n: number) => String(n).padStart(2, '0');
  const fmtDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const yesterdayStr = fmtDateStr(
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1),
  );
  const mondayStr = fmtDateStr(
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7)),
  );
  const currentStart = reportType === 'daily' ? yesterdayStr : mondayStr;

  const load = useCallback(async (type: 'daily' | 'weekly') => {
    setLoading(true);
    setErr('');
    try {
      const list = await api.listReports(type);
      setReports(
        list
          .filter((r) => (r.period_type ?? 'weekly') === type)
          .sort((a, b) => b.week_start.localeCompare(a.week_start)),
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载报告失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(reportType);
  }, [reportType, load, syncTick]);

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    setNotice('');
    try {
      const res = await api.generateReport(
        reportType,
        reportType === 'daily' ? yesterdayStr : undefined,
      );
      if (res.skipped) setNotice(res.message || '本期内容较少，先不生成正式报告');
      setSelectedId(null);
      await load(reportType);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成报告失败');
    } finally {
      setBusy(false);
    }
  };

  const shareReport = () => {
    if (!selected) return;
    const url = `${getApiBase()}/r/${selected.id}`;
    void Share.share({
      title: '拾穗沉淀报告',
      message: `拾穗 · ${reportType === 'daily' ? '每日' : '每周'}沉淀报告\n${url}`,
      url,
    }).catch(() => undefined);
  };

  const selected =
    reports.find((r) => r.id === selectedId) ??
    reports.find((r) => r.week_start === currentStart) ??
    reports[0] ??
    null;

  const selectedIndex = selected ? reports.findIndex((r) => r.id === selected.id) : -1;
  const canGoOlder = selectedIndex >= 0 && selectedIndex < reports.length - 1;
  const canGoNewer = selectedIndex > 0;
  const goOlder = () => {
    if (canGoOlder) setSelectedId(reports[selectedIndex + 1].id);
  };
  const goNewer = () => {
    if (canGoNewer) setSelectedId(reports[selectedIndex - 1].id);
  };

  const periodText = (r: WeeklyReport) =>
    reportType === 'daily' ? r.week_start : `${r.week_start} ~ ${r.week_end}`;

  const prettyDay = (dateStr: string) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    return `${m}月${d}日 · ${WEEKDAYS[dt.getDay()]}`;
  };

  const periodGroups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; items: WeeklyReport[] }>();
    for (const r of reports) {
      const key = r.week_start.slice(0, 7);
      const label = `${key.slice(0, 4)}年${Number(key.slice(5, 7))}月`;
      let g = map.get(key);
      if (!g) {
        g = { key, label, items: [] };
        map.set(key, g);
      }
      g.items.push(r);
    }
    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [reports]);

  const sum = selected?.summary ?? {};
  const digest = sum.digest;
  const lead = digest?.lead?.trim() || String(sum.summary ?? '').trim();
  const paragraphs = Array.isArray(digest?.paragraphs) ? digest.paragraphs.filter(Boolean) : [];
  const actions = Array.isArray(digest?.actions) ? digest.actions.filter(Boolean) : [];
  const themes = Array.isArray(sum.themes) ? sum.themes : [];
  const sources = Array.isArray(sum.sources) ? sum.sources : [];

  return (
    <View style={s.flex}>
      <ScrollView
        contentContainerStyle={{ padding: 14, gap: 12 }}
        refreshControl={
          <RefreshControl
            refreshing={loading && reports.length > 0}
            onRefresh={() => void load(reportType)}
            tintColor={T.pine}
          />
        }
      >
        <View style={s.reportHead}>
          <View>
            <Text style={s.sectionTitle}>
              {reportType === 'daily'
                ? selected?.week_start === yesterdayStr
                  ? '昨日日报'
                  : '日报'
                : selected?.week_start === mondayStr
                  ? '本周周报'
                  : '周报'}
            </Text>
            <Text style={s.reviewSub}>
              {selected
                ? reportType === 'daily'
                  ? selected.week_start
                  : `${selected.week_start} ~ ${selected.week_end}`
                : reportType === 'daily'
                  ? '每天一份昨日沉淀报告'
                  : '每周一份本周沉淀报告'}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            {selected ? (
              <TouchableOpacity style={s.ghostBtn} onPress={shareReport}>
                <Text style={s.ghostBtnText}>分享</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[s.ghostBtn, busy && { opacity: 0.5 }]}
              disabled={busy}
              onPress={() => void generate()}
            >
              <Text style={s.ghostBtnText}>
                {busy ? '生成中…' : selected ? '重新生成' : '生成报告'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={s.segTabs}>
          {(['daily', 'weekly'] as const).map((k) => (
            <TouchableOpacity
              key={k}
              style={[s.segTab, reportType === k && s.segTabOn]}
              onPress={() => setReportType(k)}
            >
              <Text style={[s.segTabText, reportType === k && s.segTabTextOn]}>
                {k === 'daily' ? '日报' : '周报'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {reports.length > 0 ? (
          <View style={s.reportPeriodBar}>
            <TouchableOpacity
              style={[s.tlMonthArrow, !canGoOlder && { opacity: 0.3 }]}
              disabled={!canGoOlder}
              onPress={goOlder}
              accessibilityLabel="更早的报告"
            >
              <Feather name="chevron-left" size={17} color={T.ink2} />
            </TouchableOpacity>
            <TouchableOpacity
              style={s.reportPeriodSelector}
              onPress={() => setPeriodPickerOpen(true)}
              activeOpacity={0.8}
            >
              <Feather name="calendar" size={14} color={T.pine} />
              <Text style={s.reportPeriodSelectorText} numberOfLines={1}>
                {selected ? periodText(selected) : reportType === 'daily' ? '选择日报' : '选择周报'}
              </Text>
              <Feather name="chevron-down" size={15} color={T.ink2} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.tlMonthArrow, !canGoNewer && { opacity: 0.3 }]}
              disabled={!canGoNewer}
              onPress={goNewer}
              accessibilityLabel="更新的报告"
            >
              <Feather name="chevron-right" size={17} color={T.ink2} />
            </TouchableOpacity>
          </View>
        ) : null}

        {err ? <ErrorRetry message={err} onRetry={() => void load(reportType)} /> : null}
        {notice ? <Text style={s.hintOk}>{notice}</Text> : null}

        {loading && !selected ? (
          <SkeletonList rows={3} />
        ) : !selected ? (
          <View style={s.card}>
            <EmptyState
              icon="bar-chart-2"
              title={reportType === 'daily' ? '还没有昨日日报' : '还没有本周周报'}
              hint={
                reportType === 'daily'
                  ? '每天一份昨日沉淀报告，记录你的碎片与思考'
                  : '每周一份本周沉淀报告，回顾一周的进展与主题'
              }
              actionLabel={reportType === 'daily' ? '生成昨日日报' : '生成本周周报'}
              onAction={() => void generate()}
            />
          </View>
        ) : (
          <>
            <View style={s.card}>
              <Text style={s.reportLead}>{lead || '本期暂无摘要'}</Text>
              {paragraphs.map((p, i) => (
                <Text key={i} style={s.reportPara}>
                  {p}
                </Text>
              ))}
              {actions.length > 0 ? (
                <View style={s.reportActions}>
                  <Text style={s.reportActionsTitle}>下一步</Text>
                  {actions.map((a, i) => (
                    <Text key={i} style={s.reportActionItem}>
                      · {a}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>

            {themes.length > 0 ? (
              <View style={s.card}>
                <Text style={s.sectionTitle}>本期主题</Text>
                <View style={s.themes}>
                  {themes.map((t, i) => {
                    const name = typeof t === 'string' ? t : t.topic || t.name || '';
                    const count = typeof t === 'string' ? 0 : (t.count ?? 0);
                    return name ? (
                      <Text key={`${name}-${i}`} style={s.themeChip}>
                        #{name}
                        {count ? ` ×${count}` : ''}
                      </Text>
                    ) : null;
                  })}
                </View>
              </View>
            ) : null}

            {sources.length > 0 ? (
              <View style={s.card}>
                <Text style={s.sectionTitle}>来源碎片 · 点击查看详情</Text>
                {sourceErr ? <Text style={s.hintErr}>{sourceErr}</Text> : null}
                {sources.map((src, i) => (
                  <TouchableOpacity
                    key={`${src.id}-${i}`}
                    style={s.reportSourceRow}
                    activeOpacity={0.75}
                    disabled={sourceBusy === src.id}
                    onPress={() => void openSource(src.id)}
                  >
                    <Text style={s.reportSourceText}>
                      {src.ref}. {src.summary || src.topic || '碎片'}
                    </Text>
                    <Text style={s.src}>{sourceBusy === src.id ? '加载中…' : '查看 ›'}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
      <FragmentDetailModal
        fragment={selectedSource}
        onClose={() => setSelectedSource(null)}
        onDelete={async (id) => {
          await onDelete(id);
          setSelectedSource(null);
        }}
        onUpdated={(f) => {
          onUpdate(f);
          setSelectedSource(f);
        }}
      />

      <Modal
        visible={periodPickerOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setPeriodPickerOpen(false)}
      >
        <View style={s.sheetBackdrop}>
          <Pressable style={s.sheetDismiss} onPress={() => setPeriodPickerOpen(false)} />
          <View style={s.detailSheet}>
            <View style={s.detailHandle} />
            <View style={s.detailHead}>
              <Text style={s.detailTitle}>
                {reportType === 'daily' ? '选择日报' : '选择周报'} · {reports.length} 份
              </Text>
              <TouchableOpacity style={s.detailClose} onPress={() => setPeriodPickerOpen(false)}>
                <Text style={s.detailCloseText}>×</Text>
              </TouchableOpacity>
            </View>
            <Text style={s.reportPickerHint}>
              {reports.length > 5
                ? `共 ${reports.length} 份 · 列表最多显示最近 5 条，上下滑动查看更多`
                : `共 ${reports.length} 份`}
            </Text>
            <ScrollView
              style={[s.detailScroll, { maxHeight: 272 }]}
              showsVerticalScrollIndicator
              contentContainerStyle={{ gap: 10, paddingBottom: 12 }}
            >
              {periodGroups.map((g) => (
                <View key={g.key} style={{ gap: 6 }}>
                  <Text style={s.reportMonthLabel}>{g.label}</Text>
                  {g.items.map((r) => {
                    const on = selected?.id === r.id;
                    return (
                      <TouchableOpacity
                        key={r.id}
                        style={[s.monthOptionRow, on && s.monthOptionRowOn]}
                        onPress={() => {
                          setSelectedId(r.id);
                          setPeriodPickerOpen(false);
                        }}
                      >
                        <View style={s.monthOptionLeft}>
                          <Text style={[s.monthOptionText, on && s.monthOptionTextOn]}>
                            {reportType === 'daily'
                              ? prettyDay(r.week_start)
                              : `${r.week_start.slice(5)} ~ ${r.week_end.slice(5)}`}
                          </Text>
                          {r.week_start === currentStart ? (
                            <Text style={s.monthOptionBadge}>
                              {reportType === 'daily' ? '昨天' : '本周'}
                            </Text>
                          ) : null}
                        </View>
                        {on ? <Feather name="check" size={16} color={T.pine} /> : null}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
