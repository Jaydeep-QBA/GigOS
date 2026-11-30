import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ApiError } from '../../src/auth/api';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage, T } from '../../src/auth/strings';
import { isValidOtp, resendCountdown } from '../../src/auth/validation';
import { Button, ErrorText, Field, Muted, Screen, Title } from '../../src/ui/kit';

export default function OtpScreen() {
  const { api, session, lang } = useAuth();
  const t = T[lang];
  const router = useRouter();
  const params = useLocalSearchParams<{ phone: string; channel: string; sentAt: string }>();
  const phone = params.phone ?? '';
  const [channel, setChannel] = useState(params.channel ?? 'WHATSAPP');
  const [sentAt, setSentAt] = useState(Number(params.sentAt) || Date.now());
  const [now, setNow] = useState(Date.now());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const wait = resendCountdown(sentAt, now);

  async function verify(value = code) {
    if (!isValidOtp(value) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.verifyOtp(phone, value);
      if (r.status === 'SIGNED_IN') await session.accept(r); // the route guard moves the user into the app
      else router.replace({ pathname: '/signup', params: { signupToken: r.signupToken } });
    } catch (e) {
      setError(errorMessage(e instanceof ApiError ? e.code : 'UNKNOWN', lang));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    try {
      const r = await api.requestOtp(phone);
      setChannel(r.channel);
      setSentAt(Date.now());
      setNow(Date.now());
    } catch (e) {
      setError(errorMessage(e instanceof ApiError ? e.code : 'UNKNOWN', lang));
    }
  }

  return (
    <Screen>
      <Title>{t.verify}</Title>
      <Muted>
        {channel === 'SMS' ? t.codeSentSms : t.codeSentWhatsapp} · +91 {phone}
      </Muted>
      <Field
        label={t.codeLabel}
        value={code}
        onChangeText={(v) => {
          const d = v.replace(/\D/g, '').slice(0, 6);
          setCode(d);
          setError(null);
          if (d.length === 6) void verify(d); // auto-submit when the last digit is typed
        }}
        keyboardType="number-pad"
        autoComplete="sms-otp"
        textContentType="oneTimeCode"
        maxLength={6}
        autoFocus
      />
      <ErrorText>{error}</ErrorText>
      <Button title={t.verify} onPress={() => verify()} busy={busy} disabled={!isValidOtp(code)} />
      <Button title={wait > 0 ? t.resendIn(wait) : t.resend} onPress={resend} disabled={wait > 0} secondary />
      <Button title={t.changeNumber} onPress={() => router.back()} secondary />
    </Screen>
  );
}
