import { todayIST } from '@stageledger/domain';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ApiError, type ConsentNotice } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage, T } from '../../src/auth/strings';
import { canSubmitSignup, checkDob } from '../../src/auth/validation';
import { colors, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Segmented, Title, Toggle } from '../../src/ui/kit';

export default function SignupScreen() {
  const { api, session, lang, setLang } = useAuth();
  const t = T[lang];
  const { signupToken } = useLocalSearchParams<{ signupToken: string }>();
  const [notice, setNotice] = useState<ConsentNotice | null>(null);
  const [stageName, setStageName] = useState('');
  const [dobInput, setDobInput] = useState('');
  const [dobTouched, setDobTouched] = useState(false);
  // Nothing is pre-ticked (DPDP): every purpose starts false.
  const [consents, setConsents] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayIST();

  useEffect(() => {
    let live = true;
    api.notice(lang).then((n) => live && setNotice(n)).catch((e) => live && setError(errorMessage(e instanceof ApiError ? e.code : 'UNKNOWN', lang)));
    return () => {
      live = false;
    };
  }, [api, lang]);

  const required = notice?.purposes.filter((p) => p.required).map((p) => p.code) ?? ['CORE_ACCOUNT'];
  const dob = checkDob(dobInput, today);
  const dobError = !dobTouched || dob.ok ? null : dob.reason === 'UNDER_18' ? t.under18 : dob.reason === 'FUTURE' ? t.dobFuture : t.dobFormat;
  const canSubmit = !!notice && canSubmitSignup({ dobInput, consents }, today, required);

  async function submit() {
    if (!dob.ok || !canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const tokens = await api.signup({ signupToken: signupToken ?? '', dob: dob.iso, stageName: stageName.trim() || undefined, language: lang, consents });
      await session.accept(tokens); // the route guard moves the user into the app
    } catch (e) {
      setError(errorMessage(e instanceof ApiError ? e.code : 'UNKNOWN', lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>{t.createAccount}</Title>
      <Segmented
        value={lang}
        onChange={setLang}
        options={[
          { value: 'en', label: 'English' },
          { value: 'hi', label: 'हिन्दी' },
        ]}
      />
      <Field label={t.stageName} value={stageName} onChangeText={setStageName} autoCapitalize="words" maxLength={100} />
      <Field
        label={t.dob}
        placeholder="DD/MM/YYYY"
        value={dobInput}
        onChangeText={setDobInput}
        onBlur={() => setDobTouched(true)}
        keyboardType="numbers-and-punctuation"
        maxLength={10}
        error={dobError}
      />

      <View style={{ gap: space.sm }}>
        <Title>{t.consentHeading}</Title>
        <Muted>{t.consentIntro}</Muted>
        {notice?.purposes.map((p) => (
          <Toggle
            key={p.code}
            label={p.title}
            description={p.description}
            required={p.required}
            requiredLabel={t.required}
            value={consents[p.code] === true}
            onChange={(v) => setConsents((c) => ({ ...c, [p.code]: v }))}
          />
        ))}
        {!!notice && consents[required[0] ?? ''] !== true ? <Muted>{t.needCore}</Muted> : null}
      </View>

      <ErrorText>{error}</ErrorText>
      <Button title={t.continue} onPress={submit} busy={busy} disabled={!canSubmit} />
    </ScrollView>
  );
}
