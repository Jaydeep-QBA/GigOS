import { Tabs } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { colors } from '../../src/theme';

export default function AppLayout() {
  const { session } = useAuth();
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
        headerRight: () => (
          <Pressable onPress={() => void session.signOut()} accessibilityRole="button" accessibilityLabel="Sign out" style={{ paddingHorizontal: 16 }}>
            <Text style={{ color: colors.textMuted, fontWeight: '600' }}>Sign out</Text>
          </Pressable>
        ),
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Calendar' }} />
      <Tabs.Screen name="daysheet" options={{ title: 'Day Sheet' }} />
      {/* Opened from the Calendar's "+ Add gig" button; not a tab. */}
      <Tabs.Screen name="add-gig" options={{ href: null, title: 'Add gig' }} />
      <Tabs.Screen name="edit-times" options={{ href: null, title: 'Edit gig' }} />
    </Tabs>
  );
}
