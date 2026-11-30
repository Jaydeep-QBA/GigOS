# EP-01 — DPDP Act 2023 / Rules 2025 Privacy & Consent

**Goal:** Fully compliant before the **13 May 2027** enforcement date. The FRD requires this to ship in **Sprint 1**, with no startup exemption.
**FRD sources:** §2 guardrail (DPDP), §5 `dpdp_consent_logs`, `users.dob`, NFR-04, §8.2 item 5.
**Prototype:** Not prototyped. UX design is needed for the consent notice, the Privacy Preference Centre and the deletion flow.

---

### US-01.01 — Unbundled, per-purpose consent at onboarding
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Every new user | P0 | 1 (R1.1) | M | NFR-04 (1) |

**Story:** As a new user, I want a clear standalone notice in English or Hindi that lets me consent to each purpose separately, so that I know exactly what the app does with my data.

**Acceptance criteria**
1. Before any personal data beyond phone number and DOB is processed, I see a standalone notice (not buried in the terms) in **English or Hindi**, whichever I choose.
2. Each purpose has its own toggle, and none is pre-ticked. Minimum purposes: (a) core account and scheduling, (b) WhatsApp and email ingestion with AI extraction, (c) voice transcription, (d) Google Calendar sync, (e) payment reminders to my clients, (f) product analytics. Core account consent is required to use the app. The others are optional, and declining one disables only that feature.
3. Every grant and withdrawal writes an immutable row to `dpdp_consent_logs` with `user_id`, `purpose_code`, `notice_version`, `action`, `timestamp_utc`, `ip_hash` and `audit_retention_until`.
4. `dpdp_consent_logs` is cloud-only and append-only. The application role has no UPDATE or DELETE grant on it.
5. **Given** the notice text changes, **then** `notice_version` increments and users are asked to re-consent to the purposes affected by the change.

---

### US-01.02 — Block self-signup under 18
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Every new user | P0 | 1 (R1.1) | S | NFR-04 (4), §5 `users.dob` |

**Acceptance criteria**
1. Date of birth is mandatory at sign-up.
2. **Given** the DOB means the person is under 18 on the sign-up date (IST), **then** sign-up stops with an explanatory message. No workspace or profile is created, and the phone number and DOB entered are not retained beyond what the audit log needs.
3. An invite to an under-18 phone number cannot be accepted (the same check runs).
4. *Verifiable parental consent for minors is out of scope for MVP (see OQ-12).*

---

### US-01.03 — Privacy Preference Centre: view, withdraw, export, correct
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| All users | P0 | 1 (R1.2) | M | NFR-04 (2) |

**Story:** As a user, I want one place to see and change my consents, download my data and correct it, so that I can exercise my rights without emailing support.

**Acceptance criteria**
1. The Privacy Centre lists every purpose with its current state and the date it was granted. Withdrawing consent takes one tap plus a confirmation, and processing for that purpose stops within 24 hours (for example, the bot stops extracting new forwards).
2. **Export:** I can request a machine-readable export (JSON + CSV, plus my original uploaded files) of all personal data linked to my user ID. It is delivered as a time-limited download link within 72 hours.
3. **Correction:** I can edit my profile fields, and corrections to legal name, PAN and GSTIN are audit-logged.
4. Every rights request is logged with a timestamp and its outcome.

---

### US-01.04 — Erasure with a 48-hour pre-deletion notice
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| All users | P0 | 1 (R1.2) | L | NFR-04 (3) |

**Story:** As a user who wants to leave, I want my account and data erased, with a warning before it happens, so that I can change my mind or download first.

**Acceptance criteria**
1. **When** I request erasure (or erasure becomes due, such as after an inactivity period set in policy), **then** I get a notice on WhatsApp, email and in-app at least **48 hours** before deletion, with a one-tap cancel and an export link.
2. After 48 hours, personal data is deleted or irreversibly anonymised from Postgres, S3 (non-WORM) and local devices on their next sync.
3. Data that must be kept by law (for example tax invoices the user issued) is kept only for the legal period and is restricted from all other processing. The user is told which categories are kept and why.
4. A deletion audit record (what was deleted, when, and the legal basis for anything kept) is kept for **1 year** after deletion, then purged.
5. **Open conflict:** evidence in WORM Object Lock buckets cannot be deleted until its retention period ends. The legal approach must be decided (OQ-11) before this story is accepted.

---

### US-01.05 — Nominate someone to exercise my rights
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| All users | P1 | 1 (R1.2) | S | NFR-04 (2) Right to Nominate |

**Acceptance criteria**
1. I can name one nominee (name, mobile, relationship) in the Privacy Centre, and change or remove them.
2. The nominee can start a verified request (OTP to the nominee's mobile plus manual document check by support) to exercise my rights in the event of death or incapacity.
3. Nomination changes are logged in the consent and audit log.

---

### US-01.06 — Breach response runbook (Rule 7)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform / DPO | P0 | 1 (R1.6) | M | NFR-04 (5) |

**Acceptance criteria**
1. A written runbook covers: detection, immediate intimation to the Data Protection Board and affected users, and a full report **within 72 hours**. There is no materiality threshold, so every breach is reported.
2. The tooling can list affected users by data category and send them a templated notice on email, WhatsApp and in-app.
3. A tabletop drill is run and recorded before public launch (the Phase 1 exit gate), and every 6 months after that.

---

### US-01.07 — Privacy for third parties whose data we ingest
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Promoters, clients, bandmates (non-users) | P1 | 1 (R1.3) | S | *Not in FRD; recommended (OQ-13)* |

**Acceptance criteria**
1. The magic-link portal (US-04.08) and outbound WhatsApp and email messages link to a short privacy notice for non-users.
2. A non-user can ask, through a published contact, for their contact details to be removed from a workspace's client records. The request is logged, and the evidence-vault copy follows the OQ-11 decision.
