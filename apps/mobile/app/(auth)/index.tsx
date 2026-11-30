import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage, T } from '../../src/auth/strings';
import { indianMobileDigits } from '../../src/auth/validation';
import { Button, ErrorText, Field, Muted, Screen, Segmented, Title } from '../../src/ui/kit';

export default function PhoneScreen() {
  const { api, lang, setLang } = useAuth();
  const t = T[lang];
  const router = useRouter();
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const digits = indianMobileDigits(phone);

  async function send() {
    if (!digits) return setError(errorMessage('INVALID_PHONE', lang));
    setBusy(true);
    setError(null);
    try {
      const r = await api.requestOtp(digits);
      router.push({ pathname: '/otp', params: { phone: digits, channel: r.channel, sentAt: String(Date.now()) } });
    } catch (e) {
      setError(errorMessage(e instanceof ApiError ? e.code : 'UNKNOWN', lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Segmented
        value={lang}
        onChange={setLang}
        options={[
          { value: 'en', label: 'English' },
          { value: 'hi', label: 'हिन्दी' },
        ]}
      />
      <Title>StageLedger</Title>
      <Muted>{t.welcome}</Muted>
      <Field
        label={t.phoneLabel}
        placeholder={t.phoneHint}
        value={phone}
        onChangeText={(v) => {
          setPhone(v);
          setError(null);
        }}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        maxLength={18}
        onSubmitEditing={send}
      />
      <ErrorText>{error}</ErrorText>
      <Button title={t.sendCode} onPress={send} busy={busy} disabled={!digits} />
    </Screen>
  );
}
