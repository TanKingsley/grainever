import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  Modal,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { api, type CalendarEventInput, type CalendarEventOccurrence } from '../api';
import { dayLabel, dayPad2, fmtClock, localDayStr, parseLocalDay, WEEKDAYS } from '../format';
import { T } from '../theme';
import { s } from '../styles';
import DateTimeField from '../components/DateTimeField';
import { EmptyState, ErrorRetry, SkeletonList } from '../components/Feedback';

const WEEK_HEAD = ['一', '二', '三', '四', '五', '六', '日'];

export default function CalendarModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const today = localDayStr(new Date());
  const defaultTime = () => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return `${dayPad2(d.getHours())}:${dayPad2(d.getMinutes())}`;
  };
  const shiftTime = (value: string, minutes: number) => {
    const mt = value.match(/^(\d{1,2}):(\d{2})$/);
    const base = mt ? Number(mt[1]) * 60 + Number(mt[2]) : 9 * 60;
    const total = ((base + minutes) % 1440 + 1440) % 1440;
    return `${dayPad2(Math.floor(total / 60))}:${dayPad2(total % 60)}`;
  };
  const [viewMode, setViewMode] = useState<'month' | 'agenda'>('month');
  const [events, setEvents] = useState<CalendarEventOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState(defaultTime);
  const [endTime, setEndTime] = useState(() => shiftTime(defaultTime(), 60));
  const [location, setLocation] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [recurrence, setRecurrence] = useState<'' | 'daily' | 'weekly' | 'monthly'>('');
  const [reminderMinutes, setReminderMinutes] = useState(5);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const [editingEvent, setEditingEvent] = useState<CalendarEventOccurrence | null>(null);
  const [monthCursor, setMonthCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedMonthDay, setSelectedMonthDay] = useState(today);

  const loadRange = useCallback(async (from: Date, to: Date) => {
    setLoading(true);
    setLoadErr('');
    try {
      const list = await api.listEvents(from.toISOString(), to.toISOString());
      setEvents([...list].sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at)));
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : '加载日程失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCurrent = useCallback(() => {
    if (viewMode === 'month') {
      const y = monthCursor.getFullYear();
      const m = monthCursor.getMonth();
      return loadRange(new Date(y, m, 1), new Date(y, m + 1, 1));
    }
    const now = new Date();
    return loadRange(
      new Date(now.getFullYear(), now.getMonth(), now.getDate()),
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30, 23, 59, 59),
    );
  }, [viewMode, monthCursor, loadRange]);

  useEffect(() => {
    if (!visible) return;
    setDate(today);
    setTime(defaultTime());
    setErr('');
    setLoadErr('');
    setConfirmId(null);
    const d = new Date();
    setMonthCursor(new Date(d.getFullYear(), d.getMonth(), 1));
    setSelectedMonthDay(today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    void loadCurrent();
  }, [visible, loadCurrent]);

  const eventDayKey = (ev: CalendarEventOccurrence) =>
    localDayStr(new Date(ev.occurrence_start ?? ev.start_at));

  const dayCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const ev of events) {
      const key = eventDayKey(ev);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [events]);

  const monthCells = useMemo(() => {
    const y = monthCursor.getFullYear();
    const m = monthCursor.getMonth();
    const first = new Date(y, m, 1);
    const offset = (first.getDay() + 6) % 7; // Monday first
    const start = new Date(y, m, 1 - offset);
    const cells: { key: string; day: number; inMonth: boolean; count: number }[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = localDayStr(d);
      cells.push({
        key,
        day: d.getDate(),
        inMonth: d.getMonth() === m,
        count: dayCounts.get(key) ?? 0,
      });
    }
    return cells;
  }, [monthCursor, dayCounts]);

  const selectedDayEvents = useMemo(
    () => events.filter((ev) => eventDayKey(ev) === selectedMonthDay),
    [events, selectedMonthDay],
  );

  const sections = useMemo(() => {
    const map = new Map<
      string,
      { key: string; title: string; sub: string; data: CalendarEventOccurrence[] }
    >();
    for (const ev of events) {
      const d = new Date(ev.occurrence_start ?? ev.start_at);
      const key = localDayStr(d);
      let sec = map.get(key);
      if (!sec) {
        sec = { key, title: dayLabel(d), sub: WEEKDAYS[d.getDay()], data: [] };
        map.set(key, sec);
      }
      sec.data.push(ev);
    }
    return Array.from(map.values());
  }, [events]);

  const buildPayload = (
    recurrenceUntil: string | null,
    reminderMinutesValue: number,
  ): CalendarEventInput | { error: string } => {
    const t = title.trim();
    if (!t) return { error: '请输入日程标题' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      return { error: '日期格式应为 YYYY-MM-DD' };
    }
    const [y, m, d] = date.trim().split('-').map(Number);
    let start: Date;
    let end: Date;
    if (allDay) {
      start = new Date(y, m - 1, d, 0, 0, 0, 0);
      end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
    } else {
      const st = time.trim().match(/^(\d{1,2}):(\d{2})$/);
      const et = endTime.trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!st || !et) return { error: '时间格式应为 HH:mm' };
      start = new Date(y, m - 1, d, Number(st[1]), Number(st[2]), 0, 0);
      end = new Date(y, m - 1, d, Number(et[1]), Number(et[2]), 0, 0);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return { error: '日期或时间无效' };
      }
      if (end.getTime() <= start.getTime()) {
        return { error: '结束时间必须晚于开始时间' };
      }
    }
    return {
      title: t,
      location: location.trim(),
      start_at: start.toISOString(),
      end_at: end.toISOString(),
      all_day: allDay,
      recurrence,
      recurrence_until: recurrence ? recurrenceUntil : null,
      reminder_minutes: reminderMinutesValue,
    };
  };

  const resetForm = (keepDate = true) => {
    const keep = date;
    setTitle('');
    setLocation('');
    setAllDay(false);
    setRecurrence('');
    setReminderMinutes(5);
    setEndTime(shiftTime(time, 60));
    setEditingEvent(null);
    setErr('');
    if (!keepDate) setDate(keep);
  };

  const add = async () => {
    if (busy) return;
    const payload = buildPayload(null, reminderMinutes);
    if ('error' in payload) {
      setErr(payload.error);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.createEvent(payload);
      resetForm();
      await loadCurrent();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建日程失败');
    } finally {
      setBusy(false);
    }
  };

  const startEditEvent = (ev: CalendarEventOccurrence) => {
    const start = new Date(ev.base_start_at ?? ev.occurrence_start ?? ev.start_at);
    const end = new Date(ev.base_end_at ?? ev.occurrence_end ?? ev.end_at);
    setEditingEvent(ev);
    setReminderMinutes(ev.reminder_minutes ?? 5);
    setEndTime(fmtClock(end.toISOString()));
    setTitle(ev.title);
    setLocation(ev.location ?? '');
    setAllDay(!!ev.all_day);
    setRecurrence(
      ev.recurrence === 'daily' || ev.recurrence === 'weekly' || ev.recurrence === 'monthly'
        ? ev.recurrence
        : '',
    );
    setDate(localDayStr(start));
    setTime(fmtClock(start.toISOString()));
    setErr('');
    setConfirmId(null);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
  };

  const cancelEdit = () => {
    setEditingEvent(null);
    setTitle('');
    setLocation('');
    setAllDay(false);
    setRecurrence('');
    setReminderMinutes(5);
    setEndTime(shiftTime(time, 60));
    setErr('');
  };

  const saveEdit = async () => {
    if (!editingEvent || busy) return;
    const payload = buildPayload(
      editingEvent.recurrence_until ?? null,
      reminderMinutes,
    );
    if ('error' in payload) {
      setErr(payload.error);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.updateEvent(editingEvent.id, payload);
      resetForm();
      await loadCurrent();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存日程失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    setErr('');
    try {
      await api.deleteEvent(id);
      setEvents((prev) => prev.filter((e) => e.id !== id));
      setConfirmId(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除日程失败');
    } finally {
      setBusyId(null);
    }
  };

  function moveMonth(delta: number) {
    const d = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + delta, 1);
    setMonthCursor(d);
    setSelectedMonthDay(localDayStr(d));
    setConfirmId(null);
  }

  const monthPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderRelease: (_, g) => {
        if (g.dx < -45) moveMonth(1);
        else if (g.dx > 45) moveMonth(-1);
      },
    }),
  ).current;

  const renderEvent = (ev: CalendarEventOccurrence) => {
    const d = new Date(ev.occurrence_start ?? ev.start_at);
    const e = new Date(ev.occurrence_end ?? ev.end_at);
    const timeText = ev.all_day
      ? '全天'
      : `${fmtClock(ev.occurrence_start ?? ev.start_at)} - ${dayPad2(e.getHours())}:${dayPad2(e.getMinutes())}`;
    return (
      <View key={`${ev.id}-${ev.occurrence_start ?? ev.start_at}`} style={s.card}>
        <View style={s.cardTop}>
          <View style={s.chip}>
            <View style={[s.dot, { backgroundColor: ev.color || T.pine }]} />
            <Text style={s.calEventTitle} numberOfLines={2}>
              {ev.title}
            </Text>
          </View>
          <Text style={s.cardTime}>{timeText}</Text>
        </View>
        <Text style={s.detailMetaLine}>
          {d.getFullYear() !== new Date().getFullYear()
            ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
            : `${d.getMonth() + 1}月${d.getDate()}日`}
          {ev.location ? ` · ${ev.location}` : ''}
          {ev.recurrence
            ? ` · 重复：${
                ev.recurrence === 'daily'
                  ? '每天'
                  : ev.recurrence === 'weekly'
                    ? '每周'
                    : ev.recurrence === 'biweekly'
                      ? '每两周'
                      : ev.recurrence === 'monthly'
                        ? '每月'
                        : ev.recurrence
              }`
            : ''}
        </Text>
        {ev.description ? <Text style={s.cardText}>{ev.description}</Text> : null}
        {confirmId === ev.id ? (
          <View style={s.detailActions}>
            <TouchableOpacity
              style={s.detailBtn}
              disabled={busyId === ev.id}
              onPress={() => setConfirmId(null)}
            >
              <Text style={s.detailBtnText}>取消</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.detailBtn, s.detailBtnDanger]}
              disabled={busyId === ev.id}
              onPress={() => void remove(ev.id)}
            >
              <Text style={s.detailBtnSolidText}>
                {busyId === ev.id ? '删除中…' : '确认删除'}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={s.calCardActions}>
            <TouchableOpacity
              style={s.calEditBtn}
              disabled={!!busyId}
              onPress={() => startEditEvent(ev)}
            >
              <Feather name="edit-2" size={12} color={T.pine} />
              <Text style={s.calEditText}>编辑</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={s.calDeleteBtn}
              disabled={!!busyId}
              onPress={() => setConfirmId(ev.id)}
            >
              <Text style={s.calDeleteText}>删除日程</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  const monthTitle = `${monthCursor.getFullYear()}年${monthCursor.getMonth() + 1}月`;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.root}>
        <StatusBar
          barStyle={T.mode === 'dark' ? 'light-content' : 'dark-content'}
          backgroundColor={T.paper}
        />
        <View style={s.privacyHead}>
          <TouchableOpacity style={s.privacyBack} onPress={onClose}>
            <Text style={s.searchBackText}>‹ 返回</Text>
          </TouchableOpacity>
          <Text style={s.privacyTitle}>日历</Text>
          <TouchableOpacity style={s.smallBtn} disabled={loading} onPress={() => void loadCurrent()}>
            <Text style={s.smallBtnText}>{loading ? '…' : '刷新'}</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          ref={scrollRef}
          contentContainerStyle={s.privacyScroll}
          keyboardShouldPersistTaps="handled"
        >
          <View style={s.segTabs}>
            {(
              [
                ['month', '月历'],
                ['agenda', '日程列表'],
              ] as const
            ).map(([k, label]) => (
              <TouchableOpacity
                key={k}
                style={[s.segTab, viewMode === k && s.segTabOn]}
                onPress={() => {
                  setViewMode(k);
                  setConfirmId(null);
                }}
              >
                <Text style={[s.segTabText, viewMode === k && s.segTabTextOn]}>
                  {label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={s.aiSummaryCard}>
            <Text style={s.privacySummaryTitle}>
              {viewMode === 'month'
                ? `${monthTitle} · ${events.length} 条日程`
                : `未来 30 天 · ${events.length} 条日程`}
            </Text>
            <Text style={s.hint}>
              点击日期查看当天日程；移动端提供简单新建与删除，重复规则、提醒等高级编辑可在桌面端完成。
            </Text>
          </View>

          {loadErr ? (
            <ErrorRetry message={loadErr} onRetry={() => void loadCurrent()} />
          ) : null}

          {viewMode === 'month' ? (
            <>
              <View style={s.card} {...monthPan.panHandlers}>
                <View style={s.calMonthHead}>
                  <TouchableOpacity style={s.diaryNavBtn} onPress={() => moveMonth(-1)}>
                    <Text style={s.diaryNavText}>‹</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.calMonthTitleWrap}
                    onPress={() => {
                      const d = new Date();
                      setMonthCursor(new Date(d.getFullYear(), d.getMonth(), 1));
                      setSelectedMonthDay(today);
                    }}
                  >
                    <Text style={s.calMonthTitle}>{monthTitle}</Text>
                    <Text style={s.hint}>点击回到本月</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.diaryNavBtn} onPress={() => moveMonth(1)}>
                    <Text style={s.diaryNavText}>›</Text>
                  </TouchableOpacity>
                </View>
                <View style={s.calWeekRow}>
                  {WEEK_HEAD.map((w) => (
                    <Text key={w} style={s.calWeekText}>
                      {w}
                    </Text>
                  ))}
                </View>
                <View style={s.calGrid}>
                  {monthCells.map((cell) => {
                    const selected = cell.key === selectedMonthDay;
                    const isToday = cell.key === today;
                    return (
                      <TouchableOpacity
                        key={cell.key}
                        style={s.calCell}
                        onPress={() => {
                          setSelectedMonthDay(cell.key);
                          setDate(cell.key);
                          if (!cell.inMonth) {
                            const d = parseLocalDay(cell.key);
                            if (!Number.isNaN(d.getTime())) {
                              setMonthCursor(new Date(d.getFullYear(), d.getMonth(), 1));
                            }
                          }
                          setConfirmId(null);
                        }}
                      >
                        <View
                          style={[
                            s.calDayCircle,
                            selected && s.calDayCircleOn,
                            !cell.inMonth && { opacity: 0.35 },
                          ]}
                        >
                          <Text
                            style={[
                              s.calDayText,
                              selected && s.calDayTextOn,
                              isToday && !selected && s.calDayTextToday,
                            ]}
                          >
                            {cell.day}
                          </Text>
                        </View>
                        {cell.count > 0 ? (
                          <View style={s.calDotsRow}>
                            {Array.from({ length: Math.min(3, cell.count) }).map((_, i) => (
                              <View
                                key={i}
                                style={[
                                  s.calDot,
                                  { backgroundColor: selected ? '#fff' : T.pine },
                                ]}
                              />
                            ))}
                          </View>
                        ) : null}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {loading && events.length === 0 ? (
                <SkeletonList rows={2} padded={false} />
              ) : (
                <View style={{ gap: 8 }}>
                  <View style={s.tlDayHead}>
                    <Text style={s.tlDayTitle}>
                      {dayLabel(parseLocalDay(selectedMonthDay))}
                    </Text>
                    <Text style={s.tlDaySub}>{selectedDayEvents.length} 条日程</Text>
                  </View>
                  {selectedDayEvents.length === 0 ? (
                    <View style={s.card}>
                      <EmptyState
                        icon="calendar"
                        title="这一天还没有日程"
                        hint="可在下方新建一条日程"
                      />
                    </View>
                  ) : (
                    selectedDayEvents.map(renderEvent)
                  )}
                </View>
              )}
            </>
          ) : loading && events.length === 0 ? (
            <SkeletonList rows={2} padded={false} />
          ) : events.length === 0 ? (
            <View style={s.card}>
              <EmptyState
                icon="calendar"
                title="未来 30 天还没有日程"
                hint="在下方新建一条日程"
              />
            </View>
          ) : (
            sections.map((sec) => (
              <View key={sec.key} style={{ gap: 8 }}>
                <View style={s.tlDayHead}>
                  <Text style={s.tlDayTitle}>{sec.title}</Text>
                  <Text style={s.tlDaySub}>
                    {sec.sub} · {sec.data.length} 条
                  </Text>
                </View>
                {sec.data.map(renderEvent)}
              </View>
            ))
          )}

          <View style={s.card}>
            <View style={s.cardTop}>
              <Text style={s.aiFieldTitle}>
                {editingEvent ? '编辑日程' : '新建日程'}
              </Text>
              {editingEvent ? (
                <Text style={s.hint}>正在编辑「{editingEvent.title}」</Text>
              ) : date ? (
                <Text style={s.hint}>日期已选 {date} · 可修改</Text>
              ) : null}
            </View>
            {editingEvent && editingEvent.recurrence ? (
              <Text style={s.hint}>这是重复日程，保存后会修改整个重复系列。</Text>
            ) : null}
            <TextInput
              style={s.modalInput}
              placeholder="日程标题，如：周会"
              placeholderTextColor={T.ink3}
              value={title}
              onChangeText={(t) => {
                setTitle(t);
                if (err) setErr('');
              }}
              editable={!busy}
            />
            <View style={s.calRow}>
              <View style={s.flex}>
                <Text style={s.aiFieldLabel}>日期</Text>
                <DateTimeField mode="date" value={date} onChange={setDate} disabled={busy} />
              </View>
            </View>
            {!allDay ? (
              <View style={s.calRow}>
                <View style={s.flex}>
                  <Text style={s.aiFieldLabel}>开始时间</Text>
                  <DateTimeField
                    mode="time"
                    value={time}
                    onChange={setTime}
                    disabled={busy}
                  />
                </View>
                <View style={s.flex}>
                  <Text style={s.aiFieldLabel}>结束时间</Text>
                  <DateTimeField
                    mode="time"
                    value={endTime}
                    onChange={setEndTime}
                    disabled={busy}
                  />
                </View>
              </View>
            ) : null}
            <TextInput
              style={s.modalInput}
              placeholder="地点（可选）"
              placeholderTextColor={T.ink3}
              value={location}
              onChangeText={setLocation}
              editable={!busy}
            />
            <Text style={s.aiFieldLabel}>重复 / 全天</Text>
            <View style={s.diaryAssistRow}>
              <TouchableOpacity
                style={[s.editCatChip, allDay && s.editCatChipOn]}
                disabled={busy}
                onPress={() => setAllDay((v) => !v)}
              >
                <Text style={[s.editCatText, allDay && s.editCatChipTextOn]}>全天</Text>
              </TouchableOpacity>
              {(
                [
                  ['', '不重复'],
                  ['daily', '每天'],
                  ['weekly', '每周'],
                  ['monthly', '每月'],
                ] as const
              ).map(([k, label]) => (
                <TouchableOpacity
                  key={k || 'none'}
                  style={[s.editCatChip, recurrence === k && s.editCatChipOn]}
                  disabled={busy}
                  onPress={() => setRecurrence(k)}
                >
                  <Text
                    style={[s.editCatText, recurrence === k && s.editCatChipTextOn]}
                  >
                    {label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={s.aiFieldLabel}>提前提醒</Text>
            <View style={s.diaryAssistRow}>
              {(
                [
                  [0, '不提醒'],
                  [5, '5 分钟'],
                  [15, '15 分钟'],
                  [30, '30 分钟'],
                  [60, '1 小时'],
                ] as const
              ).map(([min, label]) => (
                <TouchableOpacity
                  key={min}
                  style={[s.editCatChip, reminderMinutes === min && s.editCatChipOn]}
                  disabled={busy}
                  onPress={() => setReminderMinutes(min)}
                >
                  <Text
                    style={[
                      s.editCatText,
                      reminderMinutes === min && s.editCatChipTextOn,
                    ]}
                  >
                    {label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            {err ? <Text style={s.hintErr}>{err}</Text> : null}
            {editingEvent ? (
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={s.ghostBtn}
                  disabled={busy}
                  onPress={cancelEdit}
                >
                  <Text style={s.ghostBtnText}>取消编辑</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.primaryBtn, s.flex, busy && { opacity: 0.5 }]}
                  disabled={busy}
                  onPress={() => void saveEdit()}
                >
                  <Text style={[s.primaryBtnText, { textAlign: 'center' }]}>
                    {busy ? '保存中…' : '保存修改'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={[s.primaryBtn, s.flex, busy && { opacity: 0.5 }]}
                  disabled={busy}
                  onPress={() => void add()}
                >
                  <Text style={[s.primaryBtnText, { textAlign: 'center' }]}>
                    {busy ? '创建中…' : '添加日程'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
