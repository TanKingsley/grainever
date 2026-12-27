import React, { useEffect, useRef } from 'react';
import {
  Animated,
  type DimensionValue,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { T } from '../theme';
import { s } from '../styles';

export function Toast({
  message,
  type = 'info',
}: {
  message: string;
  type?: 'info' | 'error';
}) {
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!message) return;
    opacity.setValue(0);
    Animated.timing(opacity, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [message, opacity]);
  if (!message) return null;
  const error = type === 'error';
  return (
    <Animated.View
      pointerEvents="none"
      style={[s.toast, error ? s.toastError : s.toastInfo, { opacity }]}
    >
      <Feather
        name={error ? 'alert-circle' : 'check-circle'}
        size={15}
        color={error ? T.danger : T.pine}
      />
      <Text
        style={[s.toastText, error && { color: T.danger }]}
        numberOfLines={3}
      >
        {message}
      </Text>
    </Animated.View>
  );
}

export function SkeletonBlock({
  width = '100%',
  height = 14,
  radius = 7,
}: {
  width?: DimensionValue;
  height?: number;
  radius?: number;
}) {
  const opacity = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.85,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.45,
          duration: 650,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <Animated.View
      style={{
        width,
        height,
        borderRadius: radius,
        backgroundColor: T.line,
        opacity,
      }}
    />
  );
}

export function SkeletonList({
  rows = 4,
  padded = true,
}: {
  rows?: number;
  padded?: boolean;
}) {
  return (
    <View style={[s.skeletonWrap, !padded && { padding: 0 }]}>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={s.skeletonCard}>
          <View style={s.skeletonTopRow}>
            <SkeletonBlock width={92} height={12} />
            <SkeletonBlock width={42} height={10} />
          </View>
          <SkeletonBlock width="92%" height={14} />
          <SkeletonBlock width="68%" height={14} />
          <View style={s.skeletonTags}>
            <SkeletonBlock width={46} height={16} radius={8} />
            <SkeletonBlock width={54} height={16} radius={8} />
          </View>
        </View>
      ))}
    </View>
  );
}

export function ErrorRetry({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <View style={s.errorRetry}>
      <Feather name="wifi-off" size={18} color={T.ink3} />
      <Text style={s.errorRetryText}>{message}</Text>
      <TouchableOpacity style={s.ghostBtn} onPress={onRetry}>
        <Text style={s.ghostBtnText}>重试</Text>
      </TouchableOpacity>
    </View>
  );
}

export function EmptyState({
  icon = 'inbox',
  title,
  hint,
  actionLabel,
  onAction,
}: {
  icon?: React.ComponentProps<typeof Feather>['name'];
  title: string;
  hint?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View style={s.emptyState}>
      <View style={s.emptyStateIcon}>
        <Feather name={icon} size={22} color={T.pine} />
      </View>
      <Text style={s.emptyStateTitle}>{title}</Text>
      {hint ? <Text style={s.emptyStateHint}>{hint}</Text> : null}
      {actionLabel && onAction ? (
        <TouchableOpacity style={s.emptyStateBtn} onPress={onAction} activeOpacity={0.8}>
          <Text style={s.emptyStateBtnText}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
