import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { colors, radius, space } from '../theme';

export function Screen({ children }: { children: ReactNode }) {
  return <View style={s.screen}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={s.title}>{children}</Text>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text style={s.muted}>{children}</Text>;
}

export function ErrorText({ children }: { children?: string | null }) {
  return children ? (
    <Text style={s.error} accessibilityRole="alert">
      {children}
    </Text>
  ) : null;
}

export function Field({ label, error, ...props }: TextInputProps & { label: string; error?: string | null }) {
  return (
    <View style={{ gap: space.xs }}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.textMuted}
        style={[s.input, error ? { borderColor: colors.danger } : null]}
        accessibilityLabel={label}
        {...props}
      />
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

export function Button({ title, onPress, disabled, busy, secondary }: { title: string; onPress(): void; disabled?: boolean; busy?: boolean; secondary?: boolean }) {
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={[s.button, secondary ? s.buttonSecondary : null, off ? { opacity: 0.45 } : null]}
    >
      {busy ? <ActivityIndicator color={colors.text} /> : <Text style={s.buttonText}>{title}</Text>}
    </Pressable>
  );
}

/** A consent row: switch-like checkbox, never pre-ticked. */
export function Toggle({ label, description, required, requiredLabel, value, onChange }: { label: string; description: string; required?: boolean; requiredLabel: string; value: boolean; onChange(v: boolean): void }) {
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="checkbox" accessibilityState={{ checked: value }} style={s.toggle}>
      <View style={[s.box, value ? { backgroundColor: colors.accent, borderColor: colors.accent } : null]}>
        {value ? <Text style={s.tick}>✓</Text> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.toggleTitle}>
          {label}
          {required ? <Text style={s.req}>  {requiredLabel}</Text> : null}
        </Text>
        <Text style={s.muted}>{description}</Text>
      </View>
    </Pressable>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange(v: T): void }) {
  return (
    <View style={s.segmented}>
      {options.map((o) => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="button" accessibilityState={{ selected: o.value === value }} style={[s.seg, o.value === value ? s.segOn : null]}>
          <Text style={s.segText}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: space.xl, gap: space.lg, justifyContent: 'center' },
  title: { color: colors.text, fontSize: 26, fontWeight: '800' },
  muted: { color: colors.textMuted, fontSize: 13, lineHeight: 18 },
  error: { color: colors.danger, fontSize: 13 },
  label: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  input: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, color: colors.text, fontSize: 18, paddingHorizontal: space.lg, paddingVertical: space.md },
  button: { backgroundColor: colors.accent, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center', minHeight: 48, justifyContent: 'center' },
  buttonSecondary: { backgroundColor: colors.surfaceElevated },
  buttonText: { color: colors.text, fontSize: 16, fontWeight: '700' },
  toggle: { flexDirection: 'row', gap: space.md, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: space.md, minHeight: 56 },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  tick: { color: colors.text, fontWeight: '900' },
  toggleTitle: { color: colors.text, fontSize: 15, fontWeight: '600' },
  req: { color: colors.warn, fontSize: 11, fontWeight: '800' },
  segmented: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radius.md, padding: 4, gap: 4 },
  seg: { flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 8 },
  segOn: { backgroundColor: colors.accent },
  segText: { color: colors.text, fontWeight: '700' },
});

/** A wrapping row of choices, for lists too long for a segmented control (e.g. expense categories). */
export function Chips<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange(v: T): void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((o) => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="button" accessibilityState={{ selected: o.value === value }} style={[chip.base, o.value === value ? chip.on : null]}>
          <Text style={chip.text}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const chip = StyleSheet.create({
  base: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1 },
  on: { backgroundColor: colors.accent, borderColor: colors.accent },
  text: { color: colors.text, fontWeight: '700', fontSize: 13 },
});
