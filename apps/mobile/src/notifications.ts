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
    const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
    const projectId = extra?.eas?.projectId ?? 'df22929d-e3f4-481c-b409-9fb0bfa4e95d';

    // 先单独取 FCM/APNs 设备令牌，便于区分是 Google 服务不通还是 Expo 服务不通
    const deviceToken = await withTimeout(
      Notifications.getDevicePushTokenAsync(),
      25000,
      Platform.OS === 'android'
        ? '获取 FCM 设备令牌超时：请确认手机有 Google Play 服务且网络能访问 Google/Firebase（国内网络通常需要开启代理）'
        : '获取 APNs 设备令牌超时：请检查网络连接后重试',
    );
    const res = await withTimeout(
      Notifications.getExpoPushTokenAsync({ projectId, devicePushToken: deviceToken }),
      20000,
      '获取 Expo 推送令牌超时：请检查网络是否能访问 exp.host',
    );
    if (!res.data) throw new Error('未获取到推送令牌');
    return {
      token: res.data,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
    };
  } catch (e) {
    if (Platform.OS === 'android') {
      const msg = e instanceof Error ? e.message : String(e);
      // 已经是可操作的细分错误就直接透传，避免叠加一长串提示
      if (/Firebase|FCM|Google|Expo 推送令牌|exp\.host/i.test(msg)) {
        throw new Error(msg);
      }
      throw new Error(`无法获取推送令牌：${msg}（Android 需在 EAS 构建中配置 FCM，并使用真机）`);
    }
    throw e;
  }
}
