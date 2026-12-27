import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

function safeRun(fn: () => Promise<void>) {
  if (Platform.OS === 'web') return;
  void fn().catch(() => undefined);
}

export function tapHaptic() {
  safeRun(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}

export function mediumHaptic() {
  safeRun(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
}

export function successHaptic() {
  safeRun(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}

export function warningHaptic() {
  safeRun(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
}
