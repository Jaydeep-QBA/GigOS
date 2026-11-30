# EP-05 — Travel, Accommodation, Instrument Baggage & Expenses

**Goal:** Turn tickets and vouchers into structured travel, stop excess-baggage surprises at the airport, and capture every out-of-pocket rupee against the right gig with the right tax treatment.
**FRD sources:** FR-04.1 – FR-04.4, §5 `travel_legs`, `expenses`, §6 Flight row.
**Prototype:** "Day Sheet & Baggage": the Flight & Hotel Advance card (PNR, flight, "Event-Windowed Radar: Next poll at T-4h", hotel conf.), the Instrument Baggage Guardrail ("19.5 kg vs 15 kg", gear profile breakdown, "Pre-pay ₹2,250 online now (₹500/kg) to save ₹2,250 vs airport", "Log Prepaid Excess Baggage"), and the "+ Log Out-of-Pocket Expense" modal (Linked Gig, Category, Amount, Tax Treatment, offline queue).

---

### US-05.01 — Parse flight e-tickets into travel legs
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW, GUEST_PROMOTER (upload) | P0 | 1 (R1.4) | L | FR-04.1 |

**Acceptance criteria**
1. From a forwarded or uploaded e-ticket, the system extracts: airline, flight number, PNR, origin and destination IATA codes, departure and arrival (IST), baggage allowance (cabin and check-in kg), seat, passenger name(s), and **Booked-By** (`PROMOTER_BOOKED` or `ARTIST_OUT_OF_POCKET`).
2. A multi-passenger ticket creates one travel leg per passenger, each linked to the matching workspace member by name. Unmatched names are flagged for manual assignment.
3. Accuracy target: **≥95% field-level accuracy** on a labelled test corpus of IndiGo, Air India, Air India Express, Akasa Air, MakeMyTrip and Booking.com PDFs (at least 30 samples per source). It is measured in CI on every extractor change, and a release is blocked if it falls below 95%.
4. After approval in the Review Inbox, each leg appears on the gig's Day Sheet for that traveller (US-04.01).
5. Booked-By drives the economics: `ARTIST_OUT_OF_POCKET` legs create a linked expense draft (US-05.07). `PROMOTER_BOOKED` legs do not.

---

### US-05.02 — Parse hotel vouchers
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, GUEST_PROMOTER (upload) | P0 | 1 (R1.4) | M | FR-04.1 |

**Acceptance criteria**
1. Extracts hotel name, address, check-in and check-out dates and times, confirmation number, room count and type, guest names, and Booked-By.
2. Creates a `HOTEL`-mode travel leg linked to the gig and shown on the Day Sheet ("Hyatt Regency Pune (Conf: #HR99201 • Check-in 13:00)").
3. The same ≥95% accuracy target as US-05.01 applies, measured on Booking.com, MakeMyTrip and direct hotel vouchers.

---

### US-05.03 — Add or edit travel manually (flight, train, cab, hotel)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW (own) | P0 | 1 (R1.4) | S | §5 `travel_legs` |

**Acceptance criteria**
1. I can create or edit legs of mode FLIGHT, TRAIN, HOTEL or CAB with the `travel_legs` fields. This works offline.
2. Changing the time of a leg that is on a Day Sheet is a critical change and triggers US-04.05 and US-04.06.

---

### US-05.04 — My musician gear profile
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW | P0 | 1 (R1.4) | S | FR-04.2 |

**Acceptance criteria**
1. I can save reusable gear items, each with: name, case dimensions (cm), case weight (kg), ATA hard-case flag, insured value (₹), and a lithium battery / pedalboard flag.
2. I can make gear sets (for example "Fly rig: Fender Strat ATA 11.5 kg + Quad Cortex pedalboard 8.0 kg = 19.5 kg").
3. Each flight leg can be linked to a gear set. My default gear set is pre-selected.

---

### US-05.05 — Indian carrier baggage rulebook (configuration)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform / Ops | P0 | 1 (R1.4) | M | FR-04.2 |

**Acceptance criteria**
1. Each carrier has a versioned rule set with an **effective date**: cabin allowance (default 7 kg; Air India 8 kg), economy check-in allowance (default 15 kg), cabin dimension limits, the CBBG (extra-seat) rules, any instrument fee waiver (Akasa), prepaid online excess rate per kg (range ₹500–₹750) and airport counter rate per kg (range ₹800–₹2,500).
2. Ops can update rules without an app release. Changes are audit-logged.
3. Checks always use the rule version in effect on the flight date.

---

### US-05.06 — Instrument baggage guardrail and pre-flight checklist
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW, ADMIN (PR liaison) | P0 | 1 (R1.4) | M | FR-04.2 |

**Story:** As a guitarist flying IndiGo with an ATA case and a pedalboard, I want to know days ahead that I'm over the allowance and how much I'd save by prepaying, so that I'm not hit with a counter penalty at check-in.

**Acceptance criteria**
1. For each flight leg, the linked gear weight is compared with the carrier allowance. Example: 19.5 kg against 15 kg gives **4.5 kg excess**. At ₹500/kg prepaid that is **₹2,250**, against ₹4,500 at an airport rate of ₹1,000/kg, so the saving is **₹2,250**.
2. The Day Sheet shows a guardrail card with the weight comparison, the gear breakdown, the prepaid cost, the airport cost and the saving.
3. Exactly **48 hours before departure**, if gear exceeds the check-in allowance, or any item exceeds the cabin weight or dimensions, or a lithium or pedalboard item is flagged, then a targeted checklist alert (push and WhatsApp Utility) is sent to the traveller **and** the PR liaison or admin. It tells them to prepay excess online or confirm a CBBG seat.
4. "Log prepaid excess baggage" creates an expense (US-05.07) with the amount pre-filled and category "Excess Baggage".
5. No alert is sent when gear is within the allowance.

---

### US-05.07 — Log an out-of-pocket expense (app, offline, or WhatsApp)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW (own) | P0 | 1 (R1.4) | M | FR-04.4, §5 `expenses` |

**Acceptance criteria**
1. I can snap a receipt in the app or forward a receipt photo or PDF to the WhatsApp bot or email alias.
2. OCR extracts **merchant, date, amount, GSTIN on bill and tax amount**, with confidence chips, into a draft for approval.
3. Before saving, I must link a **gig** and choose a **tax treatment**:
   - `INCIDENTAL_TAXABLE`: reimbursable by the client, artist's name on the bill, taxed under s.15(2)(c).
   - `PURE_AGENT_RULE33`: client's GSTIN on the bill (goes through the wizard in US-07.06).
   - `LANDED_COST`: internal cost on a landed deal, not billed to the client.
4. Categories include: flight, train, hotel, cab or toll, excess baggage, meals, backline rental and other.
5. Saving works **offline**. The expense goes into the sync queue with a "Pending Sync" badge (US-00.07) and appears in the gig P&L once saved.
6. Crew can submit their own expenses. The admin approves or rejects them before they reach the band P&L or the client invoice.
7. Amounts are stored in paise. The receipt image is stored and its hash recorded.

---

### US-05.08 — Prompt to bill unbilled reimbursable expenses
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-04.4 AC |

**Acceptance criteria**
1. **When** I generate the final or balance invoice for a gig, **then** every approved, unbilled expense tagged `INCIDENTAL_TAXABLE` or `PURE_AGENT_RULE33` is listed with checkboxes, all ticked by default, for inclusion.
2. Included expenses are marked as billed with the invoice ID, so they are never billed twice.
3. The home KPI "Unbilled Reimbursements" (US-11.01) shows the total of these expenses across gigs.

---

### US-05.09 — Event-windowed flight delay alerts (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW, ADMIN | P1 | 2 | M | FR-04.3, §6 Flight row |

**Acceptance criteria**
1. Flight status is polled **only** at T−24h, T−4h and T−1h before scheduled departure, once per unique `(carrier, flight number, date)` across all users, so a whole crew on one flight costs a single poll. There is no continuous polling.
2. The provider is AeroDataBox in this phase, behind a provider interface so FlightAware AeroAPI can replace it later.
3. **Given** a delay of **more than 30 minutes**, **then** the traveller and the bandleader or PR liaison get a push and WhatsApp Utility alert comparing the revised ETA plus the transfer buffer with the scheduled soundcheck time, and saying whether soundcheck or the airport pickup is at risk.
4. The Day Sheet flight card shows the last poll result and the next poll time ("Next poll at T-4h").
