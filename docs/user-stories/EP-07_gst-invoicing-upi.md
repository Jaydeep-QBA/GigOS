# EP-07 — Indian Tax-Compliant Invoicing & Zero-MDR Collection

**Goal:** Produce invoices that are correct for GST status, SAC, folk/classical exemption, IGST place of supply, Rule 33 pure-agent reimbursements and expected TDS, and get paid by bank-to-bank UPI at ₹0 gateway fee.
**FRD sources:** FR-06.1 – FR-06.5, FR-04.4, §5 `users`, `clients_promoters`, `invoices`, §6 Payments row, §8.2 item 2 (**CA sign-off gate**).
**Prototype:** "GST, Rule 33 & UPI QR": GST registration toggle with the FY turnover meter (₹17,40,000 / ₹20,00,000, 87%), Notif. 10/2017-IT banner, fee input, SAC selector, Client State & GSTIN selector, Venue State selector, the Rule 33 Pure Agent wizard (3 checkboxes, status badge), the Expected TDS selector, and the live A4 invoice preview with POS badge, line items, UPI QR, MDR saving, totals, MSME clause and NEFT details.

> **Gate:** No invoice PDF template or tax rule in this epic is locked until a practicing Indian CA has signed off the GST/IGST/Rule 33/TDS matrix (§8.2 item 2). Every rule below is implemented as **data-driven configuration with effective dates**, not hard-coded constants.

**Reference example (prototype defaults)**: supplier Arjun Mehta, Karnataka (29), registered. Client Percept Live, Maharashtra (27), B2B. Fee ₹1,25,000 (SAC 999631). Reimbursement ₹18,400.
| Line | Pure agent (all 3 checks ✔) | Not pure agent |
|---|---|---|
| Taxable value | ₹1,25,000 | ₹1,43,400 |
| IGST 18% (POS MH ≠ KA) | ₹22,500 | ₹25,812 |
| Pure-agent reimbursement (outside taxable value) | ₹18,400 | — |
| **Gross invoice total** | **₹1,65,900** | **₹1,69,212** |
| Less expected TDS 10% on pre-GST fee | ₹12,500 | ₹12,500 *(base to confirm, OQ-03)* |
| **Net bank receivable** | **₹1,53,400** | **₹1,56,712** |

---

### US-07.01 — My tax and payment profile
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-06.1, §5 `users` |

**Acceptance criteria**
1. I can store: legal name, trade name, address, **home state** (GST state code), GST status (`UNREGISTERED`, `REGULAR`, `COMPOSITION`), **PAN**, **GSTIN**, Udyam number and registration date, UPI VPA, and bank account plus IFSC (for NEFT/RTGS).
2. GSTIN is validated for format and check digit. Its first two digits must match the home state code, and characters 3–12 must equal the PAN. A mismatch blocks saving.
3. PAN, bank account and Udyam number are KMS-encrypted (US-00.10) and masked in the UI (for example `A/C ••••2011`) except on the invoice PDF.
4. Choosing `COMPOSITION` shows a notice that composition dealers can't charge GST and must issue a Bill of Supply, and invoices follow that rule. *Composition for services needs CA confirmation (OQ-01).*

---

### US-07.02 — GST registration threshold guardian
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-06.1 |

**Story:** As an unregistered musician doing inter-state shows, I want to see how close I am to the GST registration threshold, so that I register in time and never under-charge.

**Acceptance criteria**
1. The system tracks **PAN-wide FY aggregate turnover** (1 April – 31 March) across all my workspaces, including taxable, exempt folk/classical and export gigs, using invoice values excluding GST and excluding pure-agent reimbursements.
2. The threshold is **₹20,00,000**, or **₹10,00,000** when the home state is Manipur, Mizoram, Nagaland or Tripura.
3. A meter shows turnover against the threshold ("₹17,40,000 / ₹20,00,000 (87%)").
4. **Given** I am unregistered, **then** a banner explains the Notification 10/2017-IT inter-state services exemption from compulsory registration below the threshold.
5. Warnings fire at **80%** (₹16,00,000 or ₹8,00,000) and **95%** (₹19,00,000 or ₹9,50,000) by push, in-app and on WhatsApp, once per threshold per FY.
6. **Given** issuing an invoice would take turnover past 100% while I am unregistered, **then** I am warned before issuing, with guidance to register and talk to my CA.
7. The invoice template switches automatically: **"Invoice"** (no GST) for unregistered, **"Tax Invoice"** (with GSTIN and SAC) for registered regular suppliers. *The prototype shows "Bill of Supply / Invoice" for unregistered. The correct title for each status, including exempt supplies by registered persons, needs CA sign-off (OQ-01).*

---

### US-07.03 — Client and promoter records with tax identity
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | §5 `clients_promoters` |

**Acceptance criteria**
1. A client record holds: legal entity name, contact name, phone, email, billing address, GSTIN, registered state, TAN, PAN, and a B2B flag. The B2B flag is set automatically from a valid GSTIN.
2. GSTIN is validated as in US-07.01, and its state code fills in the registered state.
3. Clients are created automatically, as drafts, from approved inbox items and Drive imports, and can be merged if duplicated.
4. `avg_days_to_pay` is calculated from payment history (used in US-11.04).

---

### US-07.04 — SAC defaults and folk/classical exemption
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-06.2 |

**Acceptance criteria**
1. Default SACs by gig category: **999631** (live performances and studio sessions, 18%), **999632 / 999633** (composition, 18%), **999293** (teaching, 18%). They can be overridden per line.
2. A gig can carry a **Folk/Classical Art Form** toggle plus a `not_brand_ambassador` confirmation.
3. **Given** the toggle is on, `not_brand_ambassador = true`, and the fee is **≤ ₹1,50,000** for that performance, **then** GST is **Nil** and the invoice cites Notification 12/2017-CT(R). Otherwise 18% applies, with a note explaining why ("Classical fee exceeds ₹1,50,000 cap", or "Brand-ambassador engagement").
4. Exempt turnover still counts toward the registration threshold (US-07.02 AC-1).

---

### US-07.05 — Place of supply and GST split engine (IGST s.12(7))
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform | P0 | 1 (R1.5) | L | FR-06.2 |

**Acceptance criteria**
1. POS rule: if the client has a GSTIN (B2B), **POS = client's registered state**. If the client is unregistered (B2C), **POS = event venue state**.
2. If POS equals the supplier's state, the tax is **CGST 9% + SGST/UTGST 9%**. Otherwise it is **IGST 18%**.
3. The invoice shows a POS badge (for example "POS: Maharashtra (27) — IGST Sec 12(7) B2B").
4. The engine is a pure function with a **unit-test matrix that must pass 100%**, including at least:

| # | Supplier state | Venue | Client | Fee / type | Expected |
|---|---|---|---|---|---|
| 1 | Maharashtra | Goa | Delhi B2B | ₹1,00,000 commercial | IGST 18%, POS Delhi (07) |
| 2 | Maharashtra | Goa | B2C | ₹1,00,000 commercial | IGST 18%, POS Goa (30) |
| 3 | Maharashtra | Goa | Maharashtra B2B | ₹1,00,000 commercial | CGST 9% + SGST 9%, POS MH (27) |
| 4 | Maharashtra | Pune (MH) | B2C | ₹1,00,000 commercial | CGST 9% + SGST 9%, POS MH |
| 5 | Karnataka | Pune (MH) | Maharashtra B2B | ₹1,25,000 commercial | IGST ₹22,500 |
| 6 | Karnataka | Bengaluru | Karnataka B2B | ₹1,25,000 commercial | CGST ₹11,250 + SGST ₹11,250 |
| 7 | any | any | any | ₹1,40,000 classical, not brand ambassador | Nil GST |
| 8 | any | any | any | ₹1,50,000 classical, not brand ambassador | Nil GST (boundary) |
| 9 | any | any | any | ₹1,60,000 classical | 18% GST |
| 10 | any | any | any | ₹1,00,000 classical, brand ambassador | 18% GST |
| 11 | Unregistered supplier | any | any | any | No GST lines |

5. Tax is computed in paise. Rounding (per line or per invoice, to the rupee) follows one documented rule approved by the CA.

---

### US-07.06 — Rule 33 pure-agent wizard for reimbursements
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-06.3 |

**Story:** As a musician recovering flights I booked for the client, I want a clear check of whether the reimbursement can stay outside GST, so that I don't wrongly charge or skip 18%.

**Acceptance criteria**
1. For each reimbursable expense on an invoice, the wizard asks three questions: (1) Was there **prior written authorisation** from the client to incur it on their behalf? (requires an attached evidence item: email, WhatsApp or contract clause, stored as `prior_auth_evidence_id`) (2) Is the third-party bill in the **client's legal name and GSTIN**? (3) Is the **exact cost** recovered with **zero markup**?
2. **Given** all three are YES, **then** the expense is a **Pure Agent disbursement** (`PURE_AGENT_RULE33`), shown on its own line marked "Excluded from GST (Rule 33)", and kept out of taxable value.
3. **Given** any answer is NO, **then** it is a **taxable incidental expense** under s.15(2)(c) at 18%, added to the taxable value, and the status badge says why.
4. The client GSTIN on the bill, as extracted by OCR, is compared with the client record. A mismatch automatically answers "No" to question 2 and shows a warning.
5. With the reference example, the totals in the table at the top of this file are reproduced exactly.

---

### US-07.07 — Generate a compliant invoice PDF
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | L | FR-06.3, FR-06.4, NFR-07 |

**Acceptance criteria**
1. Invoice numbers run in a gap-free consecutive series per GSTIN (or per PAN when unregistered) per FY, are at most 16 characters, and use a configurable prefix (for example `INV-2026-27/048`). Numbers are allocated by the server. An invoice drafted offline gets its number when it syncs.
2. The PDF contains everything a tax invoice needs: supplier name, address, GSTIN or "Unregistered", PAN, invoice number and date, recipient name, address and GSTIN, POS, SAC per line, taxable value, the tax rate and amount for each tax, **a separate pure-agent section**, gross total, total in words, Udyam number and MSME term (US-07.11), payment block (US-07.09), and an expected TDS note (US-08.01).
3. The PDF is **under 500 KB** and can be shared to WhatsApp and email with one tap.
4. Once issued, an invoice is immutable. Corrections are made only by credit or debit note (US-07.15).
5. Each issued PDF's SHA-256 hash is recorded in the evidence vault.
6. Invoices are hidden from `ROLE_CREW` and read-only for `ROLE_CA_READONLY`.

---

### US-07.08 — Advance and balance milestone invoices
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-06.4 |

**Acceptance criteria**
1. For a gig I can issue an **Advance** invoice for a percentage or fixed amount (default 50%), then a **Balance** invoice, both linked to the same gig (`invoice_type` ADVANCE, BALANCE or FULL).
2. The balance invoice equals the total contract value minus amounts already invoiced as advance, plus reimbursements added under US-05.08.
3. GST and TDS are computed on each milestone invoice separately.
4. The gig shows invoiced, received and outstanding amounts for each milestone.

---

### US-07.09 — Direct UPI QR, tappable link and bank details
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, GUEST_PROMOTER (view) | P0 | 1 (R1.5) | M | FR-06.4, §6 Payments row |

**Acceptance criteria**
1. Each invoice carries an **amount-locked** UPI QR encoding `upi://pay?pa=<VPA>&pn=<Name>&am=<net receivable>&cu=INR&tn=<invoice no>`. It also shows the VPA in text and a **tappable `upi://` link** for mobile viewers.
2. Scanning the QR in GPay, PhonePe or Paytm fills in the exact amount and the invoice number as the note. This is verified manually on all three apps for each release.
3. NEFT/RTGS details (account name, number, IFSC) are always printed.
4. **Given** the net receivable is **more than ₹1,00,000** (configurable UPI cap), **then** NEFT/RTGS is shown as the main payment method. *The prototype shows a QR for ₹1,53,400, which goes against the FRD. Proposal: hide the QR above the cap by default, with an option to show it (OQ-10).*
5. A line shows the saving against a gateway, `net × 2.36%` (₹1,53,400 gives "Saves ₹3,620 vs 2.36% payment gateway").
6. No KYC or payment-aggregator onboarding is needed, because the QR pays straight into the artist's own VPA.

---

### US-07.10 — Record payment and reconcile
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | §6 Payments row (UTR parsing), FR-07.1 |

**Acceptance criteria**
1. Plain UPI QR payments have no webhook, so I record payments in one of two ways: (a) manually, with amount, date and UTR, or (b) by forwarding the UPI or bank success screenshot to the bot. That creates a `PAYMENT_PROOF` draft (amount, UTR, date, payer) that I approve.
2. Each payment is matched to an invoice. Partial payments are supported, and the status moves `ISSUED → PARTIALLY_PAID → PAID`.
3. Logging the net bank credit starts the TDS check in US-08.02.
4. Marking an invoice PAID stops all reminders (US-07.13) and triggers the band split calculation (US-06.06).

---

### US-07.11 — MSME / Udyam terms on invoices
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-06.4, FR-07.3 |

**Acceptance criteria**
1. **Given** I have a Udyam number whose registration date is **before** the contract or invoice date, **then** the invoice prints the Udyam number and the clause "MSMED Act 2006 s.15/16: payment due within 45 days; delays attract compound interest at 3× RBI Bank Rate", and `msme_eligible = true`.
2. The default due date is the earlier of the agreed credit term and **45 days**. When there is no written term, it is **15 days**. Example: invoice dated 30 Nov 2026 with 45-day terms is due **14 Jan 2027**.
3. **Given** the Udyam date is **after** the invoice date, or the buyer is foreign, **then** the MSME clause is left off and a warning explains why.

---

### US-07.12 — Invoice register and GSTR-1 export for my CA
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CA_READONLY | P0 | 1 (R1.5) | M | FR-06.3 AC, §3 ROLE_CA_READONLY |

**Acceptance criteria**
1. The invoice register lists all invoices for a period, filterable by B2B or B2C, SAC, POS and status, and shows a breakdown of taxable value, each tax and pure-agent amount.
2. **GSTR-1 CSV export** follows the GST offline tool sections: B2B, B2CL, B2CS, Nil/Exempt (Table 8), HSN/SAC summary (Table 12) and Documents issued (Table 13). The B2CL value threshold is configuration, for the CA to confirm.
3. Pure-agent amounts are **included in total invoice value** but **excluded from taxable value** in the export (FR-06.3 AC).
4. The export has a CA-verified reference fixture of at least 20 invoices that it must reproduce exactly in automated tests.
5. A `ROLE_CA_READONLY` user can view and export but cannot create, edit or delete.

---

### US-07.13 — Automated payment reminders (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P1 | 2 | M | FR-06.5 |

**Acceptance criteria**
1. Once I enable reminders for an invoice (default on), follow-ups go out by email and WhatsApp Utility template at **Due − 2 days, Due date, Overdue + 7 days and Overdue + 30 days**.
2. For MSME-eligible invoices, the overdue messages mention Udyam status and s.43B(h). The wording is factual and non-threatening, and is approved as a Utility template.
3. Reminders **stop immediately** when the invoice is marked PAID or a payment webhook confirms it, and no reminder already queued is sent after that.
4. Every sent reminder is added to the invoice timeline with its delivery and read status.
5. I can pause reminders per invoice or per client.

---

### US-07.14 — Optional payment-gateway link with a fee preview (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P2 | 2 | M | FR-06.5, §6 Payments row |

**Acceptance criteria**
1. I can attach a Razorpay or Cashfree payment link (for corporate cards or international payers) only after connecting my own gateway account, which carries the provider's RBI PA KYC.
2. Before enabling it, I see the estimated fee (for example 2.36% of ₹50,000 = **₹1,180**) and must confirm.
3. Gateway payment webhooks mark the invoice PAID automatically (signature verified) and stop reminders.
4. The UPI QR remains the default on the invoice.

---

### US-07.15 — Cancel or correct an issued invoice (credit and debit notes)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | *Not in FRD; recommended (OQ-18)* |

**Acceptance criteria**
1. An issued invoice cannot be edited or deleted. I can issue a **credit note** (full or partial, for example after a gig is cancelled or the fee is reduced) or a **debit note**. Each is linked to the original invoice, has its own number series, and shows the reason.
2. Credit and debit notes are included in the turnover tracking, the invoice register and the GSTR-1 export (CDNR / CDNUR sections).
3. Cancelling a gig with issued invoices prompts me to issue a credit note.
