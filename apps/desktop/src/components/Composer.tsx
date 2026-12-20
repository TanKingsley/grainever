import { useEffect, useRef, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { api } from '../lib/api';
import { createWithOffline } from '../lib/offline';
import { Icon } from './Icon';

function fmtSec(sec: number) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

/**
 * 多模态采集框：文字 / 链接抓取 / 图片 OCR / 语音录音 / 剪贴板粘贴
 * 统一走服务端：上传到 MinIO → AI 理解 / 转写（未配置云模型时给出占位文本）→ 创建碎片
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
  const [processing, setProcessing] = useState('');
  const [recSec, setRecSec] = useState<number | null>(null);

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

  const locked = busy || recSec !== null;

  const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

  const submitText = async () => {
    const content = text.trim();
    if (!content || locked) return;
    // 直接粘贴/输入链接 → 自动走抓取 + 解析 + AI 总结
    if (isUrl(content)) {
      setText('');
      await submitLink(content);
      return;
    }
    setBusy(true);
    try {
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'text',
        content,
        raw_text: content,
        source: '电脑',
        meta: { src: '文字' },
      });
      setText('');
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  // ---- 链接：抓取正文 → AI 总结要点 → 入库 ----
  const submitLink = async (urlOverride?: string) => {
    const url = (urlOverride ?? linkUrl).trim();
    if (!url || locked) return;
    setBusy(true);
    setProcessing('正在抓取网页并总结内容…');
    try {
      const info = await api.fetchLink(url);
      const content = info.summary
        ? info.summary.startsWith(info.title)
          ? info.summary
          : `${info.title}：${info.summary}`
        : info.title;
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'link',
        content,
        raw_text: info.excerpt || content,
        source: '电脑',
        meta: {
          link: info,
          src: info.ai_summarized ? '网页摘要' : '网页剪藏',
        },
      });
      setLinkUrl('');
      setLinkMode(false);
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '抓取链接失败');
    } finally {
      setProcessing('');
      setBusy(false);
    }
  };

  // ---- 图片 ----
  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || locked) return;
    setBusy(true);
    setProcessing('正在上传图片…');
    try {
      const up = await api.uploadFile(file, file.name);
      setProcessing('AI 正在理解图片…');
      const ocr = await api.ocrImage(up.key);
      const content = ocr.text?.trim() || `（图片已保存：${file.name}，待配置视觉模型理解）`;
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'image',
        content,
        raw_text: ocr.text?.trim() || content,
        source: '电脑',
        meta: {
          img: up.url,
          src: ocr.text ? '图片 OCR' : '图片',
          ocrKey: up.key,
          ...(ocr.text ? {} : { pendingVision: true }),
        },
      });
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setProcessing('');
      setBusy(false);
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
    setBusy(true);
    setProcessing('正在上传语音…');
    try {
      const type = mime || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      const blob = new Blob(chunks, { type });
      const up = await api.uploadFile(blob, `voice.${ext}`);
      setProcessing('AI 正在转写语音…');
      const tr = await api.transcribeAudio(up.key);
      const raw = tr.text?.trim() || '';
      const content = raw || `（语音已保存 ${dur}，待配置 ASR 转写）`;
      const f = await createWithOffline({
        client_id: crypto.randomUUID(),
        kind: 'voice',
        content,
        raw_text: raw || content,
        source: '电脑',
        meta: {
          src: raw ? `语音 ${dur}` : '语音',
          dur,
          audio: up.url,
          audioKey: up.key,
          ...(raw ? {} : { pendingAsr: true }),
        },
      });
      onCreate(f);
    } catch (e) {
      onError(e instanceof Error ? e.message : '语音上传失败');
    } finally {
      setProcessing('');
      setBusy(false);
    }
  };

  // ---- 剪贴板 ----
  const pasteClipboard = async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t) {
        onError('剪贴板是空的');
        return;
      }
      if (/^https?:\/\/\S+$/.test(t)) {
        setLinkUrl(t);
        setLinkMode(true);
      } else {
        setText((prev) => (prev ? prev + (prev.endsWith('\n') ? '' : '\n') + t : t));
        taRef.current?.focus();
      }
    } catch (e) {
      onError('读取剪贴板失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <div className="dk-composer">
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
            placeholder="想到什么就写什么，回车发送（Shift+回车换行）…"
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
                图片
              </button>
              <button className="tool" title="网页链接" disabled={locked} onClick={() => setLinkMode(true)}>
                <Icon name="link" size={14} />
                链接
              </button>
              <button className="tool" title="语音记录" disabled={locked} onClick={() => void startRec()}>
                <Icon name="mic" size={15} />
                语音
              </button>
              <button className="tool" title="粘贴剪贴板内容" disabled={locked} onClick={() => void pasteClipboard()}>
                <Icon name="inbox" size={15} />
                粘贴
              </button>
              {busy && processing && <span className="hint">{processing}</span>}
            </div>
            <button className="dk-btn" disabled={!text.trim() || locked} onClick={() => void submitText()}>
              {busy ? '处理中…' : '存入沉淀库'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
