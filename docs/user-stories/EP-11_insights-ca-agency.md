# EP-11 — Home Snapshot, Cash-Flow Insights, CA Access & Agency Suite

**Goal:** Give artists one glance at pipeline, holds and money at risk; give CAs clean read-only access; and scale to multi-artist agencies.
**FRD sources:** FR-10.1, FR-10.2, §3 ROLE_CA_READONLY, §8.1 Phase 3 (agency suite, Tally bridge).
**Prototype:** "AI Inbox & Command" KPI strip: 30-Day Confirmed Pipeline (₹3,85,000, +18% MoM, net est. ₹3,12,400), Active Ranked Holds (2, ₹2,10,000, 48h timer), Unbilled Reimbursements (₹18,400, Rule 33 check), and Overdue MSME Invoices (1, ₹65,000, 58 days, +₹1,781). *No CA view or agency view is prototyped.*

---

### US-11.01 — Home operations snapshot
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | Prototype home; subset of FR-10.1 |

**Acceptance criteria**
1. The home screen shows four tiles, each linking to the filtered list behind it:
   - **30-day confirmed pipeline**: the sum of gross fees for CONFIRMED gigs in the next 30 days, the count, estimated net (US-06.01), and the change against the previous 30 days.
   - **Active ranked holds**: the count and value of FIRST and SECOND holds, with the soonest expiry.
   - **Unbilled reimbursements**: the total of approved reimbursable expenses not yet invoiced (US-05.08).
   - **Overdue MSME invoices**: the count, principal and accrued statutory interest (US-08.07).
2. Tiles compute from local data and render offline. Money tiles are hidden for `ROLE_CREW`.
3. The tile values agree with their underlying lists to the paisa (automated test).

---

### US-11.02 — Invite my CA with read-only access
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CA_READONLY | P0 | 1 (R1.5) | M | §3 ROLE_CA_READONLY |

**Acceptance criteria**
1. I can invite one CA per workspace (US-00.04). The CA signs in on the **web app**.
2. The CA can see, read-only: the invoice register (B2B/B2C, SAC, Rule 33 breakdown), credit notes, the TDS ledger (and 26AS reconciliation once Phase 2 ships), expense receipts, and the GSTR-1 CSV export (US-07.12).
3. The CA **cannot** see the evidence vault, day sheets, crew contacts or private notes, and cannot create, edit or delete anything (enforced by RLS, US-00.05).
4. I can revoke CA access at any time. Revocation takes effect immediately.
5. A CA serving several clients sees a list of the workspaces they have been invited to.

---

### US-11.03 — Cash-flow and realized-yield dashboard (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P1 | 3 | L | FR-10.1 |

**Acceptance criteria**
1. Over 30, 60 and 90-day horizons, the dashboard shows **Confirmed pipeline**, **Invoiced receivables**, **Overdue** (>15 days and >45 days MSME breach) and **Realized bank cash**.
2. **Net effective yield** is broken down by gig category (Corporate, Wedding, Festival, Club, College, Studio) after travel, gear and commission.
3. Expected cash-flow troughs (weeks where projected inflow falls below a threshold I set) are highlighted.

---

### US-11.04 — Promoter payment speed and advance prompt (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P2 | 3 | M | FR-10.2 |

**Acceptance criteria**
1. Each client gets a **private, workspace-only** metric for average days to pay (for example "Avg pays in 52 days"), calculated from invoice and payment dates. It is never shared across workspaces.
2. **When** I create an inquiry for a client whose average is above my threshold (default 45 days), **then** an internal prompt recommends asking for a **50–100% advance**.

---

### US-11.05 — Schedule load indicator (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P2 | 3 | S | FR-10.2 |

**Acceptance criteria**
1. **Given** a person has **more than 5 consecutive** travel-show days with no rest day, **then** their calendar shows a load warning across that span, and holding or confirming another gig in it shows the warning first.

---

### US-11.06 — Tally Prime export bridge (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| CA_READONLY, SOLO, ADMIN | P1 | 3 | M | §8.1 Phase 3 |

**Acceptance criteria**
1. Invoices, credit notes, receipts, TDS and expenses export as Tally Prime-importable XML with configurable ledger mapping.
2. A reference import into a clean Tally company reproduces the trial balance exactly.

---

### US-11.07 — Multi-artist agency and tour-manager web suite (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN (agency) | P1 | 3 | XL | §8.1 Phase 3, FR-03.3 |

**Acceptance criteria**
1. An `AGENCY` workspace can manage many artists or acts, with a roster view of availability across all of them.
2. **Bulk tour routing**: plan a multi-city run on a map or list, with automatic transit-buffer checks (US-03.07), and create holds in bulk.
3. **Multi-stage festival curfew interlocking**: for festivals with several stages under one curfew, a slip on one stage is checked against shared curfew and changeover rules for the others (extends US-04.09).
4. Agency-level reporting covers commission (US-06.05) and payout status across artists.
