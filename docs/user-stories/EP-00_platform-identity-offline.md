# EP-00 — Platform, Identity, Access Control & Offline Core

**Goal:** One login per person, many workspaces, strict role-based access, and a mobile client that works fully in a basement with no signal.
**FRD sources:** §2 Guardrails, §2.1 Stack, §3 Personas & RBAC, §5 Data model, §6 OTP row, NFR-01, NFR-02, NFR-03, NFR-07, NFR-08, §8.2 items 3 and 5.
**Prototype:** Global header (Workspace & Role switcher, "Online • Synced / Offline" toggle, "Pending Sync" badge, Backstage Dark / Daytime Light theme), crew RBAC banner.

---

### US-00.01 — Sign in with my mobile number via WhatsApp OTP
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| All signed-up users | P0 | 1 (R1.1) | M | §3, §6 OTP Fallback |

**Story:** As a musician, I want to sign in with my mobile number and a one-time code on WhatsApp, so that I don't need to remember a password.

**Acceptance criteria**
1. **Given** I enter an Indian mobile number, **when** I tap "Send code", **then** the number is normalised to E.164 (`+91XXXXXXXXXX`) and a code is sent using the pre-approved WhatsApp Authentication template.
2. **Given** the WhatsApp Auth webhook returns `failed`, or no delivery status arrives within **15 seconds**, **when** the timer ends, **then** the same code is sent by DLT-registered SMS (MSG91/QuickAuth), and the screen says "Sent by SMS".
3. **Given** a code has been issued, **when** I enter it correctly before it expires, **then** I am signed in and land in my last-used workspace (or my Personal workspace on first login).
4. **Given** I enter a wrong code 5 times, **then** further attempts for that number are blocked for 15 minutes and the attempt is logged. *(Expiry time and lockout values are assumptions; see OQ-17.)*
5. **Given** a number has requested more than 5 codes in one hour, **then** further requests are refused with a clear message (abuse protection).
6. **Given** this is a first sign-up, **then** date of birth is collected and the age gate in US-01.02 runs before any workspace is created.
7. OTP values are never written to application logs.

---

### US-00.02 — Personal workspace created on sign-up
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ROLE_SOLO | P0 | 1 (R1.1) | S | §3, §5 `workspaces` |

**Story:** As a new musician, I want a Personal Freelancer workspace created for me automatically, so that I can start logging gigs right away.

**Acceptance criteria**
1. **Given** sign-up and consent (EP-01) are complete, **then** one workspace of type `SOLO` is created with me as owner and role `ROLE_SOLO`.
2. A unique inbound email alias is reserved for the workspace (see US-02.04).
3. The workspace has a default SAC code of `999631` and an empty commission rule set.
4. I cannot delete my Personal workspace while I hold any other membership. I can only close my whole account (US-01.04).

---

### US-00.03 — Switch between my workspaces
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Any multi-workspace user | P0 | 1 (R1.1) | M | §3 Multi-Workspace Identity |

**Story:** As a musician who plays in several bands, I want to switch between my Personal workspace and each Band or Agency workspace without signing in again, so that each context shows only its own data.

**Acceptance criteria**
1. **Given** I belong to more than one workspace, **when** I open the workspace switcher, **then** I see each workspace with its name and my role in it (for example "The Kaveri Collective — ROLE_ADMIN").
2. **When** I pick a workspace, **then** every screen (inbox, calendar, day sheets, finance) re-scopes to that workspace within 300 ms using locally cached data.
3. Switching works offline for any workspace already synced to the device.
4. My inbound email alias and WhatsApp bot routing show the alias for the active workspace.
5. The Master Calendar can still show "All my commitments" across workspaces (US-03.01). This is the only cross-workspace view, and it shows only data my role in each workspace allows.

---

### US-00.04 — Create a Band or Agency workspace and invite members
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ROLE_ADMIN | P0 | 1 (R1.1) | M | §3, §5 `workspace_members` |

**Story:** As a bandleader, I want to create a band workspace and invite my bandmates and crew by phone number, so that we share one schedule.

**Acceptance criteria**
1. **Given** I am signed in, **when** I create a workspace of type `BAND` or `AGENCY`, **then** I become its owner with `ROLE_ADMIN`.
2. **When** I invite a member by mobile number with a role (`ROLE_ADMIN`, `ROLE_CREW` or `ROLE_CA_READONLY`) plus a default instrument or role label and default fee, **then** an invite is sent using a WhatsApp Utility template, and an SMS link if WhatsApp delivery fails.
3. Crew seats are free and unlimited. Only one `ROLE_CA_READONLY` seat is allowed per workspace, and a second invite is refused with an explanation.
4. An invitee who has no account goes through US-00.01 and EP-01 consent before joining.
5. An admin can change a member's role or remove them. Removal revokes access on the next sync, and the removed member's device purges that workspace's local data.
6. The last remaining admin cannot be removed or demoted.

---

### US-00.05 — Enforce role permissions everywhere (RLS)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform (enabler) | P0 | 1 (R1.1) | L | §3 table, NFR-03 |

**Story:** As a workspace owner, I want every read and write checked against my members' roles at the database level, so that a client bug can never leak another tenant's or another role's data.

**Acceptance criteria**
1. PostgreSQL Row-Level Security is enabled on every tenant table and keyed on `workspace_id` plus role. No service queries tenant tables with RLS bypassed, except named, audited system jobs.
2. The permission matrix below is enforced by automated API tests, with one positive and one negative test per cell:

| Capability | SOLO | ADMIN | CREW | GUEST_PROMOTER (magic link) | CA_READONLY |
|---|---|---|---|---|---|
| Gigs: create, edit, delete | Own | All acts | — (accept/decline own holds only) | — | — |
| Day Sheet: read | Own | All | Assigned gigs | Linked show only (advance fields) | — |
| Gross client fee | ✔ | ✔ | Masked unless shared by Admin | Own show's invoice only | ✔ (read) |
| Own payout split | ✔ | ✔ | ✔ | — | ✔ (read) |
| Expenses | CRUD own | CRUD all | Submit own | — | Read |
| Invoices, GST, TDS registers | CRUD | CRUD | — | View own show's invoice and UPI QR | Read and export |
| Evidence vault | Own | Workspace | — | — | — |
| Travel legs | Own | All | Own | Upload for linked show | — |

3. A detected RLS violation (a policy-denied query from an application role) raises a real-time alert (NFR-08).
4. PowerSync sync rules mirror the matrix, so a crew device never receives masked columns. Columns are excluded from sync, not just hidden in the UI.

---

### US-00.06 — Crew view masks financials but shows my own payout
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ROLE_CREW | P0 | 1 (R1.1) | S | §3 ROLE_CREW |

**Story:** As a sideman or FOH engineer, I want to see my own schedule, travel and payout, but not the band's client fee or margins, so that the bandleader can share logistics freely.

**Acceptance criteria**
1. **Given** my role is `ROLE_CREW`, **then** a banner says financials are masked ("RBAC ACTIVE: ROLE_CREW …"), and the Deal P&L, GST/Invoicing and Vault areas are hidden or disabled.
2. If I open a finance deep link, I am sent to the Day Sheet with a message that access is masked.
3. On each assigned gig I can see **my own** payout amount and payout status (Owed / Partially Paid / Settled). *This differs from the prototype, which disables the whole finance group; the FRD grants crew their own payout split.*
4. If an admin turns on "Share gross fee with crew" for a gig, the gross fee becomes visible to crew on that gig only.
5. I can read and acknowledge my Day Sheets offline (US-04.01, US-04.06), accept or decline holds (US-03.12), and submit my own expense receipts (US-05.07).

---

### US-00.07 — Work fully offline with a visible sync queue
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW (mobile) | P0 | 1 (R1.1) | XL | §2 guardrail, NFR-01, NFR-02 |

**Story:** As a musician in a basement venue with no signal, I want my schedule, Day Sheets, travel and contacts available and editable offline, so that I am never stuck backstage.

**Acceptance criteria**
1. PowerSync keeps local SQLite in step with Postgres for: assigned gigs from −90 to +90 days, their Day Sheets, travel legs, venue contacts, tech riders, and my expenses.
2. With the device in Airplane Mode, 100% of the data in AC-1 is readable, and gigs, notes, expenses and acknowledgements are editable.
3. Each offline write goes into an idempotent queue (client-generated UUID plus operation ID). Replaying a write never creates a duplicate.
4. A "Pending Sync" badge shows how many writes are queued. When connectivity returns, the queue drains automatically, the badge clears, and a confirmation says how many items were synced.
5. Local search over the synced data returns in under 150 ms (NFR-02).
6. Evidence media (audio, PDFs) is downloaded on demand. Only its metadata is kept offline (§5 `evidence_artifacts` policy).

---

### US-00.08 — Resolve offline edit conflicts safely
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.1) | L | NFR-01 |

**Story:** As a bandleader editing a gig offline while my manager edits it online, I want notes merged automatically but timing and money changes shown to me to decide, so that nothing important is silently overwritten.

**Acceptance criteria**
1. Free-text notes fields merge field by field on the server. Neither edit is lost.
2. Gig timings (load-in, soundcheck, set, curfew), fees, and any invoice field use an optimistic lock (`day_sheet_version`, row version). **Given** the server version changed since my edit was made, **when** my queued write syncs, **then** it is not applied. Instead I see a Before / Theirs / Mine diff and choose which to keep.
3. A resolved conflict on a Day Sheet critical field triggers the change broadcast in US-04.06.
4. An issued (final) invoice cannot be changed by sync. A conflicting edit is rejected with "Issue a credit note instead" (US-07.15).

---

### US-00.09 — Indian formats and backstage-readable UI
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| All | P0 | 1 (R1.1) | S | NFR-07 |

**Story:** As an Indian musician, I want amounts, dates and times in familiar formats and a high-contrast dark theme, so that I can read the app quickly on a dark stage.

**Acceptance criteria**
1. Amounts use Indian digit grouping with the ₹ symbol (₹1,50,000; ₹17,40,000).
2. Dates show as `DD MMM YYYY` (14 Dec 2026) and times as 24-hour IST (`16:15 IST`). Times are stored in UTC and shown in IST.
3. All money is stored as integer **paise** (BIGINT). No floating-point arithmetic is used on money anywhere, and rounding to the rupee happens only at display or invoice-line level, using one documented rule.
4. Dark mode ("Backstage Dark") is the default and meets WCAG AA contrast. A light mode ("Daytime Accounting") is available from the header toggle.
5. The mobile binary is under 60 MB.

---

### US-00.10 — Data residency, encryption and admin security (enabler)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform | P0 | 1 (R1.1) | M | NFR-03 |

**Acceptance criteria**
1. Postgres, S3 (including the WORM evidence bucket) and compute run only in AWS `ap-south-1`. Infrastructure-as-code checks reject resources in other regions.
2. PAN, bank account details and OAuth refresh tokens are encrypted with KMS envelope encryption at the field level. Database dumps show ciphertext only.
3. TLS 1.3 is enforced on all public endpoints, including the WhatsApp Flow endpoint.
4. Internal admin consoles require MFA.

---

### US-00.11 — Block restricted Google scopes in CI (enabler)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Engineering | P0 | 0 | S | §2 guardrail, §8.2 item 3 |

**Acceptance criteria**
1. A CI check fails the build if any Phase 1 OAuth client configuration or code requests `gmail.readonly`, `drive.readonly` or any other restricted scope.
2. The allow-list is exactly `drive.file` (Picker), `calendar.app.created` and `calendar.freebusy`, plus `openid`, `email` and `profile` if used.
3. The check runs on every pull request and cannot be skipped without a recorded approval.

---

### US-00.12 — Reliability and observability (enabler)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform | P0 | 1 (R1.1 → R1.6) | L | NFR-08 |

**Acceptance criteria**
1. The API and the WhatsApp and SES webhooks have a 99.9% monthly availability SLO, with a dashboard and an error budget.
2. Every async job (media download, STT, LLM extraction, PDF generation, notifications) goes through a queue with exponential retry and a dead-letter queue, and DLQ depth is alerted on.
3. Alerts fire on: a drop in Meta template quality rating, WhatsApp Flow endpoint latency over 5 s, any RLS violation, and an SES bounce rate over 2% or complaint rate over 0.1%.
4. Webhooks are idempotent on the provider message ID, so a provider retry never creates a duplicate draft.

---

### US-00.13 — Plan tiers and usage limits
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P1 | 1 (R1.6) | M | §3 Billing Model, §6 LLM soft-cap |

**Story:** As the business, I want Free, Solo Pro and Admin Seat entitlements enforced, so that AI and messaging costs stay within margin.

**Acceptance criteria**
1. A Free-tier workspace can create at most **5 gigs per calendar month**. The 6th attempt shows an upgrade prompt and does not lose the draft.
2. Solo Pro has a monthly AI-extraction soft cap (default **150 documents**, configurable). At 80% the user is warned. Above the cap, new forwards are still hashed and stored in the vault, but extraction is queued as "manual review" until the next cycle or an upgrade.
3. Crew, Guest Promoter and CA seats are always free.
4. *How subscriptions are paid for is not specified in the FRD (see OQ-15).*
