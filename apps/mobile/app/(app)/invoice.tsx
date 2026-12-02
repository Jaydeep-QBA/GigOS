import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { todayIST, formatDateIN, formatINR } from '@stageledger/domain';
import { useAuth } from '../../src/auth/AuthProvider';
import { serverMessage, type InvoiceDetail, type PaymentLinkState, type ReminderState, type SendNowState, type UpiState } from '../../src/invoicing/api';
import { rupeesToPaise } from '../../src/band/form';
import { shareBytes } from '../../src/invoicing/share';
import { buildPayment, type PaymentForm } from '../../src/invoicing/form';
import { invoiceView, paymentLinkView, paymentOutcome, reminderView, sendNowView } from '../../src/invoicing/viewmodel';
import { colors, radius, space } from '../../src/theme';
import { Button, ErrorText, Field, Muted, Title } from '../../src/ui/kit';

/** An issued invoice: PDF to share, payments with the TDS check, and credit notes (US-07.09–07.11, 07.15, 08.02). */
export default function InvoiceScreen() {
  const { invoicing } = useAuth();
  const router = useRouter();
  const { invoiceId, workspaceId } = useLocalSearchParams<{ invoiceId: string; workspaceId?: string }>();
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const [pay, setPay] = useState<PaymentForm | null>(null);
  const [payErrors, setPayErrors] = useState<Partial<Record<keyof PaymentForm, string>>>({});
  const [credit, setCredit] = useState<{ reason: string; amount: string } | null>(null);
  const [rem, setRem] = useState<ReminderState | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendNow, setSendNow] = useState<SendNowState | null>(null);
  const [pl, setPl] = useState<PaymentLinkState | null>(null);
  const [upi, setUpi] = useState<UpiState | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await invoicing.invoice(invoiceId));
      invoicing.reminders(invoiceId).then(setRem).catch(() => setRem(null));
      invoicing.paymentLink(invoiceId).then(setPl).catch(() => setPl(null));
      invoicing.upi(invoiceId).then(setUpi).catch(() => setUpi(null));
    } catch (e) {
      setError(serverMessage(e, 'Could not load this invoice.'));
    }
  }, [invoicing, invoiceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function share() {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = await invoicing.pdf(invoiceId);
      if (!(await shareBytes(`${detail.invoice.number}.pdf`, bytes, 'application/pdf'))) setError('Sharing is not available on this device.');
    } catch (e) {
      setError(serverMessage(e, 'Could not prepare the PDF.'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleInvoiceReminders() {
    if (!rem) return;
    try {
      await invoicing.setReminders(invoiceId, !rem.enabled);
      setRem(await invoicing.reminders(invoiceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not change reminders.'));
    }
  }

  async function payLink(kind: 'CREATE' | 'SHARE') {
    setBusy(true);
    setError(null);
    try {
      const state = kind === 'CREATE' ? await invoicing.createPaymentLink(invoiceId) : pl!;
      setPl(state);
      if (state.shareText) await Share.share({ message: state.shareText });
    } catch (e) {
      setError(serverMessage(e, 'Could not get the payment link.'));
    } finally {
      setBusy(false);
    }
  }

  async function closePayLink() {
    try {
      setPl(await invoicing.cancelPaymentLink(invoiceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not cancel the payment link.'));
    }
  }

  async function openSendNow() {
    setError(null);
    try {
      setSendNow(await invoicing.sendNowState(invoiceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not prepare the reminder.'));
    }
  }

  async function confirmSendNow() {
    setBusy(true);
    setError(null);
    try {
      const r = await invoicing.sendNow(invoiceId);
      setSendNow(null);
      setNotice({ text: `Reminder sent by ${r.channel === 'WHATSAPP' ? 'WhatsApp' : 'email'}.`, tone: 'ok' });
      setRem(await invoicing.reminders(invoiceId));
    } catch (e) {
      setError(serverMessage(e, 'The reminder could not be sent.'));
    } finally {
      setBusy(false);
    }
  }

  async function allowMessages() {
    try {
      await invoicing.setReminderConsent(true);
      setRem(await invoicing.reminders(invoiceId));
    } catch (e) {
      setError(serverMessage(e, 'Could not save your choice.'));
    }
  }

  async function record() {
    if (!pay) return;
    const r = buildPayment(pay);
    if (!r.ok) return setPayErrors(r.errors);
    setPayErrors({});
    setBusy(true);
    try {
      const res = await invoicing.recordPayment(invoiceId, r.payload);
      setNotice(paymentOutcome(res));
      setPay(null);
      await load();
    } catch (e) {
      setError(serverMessage(e, 'The payment could not be recorded.'));
    } finally {
      setBusy(false);
    }
  }

  async function issueCredit() {
    if (credit === null) return;
    if (!credit.reason.trim()) return setError('Say why you are issuing a credit note.');
    const part = credit.amount.trim() ? rupeesToPaise(credit.amount) : undefined;
    if (part === null || part === 0) return setError('Enter the credit amount in rupees, or leave it empty to credit everything.');
    setError(null);
    setBusy(true);
    try {
      const cn = await invoicing.creditNote(invoiceId, { reason: credit.reason.trim(), creditTaxablePaise: part });
      setCredit(null);
      router.replace({ pathname: '/invoice', params: { invoiceId: cn.id } });
    } catch (e) {
      setError(serverMessage(e, 'The credit note could not be issued.'));
    } finally {
      setBusy(false);
    }
  }

  if (!detail) return <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl }}><ErrorText>{error}</ErrorText><Muted>Loading…</Muted></ScrollView>;
  const v = invoiceView(detail.invoice);
  const tone = v.tone === 'ok' ? colors.ok : v.tone === 'danger' ? colors.danger : v.tone === 'warn' ? colors.warn : colors.border;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.xl, gap: space.lg }} keyboardShouldPersistTaps="handled">
      <Title>{v.title}</Title>
      <Muted>{[detail.invoice.client.name, detail.invoice.gigTitle, `Issued ${formatDateIN(detail.invoice.date)}`].filter(Boolean).join(' · ')}</Muted>
      <View style={[s.card, { borderColor: tone }]}>
        <Text style={s.status}>{v.status}</Text>
        {v.rows.map((r) => (
          <View key={r.label} style={s.row}>
            <Text style={[s.text, r.strong ? s.strong : null]}>{r.label}</Text>
            <Text style={[s.text, r.strong ? s.strong : null]}>{r.value}</Text>
          </View>
        ))}
        {detail.invoice.kind !== 'CREDIT_NOTE' ? <Muted>Due {formatDateIN(detail.invoice.dueDate)}</Muted> : null}
        {detail.invoice.reason ? <Muted>Reason: {detail.invoice.reason}</Muted> : null}
        {v.overdueLine ? <Text style={{ color: tone, fontWeight: '700' }}>{v.overdueLine}</Text> : null}
      </View>
      {notice ? <Text style={{ color: notice.tone === 'ok' ? colors.ok : colors.warn }}>{notice.text}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Share PDF" onPress={share} busy={busy} />
      {upi?.available && upi.qrDataUrl ? (
        <View style={[s.card, { alignItems: 'center' }]}>
          <Text style={s.status}>Ask the client to scan</Text>
          <Image source={{ uri: upi.qrDataUrl }} style={{ width: 200, height: 200 }} accessibilityLabel="UPI QR code for the amount still owed" />
          <Muted>{`${formatINR(upi.amountPaise)} to ${upi.vpa}. No fee.`}</Muted>
        </View>
      ) : null}
      {pl && detail.invoice.kind !== 'CREDIT_NOTE' ? <PayLinkRow state={pl} busy={busy} onPress={payLink} onCancel={closePayLink} /> : null}
      {detail.invoice.overdue?.state === 'MSME_BREACH' ? <Button title="Send a gentle reminder (s.43B(h))" secondary onPress={() => router.push({ pathname: '/notice', params: { invoiceId } })} /> : null}
      {detail.invoice.overdue?.state === 'MSME_BREACH' ? <Button title="Recover under MSME law (ODR pack)" onPress={() => router.push({ pathname: '/odr', params: { invoiceId, workspaceId: workspaceId ?? '' } })} /> : null}

      {detail.payments.length ? (
        <View style={s.card}>
          <Text style={s.status}>Payments</Text>
          {detail.payments.map((p) => (
            <Muted key={p.id}>{`${formatDateIN(p.receivedOn)} · ${formatINR(p.creditPaise)}${p.tdsPaise ? ` + TDS ${formatINR(p.tdsPaise)}` : ''}${p.utr ? ` · ${p.utr}` : ''}`}</Muted>
          ))}
        </View>
      ) : null}

      {rem && detail.invoice.kind !== 'CREDIT_NOTE' ? <RemindersCard state={rem} live={v.canRecordPayment} onToggle={toggleInvoiceReminders} onAllow={allowMessages} onSendNow={openSendNow} sendNow={sendNow} onConfirm={confirmSendNow} onCancel={() => setSendNow(null)} busy={busy} /> : null}

      {v.canRecordPayment && !pay ? <Button title="Record a payment" secondary onPress={() => setPay({ credit: '', tds: '', dateInput: '', utr: '' })} /> : null}
      {pay ? (
        <View style={{ gap: space.md }}>
          <Field label="Amount that reached your bank (₹)" keyboardType="decimal-pad" value={pay.credit} onChangeText={(x) => setPay({ ...pay, credit: x })} error={payErrors.credit} />
          <Muted>If the client deducted TDS, we work it out for you when this clears the invoice.</Muted>
          <Field label="TDS deducted (₹, optional)" keyboardType="decimal-pad" value={pay.tds} onChangeText={(x) => setPay({ ...pay, tds: x })} error={payErrors.tds} />
          <Field label="Date received" placeholder={formatDateIN(todayIST())} value={pay.dateInput} onChangeText={(x) => setPay({ ...pay, dateInput: x })} error={payErrors.dateInput} />
          <Field label="UTR / reference (optional)" autoCapitalize="characters" value={pay.utr} onChangeText={(x) => setPay({ ...pay, utr: x })} error={payErrors.utr} />
          <Button title="Save payment" onPress={record} busy={busy} />
          <Button title="Cancel" secondary onPress={() => setPay(null)} />
        </View>
      ) : null}

      {v.canCredit && credit === null ? <Button title="Issue a credit note" secondary onPress={() => setCredit({ reason: '', amount: '' })} /> : null}
      {credit !== null ? (
        <View style={{ gap: space.md }}>
          <Muted>A credit note reduces what the client owes. GST is credited in proportion.</Muted>
          <Field label="Reason" value={credit.reason} onChangeText={(x) => setCredit({ ...credit, reason: x })} />
          <Field label="Amount before GST (₹) — empty credits everything" keyboardType="decimal-pad" value={credit.amount} onChangeText={(x) => setCredit({ ...credit, amount: x })} />
          <Button title="Issue credit note" onPress={issueCredit} busy={busy} />
          <Button title="Cancel" secondary onPress={() => setCredit(null)} />
        </View>
      ) : null}
    </ScrollView>
  );
}

function PayLinkRow({ state, busy, onPress, onCancel }: { state: PaymentLinkState; busy: boolean; onPress(kind: 'CREATE' | 'SHARE'): void; onCancel(): void }) {
  const v = paymentLinkView(state);
  if (!v.action && !v.line) return null;
  return (
    <View style={{ gap: space.sm }}>
      {v.action ? <Button title={v.action.title} secondary onPress={() => onPress(v.action!.kind)} busy={busy} /> : null}
      {v.line ? <Muted>{v.line}</Muted> : null}
      {v.feeLine && v.action?.kind === 'CREATE' ? <Muted>{v.feeLine}</Muted> : null}
      {v.canCancel ? <Button title="Cancel payment link" secondary onPress={onCancel} /> : null}
    </View>
  );
}

function RemindersCard({ state, live, onToggle, onAllow, onSendNow, sendNow, onConfirm, onCancel, busy }: { state: ReminderState; live: boolean; onToggle(): void; onAllow(): void; onSendNow(): void; sendNow: SendNowState | null; onConfirm(): void; onCancel(): void; busy: boolean }) {
  const v = reminderView(state, live);
  const sn = sendNow ? sendNowView(sendNow) : null;
  const tone = (t: string) => (t === 'ok' ? colors.ok : t === 'danger' ? colors.danger : t === 'warn' ? colors.warn : colors.textMuted);
  return (
    <View style={s.card}>
      <Text style={s.status}>Payment reminders to the client</Text>
      {v.banner ? <Text style={{ color: v.banner.tone === 'warn' ? colors.warn : colors.textMuted }}>{v.banner.text}</Text> : null}
      {v.banner?.action === 'ALLOW_MESSAGES' ? <Button title="Allow messages to my clients" secondary onPress={onAllow} /> : null}
      {v.rows.map((r) => (
        <View key={r.label} style={{ gap: 2 }}>
          <View style={s.row}>
            <Text style={s.text}>{r.label} · {r.when}</Text>
            <Text style={{ color: tone(r.tone), fontSize: 13, fontWeight: '700' }}>{r.status}</Text>
          </View>
          {r.delivery ? <Muted>{r.delivery}</Muted> : null}
          {r.note ? <Muted>{r.note}</Muted> : null}
        </View>
      ))}
      {live && !sn ? <Button title="Send reminder now" secondary onPress={onSendNow} /> : null}
      {sn?.reason ? <Text style={{ color: colors.warn }}>{sn.reason}</Text> : null}
      {sn?.confirm ? (
        <View style={{ gap: space.sm }}>
          <Text style={s.text}>{sn.confirm.heading}</Text>
          <Muted>{sn.confirm.text}</Muted>
          <Button title={sn.confirm.button} onPress={onConfirm} busy={busy} />
        </View>
      ) : null}
      {sn ? <Button title="Cancel" secondary onPress={onCancel} /> : null}
      {live ? <Button title={v.invoiceSwitch} secondary onPress={onToggle} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  status: { color: colors.textMuted, fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  text: { color: colors.text, fontSize: 14 },
  strong: { fontWeight: '800', fontSize: 16 },
});
