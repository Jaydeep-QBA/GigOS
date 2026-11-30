'use client';
import { useMemo, useState } from 'react';
import { checkGstin, computeInvoiceTax, formatINR, rupees, SAC, stateName, type ReimbursementTreatment } from '@stageledger/domain';

const STATES = ['27', '29', '30', '07'];
const num = (v: string) => Math.max(0, Number(v) || 0);

export default function TaxCheck() {
  const [fee, setFee] = useState('125000');
  const [reimb, setReimb] = useState('18400');
  const [treatment, setTreatment] = useState<ReimbursementTreatment>('PURE_AGENT_RULE33');
  const [supplierState, setSupplierState] = useState('29');
  const [status, setStatus] = useState<'REGULAR' | 'UNREGISTERED' | 'COMPOSITION'>('REGULAR');
  const [venue, setVenue] = useState('27');
  const [clientGstin, setClientGstin] = useState('');
  const [folk, setFolk] = useState(false);

  const r = useMemo(
    () =>
      computeInvoiceTax({
        supplier: { stateCode: supplierState, gstStatus: status },
        recipient: { gstin: clientGstin || null },
        venueStateCode: venue,
        lines: [{ description: 'Live musical performance fee', sac: SAC.LIVE_PERFORMANCE, amount: rupees(num(fee)), folkClassical: folk, notBrandAmbassador: true }],
        reimbursements: num(reimb) > 0 ? [{ description: 'Travel recovery', amount: rupees(num(reimb)), treatment }] : [],
      }),
    [fee, reimb, treatment, supplierState, status, venue, clientGstin, folk],
  );
  const g = clientGstin ? checkGstin(clientGstin) : null;
  const field = 'w-full rounded-lg bg-slate-800 px-3 py-2';

  return (
    <main className="mx-auto grid max-w-5xl gap-6 p-8 md:grid-cols-2">
      <section className="space-y-3">
        <h1 className="text-2xl font-extrabold">GST invoice calculator</h1>
        <p className="text-sm text-slate-400">Same engine the app uses (packages/domain). Rules are pending CA sign-off.</p>
        <label className="block text-sm">Performance fee (₹)<input className={field} value={fee} onChange={(e) => setFee(e.target.value)} /></label>
        <label className="block text-sm">Reimbursement (₹)<input className={field} value={reimb} onChange={(e) => setReimb(e.target.value)} /></label>
        <label className="block text-sm">Reimbursement treatment
          <select className={field} value={treatment} onChange={(e) => setTreatment(e.target.value as ReimbursementTreatment)}>
            <option value="PURE_AGENT_RULE33">Pure agent (Rule 33)</option>
            <option value="INCIDENTAL_TAXABLE">Incidental, taxable (s.15(2)(c))</option>
          </select>
        </label>
        <label className="block text-sm">Supplier GST status
          <select className={field} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="REGULAR">Regular</option><option value="UNREGISTERED">Unregistered</option><option value="COMPOSITION">Composition</option>
          </select>
        </label>
        <label className="block text-sm">Supplier state
          <select className={field} value={supplierState} onChange={(e) => setSupplierState(e.target.value)}>{STATES.map((s) => <option key={s} value={s}>{stateName(s)}</option>)}</select>
        </label>
        <label className="block text-sm">Event venue state
          <select className={field} value={venue} onChange={(e) => setVenue(e.target.value)}>{STATES.map((s) => <option key={s} value={s}>{stateName(s)}</option>)}</select>
        </label>
        <label className="block text-sm">Client GSTIN (blank = unregistered B2C)
          <input className={field} value={clientGstin} onChange={(e) => setClientGstin(e.target.value.toUpperCase())} />
          {g && !g.valid && <span className="text-xs text-rose-400">Invalid GSTIN ({g.reason}) — treated as B2C</span>}
        </label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={folk} onChange={(e) => setFolk(e.target.checked)} />Folk / classical performance</label>
      </section>
      <section className="space-y-2 rounded-2xl bg-slate-900 p-6">
        <h2 className="text-lg font-bold">{r.documentTitle.replace('_', ' ')}</h2>
        <p className="text-sm text-slate-400">Place of supply: {stateName(r.placeOfSupply.stateCode)} ({r.placeOfSupply.basis === 'B2B_RECIPIENT_STATE' ? 'B2B, recipient state' : 'B2C, venue state'}) · {r.supplyType === 'INTRA_STATE' ? 'CGST + SGST' : 'IGST'}</p>
        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt>Taxable value</dt><dd className="text-right">{formatINR(r.taxableValue)}</dd>
          <dt>CGST 9%</dt><dd className="text-right">{formatINR(r.cgst)}</dd>
          <dt>SGST 9%</dt><dd className="text-right">{formatINR(r.sgst)}</dd>
          <dt>IGST 18%</dt><dd className="text-right">{formatINR(r.igst)}</dd>
          <dt>Pure-agent reimbursement</dt><dd className="text-right">{formatINR(r.pureAgentTotal)}</dd>
          <dt className="font-bold">Gross total</dt><dd className="text-right font-bold">{formatINR(r.grossTotal)}</dd>
        </dl>
        {r.lines.map((l, i) => <p key={i} className="text-xs text-emerald-400">{l.exemptionNote}</p>)}
        {r.notes.map((n, i) => <p key={i} className="text-xs text-amber-400">{n}</p>)}
      </section>
    </main>
  );
}
