# EP-04 — Live Show Day Sheet, Change Broadcast, Rider & Promoter Magic-Link

**Goal:** Every confirmed gig becomes a one-page, offline, dark-mode Day Sheet. Changes are broadcast as explicit diffs with read receipts, and promoters can complete the advance without an account.
**FRD sources:** FR-03.1 – FR-03.5, NFR-01, NFR-02, NFR-07.
**Prototype:** "Day Sheet & Baggage": gig tabs (14 Dec Pune / 20 Dec Mumbai / 24 Dec Goa), "Simulate Schedule Change", the Last-Minute Diff Broadcast banner with "4 / 5 Crew Acknowledged" and "Tap to Acknowledge", the timeline with the CHANGED badge, the 10:00 PM Curfew Meter, the Flight & Hotel Advance card, and the Promoter Magic-Link Preview modal.

---

### US-04.01 — Auto-compiled offline Day Sheet for every confirmed gig
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | L | FR-03.1, NFR-01, NFR-02 |

**Story:** As a performer on show day, I want everything about the day on one screen that loads instantly with no signal, so that I never have to dig through WhatsApp backstage.

**Acceptance criteria**
1. **When** a gig becomes CONFIRMED, **then** a Day Sheet is generated automatically with these sections: Travel and Transfers, Hotel check-in and check-out, Load-in, Soundcheck, Doors, Set start and end, **Hard Municipal Curfew** (default 22:00 IST), Venue with GPS pin, On-site POC, Dress Code, and Hospitality notes.
2. Entries are shown as a chronological timeline in IST. The curfew entry is visually distinct (red).
3. With the device in Airplane Mode, the Day Sheet loads in under **300 ms**. Cold start to an interactive Day Sheet is under **1.5 s** on a 4 GB Android device.
4. Each crew member sees their **own** travel legs and hotel on the Day Sheet, never other members' PNRs, unless they are an admin.
5. Gigs on the same or nearby dates appear as tabs (prototype) so the user can switch between sheets.
6. A "Cached offline" indicator shows when the sheet was last synced.

---

### US-04.02 — One-tap actions on the Day Sheet
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | S | FR-03.1 AC |

**Acceptance criteria**
1. Addresses, PNRs, hotel confirmation numbers and phone numbers can each be copied with one tap.
2. The POC can be called or messaged on WhatsApp with one tap.
3. "Navigate" hands the venue coordinates to Google Maps, and "Ride" hands them to Uber or Ola. Both work offline because the coordinates are stored locally, though the receiving app still needs a connection.

---

### US-04.03 — Export the Day Sheet as a light PDF
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | S | FR-03.1 |

**Acceptance criteria**
1. "Export PDF" produces a single-file Day Sheet of under **2 MB** that respects role masking. A crew export never contains gross fees.
2. The PDF can be shared directly to WhatsApp and is generated on the device when offline.

---

### US-04.04 — Curfew meter and wrap-up cue
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | S | FR-03.1, FR-03.3 (basic) |

**Acceptance criteria**
1. The Day Sheet shows the curfew time and the remaining set window (for example a 20:30 set start, 22:00 curfew and 75-minute set give a "01h 30m set window" and a hard wrap-up cue at 21:45).
2. **Given** a timing change makes set end later than curfew, **then** a red warning is shown, and when the gig is CONFIRMED that warning blocks saving unless an override reason is entered.
3. Live drift tracking and countdown cues are in US-04.09 (Phase 3).

---

### US-04.05 — Before → After diff on critical changes
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, CREW | P0 | 1 (R1.3) | M | FR-03.2 |

**Acceptance criteria**
1. Critical fields are: call or load-in time, soundcheck, doors, set start and duration, curfew, venue, flight time, and gig status (cancellation).
2. **When** any critical field changes (through manual edit, approved inbox update, magic link or conflict resolution), **then** `day_sheet_version` increments and a diff card is created with the field, old value, new value, author and timestamp (for example "Soundcheck shifted: 17:00 IST → 16:15 IST — by Vikram Sethi (Promoter POC), 14 mins ago").
3. Changed fields show a highlighted **CHANGED** badge on the Day Sheet until every recipient has acknowledged.
4. The full change history is viewable per gig.

---

### US-04.06 — Broadcast changes and track acknowledgements
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, CREW | P0 | 1 (R1.3) | M | FR-03.2 |

**Story:** As a bandleader, I want every affected crew member alerted to a last-minute change and to see who has confirmed reading it, so that I know exactly who to phone.

**Acceptance criteria**
1. **When** a diff is created, **then** every affected member gets a mobile push **and** a WhatsApp Utility template message containing the diff, with no promotional text.
2. Each recipient can tap **Acknowledge**, in the app (works offline and syncs later) or from the WhatsApp message.
3. The admin sees a counter ("4 / 5 Crew Acknowledged") and a per-person list (acknowledged ✓ / pending).
4. **Given** a member has not acknowledged within a configurable window (default 30 min, or 15 min when the change is within 6 h of the event), **then** the admin sees a "Call now" action for that member. *(Default values are assumptions; see OQ-17.)*
5. A new change resets acknowledgement for everyone affected by that change.

---

### US-04.07 — Reusable tech rider, input list and stage plot
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.3) | M | FR-03.4 |

**Acceptance criteria**
1. For each act or lineup I can store versioned Tech Rider PDFs, a structured Input List (channel, source, mic or DI, stand) and Stage Plot images (for example "Technical Rider & Stage Plot v2.4").
2. Each gig links one rider version by default, and I can change it per gig.
3. Riders are available offline on the Day Sheet for crew.

---

### US-04.08 — Promoter magic-link to complete the show advance
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| GUEST_PROMOTER, SOLO, ADMIN | P0 | 1 (R1.3) | L | FR-03.4, §3 ROLE_GUEST_PROMOTER |

**Story:** As a festival coordinator, I want to open a link on my phone, confirm the rider, upload the band's tickets and lock timings without creating an account, so that the advance is done in minutes.

**Acceptance criteria**
1. The artist or admin generates a passwordless link scoped to **exactly one** gig's Show Advance. It expires (default: 2 days after the event) and can be revoked at any time.
2. Opening the link in a mobile browser needs no sign-up. *The prototype's vault shows "Magic-Link (OTP Verified)". The proposal is that viewing needs only the link, while signing or locking actions need a mobile OTP to identify the signer (OQ-07).*
3. The promoter can: (a) review rider items and mark each as **Provided by venue** or **Gap**, with a comment; (b) upload flight and hotel PDFs; (c) confirm or propose load-in, soundcheck and curfew times; (d) view the invoice and UPI QR (US-07.09).
4. The promoter **cannot** see internal splits, crew payouts, private notes, other gigs, or the artist's margin.
5. Uploaded tickets go through the extraction pipeline and arrive in the artist's **Review Inbox** as drafts. *The prototype shows them "synced to crew Day Sheets" directly, but NFR-06 forbids unverified AI writes, so the artist must approve them (OQ-08).*
6. **When** the promoter confirms the rider and times, **then** the confirmed rider is locked as a gig **addendum** (PDF), its SHA-256 hash is stored in the evidence vault, and the confirmed times become critical-field changes that trigger the broadcast in US-04.06.
7. Every promoter action is logged with timestamp, IP hash and the OTP-verified phone number (where applicable).

---

### US-04.09 — Curfew and soundcheck drift alerts (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| ADMIN, SOLO | P1 | 3 | L | FR-03.3 |

**Acceptance criteria**
1. On show day, the stage manager or artist can record the actual start of soundcheck and of earlier acts, or log a delay in minutes.
2. The system recalculates the remaining buffer before curfew and the impact on set times, and offers a shortened set or a new set time.
3. Countdown cues fire at **10, 5 and 2 minutes** before the required wrap-up, as push notifications and on a full-screen stage-view mode.
4. A recorded delay sends a written schedule update to artist management through the US-04.06 broadcast.
5. Multi-stage festival curfew interlocking (several stages sharing one curfew) is supported in the Agency suite (US-11.07).

---

### US-04.10 — Safe-Gig toolkit and encrypted incident log (Phase 3)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW | P2 | 3 | M | FR-03.5 |

**Acceptance criteria**
1. Every Day Sheet has a discreet Safe-Gig entry showing local emergency numbers (112 and city-specific numbers) and one-tap live-location sharing with a trusted contact I nominate.
2. I can write private incident entries (text, photo, audio). Each is timestamped, SHA-256 hashed and encrypted with a key only I can use. They are **invisible** to band admins, promoters and platform support.
3. I can export an incident with its integrity metadata (hash, timestamps) for police or legal use.
