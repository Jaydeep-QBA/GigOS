import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { createHttp } from '../auth/api';
import { kv } from '../auth/kv';
import { ensurePushRegistration, removePushRegistration, type PushDeps } from './register';

const TOKEN_KEY = 'stageledger.pushToken.v1';

// Show alerts as banners even while the app is open, so a last-minute change is never missed backstage.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** Android needs a channel; its id must match the one the server sends to (`gig-changes`). */
export async function setupAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('gig-changes', {
    name: 'Gig changes',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
}

type Call = ReturnType<typeof createHttp>;

export function registerThisDevice(call: Call): ReturnType<typeof ensurePushRegistration> {
  if (Platform.OS === 'web') return Promise.resolve('unavailable' as const); // no push in the browser preview
  const deps: PushDeps = {
    getPermission: async () => (await Notifications.getPermissionsAsync()).status as 'granted' | 'denied' | 'undetermined',
    requestPermission: async () => (await Notifications.requestPermissionsAsync()).status as 'granted' | 'denied' | 'undetermined',
    getToken: async () => {
      // The EAS project id is created when the app is first built with EAS (launch task); until then there is no token.
      const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
      if (!projectId) return null;
      return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    },
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    register: async (token, platform) => {
      await call('POST', '/me/devices', { token, platform });
    },
    saveToken: async (t) => {
      if (t) await kv.set(TOKEN_KEY, t);
      else await kv.remove(TOKEN_KEY);
    },
  };
  return setupAndroidChannel().then(() => ensurePushRegistration(deps));
}

export function unregisterThisDevice(call: Call): Promise<void> {
  return removePushRegistration({
    loadToken: () => kv.get(TOKEN_KEY),
    unregister: async (token) => {
      await call('DELETE', `/me/devices/${encodeURIComponent(token)}`);
    },
    saveToken: async (t) => {
      if (t) await kv.set(TOKEN_KEY, t);
      else await kv.remove(TOKEN_KEY);
    },
  });
}
