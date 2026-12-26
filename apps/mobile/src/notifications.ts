import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

let configured = false;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export function configureNotifications() {
  if (configured || Platform.OS === 'web') return;
  configured = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
  if (Platform.OS === 'android') {
    void Notifications.setNotificationChannelAsync('grainever', {
      name: '拾穗提醒',
      importance: Notifications.AndroidImportance.DEFAULT,
    }).catch(() => undefined);
  }
}

export async function getDevicePushToken(): Promise<{
  token: string;
  platform: 'android' | 'ios';
} | null> {
  if (Platform.OS === 'web') return null;
  configureNotifications();
  try {
    const current = await withTimeout(
      Notifications.getPermissionsAsync(),
      8000,
      '检查通知权限超时，请重试',
    );
    let status = current.status;
    if (status !== 'granted') {
      const req = await withTimeout(
        Notifications.requestPermissionsAsync(),
        15000,
        '等待通知权限确认超时，请在系统设置中允许拾穗发送通知',
      );
      status = req.status;
    }
    if (status !== 'granted') {
      throw new Error(
        '未授予通知权限：请在系统设置 → 应用 → 拾穗 → 通知中允许，并确认 Android 13+ 已声明通知权限',
      );
    }
    const extra = Constants.expoConfig?.extra as
      | { eas?: { projectId?: string } }
      | undefined;
    const projectId = extra?.eas?.projectId ?? 'df22929d-e3f4-481c-b409-9fb0bfa4e95d';
    const res = await withTimeout(
      Notifications.getExpoPushTokenAsync({ projectId }),
      10000,
      '获取推送令牌超时：请确认网络正常，且 EAS 已为 Android 配置 FCM v1 凭据并在支持 Google 服务的真机上使用',
    );
    if (!res.data) throw new Error('未获取到推送令牌');
    return {
      token: res.data,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
    };
  } catch (e) {
    if (Platform.OS === 'android') {
      // 某些模拟器或未配置 FCM 的设备无法获取 Expo Token，给出可操作提示
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(
        `无法获取推送令牌：${msg}（Android 需在 EAS 构建中配置 FCM，并使用真机）`,
      );
    }
    throw e;
  }
}
