# StageLedger / GigOS India — User Stories, Acceptance Criteria & Implementation Plan

Derived from:
- **FRD:** `StageLedger_GigOS_India_FRD_v1.0.docx` (FRD-INDIE-OPS-v1.0, Engineering Handoff Baseline, Nov 2026)
- **Prototype:** `StageLedger_GigOS_India_Prototype.html` (6 screens: AI Inbox & Command, Calendar & Sub Cascade, Day Sheet & Baggage, Deal P&L & Splits, GST/Rule 33/UPI QR, Legal/BSA/ODR Vault)

Prepared 30 Nov 2026.

## What's here

| File | Contents |
|---|---|
| [implementation-plan.docx](implementation-plan.docx) | Word document: build-readiness verdict, mobile-first tech stack and repo layout, month-by-month phase timeline, Phase 0 gates and spikes, Phase 1 releases R1.1–R1.6 by sprint, Phase 2, Phase 3, capacity check, cut line, exit criteria, risks |
| [user-stories/](user-stories/) | 111 user stories across 12 epics, each with persona, priority, phase, size, FRD reference and Given/When/Then acceptance criteria |
| [traceability-matrix.md](traceability-matrix.md) | FRD requirement → stories (all 36 FRs and 8 NFRs covered), prototype element → stories, full story index, totals by phase |
| [open-questions.docx](open-questions.docx) | Word decision log: 26 decisions, conflicts and assumptions (prototype vs FRD, FRD gaps, CA and legal sign-offs), a summary by deadline, and a Decision / Decided by / Date box per item |

### Epics
| Epic | Scope | Stories |
|---|---|---|
| [EP-00](user-stories/EP-00_platform-identity-offline.md) | Identity, workspaces, RBAC/RLS, offline core, NFR enablers, plan tiers | 13 |
| [EP-01](user-stories/EP-01_dpdp-privacy.md) | DPDP consent, age gate, Privacy Centre, erasure, nominee, breach runbook | 7 |
| [EP-02](user-stories/EP-02_omnichannel-ingestion.md) | WhatsApp bot, media, Hinglish STT, SES alias, Google Picker, AI extraction, Review Inbox, Flows, Workspace MCP | 11 |
| [EP-03](user-stories/EP-03_calendar-holds-conflicts.md) | Master calendar, holds, conflicts, Google Calendar, sub cascades | 15 |
| [EP-04](user-stories/EP-04_day-sheet-show-governance.md) | Offline Day Sheet, diff broadcast, curfew, rider, promoter magic-link, drift, Safe-Gig | 10 |
| [EP-05](user-stories/EP-05_travel-baggage-expenses.md) | Flight and hotel parsing, gear and baggage guardrail, expenses, flight alerts | 9 |
| [EP-06](user-stories/EP-06_deal-economics-splits.md) | Landed-deal P&L, commissions, band splits and payouts | 7 |
| [EP-07](user-stories/EP-07_gst-invoicing-upi.md) | GST threshold, SAC, POS engine, Rule 33, invoices, UPI QR, payments, GSTR-1, credit notes, reminders | 15 |
| [EP-08](user-stories/EP-08_tds-msme-recovery.md) | TDS expected vs actual, 26AS/AIS, Udyam 45-day, interest, ODR pack | 9 |
| [EP-09](user-stories/EP-09_legal-evidence-contracts.md) | BSA s.63 hash/WORM vault, integrity, certificate bundle, contracts and e-sign | 5 |
| [EP-10](user-stories/EP-10_session-credits.md) | Studio session credit sheets, producer co-sign, discography | 3 |
| [EP-11](user-stories/EP-11_insights-ca-agency.md) | Home snapshot, CA read-only, cash-flow, promoter reliability, Tally, agency suite | 7 |

## Conventions
- **Story ID:** `US-<epic>.<nn>`. **Priority** is the FRD's P0/P1/P2. **Phase:** 0, 1 (with release R1.1–R1.6), 2 or 3.
- **Size:** S ≈ 2, M ≈ 5, L ≈ 8, XL ≈ 13 ideal dev-days, including tests. These are first-pass estimates for the team to re-estimate in Sprint 0.
- **Personas** use the FRD roles: `ROLE_SOLO`, `ROLE_ADMIN`, `ROLE_CREW`, `ROLE_GUEST_PROMOTER`, `ROLE_CA_READONLY`.
- Worked examples in the acceptance criteria use the prototype's sample data (Arjun Mehta, Pune Arena Afterparty ₹1,25,000, and so on), so QA can compare against the prototype directly. **Where the prototype's arithmetic or behaviour conflicts with the FRD, the story follows the FRD and the conflict is logged as an OQ.**
- Money is always paise (BIGINT). Times are stored in UTC and shown in IST.

## Definition of Done (applies to every story)
1. Every acceptance criterion is covered by an automated test or a recorded manual check (for example a UPI scan on a real app).
2. RLS permission tests pass for every role the story touches. Masked data never syncs to `ROLE_CREW` devices.
3. NFR budgets are met where relevant: offline reads, latency, PDF size, binary size.
4. Every money, tax, legal or evidence action is audit-logged. Evidence artifacts are hashed before processing.
5. No AI output reaches a gig, calendar, invoice or client-facing record without a human approval step.
6. User-facing strings are ready in English and Hindi. Dark and light themes meet WCAG AA.
7. Tax and legal rules are effective-dated configuration, never hard-coded constants.

## Headline findings for the product owner
1. **Phase 1 is about 408 size-points.** It does not fit the FRD's "Months 1–3" with a typical team. The plan targets a **closed beta in Q1 2027 (29 Mar)** and a **public launch around 26 Apr 2027** with 9 engineers, about 2.5 weeks before the **13 May 2027 DPDP** deadline. A ranked **cut line** of about 43 points is provided for a smaller team.
2. **External approvals are the real critical path:** Meta templates, Google Calendar sensitive-scope verification (needs a working demo, target 12 Feb), TRAI DLT, SES production access, **CA sign-off by 26 Feb**, and an advocate opinion on WORM evidence vs DPDP erasure by end of January.
3. **The prototype and FRD disagree in places that matter:** UPI QR above ₹1 lakh, MSME interest shown as simple instead of monthly compound, crew financial masking, promoter uploads bypassing human approval, and the invoice title for unregistered suppliers. See OQ-01, 07, 08, 10, 20 and 22.
4. **The FRD has gaps:** no credit or debit notes (added as US-07.15), no privacy notice for non-users (US-01.07), the FR-07.1 TDS example doesn't add up (corrected in US-08.02), hold-status names differ between the FR and the data model, and FR-01.6 isn't assigned to any phase.
