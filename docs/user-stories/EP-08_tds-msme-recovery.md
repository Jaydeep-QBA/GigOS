# EP-08 — TDS Reconciliation & MSME 45-Day Recovery

**Goal:** Stop TDS leakage (wrong base, wrong rate, missing from 26AS) and give Udyam-registered artists a one-click statutory recovery path.
**FRD sources:** FR-07.1 – FR-07.3, §5 `tds_ledger`, `invoices`, `users.udyam_*`.
**Prototype:** Home KPI "Overdue MSME Invoices Sec 43B(h) — 1 (₹65,000), 58 days overdue, +₹1,781 statutory interest". Invoice screen: "Expected Client TDS Deduction" selector (194J/393(1) 10%, 194C 2%, No TDS). Vault → "Udyam MSME 45-Day Recovery & ODR Pack" (statutory breach banner, principal, days, penal interest, total claimable, ODR ZIP contents list, "Preview & Export MSME ODR Filing Pack", "Send Sec 43B(h) Gentle Notice").

> **Gate:** Section labels (194J vs s.393(1) of the Income-tax Act 2025), rates and thresholds below come from the FRD and must be confirmed by the CA before release (§8.2 item 2). All of them are effective-dated configuration.

---

### US-08.01 — Expected TDS on every invoice
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-07.1 |

**Acceptance criteria**
1. For each invoice, the system suggests a TDS section and rate based on the client (TAN present, entity type) and the service type: **s.194J / s.393(1) professional 10%**, **technical 2%**, or **s.194C contract 1% (individual/HUF) / 2% (others)**. I can override the suggestion.
2. Thresholds are tracked **per client TAN per FY** from cumulative billings: 194J / 393(1) ₹50,000 a year; 194C ₹30,000 for a single payment or ₹1,00,000 in aggregate. Below the threshold, expected TDS is ₹0 ("No TDS — below threshold"). B2C clients without a TAN default to no TDS.
3. The TDS base **excludes GST** (CBDT Circular 23/2017). Example: ₹1,00,000 fee + ₹18,000 GST gives expected TDS of **₹10,000**, not ₹11,800.
4. The invoice shows "Less: expected TDS" and **net receivable**. The UPI QR amount uses the net receivable.
5. *Whether reimbursements (pure-agent and incidental) are in the TDS base needs CA confirmation (OQ-03). The default is to exclude them, matching the prototype.*

---

### US-08.02 — Check the actual credit against expected TDS
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-07.1 AC |

**Story:** As a musician paid by a corporate client, I want the app to work out from my bank credit how much TDS they deducted and flag mistakes, so that I can recover them before filing.

**Acceptance criteria**
1. **When** I log the net bank credit against an invoice (US-07.10), **then** the system calculates **implied TDS = invoice total − credit** and compares it with expected TDS. The worked examples are for invoice ₹1,00,000 + ₹18,000 GST = ₹1,18,000, expected TDS ₹10,000:
   - Credit **₹1,08,000**: implied TDS ₹10,000, status ✅ *Matches expected*.
   - Credit **₹1,06,200**: implied TDS ₹11,800, status ⚠️ *"TDS deducted on GST component — excess ₹1,800. Ask client to correct per CBDT Circular 23/2017."*
   - Credit **₹98,000**: implied TDS ₹20,000 (20% of fee), status ⚠️ *"Possible s.206AA no-PAN deduction — share PAN with client and request correction."*
   - Credit **₹90,000**: implied ₹28,000, status ⚠️ *"Short-paid ₹18,000 beyond expected TDS — treat as outstanding."*
2. *The FRD's FR-07.1 example ("₹90,000 net credit against ₹1,00,000 + ₹18,000 GST → ₹10,000 expected TDS") does not add up: ₹1,18,000 − ₹10,000 = ₹1,08,000. The corrected cases above replace it (OQ-19).*
3. Revenue is booked at the **gross** amount (to match AIS). TDS is recorded as TDS receivable in `tds_ledger` with the deductor TAN, FY, quarter, section and amount.
4. Each flag can generate an editable email or WhatsApp draft to the client's accounts team. It is sent only after I confirm.

---

### US-08.03 — TDS ledger by FY, quarter and deductor
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CA_READONLY | P0 | 1 (R1.5) | S | §5 `tds_ledger` |

**Acceptance criteria**
1. A ledger view groups TDS by FY, then quarter, then deductor TAN, showing expected, deducted, in 26AS (once imported) and reconciliation status.
2. It exports as CSV and is readable by the CA.
3. `tds_ledger` is online and web only. It is not synced to mobile offline storage (§5 policy).

---

### US-08.04 — Import Form 26AS / AIS and reconcile (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CA_READONLY | P1 | 2 | L | FR-07.2 |

**Acceptance criteria**
1. I can upload an AIS JSON or CSV, or a Form 26AS text or Excel file downloaded from the Income Tax portal or TRACES. Files are parsed in place, and no portal credentials are ever requested or stored.
2. Entries are matched to ledger rows by **deductor TAN, quarter, gross amount and TDS deposited**.
3. Unmatched or mismatched items fall into three buckets: (1) **Deducted but missing in 26AS**, which offers an auto-drafted email to the deductor asking them to file or correct the TDS return and issue Form 16A; (2) **Amount or section mismatch**; (3) **Cross-FY timing lag**, where the invoice is in one FY and the deduction in another.
4. The reconciliation status is written back to each ledger row.
5. Parsing is tested against sample files in every supported format, with any personal data anonymised.

---

### US-08.05 — Udyam eligibility check
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-07.3 |

**Acceptance criteria**
1. MSME protection applies to an invoice only if my Udyam registration date is **on or before** the contract date (or the invoice date where there is no contract) and the buyer is in India.
2. **Given** either condition fails, **then** the invoice is marked not MSME-eligible, the reason is shown, and it is excluded from MSME monitoring.
3. I can upload my Udyam certificate PDF, which is stored and hashed for use in the ODR pack.

---

### US-08.06 — 15-day and 45-day overdue monitor
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-07.3, FR-10.1 |

**Acceptance criteria**
1. For MSME-eligible invoices, the system tracks the **15-day deemed-acceptance** point and the **45-day statutory deadline** (or the agreed date if it is earlier).
2. Invoices move through *Due → Overdue (>15 d) → MSME breach (>45 d)*. A breach shows a red "STATUTORY BREACH: N DAYS OVERDUE" banner on the invoice and adds to the home KPI (US-11.01).
3. A breach notification is sent once, on the day the breach starts.

---

### US-08.07 — Statutory penal interest calculator
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-07.3 |

**Acceptance criteria**
1. Interest = principal compounded **monthly** at **3× the RBI Bank Rate**. The rate is a configurable, effective-dated parameter (default **17.25% p.a.**, so 1.4375% a month), and a rate change applies from its effective date.
2. Interest runs from the day after the appointed or agreed date until payment (or today).
3. Worked example (whole months): ₹1,00,000 overdue for exactly 2 months gives ₹1,00,000 × (1.014375² − 1) = **₹2,896** (rounded).
4. The interest schedule (one row per monthly rest) is exportable as CSV for the ODR pack.
5. *The prototype shows ₹1,781 on ₹65,000 for 58 days, which is **simple** interest (65,000 × 17.25% × 58/365), and it is unclear whether the 58 days run from invoice date or due date. How part-months are compounded and when interest starts must be confirmed by legal/CA (OQ-20).*

---

### US-08.08 — One-click MSME ODR filing pack
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | L | FR-07.3 AC |

**Story:** As an artist owed money for 58 days, I want everything I need for the MSME ODR portal in one ZIP, so that I can file without a lawyer assembling paperwork.

**Acceptance criteria**
1. For a breached invoice, "Preview & Export ODR Pack" builds a ZIP with: `01_Udyam_Certificate.pdf`, `02_Tax_Invoice_<no>.pdf`, the contract (if one exists), `03_BSA_<channel>_Proof.pdf` (hashed WhatsApp or email confirmations and delivery proof, from US-09.04), a ledger extract, `04_Sec16_Interest_Calc.csv`, and `05_Legal_Demand_Notice.pdf` (an s.15/16 demand notice).
2. A preview shows the demand notice text (to, subject, principal, interest, total claimable) before export, and I can edit the cover text.
3. The ZIP's folder and file structure maps to the document categories on `odr.msme.gov.in`. The mapping is reviewed against the live portal before release and every quarter after.
4. **Given** Udyam post-dates the invoice or the buyer is foreign, **then** export is blocked with an explanation.
5. Export is logged. The ZIP's SHA-256 is recorded.
6. The app does **not** file on the portal. The user uploads the files themselves.

---

### US-08.09 — Send a gentle s.43B(h) payment notice
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P1 | 1 (R1.5) | S | Prototype; FR-06.5 (related) |

**Acceptance criteria**
1. From a breached invoice I can send a short, polite notice by email or WhatsApp. It reminds the buyer that delayed payment to a registered micro or small enterprise is disallowed as a deduction under s.43B(h), and includes the invoice and UPI QR.
2. The text is shown for editing and sent **only after I confirm**. The message is logged on the invoice timeline and hashed in the vault.
