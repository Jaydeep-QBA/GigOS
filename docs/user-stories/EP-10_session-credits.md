# EP-10 — Studio Session Credit & Split Sheet Registry

**Goal:** Stop session players losing performer credits and royalties by locking credit metadata, co-signed by the producer, at the session itself.
**FRD sources:** FR-09.1, §5 `session_credits`, `users.iprs_id`, `users.isamra_id`.
**Prototype:** Vault → "Studio Session Credit & Split Sheet": track title ("Monsoon Highway"), composer, producer and label, co-sign status (AWAITING → VERIFIED & CO-SIGNED), a musician table (legal and stage name, role, IPRS/ISAMRA ID, rights clause, session fee), and "Request Producer WhatsApp Co-Sign". The Mumbai Day Sheet has a timeline item "Lock IPRS/ISAMRA Session Credit Sheet before wrap".

---

### US-10.01 — Create a credit sheet for a studio session
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P1 | 2 | M | FR-09.1 |

**Acceptance criteria**
1. For any gig of category `STUDIO_SESSION`, a credit sheet is created automatically with: track or album working title, composer, producer and label, date and studio, and for each musician their legal name, stage name, instrument or vocal role, IPI / IPRS / ISAMRA IDs (pre-filled from profiles), **rights type** (Work-for-Hire with mandatory credit, or Performer Royalty Retained, plus an optional publishing %), and session fee.
2. The session's Day Sheet shows a reminder to lock the credit sheet before wrap.
3. I can add several tracks per session.

---

### US-10.02 — Producer co-sign over WhatsApp or email
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, producer (external) | P1 | 2 | M | FR-09.1 |

**Acceptance criteria**
1. "Request Producer Co-Sign" sends the producer a link by WhatsApp Utility template or email. The producer reviews the sheet and signs with a mobile OTP. No account is needed.
2. Status moves `DRAFT → AWAITING_PRODUCER → CO_SIGNED` (or `DISPUTED` with a comment). `cosigned_at` and the signer identity are recorded.
3. On co-sign, the PDF and the structured metadata are hashed into the evidence vault, and every listed musician who is a user is notified.
4. A co-signed sheet is immutable. Any change needs a new version and a new co-signature.

---

### US-10.03 — My permanent discography ledger
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, CREW | P1 | 2 | S | FR-09.1 AC |

**Acceptance criteria**
1. All my co-signed credits appear in a personal discography ledger that **stays with me** across workspaces, even if I leave the band workspace.
2. I can export the co-signed PDF and a structured **metadata CSV** (track, role, IDs, rights type, date, producer, label) for IPRS or ISAMRA submissions.
