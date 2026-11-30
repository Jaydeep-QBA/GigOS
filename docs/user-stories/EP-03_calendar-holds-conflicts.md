# EP-03 — Multi-Project Calendar, Date Holds, Conflicts & Sub ("Dep") Cascade

**Goal:** One timeline across every band, solo set, studio session and blackout, with ranked holds, hard double-booking protection, and automated sub dispatch.
**FRD sources:** FR-02.1 – FR-02.5, §5 `gigs`, `gig_lineup_splits`, §6 Google row.
**Prototype:** "Calendar & Sub Cascade": the Impossible Transit Conflict banner, the project filter pills (All / Solo Acoustic / The Kaveri Collective / Studio Sessions / Personal Blackout), the status legend, the timeline cards with hold timers, "Challenge 1st Hold (WhatsApp)", "Assign Guitar Sub", and the Sub Cascade modal (Auto-Book vs Shotgun).

---

### US-03.01 — See all my commitments on one master calendar
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | L | FR-02.1 |

**Story:** As a musician in five bands, I want every gig, session, class and blackout on one timeline, colour-coded by project, so that I can see my real availability at a glance.

**Acceptance criteria**
1. The calendar combines all workspaces I belong to and all projects or acts inside them (Band, Solo Set, Studio Session, Teaching, Personal Blackout), each with a distinct colour and label.
2. Views: **Day, Week, Month, Tour Routing** (a map or list ordered by city sequence) and the chronological **List** used in the prototype.
3. Each card shows: date, project, status chip (INQUIRY / 1st Hold / 2nd Hold / CONFIRMED / COMPLETED / CANCELLED / CONFLICT), title, city and state, key times (soundcheck, set, curfew), the hold timer if one applies, and the deal value. The deal value is hidden for roles where it is masked (US-00.06).
4. Filtering by project or status updates the view in under **200 ms offline** with 5 linked bands and 500 gigs on a mid-range Android device.
5. Crew see only the gigs they are assigned to in band workspaces.

---

### US-03.02 — Create and edit a gig manually
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | M | §5 `gigs` *(implied, not a separate FR)* |

**Acceptance criteria**
1. I can create a gig with the `gigs` fields: title, project or act, client, category (Corporate, Wedding, Festival, Club, College, Studio, Teaching), status, deal structure (LANDED / PLUS_TRAVEL), gross fee, folk/classical exemption flag, event date, venue name, venue state, load-in, soundcheck, set start and end, and curfew (default **22:00 IST**).
2. The venue can be chosen from a place search, which stores GPS coordinates for the Day Sheet.
3. Creating or editing runs the conflict checks in US-03.06 and US-03.07 before saving.
4. Creating a gig works offline (US-00.07).
5. Every create and edit is audit-logged with author and time.

---

### US-03.03 — Ranked hold lifecycle with expiry timers
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | M | FR-02.2 |

**Acceptance criteria**
1. Gig status follows this state machine: `INQUIRY → FIRST_HOLD → CONFIRMED → COMPLETED`, plus `SECOND_HOLD` (which can be promoted to FIRST_HOLD) and `CANCELLED` (reachable from any state before COMPLETED). Any other transition is rejected.
2. *Naming: FR-02.2 uses FIRST_HOLD / SECOND_HOLD while the §5 data model uses HOLD_1 / HOLD_2. Pick one before the first migration (OQ-05).*
3. A hold can have an expiry time (for example "Release 1st Hold in 48 hrs if advance unpaid"). The card shows a live countdown ("Expires in 41h 20m").
4. **When** a hold reaches its expiry time, **then** the owner is notified (push and WhatsApp utility message) with the choices "Extend", "Release" and "Confirm". The default action on expiry (auto-release or keep and flag) is a workspace setting (OQ-06).
5. **When** a FIRST_HOLD is released or cancelled, **then** any SECOND_HOLD on the same date is offered promotion to FIRST_HOLD with one tap.
6. COMPLETED is set automatically the day after the event date if the gig is still CONFIRMED, and can be undone by the user.

---

### US-03.04 — Place a 2nd hold and challenge the 1st hold
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | S | FR-02.2 |

**Story:** As a musician holding a date for one promoter, I want to accept a second hold behind it and nudge the first promoter to commit, so that I don't lose the better deal.

**Acceptance criteria**
1. **Given** a date has a FIRST_HOLD, **when** I create a SECOND_HOLD on an overlapping date, **then** both cards show the relationship ("2nd Hold • Behind NH7 Afterparty").
2. The SECOND_HOLD card offers **"Challenge 1st Hold"**. This opens a pre-filled WhatsApp message to the first-hold promoter with the date, the response deadline and a polite request to confirm or release, which I can edit before sending.
3. The response window defaults to **24 hours** and can be configured (the prototype shows 24 hours). Sending the challenge starts that timer on the FIRST_HOLD.
4. The challenge message is sent only after I tap Send. It is logged on both gigs and its hash goes into the evidence vault.

---

### US-03.05 — Block personal blackout dates across all my bands
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW | P0 | 1 (R1.3) | S | FR-02.1, FR-02.5 |

**Acceptance criteria**
1. I can create a blackout (all-day or a time range) with a private reason ("Family Wedding — No Bookings").
2. The blackout appears in every band workspace I belong to as "Unavailable", **without** the reason.
3. A band admin who tries to hold or confirm me on a blackout date gets a hard-conflict warning (US-03.06).

---

### US-03.06 — Prevent hard overlaps across acts
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | M | FR-02.3 (Hard Overlap) |

**Acceptance criteria**
1. A **Hard Overlap** is any time overlap, for the same person, between gigs that are held or confirmed (or a blackout or a Google busy block), across all of their workspaces.
2. **Given** confirming a gig would create a hard overlap with another CONFIRMED gig, **then** confirmation is **blocked** unless I enter an override reason. The override and its reason are audit-logged.
3. A hold that overlaps another hold shows a warning but is allowed.
4. Conflicts appear as a red banner and a "CONFLICT" chip in the app. The WhatsApp bot also replies with a conflict warning when an approved forward creates one.
5. Conflict checking is fully offline against local data. Any conflict involving data that has not yet synced is checked again on sync.

---

### US-03.07 — Detect impossible transit between cities
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | M | FR-02.3 (Impossible Transit) |

**Story:** As a session guitarist, I want to be warned when a Mumbai studio session ends too close to a Bengaluru soundcheck, so that I don't commit to something I physically can't reach.

**Acceptance criteria**
1. The system keeps a configurable **inter-city buffer matrix** (minimum door-to-door time for each city pair, including flight and airport transit), with a default value for unlisted pairs. Users can override a pair in their settings.
2. **Given** gig A ends at 17:00 IST in Mumbai and gig B's soundcheck is at 19:30 IST in Bengaluru, and the BOM→BLR buffer is **4h 30m**, **then** an "Impossible Transit" conflict is raised because the 2h 30m gap is less than 4h 30m.
3. The banner shows both gigs, their times, the required buffer and the shortfall, and offers "Assign a sub" (US-03.11 / US-03.13) and "Reschedule".
4. Transit conflicts follow the same confirmation rules as hard overlaps (US-03.06 AC-2).

---

### US-03.08 — Push my gigs to a dedicated Google Calendar
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | M | FR-02.4 |

**Acceptance criteria**
1. Connecting Google creates one **secondary calendar** (for example "StageLedger Gigs") using the `calendar.app.created` scope. The app never writes to my primary calendar.
2. Creating, editing or cancelling a held or confirmed gig is reflected in that calendar within **30 s**. Holds are marked tentative.
3. Event descriptions contain no masked financial fields, and contain a deep link back to the gig.
4. Disconnecting stops sync and offers to delete the secondary calendar.
5. Refresh tokens are KMS-encrypted (US-00.10). *Until sensitive-scope verification is approved, Google expires refresh tokens after 7 days. Expiry must show a "Reconnect" prompt, not a silent failure.*

---

### US-03.09 — Use my Google busy time in conflict checks without exposing it
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | M | FR-02.4 |

**Acceptance criteria**
1. The app reads busy blocks with `calendar.freebusy` and is notified of changes through `events.watch` push webhooks.
2. Busy blocks appear on my calendar as "Busy (Google)" with **no titles, attendees or descriptions** stored or shown.
3. **When** I move a personal event in Google, **then** conflict checks for the affected dates re-run within 60 s and any new conflict is raised.
4. Webhook channel renewals are automated before they expire, and a renewal failure raises an alert.
5. Calendar API usage stays within 600 requests per minute per user, with backoff on 429 responses.

---

### US-03.10 — Define band roles and ranked sub rosters
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN | P1 | 2 | M | FR-02.5 |

**Acceptance criteria**
1. For each act, I can define lineup roles (Drums, Bass, Lead Guitar, Vocals, FOH, Lights…) and assign a default member to each.
2. For each role I can rank 1st, 2nd and 3rd-call subs (and more), each with a home city, default payout and contact number.
3. Each gig's lineup is built from the act's defaults and can be edited per gig. Each lineup slot stores `role_label`, `payout_paise` and `offer_status` (§5 `gig_lineup_splits`).

---

### US-03.11 — Assign a sub manually
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN | P1 | 2 *(recommended to pull into 1)* | S | FR-02.5 (Manual) |

**Acceptance criteria**
1. From a conflict banner or a lineup slot, I can pick any roster sub and send them an offer (WhatsApp Utility template plus push), showing date, city, role, payout and a reply deadline.
2. The slot moves through `PENDING → ACCEPTED | DECLINED`. On ACCEPTED, the transit conflict for the original member is resolved by removing them from that gig.

---

### US-03.12 — Crew accept or decline a hold invitation
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| CREW | P0 | 1 (R1.3) | S | §3 ROLE_CREW |

**Acceptance criteria**
1. **Given** an admin adds me to a held or confirmed gig, **then** I get a push and WhatsApp notification and the gig shows in my calendar as "Awaiting your reply".
2. I can Accept or Decline in the app (and in WhatsApp once US-02.10 ships). The admin sees my answer immediately.
3. **When** I decline, **then** I am offered "Block this date across all my bands" (blackout, US-03.05).

---

### US-03.13 — Auto-Book cascade (sequential)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN | P1 | 2 | L | FR-02.5 (Auto-Book) |

**Acceptance criteria**
1. **When** I start an Auto-Book cascade for a slot, **then** the 1st-call sub gets a WhatsApp offer (Flow or template with Accept and Decline) with a response timer (default **2 h**, configurable per cascade).
2. **Given** the 1st call declines or the timer expires, **then** the offer moves to the 2nd call automatically, then the 3rd, and so on. Each step is logged with a timestamp.
3. **When** someone accepts, **then** the cascade stops, the slot is filled, and everyone still pending is told the slot is filled.
4. **Given** the roster runs out without an acceptance, **then** I am alerted with a suggestion to try Shotgun mode.
5. I can watch the cascade live (a feed in the modal, as in the prototype) and cancel it at any time.

---

### US-03.14 — Shotgun offer (emergency fill)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN | P1 | 2 | M | FR-02.5 (Shotgun) |

**Acceptance criteria**
1. Shotgun sends the offer to **all eligible subs** for that role at the same time. Eligibility is based on role, city and having no conflict on the date.
2. **The first acceptance wins.** Acceptance uses an atomic compare-and-set, so two near-simultaneous accepts can never both succeed. The loser immediately gets a message that the slot has been filled.
3. Late accepts after the slot is filled get the same message and create no booking.

---

### US-03.15 — Onboarding pack for the accepted sub
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, CREW (sub) | P1 | 2 | S | FR-02.5 AC |

**Acceptance criteria**
1. **When** a sub accepts, **then** they are added to the workspace as `ROLE_CREW` if they aren't already a member, and automatically receive the Day Sheet, setlist and agreed payout for that gig.
2. Their payout appears in the band split ledger (US-06.06) as Owed.
3. The original member's transit or overlap conflict is cleared, and the calendar re-renders without the conflict banner.
