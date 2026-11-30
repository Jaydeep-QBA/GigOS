# EP-06 — Deal Economics, Landed-Deal P&L, Commissions & Band Splits

**Goal:** Show every artist their real take-home on every deal before and after the show, and settle bandmates transparently.
**FRD sources:** FR-05.1 – FR-05.3, §5 `gigs.deal_structure`, `gig_lineup_splits`.
**Prototype:** "Deal P&L & Splits": presets (Pune Landed ₹1,25,000 / Goa Fee + Travel ₹1,80,000), All-In Landed vs Fee + Travel toggle, commission base toggle (Gross Fee / Net After Travel), sliders, Net Take-Home Profit, Realized Margin badge, the Landed-Deal Margin Alert with counter-offer, and the Revenue Allocation Waterfall.

**Reference example (used in the acceptance criteria below)**
| Item | Amount |
|---|---|
| Gross performance fee (excl. GST) | ₹1,25,000 |
| Out-of-pocket flights and hotel | ₹39,000 |
| Excess baggage and local cab | ₹6,500 |
| Session players / FOH payouts | ₹28,000 |
| Commission 15% on **gross** | ₹18,750 |
| **Net take-home** | **₹32,750 (26.2%)** |
| Travel and baggage as a share of gross | ₹45,500 / ₹1,25,000 = **36.4%** |

---

### US-06.01 — Live realized-margin card on every gig
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.4) | M | FR-05.1 |

**Story:** As a musician offered an "all-inclusive" outstation slot, I want to see my real take-home after flights, baggage, crew and commission, so that I don't accept a deal that quietly loses money.

**Acceptance criteria**
1. Every gig has a deal structure: `LANDED` (all-inclusive) or `PLUS_TRAVEL` (fee plus travel, stay and tech).
2. Every gig shows a **Realized Margin Card**: Quoted Fee, the deductions (OOP travel and stay, excess baggage, crew and session payouts, agent or manager commission), **Net Take-Home** and **margin %**. It is computed as *Net = Gross − (OOP travel/stay + excess baggage + crew payouts + commission)*.
3. Deductions are taken from real data: approved expenses with `LANDED_COST` or out-of-pocket treatment, lineup payouts, and commission rules. Before the show, estimates can be entered, and estimates are visually distinct from actuals.
4. For a `PLUS_TRAVEL` deal, reimbursable travel billed to the client is **not** deducted from the margin (it is passed through), but any unbilled or disallowed part is.
5. With the reference example, the card shows **₹32,750** net and a **26.2%** margin.
6. The margin badge is coloured green at 40% or more, amber from 20% to 39.9%, and red below 20%. *These thresholds come from the prototype and should be configurable.*
7. The card is hidden from `ROLE_CREW` (US-00.06).

---

### US-06.02 — Landed-deal cost warning and counter-offer suggestion
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.4) | S | FR-05.1 AC |

**Acceptance criteria**
1. **Given** the deal is `LANDED` and (travel + baggage) ÷ gross fee is above the workspace threshold (default **35%**, configurable), **then** a warning shows the actual percentage. With the reference example: "Travel & baggage (36.4%) exceeds your 35% threshold".
2. The warning suggests (a) a counter-offer fee and (b) asking for flights to be promoter-booked.
3. *The prototype's counter-offer is gross + 40% of travel cost (₹1,43,200), which is a placeholder. The proposed formula is the fee that brings travel back down to the threshold: `travel ÷ threshold` (₹45,500 ÷ 0.35 = **₹1,30,000**). Product must confirm (OQ-09).*
4. The warning does not show for `PLUS_TRAVEL` deals.

---

### US-06.03 — Model a deal before I accept it
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.4) | S | FR-05.1 (prototype simulator) |

**Acceptance criteria**
1. From an INQUIRY or HOLD gig, or from a blank simulator, I can adjust the gross fee, travel, baggage, crew payouts, commission % and commission base, and the net, margin and waterfall update instantly.
2. Switching the commission base from Gross to **Net After Travel** recalculates commission. With the reference example, 15% of (₹1,25,000 − ₹45,500) = **₹11,925**, giving a net of **₹39,575 (31.7%)**.
3. "Apply to gig" saves the modelled estimates to the gig.
4. The revenue waterfall's segments (Artist Net, Travel/Gear, Crew, Commission) add up to 100% of gross. When net is negative, the bar shows the loss clearly instead of a silently truncated segment.

---

### US-06.04 — Configure manager and booking-agent commission rules (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, SOLO | P1 | 2 | M | FR-05.2 |

**Acceptance criteria**
1. For each artist or gig I can define commission rules with: role (Booking Agent 10–15%, Manager 10–20%, or Combined), calculation base (`GROSS_FEE` or `NET_AFTER_AGREED_EXPENSES`), commissionable scope (which categories, for example performances but not teaching), and an optional **sunset clause** schedule (for example 100% for the first 12 months after the term ends, then 50%, then 0%).
2. A gig-level rule overrides the artist-level default. The rule in force is snapshotted on the gig when it is confirmed.

---

### US-06.05 — Automatic commission lines and statements (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, SOLO | P1 | 2 | M | FR-05.2 AC |

**Acceptance criteria**
1. **When** a gig is marked COMPLETED, **then** commission line items are calculated with the snapshotted rule and appear in the P&L.
2. I can export a commission statement (PDF and CSV) for a date range for each agent or manager, listing gig, base, rate, amount and sunset tier.

---

### US-06.06 — Band split rules and ledger (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, CREW (own view) | P1 | 2 | L | FR-05.3 |

**Acceptance criteria**
1. Each act has a payout rule: **Equal Split**, **Fixed Session Fee per Player**, or **Percentage Split after Band Fund deduction** (Band Fund % is configurable). The rule can be overridden per gig.
2. **When** the client invoice for a gig is marked Paid (US-07.10), **then** the exact rupee amount owed to each member is calculated and shown, with rounding to the paisa and any remainder going to the band fund.
3. Each member's balance shows as **Owed**, **Partially Paid** or **Settled**.
4. Crew see only their own line (US-00.06).

---

### US-06.07 — Pay bandmates via UPI deep link and record the UTR (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN | P1 | 2 | S | FR-05.3 AC |

**Acceptance criteria**
1. Each owed line has **Pay via UPI**, which opens a `upi://pay?` deep link with the member's VPA, the exact amount and a note (gig plus date).
2. After paying, I record the UTR and settlement date, or forward the UPI success screenshot to the bot to parse it (with approval). The line moves to Settled, or Partially Paid if the amount was less.
3. The member gets a notification with the amount and UTR.
4. The app never holds or moves money itself. It only creates the deep link.
