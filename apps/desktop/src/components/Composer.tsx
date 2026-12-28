import { useEffect, useRef, useState } from 'react';
import type { Category, Fragment } from '@grainever/core';
import { api, fileUrl, type Project } from '../lib/api';
import {
  parseCommandInput,
  overrideMeta,
  describeOverride,
  detectSensitiveKeywords,
  findSlashToken,
  slashSuggestionsFor,
  applySlashSuggestion,
  type SlashSuggestion,
} from '../lib/commands';
import {
  clipboardImageFile,
  isClipboardHandled,
  isUsableClipboardText,
  markClipboardHandled,
  readSystemClipboard,
} from '../lib/clipboard';
import { createWithOffline } from '../lib/offline';
import { Icon } from './Icon';

function fmtSec(sec: number) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

type PendingAttachment =
  | { kind: 'image'; url: string; key: string; name: string }
  | { kind: 'voice'; url: string; key: string; dur: string }
  | { kind: 'file'; url: string; key: string; name: string; size: number; mime: string };

/**
 * 多模态采集框：文字 / 链接抓取 / 图片 OCR / 语音录音
 * 图片 / 语音先上传到 MinIO 作为待发送附件，可补充文字后再存入（也可直接存入）
 */
export default function Composer({
  projects,
  onCreate,
  onClose,
  onError,
}: {
  projects?: Project[];
  onCreate: (f: Fragment) => void;
  onClose: () => void;
  onError: (msg: string) => void;
}) {
  const [text, setText] = useState('');
  const [linkMode, setLinkMode] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [processing, setProcessing] = useState('');
  const [recSec, setRecSec] = useState<number | null>(null);
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [privateMode, setPrivateMode] = useState(false);
  const [caret, setCaret] = useState(0);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recorderMimeRef = useRef('');
  const timerRef = useRef<number | undefined>(undefined);
  const streamRef = useRef<MediaStream | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const attachmentRef = useRef(attachment);
  attachmentRef.current = attachment;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;
  const linkModeRef = useRef(linkMode);
  linkModeRef.current = linkMode;
  const composingRef = useRef(false);
  const compEndRef = useRef(0);

  useEffect(() => {
    taRef.current?.focus();
  }, []);
  useEffect(() => {
    if (linkMode) linkRef.current?.focus();
  }, [linkMode]);

  useEffect(() => {
    return () => {
      window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const locked = busy || uploading || recSec !== null;

  // 输入法（中文/日文等）候选编辑期间，回车用于上屏，不应触发提交
  const isImeComposing = (e: React.KeyboardEvent) =>
    composingRef.current ||
    e.nativeEvent.isComposing ||
    e.keyCode === 229 ||
    performance.now() - compEndRef.current < 40;

  const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

  // 初始固定一行（提示文字不参与撑高）；只有用户输入内容超过一行时才展开到第二行
  const autoSizeTa = () => {
    const el = taRef.current;
    if (!el) return;
    if (!el.value.trim()) {
      el.style.height = '26px';
      el.style.overflowY = 'hidden';
      return;
    }
    el.style.height = 'auto';
    const maxH = 52;
    const next = Math.min(el.scrollHeight, maxH);
    el.style.height = `${Math.max(26, next)}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  };

  useEffect(() => {
    autoSizeTa();
  }, [text, linkMode, recSec]);

  useEffect(() => {
    const onResize = () => autoSizeTa();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 输入框聚焦且为空时，尝试把系统剪贴板文本带入（只填入，不自动提交）
  const tryFillFromClipboard = async () => {
    if (
      linkModeRef.current ||
      busyRef.current ||
      uploadingRef.current ||
      recSecRef.current !== null ||
      textRef.current.trim() ||
      attachmentRef.current
    ) {
      return;
    }
    const clip = await readSystemClipboard();
    if (!clip || !isUsableClipboardText(clip)) return;
    const value = clip.trim();
    if (isClipboardHandled(value)) return;
    // 异步读取期间用户可能已经输入或添加附件，再次确认
    if (
      linkModeRef.current ||
      busyRef.current ||
      uploadingRef.current ||
      recSecRef.current !== null ||
      textRef.current.trim() ||
      attachmentRef.current
    ) {
      return;
    }
    markClipboardHandled(value);
    setText(value);
    window.setTimeout(() => {
      const el = taRef.current;
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = el.value.length;
      }
    }, 0);
  };

  useEffect(() => {
    const onWindowFocus = () => {
      if (document.activeElement === taRef.current) void tryFillFromClipboard();
    };
    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitText = async () => {
    const parsed = parseCommandInput(text);
    const content = parsed.content;
    if (locked || (!content && !attachment)) return;
    const over = overrideMeta(parsed);
    const effectivePrivate = privateMode || !!parsed.private || !!detectSensitiveKeywords(text);
    // 无附件且是链接 → 自动走抓取 + 解析 + AI 总结
    if (!attachment && isUrl(content)) {
      setText('');
      await submitLink(content, over.override, effectivePrivate);
      return;
    }
    setBusy(true);
    try {
      let f: Fragment;
      if (attachment?.kind === 'image') {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'image',
          content: content || `（正在理解图片：${attachment.name}）`,
          raw_text: content || attachment.name,
          source: '电脑',
          is_private: effectivePrivate,
          meta: {
            img: attachment.url,
            ocrKey: attachment.key,
            name: attachment.name,
            src: '图片',
            ...(content ? { supplement: content } : {}),
            ...over,
          },
        });
      } else if (attachment?.kind === 'voice') {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'voice',
          content: content || '（正在转写语音…）',
          raw_text: content,
          source: '电脑',
          is_private: effectivePrivate,
          meta: {
            audio: attachment.url,
            audioKey: attachment.key,
            dur: attachment.dur,
            src: '语音',
            ...(content ? { supplement: content } : {}),
            ...over,
          },
        });
      } else if (attachment?.kind === 'file') {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'file',
          content: content || attachment.name,
          raw_text: content || attachment.name,
          source: '电脑',
          is_private: effectivePrivate,
          meta: {
            file: attachment.url,
            fileKey: attachment.key,
            name: attachment.name,
            mime: attachment.mime,
            size: attachment.size,
            src: '文件',
            ...over,
          },
        });
      } else {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'text',
          content,
          raw_text: content,
          source: '电脑',
          is_private: effectivePrivate,
          meta: { src: '文字', ...over },
        });
      }
      setText('');
      setAttachment(null);
      setPrivateMode(false);
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  // ---- 链接：先瞬时入库，抓取正文 + AI 总结交给后台异步处理 ----
  const submitLink = async (
    urlOverride?: string,
    override?: { cat?: Category; topic?: string; project?: string },
    forcePrivate?: boolean,
  ) => {
    const url = (urlOverride ?? linkUrl).trim();
    if (!url || locked) return;
    const effectivePrivate = !!forcePrivate || privateMode || !!detectSensitiveKeywords(url);
    setBusy(true);
    try {
      const domain = url.split('://')[1]?.split('/')[0] ?? '';
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'link',
        content: url,
        raw_text: url,
        source: '电脑',
        is_private: effectivePrivate,
        meta: {
          link: { url, domain, title: domain || url },
          src: '网页链接',
          ...(override ? { override } : {}),
        },
      });
      setLinkUrl('');
      setLinkMode(false);
      setPrivateMode(false);
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '保存链接失败');
    } finally {
      setBusy(false);
    }
  };

  // ---- 图片 ----
  const uploadImageFile = async (file: File, name?: string) => {
    if (locked) return;
    if (file.size > 25 * 1024 * 1024) {
      onError('图片超过 25MB 限制');
      return;
    }
    const filename = name || file.name || `image-${Date.now()}.png`;
    setUploading(true);
    setProcessing('正在上传图片…');
    try {
      const up = await api.uploadFile(file, filename);
      setAttachment({ kind: 'image', url: up.url, key: up.key, name: filename });
      taRef.current?.focus();
    } catch (e) {
      onError(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setProcessing('');
      setUploading(false);
    }
  };

  const uploadDocFile = async (file: File) => {
    if (locked) return;
    if (file.size > 25 * 1024 * 1024) {
      onError('文件超过 25MB 限制');
      return;
    }
    setUploading(true);
    setProcessing('正在上传文件…');
    try {
      const up = await api.uploadFile(file, file.name);
      setAttachment({
        kind: 'file',
        url: up.url,
        key: up.key,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
      });
      taRef.current?.focus();
    } catch (e) {
      onError(e instanceof Error ? e.message : '文件上传失败');
    } finally {
      setProcessing('');
      setUploading(false);
    }
  };

  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.type.startsWith('image/')) await uploadImageFile(file);
    else await uploadDocFile(file);
  };

  // ---- 语音 ----
  const startRec = async () => {
    if (locked) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const mime = candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      recorderMimeRef.current = mime;
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        void uploadVoice(mr.mimeType || mime);
      };
      mediaRef.current = mr;
      mr.start();
      setRecSec(0);
      timerRef.current = window.setInterval(() => {
        setRecSec((s) => (s === null ? null : s + 1));
      }, 1000);
    } catch (e) {
      onError(
        '无法访问麦克风：' + (e instanceof Error ? e.message : String(e)) + '（请确认系统已授权麦克风权限）',
      );
    }
  };

  const stopRec = () => {
    window.clearInterval(timerRef.current);
    mediaRef.current?.stop();
    mediaRef.current = null;
  };

  // 让 onstop 回调拿到最终录音时长
  const recSecRef = useRef<number | null>(null);
  recSecRef.current = recSec;

  const uploadVoice = async (mime: string) => {
    const dur = fmtSec(recSecRef.current ?? 0);
    setRecSec(null);
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (!chunks.length) return;
    setUploading(true);
    setProcessing('正在上传语音…');
    try {
      const type = mime || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      const blob = new Blob(chunks, { type });
      const up = await api.uploadFile(blob, `voice.${ext}`);
      setAttachment({ kind: 'voice', url: up.url, key: up.key, dur });
      taRef.current?.focus();
    } catch (e) {
      onError(e instanceof Error ? e.message : '语音上传失败');
    } finally {
      setProcessing('');
      setUploading(false);
    }
  };

  const parsedPreview = parseCommandInput(text);
  const sensitiveHit = detectSensitiveKeywords(text);
  const privateActive = privateMode || !!parsedPreview.private || !!sensitiveHit;
  const slashRange =
    !slashClosed && !linkMode && recSec === null ? findSlashToken(text, caret) : null;
  const slashSuggestions: SlashSuggestion[] = slashRange
    ? slashSuggestionsFor(slashRange.query, projects ?? [])
    : [];
  const slashActive = slashSuggestions.length
    ? Math.min(slashIndex, slashSuggestions.length - 1)
    : 0;

  const insertSlash = (s: SlashSuggestion) => {
    const el = taRef.current;
    const cur = el?.selectionStart ?? caret;
    const range = findSlashToken(text, cur);
    if (!range) return;
    const next = applySlashSuggestion(text, range, s.token);
    setText(next.text);
    setCaret(next.cursor);
    setSlashIndex(0);
    setSlashClosed(false);
    window.setTimeout(() => {
      el?.focus();
      el?.setSelectionRange(next.cursor, next.cursor);
      autoSizeTa();
    }, 0);
  };

  return (
    <div className="cap-shell">
      {slashRange && slashSuggestions.length > 0 && (
        <div className="cap-slash-menu" role="listbox">
          <div className="cap-slash-h">指令与项目 · ↑↓ 选择 · Tab 确认</div>
          {slashSuggestions.map((s, idx) => (
            <button
              type="button"
              key={s.key}
              role="option"
              aria-selected={idx === slashActive}
              className={
                'cap-slash-item' +
                (idx === slashActive ? ' active' : '') +
                (s.kind === 'create' ? ' create' : '')
              }
              onMouseEnter={() => setSlashIndex(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                insertSlash(s);
              }}
            >
              {s.kind === 'project' ? (
                <span className="dot" style={{ background: s.color || 'var(--pine)' }} />
              ) : (
                <span className="cap-slash-kind">{s.kind === 'create' ? '+' : '/'}</span>
              )}
              <span className="cap-slash-label">{s.label}</span>
              {s.desc && <span className="cap-slash-desc">{s.desc}</span>}
            </button>
          ))}
        </div>
      )}
      {attachment && (
        <div className="cap-attach">
          {attachment.kind === 'image' ? (
            <img src={fileUrl(attachment.url)} alt="待发送图片" />
          ) : (
            <span className="cap-attach-ic">
              <Icon name={attachment.kind === 'file' ? 'file' : 'mic'} size={14} />
            </span>
          )}
          <div className="cap-attach-info">
            <b>
              {attachment.kind === 'image'
                ? attachment.name
                : attachment.kind === 'file'
                  ? attachment.name
                  : `语音 ${attachment.dur}`}
            </b>
            <span>
              {attachment.kind === 'image'
                ? '图片已上传'
                : attachment.kind === 'file'
                  ? `${(attachment.size / 1024).toFixed(1)} KB · 文件已上传`
                  : '语音已上传'}{' '}
              · 可补充文字后存入
            </span>
          </div>
          <button
            className="cap-attach-x"
            title="移除附件"
            disabled={busy}
            onClick={() => setAttachment(null)}
          >
            ×
          </button>
        </div>
      )}
      <div className="dk-composer">
      <span className="cap-lead" aria-hidden>
        <Icon name="spark" size={15} sw={1.6} />
      </span>
      <span className="cap-sep" aria-hidden />
      <input
        ref={fileRef}
        type="file"
        style={{ display: 'none' }}
        onChange={(e) => void onPickFile(e)}
      />

      {linkMode ? (
        <div className="dk-link-row">
          <Icon name="link" size={16} color="var(--pine)" />
          <input
            ref={linkRef}
            placeholder="粘贴网页链接，回车抓取标题与摘要…"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              compEndRef.current = performance.now();
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                void submitLink();
              }
              if (e.key === 'Escape') setLinkMode(false);
            }}
          />
          <button
            className={'tool' + (privateActive ? ' on' : '')}
            title={privateActive ? '私密已开启' : '设为私密：不抓取正文、不调用 AI'} 
            onClick={() => setPrivateMode((v) => !v)}
          >
            <Icon name="lock" size={14} />
          </button>
          <button className="dk-btn" disabled={!linkUrl.trim() || locked} onClick={() => void submitLink()}>
            抓取
          </button>
          <button className="dk-btn ghost" onClick={() => setLinkMode(false)}>
            <Icon name="back" size={13} />
          </button>
        </div>
      ) : recSec !== null ? (
        <div className="dk-rec">
          <span className="rec-dot" />
          <Icon name="mic" size={15} color="var(--cat-todo)" />
          <span className="mono rec-time">{fmtSec(recSec)}</span>
          <span className="hint">正在录音… 点右侧结束并保存</span>
          <button className="dk-btn" onClick={stopRec}>
            结束并保存
          </button>
        </div>
      ) : (
        <>
          <textarea
            ref={taRef}
            rows={1}
            placeholder={
              attachment
                ? '补充说明（可选）…'
                : '记下此刻的想法…'
            }
            value={text}
            onFocus={() => void tryFillFromClipboard()}
            onClick={() => void tryFillFromClipboard()}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setSlashIndex(0);
              setSlashClosed(false);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              compEndRef.current = performance.now();
            }}
            onPaste={(e) => {
              const imageFile = clipboardImageFile(e.clipboardData);
              if (imageFile) {
                e.preventDefault();
                void uploadImageFile(imageFile, `粘贴图片-${Date.now()}.png`);
                return;
              }
              const pasted = e.clipboardData.getData('text').trim();
              if (isUrl(pasted)) {
                e.preventDefault();
                setText('');
                setLinkMode(true);
                setLinkUrl(pasted);
                void submitLink(pasted);
              }
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (slashSuggestions.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((slashActive + 1) % slashSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex(
                    (slashActive - 1 + slashSuggestions.length) % slashSuggestions.length,
                  );
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  insertSlash(slashSuggestions[slashActive]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashClosed(true);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submitText();
              }
              if (e.key === 'Escape') onClose();
            }}
          />
          <div className="row">
            <div className="tools">
              <button
                className="tool"
                title="上传图片或文件（图片 / PDF / 文档 / 压缩包，最大 25MB）"
                disabled={locked}
                onClick={() => fileRef.current?.click()}
              >
                <Icon name="file" size={15} />
                <span className="tool-label">附件</span>
              </button>
              <button
                className="tool"
                title={attachment ? '已附带图片/语音，暂不支持同时添加链接' : '网页链接'}
                disabled={locked || !!attachment}
                onClick={() => setLinkMode(true)}
              >
                <Icon name="link" size={14} />
                <span className="tool-label">链接</span>
              </button>
              <button className="tool" title="语音记录" disabled={locked} onClick={() => void startRec()}>
                <Icon name="mic" size={15} />
                <span className="tool-label">语音</span>
              </button>
              <button
                className={'tool' + (privateActive ? ' on' : '')}
                title={privateActive ? '私密已开启：不调用 AI，不进入检索/报告/重温' : '设为私密：不调用 AI，不进入检索/报告/重温（也可用 /privacy 前缀）'}
                disabled={locked}
                onClick={() => setPrivateMode((v) => !v)}
              >
                <Icon name="lock" size={14} />
                <span className="tool-label">私密</span>
              </button>
              {(parsedPreview.cat || parsedPreview.topic || parsedPreview.project) && (
                <span className="cap-cmd-hint" title="提交时将按该归属/主题入库">
                  {describeOverride(parsedPreview)}
                </span>
              )}
              {(busy || uploading) && processing && <span className="hint">{processing}</span>}
            </div>
            <button
              className="dk-btn"
              disabled={(!parsedPreview.content && !attachment) || locked}
              onClick={() => void submitText()}
            >
              {busy ? '处理中…' : '存入'}
            </button>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
