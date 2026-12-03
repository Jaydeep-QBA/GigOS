import * as Notifications from 'expo-notifications';
import { Tabs, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useSyncRunner } from '../../src/sync/useSync';
import { badgeText } from '../../src/sync/viewmodel';
import { Platform, Pressable, Text } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { registerThisDevice, unregisterThisDevice } from '../../src/notify/push';
import { gigIdFromNotification } from '../../src/notify/register';
import { colors } from '../../src/theme';

export default function AppLayout() {
  const { session, http } = useAuth();
  const router = useRouter();

  // Register this phone for Day Sheet change alerts once signed in. Failure is silent: the app works without push.
  useEffect(() => {
    void registerThisDevice(http).catch(() => undefined);
  }, [http]);

  // Tapping an alert (including one that cold-started the app) opens that gig's Day Sheet.
  // Platform never changes while the app runs, so this hook is always or never called. The browser preview has no notifications.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const response = Platform.OS === 'web' ? null : Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!response) return;
    const id = response.notification.request.identifier;
    const gigId = gigIdFromNotification(response.notification.request.content.data);
    if (!gigId || handled.current === id) return;
    handled.current = id;
    router.push({ pathname: '/daysheet', params: { gigId } });
  }, [response, router]);

  // Writes made with no signal wait on the phone and are sent as soon as we are online (US-00.07).
  const [toast, setToast] = useState<string | null>(null);
  const sync = useSyncRunner(setToast);
  const badge = badgeText(sync.pending, sync.attention);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  async function signOut() {
    await unregisterThisDevice(http).catch(() => undefined); // so the next person on this phone does not get these alerts
    await session.signOut();
  }
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        sceneStyle: { backgroundColor: colors.bg },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
        tabBarIcon: () => null,
        headerLeft: () => {
          const text = badge ?? toast;
          return text ? (
            <Pressable onPress={() => router.push('/sync')} accessibilityRole="button" accessibilityLabel="Pending sync" style={{ paddingHorizontal: 16 }}>
              <Text style={{ color: sync.attention ? colors.danger : colors.accent, fontWeight: '600', fontSize: 12 }}>{text}</Text>
            </Pressable>
          ) : null;
        },
        headerRight: () => (
          <Pressable onPress={() => void signOut()} accessibilityRole="button" accessibilityLabel="Sign out" style={{ paddingHorizontal: 16 }}>
            <Text style={{ color: colors.textMuted, fontWeight: '600' }}>Sign out</Text>
          </Pressable>
        ),
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Calendar' }} />
      <Tabs.Screen name="daysheet" options={{ title: 'Day Sheet' }} />
      <Tabs.Screen name="band" options={{ title: 'Band' }} />
      {/* Opened from the Calendar's "+ Add gig" button; not a tab. */}
      <Tabs.Screen name="add-gig" options={{ href: null, title: 'Add gig' }} />
      <Tabs.Screen name="edit-times" options={{ href: null, title: 'Edit gig' }} />
      <Tabs.Screen name="lineup" options={{ href: null, title: 'Lineup' }} />
      <Tabs.Screen name="add-expense" options={{ href: null, title: 'Log expense' }} />
      <Tabs.Screen name="add-travel" options={{ href: null, title: 'Add travel' }} />
      <Tabs.Screen name="gear" options={{ href: null, title: 'My gear' }} />
      <Tabs.Screen name="deal" options={{ href: null, title: 'Edit deal' }} />
      <Tabs.Screen name="tax-profile" options={{ href: null, title: 'Tax profile' }} />
      <Tabs.Screen name="clients" options={{ href: null, title: 'Clients' }} />
      <Tabs.Screen name="invoice-new" options={{ href: null, title: 'New invoice' }} />
      <Tabs.Screen name="invoice" options={{ href: null, title: 'Invoice' }} />
      <Tabs.Screen name="invoices" options={{ href: null, title: 'Invoices' }} />
      <Tabs.Screen name="odr" options={{ href: null, title: 'MSME recovery' }} />
      <Tabs.Screen name="notice" options={{ href: null, title: 'Payment reminder' }} />
      <Tabs.Screen name="evidence" options={{ href: null, title: 'Records for court' }} />
      <Tabs.Screen name="tds" options={{ href: null, title: 'TDS & 26AS' }} />
      <Tabs.Screen name="insights" options={{ href: null, title: 'At a glance' }} />
      <Tabs.Screen name="contract" options={{ href: null, title: 'Agreement' }} />
      <Tabs.Screen name="credits" options={{ href: null, title: 'Session credits' }} />
      <Tabs.Screen name="payouts" options={{ href: null, title: 'Band payouts' }} />
      <Tabs.Screen name="my-payouts" options={{ href: null, title: 'What I am owed' }} />
      <Tabs.Screen name="commission" options={{ href: null, title: 'Commission' }} />
      <Tabs.Screen name="agency" options={{ href: null, title: 'Agency' }} />
      <Tabs.Screen name="riders" options={{ href: null, title: 'Riders' }} />
      <Tabs.Screen name="advance" options={{ href: null, title: 'Show advance' }} />
      <Tabs.Screen name="subs" options={{ href: null, title: 'Subs' }} />
      <Tabs.Screen name="stage" options={{ href: null, title: 'Stage view' }} />
      <Tabs.Screen name="safety" options={{ href: null, title: 'Safe gig' }} />
      <Tabs.Screen name="inbox" options={{ href: null, title: 'Review inbox' }} />
      <Tabs.Screen name="discography" options={{ href: null, title: 'My discography' }} />
      <Tabs.Screen name="privacy" options={{ href: null, title: 'Privacy and my data' }} />
      <Tabs.Screen name="gateway-events" options={{ href: null, title: 'Online payments to check' }} />
      <Tabs.Screen name="plan" options={{ href: null, title: 'Plan and usage' }} />
      <Tabs.Screen name="sync"options={{ href: null, title: 'Pending sync' }} />
      <Tabs.Screen name="gstr1"options={{ href: null, title: 'GSTR-1 for my CA' }} />
    </Tabs>
  );
}
