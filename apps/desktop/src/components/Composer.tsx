import { useEffect, useRef, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { api, fileUrl } from '../lib/api';
import { createWithOffline } from '../lib/offline';
import { Icon } from './Icon';

function fmtSec(sec: number) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

type PendingAttachment =
  | { kind: 'image'; url: string; key: string; name: string }
  | { kind: 'voice'; url: string; key: string; dur: string };

/**
 * 多模态采集框：文字 / 链接抓取 / 图片 OCR / 语音录音
 * 图片 / 语音先上传到 MinIO 作为待发送附件，可补充文字后再存入（也可直接存入）
 */
export default function Composer({
  onCreate,
  onClose,
  onError,
}: {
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

  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recorderMimeRef = useRef('');
  const timerRef = useRef<number | undefined>(undefined);
  const streamRef = useRef<MediaStream | null>(null);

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

  const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

  const submitText = async () => {
    const content = text.trim();
    if (locked || (!content && !attachment)) return;
    // 无附件且是链接 → 自动走抓取 + 解析 + AI 总结
    if (!attachment && isUrl(content)) {
      setText('');
      await submitLink(content);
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
          meta: {
            img: attachment.url,
            ocrKey: attachment.key,
            name: attachment.name,
            src: '图片',
            ...(content ? { supplement: content } : {}),
          },
        });
      } else if (attachment?.kind === 'voice') {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'voice',
          content: content || '（正在转写语音…）',
          raw_text: content,
          source: '电脑',
          meta: {
            audio: attachment.url,
            audioKey: attachment.key,
            dur: attachment.dur,
            src: '语音',
            ...(content ? { supplement: content } : {}),
          },
        });
      } else {
        f = await createWithOffline({
          client_id: crypto.randomUUID(),
          kind: 'text',
          content,
          raw_text: content,
          source: '电脑',
          meta: { src: '文字' },
        });
      }
      setText('');
      setAttachment(null);
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  // ---- 链接：先瞬时入库，抓取正文 + AI 总结交给后台异步处理 ----
  const submitLink = async (urlOverride?: string) => {
    const url = (urlOverride ?? linkUrl).trim();
    if (!url || locked) return;
    setBusy(true);
    try {
      const domain = url.split('://')[1]?.split('/')[0] ?? '';
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'link',
        content: url,
        raw_text: url,
        source: '电脑',
        meta: { link: { url, domain, title: domain || url }, src: '网页链接' },
      });
      setLinkUrl('');
      setLinkMode(false);
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '保存链接失败');
    } finally {
      setBusy(false);
    }
  };

  // ---- 图片 ----
  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || locked) return;
    setUploading(true);
    setProcessing('正在上传图片…');
    try {
      const up = await api.uploadFile(file, file.name);
      setAttachment({ kind: 'image', url: up.url, key: up.key, name: file.name });
      taRef.current?.focus();
    } catch (e) {
      onError(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setProcessing('');
      setUploading(false);
    }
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

  return (
    <div className="cap-shell">
      {attachment && (
        <div className="cap-attach">
          {attachment.kind === 'image' ? (
            <img src={fileUrl(attachment.url)} alt="待发送图片" />
          ) : (
            <span className="cap-attach-ic">
              <Icon name="mic" size={14} />
            </span>
          )}
          <div className="cap-attach-info">
            <b>{attachment.kind === 'image' ? attachment.name : `语音 ${attachment.dur}`}</b>
            <span>
              {attachment.kind === 'image' ? '图片已上传' : '语音已上传'} · 可补充文字后存入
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
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => void onPickFile(e)}
      />

      {linkMode ? (
        <div className="dk-link-row">
          <Icon name="link" size={16} color="#33604F" />
          <input
            ref={linkRef}
            placeholder="粘贴网页链接，回车抓取标题与摘要…"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submitLink();
              }
              if (e.key === 'Escape') setLinkMode(false);
            }}
          />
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
          <Icon name="mic" size={15} color="#BF5B3F" />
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
            rows={2}
            placeholder={
              attachment
                ? '补充说明（可选），回车直接存入…'
                : '想到什么就写什么，回车发送（Shift+回车换行）…'
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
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
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submitText();
              }
              if (e.key === 'Escape') onClose();
            }}
          />
          <div className="row">
            <div className="tools">
              <button className="tool" title="图片 / 白板 OCR" disabled={locked} onClick={() => fileRef.current?.click()}>
                <Icon name="image" size={15} />
                <span className="tool-label">图片</span>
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
              {(busy || uploading) && processing && <span className="hint">{processing}</span>}
            </div>
            <button
              className="dk-btn"
              disabled={(!text.trim() && !attachment) || locked}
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
