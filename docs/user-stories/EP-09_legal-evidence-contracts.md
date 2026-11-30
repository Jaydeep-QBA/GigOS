# EP-09 — BSA s.63 Evidence Vault & India-Law Contracts

**Goal:** Every deal artifact is hashed and locked at ingestion so it can be produced as admissible electronic evidence, and gigs can move from hold to confirmed on a signed Indian contract.
**FRD sources:** FR-08.1, FR-08.2, NFR-05, §5 `evidence_artifacts`, §2.1 Evidence Vault row.
**Prototype:** Vault → "BSA Section 63 Evidence Vault": the ledger table (Artifact & Gig, Channel & Sender, Timestamp IST/UTC, SHA-256, WORM Status LOCKED), "Generate Section 63(4)(c) Certificate Bundle" modal (Part A auto-filled, Part B for advocate, Download Evidence Bundle). Inbox detail shows "BSA SHA-256: 9f84c2e1…097b04".

---

### US-09.01 — Hash and lock every artifact at ingestion
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| Platform | P0 | 1 (R1.1) | L | FR-08.2, NFR-05 |

**Acceptance criteria**
1. For every inbound artifact (WhatsApp JSON and media, `.eml`, Picker file, app upload, magic-link upload or confirmation, outgoing challenge or demand messages), a **SHA-256 digest is computed over the raw bytes before any transformation**, and before or at the moment of storage.
2. The raw payload is written to an S3 bucket in `ap-south-1` with **Object Lock in Compliance (WORM) mode** and KMS encryption. The retention period is configuration, and its value depends on OQ-11.
3. An `evidence_artifacts` row records: `sha256_hex` (immutable; no UPDATE grant), `raw_object_key`, `source_channel`, `sender_meta` (phone or email, display name), `source_webhook_id`, `ingested_at_utc`, `server_region`, plus links to the gig, transcript and extraction.
4. Hashing and storage happen **before** STT or LLM processing. If storage fails, the item is retried and never processed unhashed.
5. A daily integrity job re-hashes a random sample of objects and alerts on any mismatch.

---

### US-09.02 — Browse my evidence ledger
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | S | FR-08.2 |

**Acceptance criteria**
1. The ledger lists artifacts showing: artifact type and title, linked gig, channel and sender, timestamp in **IST and UTC**, the full SHA-256 (truncated with copy), and WORM status (LOCKED).
2. I can filter by gig, channel, date and client.
3. Approving an inbox item adds the artifact to the ledger straight away. Archived drafts stay in the ledger too.
4. Metadata is available offline. Raw media downloads on demand.

---

### US-09.03 — Verify an artifact's integrity
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, advocate (via export) | P0 | 1 (R1.5) | S | FR-08.2 AC |

**Acceptance criteria**
1. Downloading any artifact and re-hashing it with any standard SHA-256 tool gives exactly the ledger digest (**100% match**, tested automatically across every channel type).
2. An in-app "Verify" action re-hashes the stored object and shows *Match* or *Mismatch*. A mismatch raises a P1 security incident.

---

### US-09.04 — Export a BSA s.63(4)(c) certificate bundle
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN | P0 | 1 (R1.5) | M | FR-08.2 |

**Acceptance criteria**
1. For one or more selected artifacts, "Generate s.63(4)(c) bundle" produces a ZIP containing: the raw payloads, a manifest (CSV/JSON) of digests and metadata, and a certificate PDF with **Part A pre-filled** (hash value, algorithm, system and server metadata, region, ingestion timestamps, chain of custody).
2. **Part B** (the certifying expert or advocate) is left blank, with a prominent disclaimer that Part B must be reviewed and signed by a practicing advocate or expert before submission to court.
3. The bundle itself is hashed and logged.
4. The certificate template is reviewed by an Indian litigation advocate before release (a release gate).

---

### US-09.05 — Generate and e-sign an India-law performance contract (Phase 2)
| Persona | Priority | Phase | Size | FRD |
|---|---|---|---|---|
| SOLO, ADMIN, GUEST_PROMOTER (signer) | P1 | 2 | XL | FR-08.1 |

**Story:** As a musician who usually works on a WhatsApp handshake, I want a lawyer-vetted contract filled in from the gig details and signed by the promoter on their phone, so that my terms are enforceable.

**Acceptance criteria**
1. Lawyer-vetted templates (Indian Contract Act 1872) exist for performance and studio-session engagements. They are auto-filled from gig fields: deliverables, soundcheck and curfew clause, advance and balance milestones, the **tiered cancellation schedule** (>60 days, 30–60 days, 7–30 days, <7 days, with configurable percentages), force majeure, sub ("dep") policy, recording and **AI-voice restrictions**, and a safe-venue clause.
2. I can edit clause values (not the legal wording) before sending.
3. The client signs through an **OTP e-sign link**, using the magic-link portal (US-04.08). The audit trail records signer name, phone, OTP verification time, IP hash and a document hash.
4. **When** the client signs, **then** the gig moves from **FIRST_HOLD to CONFIRMED** (running conflict checks), the **Advance invoice** is generated (US-07.08) in draft for my confirmation, and the signed PDF and audit trail are archived in the evidence vault.
5. *Whether OTP e-sign is enough under the IT Act for every contract type should be confirmed by counsel (OQ-21).*
