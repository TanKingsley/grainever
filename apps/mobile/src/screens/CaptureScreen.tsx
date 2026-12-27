import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { Audio } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import type { Fragment } from '@grainever/core';
import { api, fileUrl, isOfflineError } from '../api';
import { describeCommand, overrideOf, parseCommandInput } from '../commands';
import { clearDraft, loadDraft, saveDraft, type PendingTextItem } from '../offline';
import { mediumHaptic, successHaptic, tapHaptic, warningHaptic } from '../haptics';
import { fmtFileSize } from '../format';
import { catColor, catLabel, fmtTime, T } from '../theme';
import { s } from '../styles';
import { ImageLightbox, VoicePlayer } from '../components/Media';
import FileAttachment from '../components/FileAttachment';
import LinkAttachment from '../components/LinkAttachment';
import FragmentDetailModal from '../components/FragmentDetailModal';

/* ---------------- 捕捉屏 ---------------- */
export default function CaptureScreen({
  fragments,
  onCreated,
  onError,
  queue,
  onQueueItem,
  onRemoveQueueItem,
  onRetryQueueItem,
  onInputFocusChange,
  onUpdate,
  onDelete,
}: {
  fragments: Fragment[];
  onCreated: (f: Fragment) => void;
  onError: (m: string) => void;
  queue: PendingTextItem[];
  onQueueItem: (input: {
    kind?: PendingTextItem['kind'];
    content: string;
    raw_text?: string;
    override?: PendingTextItem['override'];
    is_private?: boolean;
    uri?: string;
    name?: string;
    mime?: string;
    size?: number;
  }) => void;
  onRemoveQueueItem: (id: string) => void;
  onRetryQueueItem: (id: string) => void;
  onInputFocusChange?: (focused: boolean) => void;
  onUpdate: (f: Fragment) => void;
  onDelete: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const [selectedFrag, setSelectedFrag] = useState<Fragment | null>(null);
  type PendingAttachment =
    | { kind: 'image'; uri: string; name: string; type: string }
    | { kind: 'file'; uri: string; name: string; type: string; size?: number };
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [uploadPct, setUploadPct] = useState(0);
  const [recording, setRecording] = useState<Audio.Recording | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [recCancel, setRecCancel] = useState(false);
  const [recPreparing, setRecPreparing] = useState(false);
  const [recLevel, setRecLevel] = useState(0.35);
  const inputRef = useRef<TextInput>(null);
  const recordingRef = useRef<Audio.Recording | null>(null);
  const longPressRecRef = useRef(false);
  const recCancelRef = useRef(false);
  const pressActiveRef = useRef(false);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recMeterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopRecRef = useRef<() => void>(() => undefined);
  const MAX_REC_SECONDS = 300;
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftReady, setDraftReady] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadDraft().then((saved) => {
      if (!alive) return;
      if (saved) setText((prev) => prev || saved);
      setDraftReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!draftReady) return;
    const timer = setTimeout(() => {
      if (text.trim()) void saveDraft(text);
      else void clearDraft();
    }, 250);
    return () => clearTimeout(timer);
  }, [text, draftReady]);

  const clearRecTimer = () => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (recMeterTimerRef.current) {
      clearInterval(recMeterTimerRef.current);
      recMeterTimerRef.current = null;
    }
  };

  const fmtRecTime = (sec: number) =>
    `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

  const send = async () => {
    const rawInput = text.trim();
    if ((!rawInput && !attachments.length) || busy || recording) return;
    const parsed = parseCommandInput(rawInput);
    const contentText = parsed.content;
    const over = overrideOf(parsed);
    if (!contentText && !attachments.length) {
      onError('指令后需要填写内容，例如 /todo 明天交方案');
      return;
    }
    if (attachments.length) {
      const list = [...attachments];
      setUploadPct(0);
      setBusy(list.length > 1 ? `正在处理附件 1/${list.length}…` : '正在准备附件…');
      let doneCount = 0;
      try {
        for (let i = 0; i < list.length; i++) {
          const att = list[i];
          const caption = i === 0 ? contentText : '';
          let uploadUri = att.uri;
          let uploadName = att.name;
          let uploadType = att.type;
          if (att.kind === 'image') {
            if (list.length > 1) setBusy(`正在压缩图片 ${i + 1}/${list.length}…`);
            else setBusy('正在压缩图片…');
            try {
              const compressed = await ImageManipulator.manipulateAsync(
                att.uri,
                [{ resize: { width: 1600 } }],
                { compress: 0.78, format: ImageManipulator.SaveFormat.JPEG },
              );
              uploadUri = compressed.uri;
              uploadName = att.name.replace(/\.[^.]+$/, '') + '.jpg';
              uploadType = 'image/jpeg';
            } catch {
              /* 压缩失败则使用原图 */
            }
          }
          setUploadPct(((i + 0.15) / list.length) * 100);
          if (att.kind === 'file') {
            setBusy(list.length > 1 ? `正在上传文件 ${i + 1}/${list.length}…` : '正在上传文件…');
          } else {
            setBusy(list.length > 1 ? `正在上传图片 ${i + 1}/${list.length}…` : '正在上传图片…');
          }
          const up = await api.uploadFile(uploadUri, uploadName, uploadType);
          setUploadPct(((i + 0.55) / list.length) * 100);

          let f: Fragment;
          if (att.kind === 'file') {
            const meta: Record<string, unknown> = {
              file: up.url,
              fileKey: up.key,
              name: att.name,
              mime: att.type,
              size: att.size ?? 0,
              src: '文件',
            };
            if (over) meta.override = over;
            const content = caption || att.name;
            f = await api.createFragment({
              client_id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
              kind: 'file',
              content,
              raw_text: caption || att.name,
              source: '手机',
              is_private: parsed.private || undefined,
              meta,
            });
          } else {
            setBusy(
              list.length > 1 ? `AI 正在理解图片 ${i + 1}/${list.length}…` : 'AI 正在理解图片…',
            );
            let ocrText = '';
            try {
              const ocr = await api.ocrImage(up.key);
              ocrText = ocr.text?.trim() || '';
            } catch {
              /* OCR 失败不阻塞入库 */
            }
            setUploadPct(((i + 0.85) / list.length) * 100);
            const content = caption || ocrText || '（图片已保存，待配置视觉模型理解）';
            const raw = caption || ocrText || content;
            const meta: Record<string, unknown> = {
              img: up.url,
              src: ocrText ? '图片 OCR' : '图片',
            };
            if (over) meta.override = over;
            f = await api.createFragment({
              client_id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
              kind: 'image',
              content,
              raw_text: raw,
              source: '手机',
              is_private: parsed.private || undefined,
              meta,
            });
          }
          setUploadPct(((i + 1) / list.length) * 100);
          doneCount = i + 1;
          setAttachments(list.slice(doneCount));
          onCreated(f);
        }
        if (doneCount > 0) successHaptic();
        setText('');
        setAttachments([]);
      } catch (e) {
        if (isOfflineError(e)) {
          list.slice(doneCount).forEach((it, idx) => {
            onQueueItem({
              kind: it.kind,
              content: doneCount === 0 && idx === 0 ? contentText : '',
              raw_text: doneCount === 0 && idx === 0 ? contentText : '',
              override: over,
              is_private: parsed.private || undefined,
              uri: it.uri,
              name: it.name,
              mime: it.type,
              size: it.kind === 'file' ? it.size : undefined,
            });
          });
          setText('');
          setAttachments([]);
          return;
        }
        setAttachments(list.slice(doneCount));
        const rawMsg = e instanceof Error ? e.message : '';
        const friendly =
          /未知 kind|unknown kind/i.test(rawMsg)
            ? '服务端版本过旧，暂不支持文件碎片，请先升级并重新部署服务端'
            : rawMsg ||
              (list[doneCount]?.kind === 'file' ? '文件上传失败' : '图片上传失败');
        onError(friendly);
        return;
      } finally {
        setBusy('');
        setUploadPct(0);
      }
      return;
    }
    const isUrl = /^https?:\/\/\S+$/i.test(contentText);
    setBusy(isUrl ? '正在保存链接…' : 'AI 理解中…');
    try {
      const meta: Record<string, unknown> = { src: isUrl ? '网页链接' : '文字' };
      if (isUrl) {
        const domain = contentText.split('://')[1]?.split('/')[0] ?? '';
        meta.link = {
          url: contentText,
          domain,
          title: domain || contentText,
        };
      }
      if (over) meta.override = over;
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: isUrl ? 'link' : 'text',
        content: contentText,
        raw_text: contentText,
        source: '手机',
        is_private: parsed.private || undefined,
        meta,
      });
      setText('');
      successHaptic();
      onCreated(f);
    } catch (e) {
      if (isOfflineError(e)) {
        onQueueItem({
          kind: isUrl ? 'link' : 'text',
          content: contentText,
          raw_text: contentText,
          override: over,
          is_private: parsed.private || undefined,
        });
        setText('');
        return;
      }
      onError(e instanceof Error ? e.message : isUrl ? '保存链接失败' : '发送失败');
    } finally {
      setBusy('');
    }
  };

  const pickFiles = async () => {
    if (busy || recording) return;
    const remaining = 9 - attachments.length;
    if (remaining <= 0) {
      onError('一次最多添加 9 个附件');
      return;
    }
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const next: PendingAttachment[] = [];
      let skippedBig = 0;
      for (const asset of res.assets) {
        if (next.length >= remaining) break;
        const name = asset.name || '文件';
        const mime = asset.mimeType || '';
        const isImage =
          mime.startsWith('image/') ||
          /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(name);
        if (!isImage && typeof asset.size === 'number' && asset.size > 25 * 1024 * 1024) {
          skippedBig += 1;
          continue;
        }
        if (isImage) {
          next.push({
            kind: 'image',
            uri: asset.uri,
            name,
            type: mime.startsWith('image/') ? mime : 'image/jpeg',
          });
        } else {
          next.push({
            kind: 'file',
            uri: asset.uri,
            name,
            type: mime || 'application/octet-stream',
            size: asset.size,
          });
        }
      }
      if (next.length) setAttachments((prev) => [...prev, ...next].slice(0, 9));
      if (skippedBig > 0) onError(`${skippedBig} 个文件超过 25MB 已跳过`);
      if (res.assets.length > remaining) {
        onError('一次最多添加 9 个附件，多余文件已忽略');
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : '选择文件失败');
    }
  };

  const startRec = async () => {
    if (busy || recordingRef.current || recPreparing || attachments.length > 0) return;
    setRecPreparing(true);
    try {
      let perm = await Audio.getPermissionsAsync();
      if (!perm.granted) {
        perm = await Audio.requestPermissionsAsync();
      }
      if (!perm.granted) {
        onError('需要麦克风权限才能录音，请在系统设置 → 应用 → 拾穗 → 权限中开启麦克风');
        return;
      }
      if (!pressActiveRef.current) {
        onError('麦克风权限已就绪，请再次长按输入框开始说话');
        return;
      }
      if (attachments.length > 0) return;
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      const { recording: rec } = await Audio.Recording.createAsync({
        ...Audio.RecordingOptionsPresets.HIGH_QUALITY,
        isMeteringEnabled: true,
      });
      if (!pressActiveRef.current) {
        try {
          await rec.stopAndUnloadAsync();
          await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
        } catch {
          /* 忽略 */
        }
        onError('已松开手指，请长按输入框开始说话');
        return;
      }
      recordingRef.current = rec;
      setRecording(rec);
      setRecSeconds(0);
      setRecCancel(false);
      recCancelRef.current = false;
      clearRecTimer();
      setRecLevel(0.35);
      mediumHaptic();
      recTimerRef.current = setInterval(() => {
        setRecSeconds((n) => {
          const next = n + 1;
          if (next >= MAX_REC_SECONDS) {
            setTimeout(() => stopRecRef.current(), 0);
            return MAX_REC_SECONDS;
          }
          return next;
        });
      }, 1000);
      recMeterTimerRef.current = setInterval(() => {
        const active = recordingRef.current;
        if (!active) return;
        void active
          .getStatusAsync()
          .then((st) => {
            const m = st.metering;
            if (typeof m === 'number' && Number.isFinite(m)) {
              setRecLevel(Math.min(1, Math.max(0.12, (m + 55) / 45)));
            } else {
              setRecLevel(0.3 + 0.35 * Math.abs(Math.sin(Date.now() / 180)));
            }
          })
          .catch(() => undefined);
      }, 120);
    } catch (e) {
      onError('无法开始录音：' + String(e));
    } finally {
      setRecPreparing(false);
    }
  };

  const stopRec = async () => {
    const rec = recordingRef.current;
    if (!rec) return;
    recordingRef.current = null;
    clearRecTimer();
    setRecSeconds(0);
    setRecCancel(false);
    recCancelRef.current = false;
    setRecording(null);
    setBusy('正在处理语音…');
    let audioUri = '';
    try {
      await rec.stopAndUnloadAsync();
      try {
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
      } catch {
        /* 忽略 */
      }
      const uri = rec.getURI();
      if (!uri) return;
      audioUri = uri;
      const up = await api.uploadFile(uri, 'voice.m4a', 'audio/mp4');
      setBusy('AI 正在转写…');
      const tr = await api.transcribeAudio(up.key);
      const raw = tr.text?.trim() || '';
      const content = raw || '（语音已保存，待配置 ASR 转写）';
      const f = await api.createFragment({
        client_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'voice',
        content,
        raw_text: raw || content,
        source: '手机',
        meta: { src: '语音', audio: up.url, audioKey: up.key, ...(raw ? { transcribed: true } : {}) },
      });
      successHaptic();
      onCreated(f);
    } catch (e) {
      if (audioUri && isOfflineError(e)) {
        onQueueItem({
          kind: 'voice',
          content: '',
          raw_text: '',
          uri: audioUri,
          name: 'voice.m4a',
          mime: 'audio/mp4',
        });
        return;
      }
      onError(e instanceof Error ? e.message : '语音上传失败');
    } finally {
      setBusy('');
    }
  };

  stopRecRef.current = () => {
    void stopRec();
  };

  const cancelRec = async () => {
    const rec = recordingRef.current;
    if (!rec) return;
    warningHaptic();
    recordingRef.current = null;
    clearRecTimer();
    setRecSeconds(0);
    setRecCancel(false);
    recCancelRef.current = false;
    setRecording(null);
    try {
      await rec.stopAndUnloadAsync();
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
    } catch {
      /* 忽略取消过程错误 */
    }
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => !busy || !!recordingRef.current,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      if (busy || recordingRef.current) return;
      pressActiveRef.current = true;
      longPressRecRef.current = false;
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = setTimeout(() => {
        longPressRecRef.current = true;
        void startRec();
      }, 240);
    },
    onPanResponderMove: (_evt, gestureState) => {
      if (!recordingRef.current) return;
      const cancel = gestureState.dy < -56;
      recCancelRef.current = cancel;
      setRecCancel(cancel);
    },
    onPanResponderRelease: () => {
      pressActiveRef.current = false;
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (recordingRef.current) {
        if (recCancelRef.current) void cancelRec();
        else void stopRec();
      } else if (!longPressRecRef.current) {
        inputRef.current?.focus();
      }
      longPressRecRef.current = false;
    },
    onPanResponderTerminate: () => {
      pressActiveRef.current = false;
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (recordingRef.current) void cancelRec();
      longPressRecRef.current = false;
    },
  });

  useEffect(() => {
    return () => {
      clearRecTimer();
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (recordingRef.current) void recordingRef.current.stopAndUnloadAsync().catch(() => undefined);
    };
  }, []);

  const recent = fragments.slice(0, 8).reverse();
  const commandHint = useMemo(() => {
    if (!text.trim() || recording) return '';
    const parsed = parseCommandInput(text);
    return describeCommand(parsed);
  }, [text, recording]);

  return (
    <KeyboardAvoidingView
      style={s.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
    >
      <ScrollView
        style={s.flex}
        contentContainerStyle={{ padding: 14, gap: 12 }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
      >
        {recent.length === 0 && queue.length === 0 && (
          <View style={s.captureEmpty}>
            <View style={s.captureEmptyIcon}>
              <Feather name="feather" size={24} color={T.pine} />
            </View>
            <Text style={s.captureEmptyTitle}>记下此刻的想法</Text>
            <Text style={s.captureEmptySub}>
              像发消息一样随手记录；轻点输入，长按说话，右侧可添加图片或文件，粘贴网址会自动保存为链接。
            </Text>
            <View style={s.captureTips}>
              {[
                ['/todo', '待办'],
                ['/proj', '项目'],
                ['/know', '知识'],
                ['/think', '随想'],
                ['#主题', '归类'],
                ['/privacy', '私密'],
              ].map(([cmd, label]) => (
                <View key={cmd} style={s.captureTipChip}>
                  <Text style={s.captureTipCmd}>{cmd}</Text>
                  <Text style={s.captureTipLabel}>{label}</Text>
                </View>
              ))}
            </View>
          </View>
        )}
        {recent.length > 0 || queue.length > 0 ? (
          <View style={s.recentHead}>
            <Text style={s.recentHeadTitle}>最近记录</Text>
            <Text style={s.recentHeadSub}>
              {recent.length + queue.length} 条
            </Text>
          </View>
        ) : null}
        {recent.map((f) => (
          <TouchableOpacity
            key={f.id}
            style={s.bubbleWrap}
            activeOpacity={0.82}
            onPress={() => setSelectedFrag(f)}
          >
            {f.kind === 'image' && typeof f.meta?.img === 'string' && (
              <TouchableOpacity activeOpacity={0.85} onPress={() => setViewerUri(fileUrl(f.meta.img as string))}>
                <Image source={{ uri: fileUrl(f.meta.img) }} style={s.bubbleImg} />
              </TouchableOpacity>
            )}
            {f.kind === 'voice' && typeof f.meta?.audio === 'string' && (
              <VoicePlayer src={fileUrl(f.meta.audio)} />
            )}
            {f.kind === 'file' ? <FileAttachment meta={f.meta} /> : null}
            {f.kind === 'link' ? <LinkAttachment meta={f.meta} /> : null}
            <View style={s.bubble}>
              <Text style={s.bubbleText}>{f.content}</Text>
            </View>
            <View style={s.bubbleMeta}>
              <View style={[s.dot, { backgroundColor: catColor(f.cat) }]} />
              <Text style={s.bubbleMetaText} numberOfLines={1}>
                {catLabel(f.cat)}
                {f.topic ? ` · #${f.topic}` : ''} · {fmtTime(f.created_at)}
              </Text>
              {f.status === 'processing' ? (
                <View style={s.bubbleStatus}>
                  <ActivityIndicator size="small" color={T.pine} />
                  <Text style={s.bubbleStatusText}>AI 理解中…</Text>
                </View>
              ) : f.status === 'failed' ? (
                <Text style={s.bubbleStatusErr}>处理失败</Text>
              ) : null}
            </View>
          </TouchableOpacity>
        ))}
        {queue.map((p) => (
          <View key={p.id} style={s.bubbleWrap}>
            {p.kind === 'image' && p.uri ? (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => setViewerUri(p.uri ?? null)}
              >
                <Image source={{ uri: p.uri }} style={s.bubbleImg} />
              </TouchableOpacity>
            ) : null}
            {p.kind === 'file' ? (
              <View style={[s.bubble, s.bubblePending]}>
                <View style={s.fileBubbleRow}>
                  <Feather name="file-text" size={15} color={T.warning} />
                  <Text style={s.bubbleText} numberOfLines={1}>
                    {p.name || p.content || '文件'}
                  </Text>
                </View>
              </View>
            ) : p.kind === 'link' ? (
              <View style={[s.bubble, s.bubblePending]}>
                <View style={s.fileBubbleRow}>
                  <Feather name="link" size={15} color={T.warning} />
                  <Text style={s.bubbleText} numberOfLines={2}>
                    {p.content || '网页链接'}
                  </Text>
                </View>
              </View>
            ) : p.kind === 'voice' ? (
              <View style={[s.bubble, s.bubblePending]}>
                <Text style={s.bubbleText}>🎙 语音待同步，联网后自动上传识别</Text>
              </View>
            ) : p.content ? (
              <View style={[s.bubble, s.bubblePending]}>
                <Text style={s.bubbleText}>{p.content}</Text>
              </View>
            ) : null}
            <View style={s.bubbleMeta}>
              <View
                style={[
                  s.dot,
                  { backgroundColor: p.last_error ? T.danger : T.warning },
                ]}
              />
              <Text
                style={[
                  s.bubbleMetaText,
                  !!p.last_error && { color: T.danger },
                ]}
                numberOfLines={2}
              >
                {p.last_error
                  ? `同步失败：${p.last_error}`
                  : '待同步 · 联网后自动发送'}
              </Text>
              {p.last_error ? (
                <>
                  <TouchableOpacity
                    style={s.pendingRetryBtn}
                    onPress={() => onRetryQueueItem(p.id)}
                  >
                    <Text style={s.pendingRetryText}>重试</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.pendingRemoveBtn}
                    onPress={() => onRemoveQueueItem(p.id)}
                  >
                    <Text style={s.pendingRemoveText}>移除</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </View>
          </View>
        ))}
      </ScrollView>

      {busy ? (
        <View style={s.busyBarWrap}>
          <View style={s.busyBar}>
            <ActivityIndicator size="small" color={T.pine} />
            <Text style={s.busyText}>{busy}</Text>
            {uploadPct > 0 ? (
              <Text style={s.busyPct}>{Math.min(100, Math.round(uploadPct))}%</Text>
            ) : null}
          </View>
          {uploadPct > 0 ? (
            <View style={s.progressTrack}>
              <View
                style={[s.progressFill, { width: `${Math.min(100, Math.round(uploadPct))}%` }]}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {attachments.length > 0 ? (
        <View style={s.attachList}>
          {attachments.length > 1 ? (
            <Text style={s.attachCount}>待发送 {attachments.length} 个附件</Text>
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.attachListRow}
            keyboardShouldPersistTaps="handled"
          >
            {attachments.map((att, idx) => (
              <View
                key={`${att.uri}-${idx}`}
                style={att.kind === 'image' ? s.attachChipImage : s.attachChipFile}
              >
                {att.kind === 'image' ? (
                  <TouchableOpacity onPress={() => setViewerUri(att.uri)}>
                    <Image source={{ uri: att.uri }} style={s.attachThumb} />
                  </TouchableOpacity>
                ) : (
                  <View style={s.attachFileIcon}>
                    <Feather name="file-text" size={20} color={T.pine} />
                  </View>
                )}
                <View style={s.attachInfo}>
                  <Text style={s.attachTitle} numberOfLines={1}>
                    {att.name}
                  </Text>
                  <Text style={s.attachSub} numberOfLines={1}>
                    {att.kind === 'image'
                      ? '图片 · 待发送'
                      : `${fmtFileSize(att.size ?? 0) || '文件'} · 待发送`}
                  </Text>
                </View>
                <TouchableOpacity
                  style={s.attachRemove}
                  disabled={!!busy || !!recording}
                  onPress={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Text style={s.attachRemoveText}>×</Text>
                </TouchableOpacity>
              </View>
            ))}
            {attachments.length < 9 ? (
              <TouchableOpacity
                style={s.attachAddTile}
                disabled={!!busy || !!recording}
                onPress={() => void pickFiles()}
                accessibilityLabel="继续添加附件"
              >
                <Feather name="plus" size={18} color={T.ink2} />
              </TouchableOpacity>
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      {commandHint ? (
        <View style={s.commandHintBar}>
          <Text style={s.commandHintText}>将识别为：{commandHint}</Text>
        </View>
      ) : null}

      <View style={s.composer}>
        <View style={s.composerRow}>
          <View style={[s.inputPill, inputFocused && s.inputPillFocused]}>
            <TextInput
              ref={inputRef}
              {...(Platform.OS === 'web'
                ? ({
                    rows: Math.min(
                      5,
                      Math.max(
                        1,
                        text.split('\n').length + Math.floor(text.length / 16),
                      ),
                    ),
                  } as object)
                : {})}
              style={[
                s.inputPillText,
                { textAlignVertical: text.includes('\n') ? 'top' : 'center' },
                Platform.OS === 'web'
                  ? ({ outlineStyle: 'none', resize: 'none' } as object)
                  : null,
              ]}
              placeholder=""
              value={text}
              onChangeText={setText}
              onFocus={() => {
                setInputFocused(true);
                onInputFocusChange?.(true);
              }}
              onBlur={() => {
                setInputFocused(false);
                onInputFocusChange?.(false);
              }}
              multiline
              editable={!recording && !busy}
              underlineColorAndroid="transparent"
              selectionColor={T.pine}
            />
            {inputFocused && !text ? (
              <View pointerEvents="none" style={s.inputPlaceholderWrap}>
                <Text style={s.inputPlaceholderText}>记下此刻的想法…</Text>
              </View>
            ) : null}
            {!inputFocused && !text ? (
              <View
                {...panResponder.panHandlers}
                style={[s.inputOverlay, recording && s.inputOverlayRec, recCancel && s.inputOverlayCancel]}
              >
                {recording && !recCancel ? (
                  <View style={s.recWave}>
                    {[0.45, 0.85, 1, 0.7, 0.5].map((factor, i) => (
                      <View
                        key={i}
                        style={[
                          s.recWaveBar,
                          {
                            height: 4 + Math.round(12 * recLevel * factor * (0.8 + 0.2 * Math.sin(recSeconds + i))),
                          },
                        ]}
                      />
                    ))}
                  </View>
                ) : recPreparing ? (
                  <ActivityIndicator size="small" color={T.pine} />
                ) : (
                  <Feather
                    name={recCancel ? 'x' : 'mic'}
                    size={15}
                    color={recCancel ? '#fff' : T.pine}
                  />
                )}
                <Text
                  style={[
                    s.inputOverlayText,
                    recording && s.inputOverlayTextRec,
                    recCancel && { color: '#fff' },
                  ]}
                >
                  {recording
                    ? recCancel
                      ? '松开取消录音'
                      : `正在录音 ${fmtRecTime(recSeconds)} · 上滑取消`
                    : recPreparing
                      ? '正在准备麦克风…'
                      : '长按说话 · 轻点打字'}
                </Text>
              </View>
            ) : null}
          </View>
          {text.trim() || attachments.length > 0 ? (
            <TouchableOpacity
              style={[s.sendRound, (!!busy || !!recording) && { opacity: 0.45 }]}
              disabled={(!text.trim() && !attachments.length) || !!busy || !!recording}
              onPress={() => void send()}
              accessibilityLabel="发送"
            >
              <Feather name="arrow-up" size={18} color="#fff" />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[
              s.plusRound,
              (!!busy || !!recording || attachments.length >= 9) && { opacity: 0.45 },
            ]}
            disabled={!!busy || !!recording || attachments.length >= 9}
            onPress={() => void pickFiles()}
            accessibilityLabel="添加图片或文件"
          >
            <Feather name="plus" size={21} color={T.ink2} />
          </TouchableOpacity>
        </View>
      </View>
      <ImageLightbox uri={viewerUri} onClose={() => setViewerUri(null)} />
      <FragmentDetailModal
        fragment={selectedFrag}
        onClose={() => setSelectedFrag(null)}
        onDelete={onDelete}
        onUpdated={(f) => {
          onUpdate(f);
          setSelectedFrag(f);
        }}
      />
    </KeyboardAvoidingView>
  );
}

