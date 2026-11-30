import { Stack } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useAuth } from '../../src/auth/AuthProvider';
import { colors } from '../../src/theme';

export default function AppLayout() {
  const { session } = useAuth();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Screen
        name="index"
        options={{
          title: 'Day Sheet',
          headerRight: () => (
            <Pressable onPress={() => void session.signOut()} accessibilityRole="button" accessibilityLabel="Sign out">
              <Text style={{ color: colors.textMuted, fontWeight: '600' }}>Sign out</Text>
            </Pressable>
          ),
        }}
      />
    </Stack>
  );
}
