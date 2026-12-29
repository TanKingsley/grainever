import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { invoke } from '@tauri-apps/api/core';
import { currentMonitor, getCurrentWindow, LogicalPosition, PhysicalPosition } from '@tauri-apps/api/window';
import { emit, listen } from '@tauri-apps/api/event';
import { api, fileUrl, type Project } from '../lib/api';
import {
  parseCommandInput,
  overrideMeta,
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
import { Icon } from '../components/Icon';

const MODEL_URL = '/models/Pelican.glb';

interface PetControls {
  play: (name: string, once?: boolean) => void;
  /** 行走 / 拖拽时朝移动方向倾斜：-1 向左、1 向右、0 回正 */
  setLean: (v: number) => void;
  /** 打个盹彩蛋：播一次 dead，短暂停留后复活回 idle */
  dead: () => void;
  getCurrent: () => string;
}

interface DragState {
  startX: number;
  startY: number;
  winX: number;
  winY: number;
  moved: boolean;
  ready: boolean;
}

/** 柔和的椭圆接触阴影（Canvas 径向渐变） */
function makeShadowTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, 'rgba(38, 51, 45, 0.38)');
  g.addColorStop(0.55, 'rgba(38, 51, 45, 0.15)');
  g.addColorStop(1, 'rgba(38, 51, 45, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 桌面宠物窗口：Three.js 渲染 3D 小鸟（Gobkit Free Bird Pack · CC0）。
 * - 单击：播放 attack 动画并弹出快捷输入
 * - 双击：打个盹彩蛋（dead，短暂停留后复活）
 * - 拖动：移动宠物窗口，期间播放 walk 并朝移动方向倾斜
 * - 闲逛：隔一段时间自动走到屏幕内随机位置
 * - 空闲时看向鼠标；气泡打开时停步并抬头面向输入框
 */
export default function Pet() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [say, setSay] = useState('');
  const sayTimerRef = useRef<number | undefined>(undefined);
  type PetReminder = {
    key: string;
    kind: 'event' | 'todo';
    refId: string;
    date: string;
    text: string;
    sub?: string;
    autoHide?: boolean;
    startAt?: number;
  };
  const [remind, setRemind] = useState<PetReminder | null>(null);
  const remindRef = useRef<PetReminder | null>(null);
  const remindQueueRef = useRef<PetReminder[]>([]);
  const remindTimerRef = useRef<number | undefined>(undefined);

  type PetAttachment =
    | { kind: 'image'; url: string; key: string; name: string }
    | { kind: 'voice'; url: string; key: string; dur: string; transcribed?: boolean }
    | { kind: 'file'; url: string; key: string; name: string; size: number; mime: string }
    | { kind: 'link'; url: string };
  const [attachment, setAttachment] = useState<PetAttachment | null>(null);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [recSec, setRecSec] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [privateMode, setPrivateMode] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [caret, setCaret] = useState(0);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | undefined>(undefined);
  const streamRef = useRef<MediaStream | null>(null);
  const recSecRef = useRef<number | null>(null);
  recSecRef.current = recSec;
  const bubbleTaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const attachmentRef = useRef(attachment);
  attachmentRef.current = attachment;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;
  const composingRef = useRef(false);
  const compEndRef = useRef(0);
  const isImeComposing = (e: React.KeyboardEvent) =>
    composingRef.current ||
    e.nativeEvent.isComposing ||
    e.keyCode === 229 ||
    performance.now() - compEndRef.current < 40;

  const clearRemindTimer = () => {
    if (remindTimerRef.current !== undefined) {
      window.clearTimeout(remindTimerRef.current);
      remindTimerRef.current = undefined;
    }
  };
  const armRemindTimer = (payload: PetReminder) => {
    clearRemindTimer();
    remindTimerRef.current = window.setTimeout(() => finishRemind(payload), 12000);
  };
  const finishRemind = (finished?: PetReminder) => {
    clearRemindTimer();
    const next = remindQueueRef.current.shift() ?? null;
    if (next) {
      remindRef.current = next;
      setRemind(next);
      armRemindTimer(next);
      return;
    }
    remindRef.current = null;
    setRemind(null);
    const cur = finished;
    if (cur?.autoHide && !openRef.current && !dragRef.current) {
      void invoke('hide_pet').catch(() => undefined);
    }
  };
  const enqueueRemind = (payload: PetReminder) => {
    if (remindRef.current) {
      remindQueueRef.current.push(payload);
      return;
    }
    remindRef.current = payload;
    setRemind(payload);
    armRemindTimer(payload);
  };

  useEffect(() => {
    return () => {
      clearRemindTimer();
      window.clearInterval(recTimerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // 气泡打开编辑时降低窗口层级，避免遮挡输入法候选窗；关闭后恢复置顶
  useEffect(() => {
    void invoke('set_pet_editing', { editing: open }).catch(() => undefined);
    return () => {
      if (open) void invoke('set_pet_editing', { editing: false }).catch(() => undefined);
    };
  }, [open]);

  // 气泡输入框多行自适应高度，超出最大高度后出现滚动条
  useEffect(() => {
    if (!open) return;
    const el = bubbleTaRef.current;
    if (!el) return;
    if (!el.value.trim()) {
      el.style.height = '18px';
      el.style.overflowY = 'hidden';
      return;
    }
    el.style.height = 'auto';
    const maxH = 36;
    const next = Math.min(el.scrollHeight, maxH);
    el.style.height = `${Math.max(18, next)}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [open, text]);

  // 气泡打开时把系统剪贴板文本带入输入框（只填入，不自动发送）
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        if (
          textRef.current.trim() ||
          attachmentRef.current ||
          busyRef.current ||
          uploadingRef.current ||
          recSecRef.current !== null
        ) {
          return;
        }
        const clip = await readSystemClipboard();
        if (!clip || !isUsableClipboardText(clip)) return;
        const value = clip.trim();
        if (isClipboardHandled(value)) return;
        if (
          textRef.current.trim() ||
          attachmentRef.current ||
          busyRef.current ||
          uploadingRef.current ||
          recSecRef.current !== null
        ) {
          return;
        }
        markClipboardHandled(value);
        setText(value);
      })();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open]);

  // 兜底：窗口移动/切换应用时可能丢失 pointerup，统一清理拖拽状态
  useEffect(() => {
    const clearDrag = () => {
      dragRef.current = null;
      pointerDownRef.current = false;
    };
    window.addEventListener('pointerup', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('pointerup', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  const mountRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<PetControls | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointerDownRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const lastClickRef = useRef(0);

  // 日程 / 待办提醒气泡
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<PetReminder>('pet-remind', (e) => {
      if (e.payload) enqueueRemind(e.payload);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 打开输入气泡时收起提醒
  useEffect(() => {
    if (open && remindRef.current) {
      clearRemindTimer();
      remindQueueRef.current = [];
      remindRef.current = null;
      setRemind(null);
    }
  }, [open]);

  // ---------- 对外事件绑定（提醒 / 状态联动后续接这里） ----------
  // 其他窗口或 Rust 侧可执行：emit('pet-action', { anim: 'attack' | 'dead' | 'walk' | 'idle', say?: '...' , text?: '...' })
  // say：宠物头顶短暂冒泡提醒（不打开输入框）；text：打开输入框并在里面显示提示
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<{ anim?: string; text?: string; say?: string }>('pet-action', (e) => {
      const { anim, text: msg, say: speech } = e.payload ?? {};
      if (anim) {
        const loop = anim === 'idle' || anim === 'walk';
        controlsRef.current?.play(anim, !loop);
      }
      if (speech) {
        setSay(speech);
        window.clearTimeout(sayTimerRef.current);
        sayTimerRef.current = window.setTimeout(() => setSay(''), 9000);
      }
      if (msg) {
        setStatus(msg);
        setOpen(true);
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined); // 浏览器预览时忽略
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // ---------- 随机闲逛：隔一段时间走向屏幕内随机位置 ----------
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let raf = 0;

    const nextDelay = (first: boolean) => (first ? 6000 : 18000 + Math.random() * 18000);

    const wander = async () => {
      if (stopped) return;
      if (dragRef.current || openRef.current) return;
      try {
        const appWin = getCurrentWindow();
        if (!(await appWin.isVisible())) return;
        const [pos, winSize, monitor] = await Promise.all([
          appWin.outerPosition(),
          appWin.innerSize(),
          currentMonitor(),
        ]);
        if (!monitor) return;

        const monPos = monitor.position;
        const monSize = monitor.size;
        const margin = 16;
        const minX = monPos.x + margin;
        const maxX = monPos.x + monSize.width - winSize.width - margin;
        const minY = monPos.y + margin;
        const maxY = monPos.y + monSize.height - winSize.height - margin;
        if (maxX <= minX || maxY <= minY) return;

        const target = new PhysicalPosition(
          minX + Math.random() * (maxX - minX),
          minY + Math.random() * (maxY - minY),
        );
        const dx = target.x - pos.x;
        const dy = target.y - pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 80) return; // 太近就不动了

        const durationMs = Math.min(12000, Math.max(2000, (dist / 130) * 1000));
        const start = performance.now();
        controlsRef.current?.play('walk');
        controlsRef.current?.setLean(Math.max(-1, Math.min(1, dx / 180)));

        let lastMove = 0;
        const step = (now: number) => {
          if (stopped) return;
          // 被用户拖动或打开输入框打断：立即停下
          if (dragRef.current || openRef.current) {
            controlsRef.current?.play('idle');
            controlsRef.current?.setLean(0);
            return;
          }
          const t = Math.min(1, (now - start) / durationMs);
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // easeInOutQuad
          if (now - lastMove > 30) {
            lastMove = now;
            void appWin
              .setPosition(new PhysicalPosition(pos.x + dx * ease, pos.y + dy * ease))
              .catch(() => undefined);
          }
          if (t < 1) {
            raf = requestAnimationFrame(step);
          } else {
            controlsRef.current?.play('idle');
            controlsRef.current?.setLean(0);
          }
        };
        raf = requestAnimationFrame(step);
      } catch {
        // 非 Tauri 环境忽略
      }
    };

    const schedule = (first: boolean) => {
      timer = window.setTimeout(async () => {
        if (stopped) return;
        await wander();
        if (!stopped) schedule(false);
      }, nextDelay(first));
    };
    schedule(true);

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, []);

  // ---------- Three.js 渲染（切换 bird 时重建） ----------
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    setLoadError('');
    controlsRef.current = null;

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    // 宠物窗口很小，做 2 倍超采样（Retina 下等效 4x）让边缘和贴图更清晰
    const dpr = window.devicePixelRatio || 1;
    renderer.setPixelRatio(Math.min(dpr * 2, 4));
    renderer.setSize(mount.clientWidth, mount.clientHeight, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      35,
      mount.clientWidth / mount.clientHeight,
      0.1,
      100,
    );

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f86, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(3, 5, 4);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffe7c2, 0.8);
    rim.position.set(-4, 2, -3);
    scene.add(rim);

    let disposed = false;
    let raf = 0;
    const clock = new THREE.Clock();
    let elapsed = 0;
    let petRoot: THREE.Object3D | null = null;
    let holder: THREE.Group | null = null;
    let shadow: THREE.Mesh | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let idleAction: THREE.AnimationAction | null = null;
    let bobAmp = 0.01;
    let leanTarget = 0;
    let leanCurrent = 0;
    let lookX = 0; // 鼠标归一化位置 -1..1
    let lookY = 0;
    let yawCurrent = 0;
    let pitchCurrent = 0;
    let randomAttackTimer: number | undefined;
    let deadTimer: number | undefined;

    // 鼠标跟随：记录光标在窗口内的归一化位置
    const onPointerMoveWin = (e: PointerEvent) => {
      const r = mount.getBoundingClientRect();
      if (!r.width || !r.height) return;
      lookX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      lookY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    };
    const onPointerLeaveWin = () => {
      lookX = 0;
      lookY = 0;
    };
    window.addEventListener('pointermove', onPointerMoveWin);
    document.addEventListener('pointerleave', onPointerLeaveWin);

    const loader = new GLTFLoader();
    loader.load(
      MODEL_URL,
      (gltf) => {
        if (disposed) return;
        petRoot = gltf.scene;

        // 按包围盒把模型居中
        const box = new THREE.Box3().setFromObject(petRoot);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        petRoot.position.sub(center);

        // 用 holder 包裹，方便做呼吸浮动、倾斜、转头，而不干扰骨骼动画
        holder = new THREE.Group();
        holder.add(petRoot);
        scene.add(holder);
        bobAmp = Math.max(0.006, size.y * 0.012);

        // 脚下的柔和接触阴影（朝向相机的椭圆渐变）
        const shadowTex = makeShadowTexture();
        shadow = new THREE.Mesh(
          new THREE.PlaneGeometry(size.x * 1.15, size.x * 0.42),
          new THREE.MeshBasicMaterial({
            map: shadowTex,
            transparent: true,
            depthWrite: false,
            opacity: 0.85,
          }),
        );
        shadow.position.set(0, -size.y * 0.5, -size.z * 0.55);
        scene.add(shadow);

        // 提升贴图采样质量：各向异性过滤 + 三线性 mipmap，减少斜视时发糊/锯齿
        const maxAniso = renderer.capabilities.getMaxAnisotropy();
        petRoot.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => {
            const mat = m as THREE.MeshStandardMaterial;
            ([mat.map, mat.emissiveMap, mat.normalMap] as (THREE.Texture | null | undefined)[]).forEach((tex) => {
              if (!tex) return;
              tex.anisotropy = maxAniso;
              tex.minFilter = THREE.LinearMipmapLinearFilter;
              tex.magFilter = THREE.LinearFilter;
              tex.needsUpdate = true;
            });
            mat.needsUpdate = true;
          });
        });

        const maxDim = Math.max(size.x, size.y, size.z);
        const fitH = maxDim / 2 / Math.tan((camera.fov * Math.PI) / 360);
        const fitW = fitH / camera.aspect;
        const dist = Math.max(fitH, fitW) * 1.4;
        camera.position.set(0, size.y * 0.12, dist);
        camera.lookAt(0, 0, 0);

        // 动作表（Gobkit 片段：idle / attack / dead / walk）
        mixer = new THREE.AnimationMixer(gltf.scene);
        const actions = new Map<string, THREE.AnimationAction>();
        gltf.animations.forEach((clip) => {
          actions.set(clip.name.toLowerCase(), mixer!.clipAction(clip));
        });

        let current: THREE.AnimationAction | null = null;
        let currentName = '';
        const play = (name: string, once = false) => {
          const next = actions.get(name) ?? actions.get('idle');
          if (!next) return;
          if (next === current && !once) return;
          next.reset();
          next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
          next.clampWhenFinished = true;
          next.enabled = true;
          next.setEffectiveWeight(1);
          next.fadeIn(0.15).play();
          if (current && current !== next) current.fadeOut(0.15);
          current = next;
          currentName = name;
        };

        const playDead = () => {
          window.clearTimeout(deadTimer);
          play('dead', true);
          // dead 片段播完会保持最后一帧，停 1.6 秒后“复活”回 idle
          const dur = (actions.get('dead')?.getClip().duration ?? 1.5) * 1000;
          deadTimer = window.setTimeout(() => {
            if (!disposed && currentName === 'dead') play('idle');
          }, dur + 1600);
        };

        idleAction = actions.get('idle') ?? null;
        if (idleAction) play('idle');

        mixer.addEventListener('finished', (e) => {
          // attack 播完直接回 idle；dead 交给 playDead 的定时器（停一会儿再复活）
          if (e.action !== idleAction && currentName !== 'dead') play('idle');
        });

        controlsRef.current = {
          play,
          setLean: (v: number) => {
            leanTarget = Math.max(-1, Math.min(1, v));
          },
          dead: playDead,
          getCurrent: () => currentName,
        };

        // 偶发小动作：空闲时偶尔随机来一下 attack
        const scheduleRandomAttack = () => {
          randomAttackTimer = window.setTimeout(() => {
            if (disposed) return;
            if (
              currentName === 'idle' &&
              !openRef.current &&
              !dragRef.current &&
              controlsRef.current
            ) {
              play('attack', true);
            }
            scheduleRandomAttack();
          }, 22000 + Math.random() * 26000);
        };
        scheduleRandomAttack();
      },
      undefined,
      (err) => {
        console.error('加载宠物模型失败', err);
        if (!disposed) setLoadError('模型加载失败');
      },
    );

    const onResize = () => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize);

    const tick = () => {
      raf = requestAnimationFrame(tick);
      // dt 上限 0.1s，避免窗口隐藏后恢复时动画瞬移
      const dt = Math.min(clock.getDelta(), 0.1);
      elapsed += dt;
      mixer?.update(dt);
      if (holder) {
        // 行走 / 拖拽时朝移动方向倾斜；气泡打开时回正并抬头面向输入框
        const leanWant = openRef.current ? 0 : leanTarget;
        leanCurrent += (leanWant - leanCurrent) * Math.min(1, dt * 8);

        // 空闲时看向鼠标；气泡打开时正对上方输入框
        const yawWant = openRef.current ? 0 : lookX * 0.42;
        const pitchWant = openRef.current ? -0.16 : lookY * 0.1;
        yawCurrent += (yawWant - yawCurrent) * Math.min(1, dt * 6);
        pitchCurrent += (pitchWant - pitchCurrent) * Math.min(1, dt * 6);

        holder.rotation.set(pitchCurrent, yawCurrent, -leanCurrent * 0.16);
        // 待机轻微呼吸浮动（走动时减弱）
        const amp = bobAmp * (1 - Math.abs(leanCurrent) * 0.6);
        holder.position.y = Math.sin(elapsed * 1.6) * amp;
        if (shadow) {
          // 浮动时阴影反向微缩，增强落地感
          const s = 1 - (holder.position.y / bobAmp) * 0.06;
          shadow.scale.set(s, s, 1);
        }
      }
      renderer.render(scene, camera);
    };

    // 窗口隐藏时暂停渲染循环，省电、省 CPU/GPU
    const startLoop = () => {
      if (raf || disposed) return;
      clock.getDelta(); // 丢弃暂停期间累积的时间
      raf = requestAnimationFrame(tick);
    };
    const stopLoop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => {
      void invoke('log_pet', { msg: `page visibility hidden=${document.hidden}` }).catch(
        () => undefined,
      );
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) startLoop();

    // 透明区域鼠标穿透：轮询全局光标位置，用射线检测光标是否落在宠物模型上。
    // 命中 → 窗口可交互；透明区域 → ignore_cursor_events(true)，点击直接落到后面的窗口。
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let ignoreState: boolean | null = null;
    let polling = false;
    let lastDiag = 0;
    const setIgnore = (ignore: boolean) => {
      if (ignoreState === ignore) return;
      ignoreState = ignore;
      void invoke('set_pet_click_through', { ignore }).catch(() => undefined);
    };
    const pollHit = async () => {
      if (disposed || polling) return;
      polling = true;
      try {
        // 气泡打开或正在拖动时整窗可交互
        if (openRef.current || remindRef.current || dragRef.current || pointerDownRef.current) {
          setIgnore(false);
          return;
        }
        // 用 Rust 直接读取 macOS 原生鼠标坐标并换算到窗口本地，
        // 避免 Tauri/tao cursorPosition 在副屏/混合缩放屏幕上按主屏倍率换算错误。
        let cur: { x: number; y: number } | null = null;
        try {
          cur = await invoke<{ x: number; y: number } | null>('pet_cursor_local');
        } catch {
          cur = null;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        if (!cur) {
          setIgnore(true);
          return;
        }
        const localX = cur.x - rect.left;
        const localY = cur.y - rect.top;
        if (localX < 0 || localY < 0 || localX > rect.width || localY > rect.height) {
          setIgnore(true);
          return;
        }
        ndc.set((localX / rect.width) * 2 - 1, -(localY / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        if (petRoot) petRoot.updateWorldMatrix(true, true);
        const rayHit = petRoot ? raycaster.intersectObject(petRoot, true).length > 0 : false;

        // 优先用 WebGL 像素 alpha 判断是否点在小鸟实际绘制区域上：
        // 蒙皮网格的射线命中会受骨骼动画影响，alpha 检测与画面完全一致。
        let alphaHit = false;
        let alphaVal = 0;
        try {
          const gl = renderer.getContext();
          const pr = renderer.getPixelRatio();
          const px = Math.max(0, Math.min(gl.drawingBufferWidth - 1, Math.round(localX * pr)));
          const py = Math.max(
            0,
            Math.min(gl.drawingBufferHeight - 1, Math.round((rect.height - localY) * pr)),
          );
          const pixel = new Uint8Array(4);
          gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          alphaVal = pixel[3];
          alphaHit = alphaVal > 24;
        } catch {
          alphaHit = false;
        }
        const hit = alphaHit || rayHit;
        const nowMs = performance.now();
        if (nowMs - lastDiag > 900) {
          lastDiag = nowMs;
          void invoke('log_pet', {
            msg: `poll inside rect=${rect.width.toFixed(0)}x${rect.height.toFixed(0)} local=${localX.toFixed(0)},${localY.toFixed(0)} hit=${hit} alpha=${alphaVal} ray=${rayHit} hidden=${document.hidden} raf=${raf}`,
          }).catch(() => undefined);
        }
        setIgnore(!hit);
      } catch (e) {
        // 浏览器预览等非 Tauri 环境忽略；Tauri 下写一条日志便于排查
        void invoke('log_pet', { msg: 'pollHit error: ' + String(e) }).catch(() => undefined);
      } finally {
        polling = false;
      }
    };
    const hitTimer = window.setInterval(pollHit, 90);

    // 主进程在宠物隐藏/唤出时广播可见性：重新启动渲染循环并重置穿透状态
    let unlistenVis: (() => void) | undefined;
    let visCancelled = false;
    listen<boolean>('pet-visibility', (ev) => {
      const vis = !!ev.payload;
      void invoke('log_pet', {
        msg: `visibility event visible=${vis} pageHidden=${document.hidden} raf=${raf}`,
      }).catch(() => undefined);
      if (vis) {
        ignoreState = null;
        scene.updateMatrixWorld(true);
        startLoop();
        void pollHit();
        void invoke('set_pet_editing', { editing: openRef.current }).catch(() => undefined);
      } else {
        stopLoop();
      }
    })
      .then((fn) => {
        if (visCancelled) fn();
        else unlistenVis = fn;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      visCancelled = true;
      unlistenVis?.();
      stopLoop();
      window.clearInterval(hitTimer);
      if (ignoreState === false) void invoke('set_pet_click_through', { ignore: true }).catch(() => undefined);
      window.clearTimeout(randomAttackTimer);
      window.clearTimeout(deadTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMoveWin);
      document.removeEventListener('pointerleave', onPointerLeaveWin);
      controlsRef.current = null;
      mixer?.stopAllAction();
      mixer = null;
      if (petRoot) {
        petRoot.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.geometry?.dispose();
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            mats.forEach((m) => {
              const mat = m as THREE.MeshStandardMaterial;
              mat.map?.dispose();
              mat.dispose();
            });
          }
        });
      }
      if (shadow) {
        shadow.geometry.dispose();
        const sm = shadow.material as THREE.MeshBasicMaterial;
        sm.map?.dispose();
        sm.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, []);

  // ---------- 拖动 / 点击 ----------
  const onPointerDown = async (e: React.PointerEvent<HTMLDivElement>) => {
    void invoke('log_pet', { msg: `pointerdown button=${e.button} id=${e.pointerId}` }).catch(
      () => undefined,
    );
    if (e.button !== 0) return;
    pointerDownRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    // 先同步建立拖拽状态，避免快速点击时 pointerup 早于异步取窗口位置导致点击丢失
    const d: DragState = {
      startX: e.screenX,
      startY: e.screenY,
      winX: 0,
      winY: 0,
      moved: false,
      ready: false,
    };
    dragRef.current = d;
    try {
      const appWin = getCurrentWindow();
      const [pos, scale] = await Promise.all([appWin.outerPosition(), appWin.scaleFactor()]);
      d.winX = pos.x / scale;
      d.winY = pos.y / scale;
      d.ready = true;
      void invoke('log_pet', {
        msg: `drag ready win=${d.winX.toFixed(0)},${d.winY.toFixed(0)} scale=${scale}`,
      }).catch(() => undefined);
    } catch (err) {
      void invoke('log_pet', { msg: `drag init failed: ${String(err)}` }).catch(() => undefined);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.screenX - d.startX;
    const dy = e.screenY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.ready) return;
    if (!d.moved) {
      d.moved = true;
      void invoke('log_pet', { msg: 'drag start' }).catch(() => undefined);
      controlsRef.current?.play('walk');
    }
    controlsRef.current?.setLean(Math.max(-1, Math.min(1, dx / 120)));
    void getCurrentWindow()
      .setPosition(new LogicalPosition(d.winX + dx, d.winY + dy))
      .catch(() => undefined);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const d = dragRef.current;
    dragRef.current = null;
    void invoke('log_pet', {
      msg: `pointerup hasDrag=${!!d} moved=${d?.moved ?? false} ready=${d?.ready ?? false}`,
    }).catch(() => undefined);
    if (!d) return;
    if (d.moved) {
      controlsRef.current?.play('idle');
      controlsRef.current?.setLean(0);
      return;
    }
    // 双击：打个盹彩蛋
    const now = performance.now();
    if (now - lastClickRef.current < 320) {
      lastClickRef.current = 0;
      setOpen(false);
      controlsRef.current?.dead();
      return;
    }
    lastClickRef.current = now;
    // 输入框已打开时，再点一次宠物即关闭
    if (openRef.current) {
      setOpen(false);
      return;
    }
    // 单击：播一次 attack，并弹出快捷输入
    controlsRef.current?.play('attack', true);
    setOpen(true);
  };

  const fmtSec = (sec: number) =>
    `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

  const uploadImageFile = async (file: File, name?: string) => {
    if (busy || uploading || recSec !== null) return;
    if (file.size > 25 * 1024 * 1024) {
      setStatus('图片超过 25MB 限制');
      return;
    }
    const filename = name || file.name || `image-${Date.now()}.png`;
    setUploading(true);
    setStatus('正在上传图片…');
    try {
      const up = await api.uploadFile(file, filename);
      setAttachment({ kind: 'image', url: up.url, key: up.key, name: filename });
      setStatus('图片已插入，可补充说明后发送');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploading(false);
    }
  };

  const uploadDocFile = async (file: File) => {
    if (busy || uploading || recSec !== null) return;
    if (file.size > 25 * 1024 * 1024) {
      setStatus('文件超过 25MB 限制');
      return;
    }
    setUploading(true);
    setStatus('正在上传文件…');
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
      setStatus('文件已插入，可补充说明后发送');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '文件上传失败');
    } finally {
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

  useEffect(() => {
    if (!open) return;
    api
      .listProjects()
      .then(setProjects)
      .catch(() => undefined);
  }, [open]);

  const startRec = async () => {
    if (busy || uploading || recSec !== null) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const mime = candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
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
      setStatus('正在录音…再点麦克风结束');
      recTimerRef.current = window.setInterval(() => {
        setRecSec((v) => (v === null ? null : v + 1));
      }, 1000);
    } catch (err) {
      setStatus('无法访问麦克风：' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const stopRec = () => {
    window.clearInterval(recTimerRef.current);
    mediaRef.current?.stop();
    mediaRef.current = null;
  };

  const uploadVoice = async (mime: string) => {
    const dur = fmtSec(recSecRef.current ?? 0);
    setRecSec(null);
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (!chunks.length) return;
    setUploading(true);
    setStatus('正在上传语音…');
    try {
      const type = mime || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      const up = await api.uploadFile(new Blob(chunks, { type }), `voice.${ext}`);
      setStatus('AI 正在转写…');
      let raw = '';
      try {
        const tr = await api.transcribeAudio(up.key);
        raw = tr.text?.trim() || '';
      } catch {
        raw = '';
      }
      if (raw) setText((prev) => (prev.trim() ? prev.trimEnd() + '\n' + raw : raw));
      setAttachment({ kind: 'voice', url: up.url, key: up.key, dur, ...(raw ? { transcribed: true } : {}) });
      setStatus(raw ? '语音已转写，可编辑补充后发送' : '语音已插入，可直接发送');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '语音上传失败');
    } finally {
      setUploading(false);
    }
  };

  const confirmLink = () => {
    const url = (linkDraft ?? '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setStatus('请输入以 http(s):// 开头的链接');
      return;
    }
    setAttachment({ kind: 'link', url });
    setLinkDraft(null);
    setStatus('链接已插入，可补充说明后发送');
  };

  const send = async () => {
    const parsed = parseCommandInput(text);
    const content = parsed.content;
    if (busy || uploading || recSec !== null) return;
    if (!content && !attachment) return;
    const over = overrideMeta(parsed);
    const effectivePrivate = privateMode || !!parsed.private || !!detectSensitiveKeywords(text);
    setBusy(true);
    setStatus('已保存，AI 正在后台理解…');
    try {
      let f;
      if (attachment?.kind === 'image') {
        f = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: 'image',
          content: content || `（正在理解图片：${attachment.name}）`,
          raw_text: content || attachment.name,
          source: '宠物',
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
        f = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: 'voice',
          content: content || '（正在转写语音…）',
          raw_text: content,
          source: '宠物',
          is_private: effectivePrivate,
          meta: {
            audio: attachment.url,
            audioKey: attachment.key,
            dur: attachment.dur,
            src: '语音',
            ...(attachment.transcribed ? { transcribed: true } : {}),
            ...(content ? { supplement: content } : {}),
            ...over,
          },
        });
      } else if (attachment?.kind === 'file') {
        f = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: 'file',
          content: content || attachment.name,
          raw_text: content || attachment.name,
          source: '宠物',
          is_private: effectivePrivate,
          meta: {
            file: attachment.url,
            fileKey: attachment.key,
            name: attachment.name,
            mime: attachment.mime,
            size: attachment.size,
            src: '文件',
            ...(content ? { supplement: content } : {}),
            ...over,
          },
        });
      } else if (attachment?.kind === 'link' || /^https?:\/\/\S+$/i.test(content.trim())) {
        const url =
          attachment?.kind === 'link' ? attachment.url : (content.match(/https?:\/\/\S+/i)?.[0] ?? '');
        const supplement =
          attachment?.kind === 'link' ? content : content.replace(url, '').trim();
        const domain = url.split('://')[1]?.split('/')[0] ?? '';
        f = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: 'link',
          content: supplement || url,
          raw_text: url,
          source: '宠物',
          is_private: effectivePrivate,
          meta: {
            link: { url, domain, title: domain || url },
            src: '网页链接',
            ...(supplement ? { supplement } : {}),
            ...over,
          },
        });
      } else {
        f = await api.createFragment({
          client_id: crypto.randomUUID(),
          kind: 'text',
          content,
          source: '宠物',
          is_private: effectivePrivate,
          meta: { ...over },
        });
      }
      setText('');
      setCaret(0);
      setSlashClosed(false);
      setAttachment(null);
      setLinkDraft(null);
      setPrivateMode(false);
      setStatus(f.cat ? `已存入 #${f.topic ?? '未分类'}` : '已存入，AI 正在后台理解…');
      window.setTimeout(() => {
        setOpen(false);
        setStatus('');
      }, 1200);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const parsedPreview = parseCommandInput(text);
  const slashRange =
    open && !slashClosed && linkDraft === null && recSec === null
      ? findSlashToken(text, caret)
      : null;
  const slashSuggestions: SlashSuggestion[] = slashRange
    ? slashSuggestionsFor(slashRange.query, projects)
    : [];
  const slashActive = slashSuggestions.length
    ? Math.min(slashIndex, slashSuggestions.length - 1)
    : 0;
  const insertSlash = (item: SlashSuggestion) => {
    const el = bubbleTaRef.current;
    const cur = el?.selectionStart ?? caret;
    const range = findSlashToken(text, cur);
    if (!range) return;
    const next = applySlashSuggestion(text, range, item.token);
    setText(next.text);
    setCaret(next.cursor);
    setSlashIndex(0);
    setSlashClosed(false);
    window.setTimeout(() => {
      el?.focus();
      el?.setSelectionRange(next.cursor, next.cursor);
    }, 0);
  };

  const canSend =
    !busy &&
    !uploading &&
    recSec === null &&
    (!!parsedPreview.content || !!attachment);

  return (
    <div className="pet-win">
      {remind && !open && (
        <div
          className="pet-remind"
          onMouseEnter={() => clearRemindTimer()}
          onMouseLeave={() => {
            if (remindRef.current) armRemindTimer(remindRef.current);
          }}
        >
          <button
            className="pet-remind-x"
            title="关闭提醒"
            onClick={(e) => {
              e.stopPropagation();
              finishRemind(remindRef.current ?? undefined);
            }}
          >
            ×
          </button>
          <button
            className="pet-remind-body"
            onClick={(e) => {
              e.stopPropagation();
              const cur = remindRef.current;
              if (cur) void emit('pet-remind-activate', cur).catch(() => undefined);
              void invoke('show_main_window').catch(() => undefined);
              finishRemind(cur ?? undefined);
            }}
          >
            <b>{remind.text}</b>
            {remind.sub && <span>{remind.sub}</span>}
          </button>
        </div>
      )}
      {say && !open && !remind && <div className="pet-say">{say}</div>}
      {open && (
        <div className="pet-bubble">
          <input
            ref={fileRef}
            type="file"
            style={{ display: 'none' }}
            onChange={(e) => void onPickFile(e)}
          />

          {attachment && (
            <div className="pet-attach">
              {attachment.kind === 'image' ? (
                <img src={fileUrl(attachment.url)} alt="待发送图片" />
              ) : (
                <span className="ic">
                  <Icon
                    name={
                      attachment.kind === 'voice'
                        ? 'mic'
                        : attachment.kind === 'file'
                          ? 'file'
                          : 'link'
                    }
                    size={12}
                  />
                </span>
              )}
              <span className="t">
                {attachment.kind === 'image'
                  ? attachment.name
                  : attachment.kind === 'voice'
                    ? `语音 ${attachment.dur}`
                    : attachment.kind === 'file'
                      ? `${attachment.name} · ${(attachment.size / 1024).toFixed(1)} KB`
                      : attachment.url}
              </span>
              <button className="x" title="移除附件" onClick={() => setAttachment(null)}>
                ×
              </button>
            </div>
          )}

          {linkDraft !== null && (
            <div className="pet-link-row">
              <input
                autoFocus
                placeholder="粘贴网页链接…"
                value={linkDraft}
                onChange={(e) => setLinkDraft(e.target.value)}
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
                    confirmLink();
                  }
                  if (e.key === 'Escape') setLinkDraft(null);
                }}
              />
              <button className="pet-mini-btn" onClick={confirmLink}>
                确定
              </button>
            </div>
          )}

          {slashRange && slashSuggestions.length > 0 && (
            <div className="pet-slash-menu" role="listbox">
              {slashSuggestions.map((item, idx) => (
                <button
                  type="button"
                  key={item.key}
                  role="option"
                  aria-selected={idx === slashActive}
                  className={
                    'pet-slash-item' +
                    (idx === slashActive ? ' active' : '') +
                    (item.kind === 'create' ? ' create' : '')
                  }
                  onMouseEnter={() => setSlashIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertSlash(item);
                  }}
                >
                  {item.kind === 'project' ? (
                    <span className="dot" style={{ background: item.color || 'var(--pine)' }} />
                  ) : (
                    <span className="cap-slash-kind">{item.kind === 'create' ? '+' : '/'}</span>
                  )}
                  <span className="t">{item.label}</span>
                  {item.desc && <span className="d">{item.desc}</span>}
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={bubbleTaRef}
            autoFocus
            rows={1}
            placeholder={
              attachment?.kind === 'image'
                ? '补充图片说明（可选）…'
                : attachment?.kind === 'voice'
                  ? '编辑或补充语音内容…'
                  : attachment?.kind === 'file'
                    ? '补充文件说明（可选）…'
                    : attachment?.kind === 'link'
                      ? '补充对链接的想法（可选）…'
                      : '想到什么就写什么… / 指令'
            }
            value={text}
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
                void send();
              }
              if (e.key === 'Escape') setOpen(false);
            }}
          />

          <div className="pet-tools">
            <button
              className={'pet-tool' + (recSec !== null ? ' rec' : '')}
              title={recSec !== null ? '结束录音' : '录制语音'}
              disabled={busy || uploading}
              onClick={() => (recSec !== null ? stopRec() : void startRec())}
            >
              <Icon name="mic" size={14} color={recSec !== null ? '#fff' : 'currentColor'} />
              {recSec !== null && <span>{fmtSec(recSec)}</span>}
            </button>
            <button
              className="pet-tool"
              title="上传图片或文件（图片 / PDF / 文档 / 压缩包，最大 25MB）"
              disabled={busy || uploading || recSec !== null}
              onClick={() => fileRef.current?.click()}
            >
              <Icon name="file" size={14} />
            </button>
            <button
              className={'pet-tool' + (attachment?.kind === 'link' || linkDraft !== null ? ' on' : '')}
              title="插入链接"
              disabled={busy || uploading || recSec !== null}
              onClick={() => setLinkDraft(linkDraft === null ? '' : null)}
            >
              <Icon name="link" size={13} />
            </button>
            <button
              className={'pet-tool' + (privateMode ? ' on' : '')}
              title={privateMode ? '私密已开启：不调用 AI' : '设为私密：不调用 AI，不进入检索/报告/重温'}
              disabled={busy || uploading}
              onClick={() => setPrivateMode((v) => !v)}
            >
              <Icon name="lock" size={13} />
            </button>
            <span className="grow" />
            <button className="btn" disabled={!canSend} onClick={() => void send()}>
              {busy || uploading ? '处理中…' : '发送'}
            </button>
          </div>
          {status && <div className="pet-status">{status}</div>}
        </div>
      )}

      <div
        ref={mountRef}
        className="pet-stage"
        title="单击互动 · 双击打盹 · 按住拖动"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          pointerDownRef.current = false;
          dragRef.current = null;
          controlsRef.current?.play('idle');
          controlsRef.current?.setLean(0);
        }}
      >
        {loadError && <span className="pet-hint">{loadError}</span>}
      </div>
    </div>
  );
}
