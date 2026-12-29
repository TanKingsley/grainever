import React, { useEffect, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { Category, Fragment, UpdateFragmentInput } from '@grainever/core';
import { api, fileUrl, type Project } from '../api';
import { dayPad2, fmtFullTime, localDayStr } from '../format';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import { ImageLightbox, VoicePlayer } from './Media';
import FileAttachment from './FileAttachment';
import LinkAttachment from './LinkAttachment';
import DateTimeField from './DateTimeField';
import { isVoicePendingFragment } from '../logic';

/* ---------------- 碎片详情 / 编辑 ---------------- */
export default function FragmentDetailModal({
  fragment,
  onClose,
  onDelete,
  onUpdated,
}: {
  fragment: Fragment | null;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdated: (f: Fragment) => void;
}) {
  const [current, setCurrent] = useState<Fragment | null>(fragment);
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [editCat, setEditCat] = useState<Category>('think');
  const [editTopic, setEditTopic] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editDue, setEditDue] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [editProjectId, setEditProjectId] = useState<string | null>(null);
  const [retranscribing, setRetranscribing] = useState(false);
  const [voiceMsg, setVoiceMsg] = useState('');

  useEffect(() => {
    setCurrent(fragment);
    setConfirmDelete(false);
    setEditing(false);
    setDeleting(false);
    setSaving(false);
    setErr('');
    setMsg('');
    setVoiceMsg('');
    setRetranscribing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragment?.id, fragment?.updated_at]);

  useEffect(() => {
    if (!fragment) return;
    let alive = true;
    api
      .listProjects()
      .then((list) => {
        if (alive) setProjects(list);
      })
      .catch(() => {
        /* 项目列表加载失败不影响其他编辑功能 */
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragment?.id]);

  const close = () => {
    if (deleting || saving) return;
    onClose();
  };

  const startEdit = () => {
    if (!current) return;
    setEditContent(current.content);
    setEditCat(current.cat ?? 'think');
    setEditTopic(current.topic ?? '');
    setEditTags(current.tags.join(', '));
    setEditDue(current.due_label ?? '');
    if (current.due_at) {
      const d = new Date(current.due_at);
      setEditDueDate(localDayStr(d));
      setEditDueTime(`${dayPad2(d.getHours())}:${dayPad2(d.getMinutes())}`);
    } else {
      setEditDueDate('');
      setEditDueTime('');
    }
    setEditProjectId(current.project_id ?? null);
    setEditing(true);
    setConfirmDelete(false);
    setErr('');
    setMsg('');
  };

  const saveEdit = async () => {
    if (!current || saving) return;
    const content = editContent.trim();
    if (!content) {
      setErr('内容不能为空');
      return;
    }
    const tags = Array.from(
      new Set(
        editTags
          .split(/[,，\s]+/)
          .map((t) => t.replace(/^#/, '').trim())
          .filter(Boolean),
      ),
    ).slice(0, 12);
    const dueLabel = editDue.trim();
    const dueChanged = dueLabel !== (current.due_label ?? '');
    const input: UpdateFragmentInput = {
      content,
      raw_text: content,
      cat: editCat,
      topic: editTopic.trim(),
      tags,
      base_updated_at: current.updated_at,
    };
    if (dueChanged) {
      input.due_label = dueLabel;
      if (!editDueDate.trim()) input.due_at = null;
    }
    const originalDueAt = current.due_at ?? null;
    let nextDueAt: string | null = originalDueAt;
    if (editDueDate.trim()) {
      const [y, m, d] = editDueDate.trim().split('-').map(Number);
      if (y && m && d) {
        const mt = (editDueTime || '09:00').trim().match(/^(\d{1,2}):(\d{2})$/);
        const hh = mt ? Number(mt[1]) : 9;
        const mm = mt ? Number(mt[2]) : 0;
        const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
        nextDueAt = dt.toISOString();
      }
    } else {
      nextDueAt = null;
    }
    if (nextDueAt !== originalDueAt) {
      input.due_at = nextDueAt;
    }
    if (editProjectId !== (current.project_id ?? null)) {
      input.project_id = editProjectId;
    }
    setSaving(true);
    setErr('');
    try {
      const updated = await api.updateFragment(current.id, input);
      setCurrent(updated);
      onUpdated(updated);
      setEditing(false);
      setMsg('已保存修改，摘要与标签会在后台更新');
    } catch (e) {
      const errObj = e as Error & {
        status?: number;
        body?: { conflict?: boolean; current?: Fragment };
      };
      if (errObj.status === 409 && errObj.body?.current) {
        const serverCurrent = errObj.body.current;
        try {
          await api.createFragment({
            client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind: 'text',
            content,
            raw_text: content,
            source: '手机',
            meta: {
              src: '冲突副本',
              conflictCopy: true,
              override: {
                cat: editCat,
                ...(editTopic.trim() ? { topic: editTopic.trim() } : {}),
              },
            },
          });
          setCurrent(serverCurrent);
          onUpdated(serverCurrent);
          setEditing(false);
          setMsg('该碎片已在其他设备修改：已保留服务器最新版本，你的修改已另存为「冲突副本」');
        } catch (copyErr) {
          setErr(
            copyErr instanceof Error
              ? `检测到冲突，但保存副本失败：${copyErr.message}`
              : '检测到冲突，保存冲突副本失败',
          );
        }
      } else {
        setErr(e instanceof Error ? e.message : '保存失败，请稍后重试');
      }
    } finally {
      setSaving(false);
    }
  };

  const doDelete = async () => {
    if (!current || deleting) return;
    setDeleting(true);
    setErr('');
    try {
      await onDelete(current.id);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败，请稍后重试');
    } finally {
      setDeleting(false);
    }
  };

  const detail = current;
  const busy = deleting || saving;

  return (
    <>
      <Modal visible={!!detail} transparent animationType="slide" onRequestClose={close}>
        <View style={s.sheetBackdrop}>
          <Pressable style={s.sheetDismiss} onPress={close} />
          <View style={s.detailSheet}>
            <View style={s.detailHandle} />
            <View style={s.detailHead}>
              <Text style={s.detailTitle}>{editing ? '编辑碎片' : '碎片详情'}</Text>
              <TouchableOpacity
                style={s.detailClose}
                onPress={close}
                disabled={busy}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="关闭"
              >
                <Text style={s.detailCloseText}>×</Text>
              </TouchableOpacity>
            </View>
            {detail ? (
              <ScrollView
                style={s.detailScroll}
                contentContainerStyle={{ gap: 12, paddingBottom: 8 }}
                keyboardShouldPersistTaps="handled"
              >
                {editing ? (
                  <>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>正文</Text>
                      <TextInput
                        style={s.detailTextArea}
                        multiline
                        value={editContent}
                        onChangeText={setEditContent}
                        placeholder="碎片内容"
                        placeholderTextColor={T.ink3}
                        editable={!saving}
                      />
                    </View>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>分类</Text>
                      <View style={s.editCatRow}>
                        {(['think', 'know', 'proj', 'todo'] as Category[]).map((c) => {
                          const on = editCat === c;
                          return (
                            <TouchableOpacity
                              key={c}
                              style={[
                                s.editCatChip,
                                on && { backgroundColor: catColor(c), borderColor: catColor(c) },
                              ]}
                              onPress={() => setEditCat(c)}
                              disabled={saving}
                            >
                              <Text style={[s.editCatText, on && { color: '#fff' }]}>
                                {catLabel(c)}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>主题</Text>
                      <TextInput
                        style={s.detailInput}
                        value={editTopic}
                        onChangeText={setEditTopic}
                        placeholder="如：产品设计（留空表示无主题）"
                        placeholderTextColor={T.ink3}
                        editable={!saving}
                      />
                    </View>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>标签（逗号或空格分隔）</Text>
                      <TextInput
                        style={s.detailInput}
                        value={editTags}
                        onChangeText={setEditTags}
                        placeholder="如：复盘, 灵感"
                        placeholderTextColor={T.ink3}
                        editable={!saving}
                      />
                    </View>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>所属项目</Text>
                      <View style={s.editCatRow}>
                        <TouchableOpacity
                          style={[s.editCatChip, editProjectId === null && s.editCatChipOn]}
                          disabled={saving}
                          onPress={() => setEditProjectId(null)}
                        >
                          <Text
                            style={[s.editCatText, editProjectId === null && s.editCatChipTextOn]}
                          >
                            无项目
                          </Text>
                        </TouchableOpacity>
                        {projects.map((p) => {
                          const on = editProjectId === p.id;
                          return (
                            <TouchableOpacity
                              key={p.id}
                              style={[s.editCatChip, on && s.editCatChipOn]}
                              disabled={saving}
                              onPress={() => setEditProjectId(p.id)}
                            >
                              <View style={s.editProjectChipInner}>
                                {p.color ? (
                                  <View
                                    style={[
                                      s.dot,
                                      {
                                        backgroundColor: on ? '#fff' : p.color,
                                      },
                                    ]}
                                  />
                                ) : null}
                                <Text style={[s.editCatText, on && s.editCatChipTextOn]}>
                                  {p.name}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                        {current?.project_id &&
                        !projects.some((p) => p.id === current.project_id) ? (
                          <TouchableOpacity
                            style={[
                              s.editCatChip,
                              editProjectId === current.project_id && s.editCatChipOn,
                            ]}
                            disabled={saving}
                            onPress={() => setEditProjectId(current.project_id ?? null)}
                          >
                            <Text
                              style={[
                                s.editCatText,
                                editProjectId === current.project_id && s.editCatChipTextOn,
                              ]}
                            >
                              当前项目
                            </Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                      {projects.length === 0 ? (
                        <Text style={s.hint}>还没有可选项目，可在桌面端创建项目后再分配。</Text>
                      ) : null}
                    </View>
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>截止说明</Text>
                      <TextInput
                        style={s.detailInput}
                        value={editDue}
                        onChangeText={setEditDue}
                        placeholder="如：明天下午三点（留空清除）"
                        placeholderTextColor={T.ink3}
                        editable={!saving}
                      />
                    </View>
                    {editCat === 'todo' || current?.cat === 'todo' ? (
                      <View style={s.detailContentCard}>
                        <Text style={s.detailLabel}>待办截止时间</Text>
                        <View style={s.calRow}>
                          <View style={s.flex}>
                            <Text style={s.aiFieldLabel}>日期</Text>
                            <DateTimeField
                              mode="date"
                              value={editDueDate}
                              onChange={(v) => {
                                setEditDueDate(v);
                                if (!editDueTime) setEditDueTime('09:00');
                              }}
                              disabled={saving}
                            />
                          </View>
                          <View style={{ width: 112 }}>
                            <Text style={s.aiFieldLabel}>时间</Text>
                            <DateTimeField
                              mode="time"
                              value={editDueTime}
                              onChange={setEditDueTime}
                              disabled={saving || !editDueDate}
                            />
                          </View>
                        </View>
                        {editDueDate ? (
                          <TouchableOpacity
                            style={s.calDeleteBtn}
                            disabled={saving}
                            onPress={() => {
                              setEditDueDate('');
                              setEditDueTime('');
                            }}
                          >
                            <Text style={s.calDeleteText}>清除截止时间</Text>
                          </TouchableOpacity>
                        ) : (
                          <Text style={s.hint}>选择日期后会同时生成提醒时间，默认 09:00。</Text>
                        )}
                      </View>
                    ) : null}
                  </>
                ) : (
                  <>
                    <View style={s.detailMetaCard}>
                      <View style={s.chip}>
                        <View style={[s.dot, { backgroundColor: catColor(detail.cat) }]} />
                        <Text style={[s.chipText, { color: catColor(detail.cat) }]}>
                          {catLabel(detail.cat)}
                          {detail.topic ? ` · #${detail.topic}` : ''}
                        </Text>
                      </View>
                      <Text style={s.detailMetaLine}>创建于 {fmtFullTime(detail.created_at)}</Text>
                      <Text style={s.detailMetaLine}>
                        来源：{detail.source}
                        {detail.kind === 'voice'
                          ? ' · 语音'
                          : detail.kind === 'image'
                            ? ' · 图片'
                            : detail.kind === 'link'
                              ? ' · 链接'
                              : detail.kind === 'file'
                                ? ' · 文件'
                                : ' · 文字'}
                        {detail.due_label || detail.due_at
                          ? ` · 截止 ${detail.due_label || fmtTime(detail.due_at as string)}`
                          : ''}
                      </Text>
                      {detail.project_id ? (
                        <Text style={s.detailMetaLine}>
                          项目：
                          {projects.find((p) => p.id === detail.project_id)?.name ?? '已关联项目'}
                        </Text>
                      ) : null}
                    </View>
                    {detail.kind === 'image' && typeof detail.meta?.img === 'string' ? (
                      <TouchableOpacity
                        activeOpacity={0.85}
                        onPress={() => setViewerUri(fileUrl(detail.meta.img as string))}
                      >
                        <Image
                          source={{ uri: fileUrl(detail.meta.img) }}
                          style={s.detailImg}
                          resizeMode="contain"
                        />
                      </TouchableOpacity>
                    ) : null}
                    {detail.kind === 'voice' && typeof detail.meta?.audio === 'string' ? (
                      <VoicePlayer src={fileUrl(detail.meta.audio)} />
                    ) : null}
                    {detail.kind === 'voice' && isVoicePendingFragment(detail) ? (
                      <View style={s.detailMetaCard}>
                        <Text style={s.detailMetaLine}>
                          {detail.status === 'processing'
                            ? '语音转写中，完成后会自动更新…'
                            : '这条语音还没有转写文本。'}
                        </Text>
                        {detail.status !== 'processing' ? (
                          <TouchableOpacity
                            style={[s.ghostBtn, retranscribing && { opacity: 0.5 }]}
                            disabled={retranscribing}
                            onPress={() => {
                              if (!detail || retranscribing) return;
                              setRetranscribing(true);
                              setVoiceMsg('');
                              void api
                                .retranscribeVoiceOne(detail.id)
                                .then((r) =>
                                  setVoiceMsg(
                                    r.queued > 0
                                      ? '已提交重新转写，完成后会自动更新'
                                      : '该语音没有可用的音频文件',
                                  ),
                                )
                                .catch((e) =>
                                  setVoiceMsg(e instanceof Error ? e.message : '发起重新转写失败'),
                                )
                                .finally(() => setRetranscribing(false));
                            }}
                          >
                            <Text style={s.ghostBtnText}>
                              {retranscribing ? '提交中…' : '重新转写'}
                            </Text>
                          </TouchableOpacity>
                        ) : null}
                        {voiceMsg ? <Text style={s.hint}>{voiceMsg}</Text> : null}
                      </View>
                    ) : null}
                    {detail.kind === 'file' ? <FileAttachment meta={detail.meta} /> : null}
                    {detail.meta?.link ? <LinkAttachment meta={detail.meta} /> : null}
                    <View style={s.detailContentCard}>
                      <Text style={s.detailLabel}>内容</Text>
                      <Text style={s.detailContent}>{detail.content}</Text>
                    </View>
                    {detail.raw_text && detail.raw_text !== detail.content ? (
                      <View style={s.detailContentCard}>
                        <Text style={s.detailLabel}>原文</Text>
                        <Text style={s.detailRaw}>{detail.raw_text}</Text>
                      </View>
                    ) : null}
                    {detail.summary ? (
                      <View style={s.detailContentCard}>
                        <Text style={s.detailLabel}>摘要</Text>
                        <Text style={s.detailRaw}>{detail.summary}</Text>
                      </View>
                    ) : null}
                    {detail.tags.length > 0 ? (
                      <View style={s.detailTags}>
                        {detail.tags.map((t) => (
                          <Text key={t} style={s.tag}>
                            #{t}
                          </Text>
                        ))}
                      </View>
                    ) : null}
                  </>
                )}
              </ScrollView>
            ) : null}
            {msg && !editing ? <Text style={s.detailMsg}>{msg}</Text> : null}
            {err ? <Text style={s.detailErr}>{err}</Text> : null}
            {editing ? (
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={s.detailBtn}
                  disabled={saving}
                  onPress={() => {
                    setEditing(false);
                    setErr('');
                  }}
                >
                  <Text style={s.detailBtnText}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.detailBtn, s.detailBtnPrimary, saving && { opacity: 0.6 }]}
                  disabled={saving}
                  onPress={() => void saveEdit()}
                >
                  <Text style={s.detailBtnPrimaryText}>{saving ? '保存中…' : '保存修改'}</Text>
                </TouchableOpacity>
              </View>
            ) : confirmDelete ? (
              <View style={s.detailFooter}>
                <Text style={s.detailConfirmText}>删除后无法恢复，确认删除这条碎片？</Text>
                <View style={s.detailActions}>
                  <TouchableOpacity
                    style={s.detailBtn}
                    disabled={deleting}
                    onPress={() => setConfirmDelete(false)}
                  >
                    <Text style={s.detailBtnText}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.detailBtn, s.detailBtnDanger]}
                    disabled={deleting}
                    onPress={() => void doDelete()}
                  >
                    <Text style={s.detailBtnSolidText}>{deleting ? '删除中…' : '确认删除'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={s.detailActions}>
                <TouchableOpacity style={[s.detailBtn, s.detailBtnAccent]} onPress={startEdit}>
                  <Text style={s.detailBtnAccentText}>编辑</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.detailBtn, s.detailBtnDangerSoft]}
                  onPress={() => {
                    setConfirmDelete(true);
                    setErr('');
                  }}
                >
                  <Text style={s.detailBtnDangerText}>删除</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.detailBtn, s.detailBtnPrimary]} onPress={close}>
                  <Text style={s.detailBtnPrimaryText}>关闭</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>
      </Modal>
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
    </>
  );
}
