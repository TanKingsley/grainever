import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Image,
  Modal,
  PanResponder,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { Audio } from 'expo-av';
import { s } from '../styles';
import { tapHaptic } from '../haptics';

/* ---------------- 图片全图 / 语音播放 ---------------- */
export function ImageLightbox({ uri, onClose }: { uri: string | null; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const winRef = useRef({ width, height });
  winRef.current = { width, height };
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const st = useRef({
    scale: 1,
    tx: 0,
    ty: 0,
    startDistance: 0,
    startScale: 1,
    startTx: 0,
    startTy: 0,
    startX: 0,
    startY: 0,
    moved: false,
    lastTap: 0,
  });

  const clampPan = (x: number, y: number, sc: number) => {
    const maxX = Math.max(0, (winRef.current.width * (sc - 1)) / 2);
    const maxY = Math.max(0, (winRef.current.height * (sc - 1)) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  };

  const reset = (animated = true) => {
    const v = st.current;
    v.scale = 1;
    v.tx = 0;
    v.ty = 0;
    if (animated) {
      Animated.parallel([
        Animated.spring(scale, { toValue: 1, useNativeDriver: true }),
        Animated.spring(tx, { toValue: 0, useNativeDriver: true }),
        Animated.spring(ty, { toValue: 0, useNativeDriver: true }),
      ]).start();
    } else {
      scale.setValue(1);
      tx.setValue(0);
      ty.setValue(0);
    }
  };

  useEffect(() => {
    reset(false);
    st.current.lastTap = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);

  const toggleZoom = () => {
    const v = st.current;
    if (v.scale > 1.2) {
      reset(true);
      return;
    }
    v.scale = 2.2;
    v.tx = 0;
    v.ty = 0;
    Animated.parallel([
      Animated.spring(scale, { toValue: 2.2, useNativeDriver: true }),
      Animated.spring(tx, { toValue: 0, useNativeDriver: true }),
      Animated.spring(ty, { toValue: 0, useNativeDriver: true }),
    ]).start();
  };

  const distanceOf = (touches: { pageX: number; pageY: number }[]) => {
    if (touches.length < 2) return 0;
    return Math.hypot(
      touches[0].pageX - touches[1].pageX,
      touches[0].pageY - touches[1].pageY,
    );
  };

  const panRef = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        const v = st.current;
        const touches = evt.nativeEvent.touches as unknown as { pageX: number; pageY: number }[];
        v.moved = false;
        if (touches.length >= 2) {
          v.startDistance = distanceOf(touches);
          v.startScale = v.scale;
        } else {
          v.startTx = v.tx;
          v.startTy = v.ty;
          v.startX = evt.nativeEvent.pageX;
          v.startY = evt.nativeEvent.pageY;
        }
      },
      onPanResponderMove: (evt, gesture) => {
        const v = st.current;
        const touches = evt.nativeEvent.touches as unknown as { pageX: number; pageY: number }[];
        if (touches.length >= 2) {
          if (v.startDistance > 0) {
            const next = Math.max(
              1,
              Math.min(4, v.startScale * (distanceOf(touches) / v.startDistance)),
            );
            if (Math.abs(next - v.scale) > 0.01) {
              v.scale = next;
              scale.setValue(next);
            }
          }
          v.moved = true;
          return;
        }
        if (v.scale > 1.05 && touches.length === 1) {
          const next = clampPan(v.startTx + gesture.dx, v.startTy + gesture.dy, v.scale);
          v.tx = next.x;
          v.ty = next.y;
          tx.setValue(next.x);
          ty.setValue(next.y);
          if (Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6) v.moved = true;
        } else if (Math.abs(gesture.dx) > 10 || Math.abs(gesture.dy) > 10) {
          v.moved = true;
        }
      },
      onPanResponderRelease: () => {
        const v = st.current;
        if (v.scale > 1.05) {
          const next = clampPan(v.tx, v.ty, v.scale);
          v.tx = next.x;
          v.ty = next.y;
          tx.setValue(next.x);
          ty.setValue(next.y);
        }
        if (v.scale < 1.05 && v.scale !== 1) reset(true);
        if (v.moved) return;
        const now = Date.now();
        if (now - v.lastTap < 300) {
          v.lastTap = 0;
          toggleZoom();
          return;
        }
        v.lastTap = now;
        setTimeout(() => {
          if (st.current.lastTap !== now) return;
          if (st.current.scale <= 1.05) onClose();
          else reset(true);
        }, 280);
      },
      onPanResponderTerminate: () => {
        if (st.current.scale < 1.05) reset(true);
      },
    }),
  ).current;

  const transform = [{ translateX: tx }, { translateY: ty }, { scale }];

  return (
    <Modal visible={!!uri} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.lightbox} {...panRef.panHandlers}>
        {uri ? (
          <Animated.Image
            source={{ uri }}
            style={[s.lightboxImg, { transform }]}
            resizeMode="contain"
          />
        ) : null}
        <TouchableOpacity style={s.lightboxClose} onPress={onClose}>
          <Feather name="x" size={20} color="#fff" />
        </TouchableOpacity>
        <Text style={s.lightboxHint}>双击放大 · 双指缩放 · 拖动查看 · 点击关闭</Text>
      </View>
    </Modal>
  );
}

let activeStopVoice: (() => void) | null = null;

function fmtAudioMs(ms: number) {
  const sec = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

export function VoicePlayer({ src }: { src: string }) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  const [trackWidth, setTrackWidth] = useState(0);
  const [rate, setRate] = useState<1 | 1.5 | 2>(1);
  const [finished, setFinished] = useState(false);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const soundRef = useRef<Audio.Sound | null>(null);
  const stopSelfRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const stopSelf = () => {
      const sound = soundRef.current;
      if (sound) {
        void sound
          .pauseAsync()
          .then(() => sound.setPositionAsync(0))
          .catch(() => undefined);
      }
      setPlaying(false);
      setPositionMs(0);
    };
    stopSelfRef.current = stopSelf;
    return () => {
      if (activeStopVoice === stopSelf) activeStopVoice = null;
      void soundRef.current?.unloadAsync().catch(() => undefined);
    };
  }, []);

  const toggle = async () => {
    if (loading) return;
    tapHaptic();
    setErr('');
    try {
      if (!soundRef.current) {
        setLoading(true);
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
        const { sound } = await Audio.Sound.createAsync({ uri: src }, { shouldPlay: false });
        soundRef.current = sound;
        sound.setOnPlaybackStatusUpdate((st) => {
          if (!st.isLoaded) return;
          setPlaying(st.isPlaying);
          if (typeof st.durationMillis === 'number') setDurationMs(st.durationMillis);
          if (typeof st.positionMillis === 'number') setPositionMs(st.positionMillis);
          if (st.didJustFinish) {
            setPlaying(false);
            setFinished(true);
            setPositionMs(0);
            void sound.setPositionAsync(0).catch(() => undefined);
          }
        });
        if (rate !== 1) {
          await sound.setRateAsync(rate, true).catch(() => undefined);
        }
        if (activeStopVoice && activeStopVoice !== stopSelfRef.current) activeStopVoice();
        activeStopVoice = stopSelfRef.current;
        setFinished(false);
        await sound.playAsync();
        setPlaying(true);
      } else if (playing) {
        await soundRef.current.pauseAsync();
        setPlaying(false);
        if (activeStopVoice === stopSelfRef.current) activeStopVoice = null;
      } else {
        if (activeStopVoice && activeStopVoice !== stopSelfRef.current) activeStopVoice();
        activeStopVoice = stopSelfRef.current;
        const status = await soundRef.current.getStatusAsync();
        if (status.isLoaded && status.didJustFinish) {
          await soundRef.current.setPositionAsync(0);
        }
        await soundRef.current.setRateAsync(rate, true).catch(() => undefined);
        setFinished(false);
        await soundRef.current.playAsync();
        setPlaying(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '播放失败');
      setPlaying(false);
    } finally {
      setLoading(false);
    }
  };

  const msAtX = (x: number) => {
    if (durationMs <= 0 || trackWidth <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, x / trackWidth));
    return Math.round(ratio * durationMs);
  };

  const seekTo = async (x: number) => {
    const sound = soundRef.current;
    const pos = msAtX(x);
    if (!sound || durationMs <= 0 || trackWidth <= 0) return;
    setFinished(false);
    try {
      await sound.setPositionAsync(pos);
      setPositionMs(pos);
    } catch {
      /* 忽略拖动定位失败 */
    }
  };

  const cycleRate = async () => {
    tapHaptic();
    const next: 1 | 1.5 | 2 = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (soundRef.current) {
      await soundRef.current.setRateAsync(next, true).catch(() => undefined);
    }
  };

  const shownMs = dragMs ?? positionMs;
  const pct = durationMs > 0 ? Math.min(100, Math.round((shownMs / durationMs) * 100)) : 0;

  return (
    <View style={s.voicePlayer}>
      <TouchableOpacity
        style={s.voicePlayIcon}
        onPress={() => void toggle()}
        disabled={loading}
        activeOpacity={0.8}
        accessibilityLabel={playing ? '暂停语音' : '播放语音'}
      >
        <Feather name={playing ? 'pause' : 'play'} size={12} color="#fff" />
      </TouchableOpacity>
      <View style={s.voiceMain}>
        <TouchableOpacity
          style={s.voiceTopRow}
          onPress={() => void toggle()}
          disabled={loading}
          activeOpacity={0.75}
        >
          <Text style={s.voiceText} numberOfLines={1}>
            {loading
              ? '加载语音…'
              : err || (finished ? '播放完成' : playing ? '正在播放语音' : '点击播放语音')}
          </Text>
          {durationMs > 0 ? (
            <Text style={s.voiceTime}>
              {fmtAudioMs(shownMs)} / {fmtAudioMs(durationMs)}
            </Text>
          ) : null}
        </TouchableOpacity>
        <View
          style={s.voiceTrackTouch}
          onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
          onStartShouldSetResponder={() => !!soundRef.current && durationMs > 0}
          onMoveShouldSetResponder={() => !!soundRef.current && durationMs > 0}
          onResponderGrant={(e) => {
            if (durationMs > 0) setDragMs(msAtX(e.nativeEvent.locationX));
          }}
          onResponderMove={(e) => {
            if (durationMs > 0) setDragMs(msAtX(e.nativeEvent.locationX));
          }}
          onResponderRelease={(e) => {
            const x = e.nativeEvent.locationX;
            setDragMs(null);
            void seekTo(x);
          }}
          onResponderTerminate={() => setDragMs(null)}
        >
          <View style={s.voiceTrack} pointerEvents="none">
            <View style={[s.voiceFill, { width: `${pct}%` }]} />
          </View>
        </View>
      </View>
      <TouchableOpacity
        style={s.voiceRateBtn}
        onPress={() => void cycleRate()}
        activeOpacity={0.8}
        accessibilityLabel="切换播放倍速"
      >
        <Text style={s.voiceRateText}>{rate}x</Text>
      </TouchableOpacity>
    </View>
  );
}
