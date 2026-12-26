import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { Audio } from 'expo-av';
import { s } from '../styles';

/* ---------------- 图片全图 / 语音播放 ---------------- */
export function ImageLightbox({ uri, onClose }: { uri: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!uri} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.lightbox} onPress={onClose}>
        {uri ? <Image source={{ uri }} style={s.lightboxImg} resizeMode="contain" /> : null}
        <Text style={s.lightboxHint}>点击任意位置关闭</Text>
      </Pressable>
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
            setPositionMs(0);
            void sound.setPositionAsync(0).catch(() => undefined);
          }
        });
        if (activeStopVoice && activeStopVoice !== stopSelfRef.current) activeStopVoice();
        activeStopVoice = stopSelfRef.current;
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

  const pct = durationMs > 0 ? Math.min(100, Math.round((positionMs / durationMs) * 100)) : 0;

  return (
    <TouchableOpacity style={s.voicePlayer} onPress={() => void toggle()} disabled={loading} activeOpacity={0.82}>
      <View style={s.voicePlayIcon}>
        <Feather name={playing ? 'pause' : 'play'} size={12} color="#fff" />
      </View>
      <View style={s.voiceMain}>
        <View style={s.voiceTopRow}>
          <Text style={s.voiceText} numberOfLines={1}>
            {loading ? '加载语音…' : err || (playing ? '正在播放语音' : '点击播放语音')}
          </Text>
          {durationMs > 0 ? (
            <Text style={s.voiceTime}>
              {fmtAudioMs(positionMs)} / {fmtAudioMs(durationMs)}
            </Text>
          ) : null}
        </View>
        <View style={s.voiceTrack}>
          <View style={[s.voiceFill, { width: `${pct}%` }]} />
        </View>
      </View>
    </TouchableOpacity>
  );
}
