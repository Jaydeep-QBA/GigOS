# StageLedger / GigOS India

Mobile-first operations, scheduling, travel and tax platform for Indian independent musicians. Requirements, user stories and the delivery plan are in [docs/](docs/README.md).

## Stack
TypeScript everywhere · **PostgreSQL 16** (RLS, money as BIGINT paise) · React Native (Expo SDK 54) · Next.js 15 · Fastify · PowerSync (planned) · AWS ap-south-1.

## Layout
| Path | What it is | Status |
|---|---|---|
| `packages/domain` | Pure rules shared by phone and server: money (paise), GST/place-of-supply, Rule 33, TDS, MSME interest, conflicts, deal P&L (incl. expense bucketing), baggage, UPI, Day Sheet timeline, change wording and curfew meter, the GST invoice engine (Rule 33 wizard, advance/balance, credit notes, amount in words) GSTR-1 working papers and the payment-reminder schedule and wording | 243 golden tests, encode the acceptance-criteria worked examples |
| `packages/schemas` | Zod enums and the strict AI-extraction contract | tested |
| `packages/db` | SQL migrations (`0001_core`, `0002_rls`, `0003_blackouts`, `0004_daysheet`, `0005_alerts`, `0006_invites`, `0007_expenses_travel_gear`, `0008_invoicing`, `0009_payment_reminders`, `0010_odr_pack`, `0011_tds_reconciliation`, `0012_notice_and_bsa`, `0013_receipts_gateway_send_now`, `0014_payment_links`, `0015_receipt_fallback`, `0016_privacy_rights`, `0017_evidence_checks`, `0018_credit_sheets`, `0019_contracts`, `0020_insight_settings`, `0021_commissions_splits`) and the permission-matrix tests | 90 permission-matrix and trigger tests on in-process Postgres |
| `apps/api` | Fastify API: WhatsApp evidence webhook, phone-OTP auth + DPDP consent, gigs / holds / conflicts / blackouts, Day Sheet with before→after diffs and acknowledgements, crew alerts (outbox + delivery worker + Expo push and WhatsApp Cloud senders), bands with phone-number invitations (WhatsApp, SMS fallback), members, lineups and offers, expenses with hashed receipt photos, travel, gear and baggage checks, the real deal P&L, and GST invoicing (tax profile with encrypted PAN/bank, clients, gap-free numbering, hashed PDF with UPI QR, payments with TDS check, MSME overdue interest, credit notes, register and GSTR-1 CSVs, payment reminders to clients by WhatsApp or email, the MSME ODR filing pack, the TDS ledger and 26AS / AIS reconciliation, the gentle s.43B(h) notice, and the BSA s.63(4)(c) court bundle, the evidence ledger with re-verification, session credit sheets with producer co-signature, e-signed engagement contracts, the home snapshot, cash flow and Tally export, manager and agent commission with statements, band split rules with UPI payouts, and a role-masked Day Sheet PDF, plus the DPDP rights desk) — all queries run under row-level security | 427 tests, including commission rules, band payouts and the Day Sheet PDF; S3 Object Lock store and production wiring still to do |
| `apps/mobile` | Expo app: sign-in and consent (EN/HI), Calendar with holds, clash banner and add-gig form, Day Sheet from real gigs with CHANGED badges, acknowledge, edit-times, push registration and crew delivery status, Band tab (create band, invite, members), accept/decline invitations and gig offers, lineup, expenses with camera receipts, travel, gear, baggage guardrail, profit card, deal editor, tax profile, clients, invoice builder with Rule 33 wizard, invoice detail with PDF share, payments and credit notes, invoice register, MSME recovery screen, TDS ledger with 26AS check, gentle notice, records-for-court bundle, client contact details, reminder timeline with pause and consent | 247 logic tests, including the insights, session-credit, contract, commission and payout screens; bundles for Android; not yet run on a device |
| `apps/web` | Next.js; GST calculator page for CA review | builds |

## Run it
```powershell
pnpm install
pnpm check                      # scope guard + typecheck + all tests
pnpm build
docker compose up -d postgres   # real PostgreSQL 16 with logical replication
$env:DATABASE_URL = "postgres://stageledger:stageledger@localhost:5432/stageledger"
pnpm --filter @stageledger/db migrate
pnpm --filter @stageledger/api dev      # dev API on :3001 — in-memory Postgres; OTP codes are printed in this terminal
pnpm --filter @stageledger/mobile dev   # Expo. Android emulator reaches the API at 10.0.2.2; for a real phone set
                                        # EXPO_PUBLIC_API_URL=http://<your-PC-LAN-IP>:3001
pnpm --filter @stageledger/web dev      # http://localhost:3000
```

## See it in a browser, with demo data
The phone app also runs in a browser, which is the quickest way to look at every screen. Push alerts do not work there. Use two terminals:
```powershell
# Terminal 1: the API, with demo mode on. Any six digits sign in. PUBLIC_BASE_URL makes promoter and signing links point at this API.
$env:DEMO = "1"; $env:PUBLIC_BASE_URL = "http://localhost:3001"; $env:DEV_CORS_ORIGIN = "http://localhost:8081"
pnpm --filter @stageledger/api dev
```
```powershell
# Terminal 2: the app in the browser, at http://localhost:8081
cd apps/mobile; $env:EXPO_PUBLIC_API_URL = "http://localhost:3001"; npx expo start --web --port 8081
```
```powershell
# Terminal 3, once the API is up: fill it with a made-up band (the data lives in memory and is gone when the API stops)
node tools/demo-seed.mjs
```
Sign in as `9820000002` (band leader and admin), `9820000003` (drummer), `9820000004` (guitarist), `9820000005` (the band's CA, read only), `9820000006` (agency manager) or `9820000007` (solo artist), with any six digits. `STRICT_OTP=1` turns the any-code shortcut off. It exists only in this dev server, never in a production build.

To record the role-by-role walkthrough video (needs Google Chrome; run the seed first, and again before every recording because the recording changes the data):
```powershell
cd tools/demo-video; npm install; npx playwright-core install ffmpeg; node record.mjs   # writes videos/StageLedger-walkthrough.webm
```

## Rules of the road
- Money is integer paise. Never use floats for rupees.
- Tax and legal rules are data (`DEFAULT_GST_RULES`, `DEFAULT_TDS_RULES` …), pending CA sign-off (docs/open-questions.docx).
- AI output never writes to gigs, invoices or calendars; only an explicit approval does.
- Evidence is hashed before anything else touches it.
- No restricted Google scopes (`pnpm guard:scopes`).

## Launch tasks for crew alerts (cannot be done in code)
- **WhatsApp:** get the Utility template `gig_change_v1` approved in Meta Business Manager. Body, three variables: `Day Sheet changed for {{1}} on {{2}}: {{3}}. Open StageLedger to acknowledge.` No promotional wording. Set `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.
- **Push:** create the EAS project (adds `extra.eas.projectId` to `app.json`) and upload Firebase Cloud Messaging credentials for Android and an APNs key for iOS. Without a project id the app skips push registration.
- **Invitations (WhatsApp):** get the Utility template `workspace_invite_v1` approved. Body, three variables: `{{1}} invited you to join {{2}} on StageLedger as {{3}}. Sign in with this number to accept.`
- **Invitations (SMS):** register the same wording as a TRAI DLT template, map it in MSG91, and set `MSG91_AUTH_KEY` and the template id. India requires a DLT-registered template for any SMS.
- **Run the workers** (`NotificationWorker` and `InviteWorker`, `runOnce` every few seconds) as their own process, using the system database role.

## Launch tasks for receipts
- **Storage:** receipts go through the same `EvidenceStore` as WhatsApp evidence. In production point it at the S3 bucket with Object Lock (WORM) and KMS in `ap-south-1`. In development they are written to `.evidence-local/`.
- **Android build:** the camera and photo-library permission texts are already in `app.json` (`expo-image-picker` plugin); store listings must describe why they are used.

## Launch tasks for invoicing
- **Encryption keys:** PAN and bank account numbers are encrypted with AES-256-GCM. Set `FIELD_ENCRYPTION_KEY` (64 hex chars) and `FIELD_HASH_KEY` (32+ hex chars) from KMS-wrapped secrets; the dev server uses throwaway keys. Losing the encryption key makes stored PAN and bank details unreadable.
- **CA sign-off:** GST rates/exemptions, TDS section and rates, the Rule 33 conditions, MSME interest and the GSTR-1 file layouts are data (`DEFAULT_GST_RULES`, `DEFAULT_TDS_RULES`) and need a Chartered Accountant's review before first real invoice (OQ-01/03/10/19/20/25).
- **Invoice PDFs** go through the same WORM `EvidenceStore` as receipts; the SHA-256 is recorded on the invoice and in `evidence_artifacts`.
- **Not built yet:** UPI QR inside the app (it is on the PDF; hidden above ₹1 lakh). The 26AS/AIS import and the GSTR-1 export are built (see their launch tasks).

## Launch tasks for payment reminders
- **WhatsApp templates (Utility):** `payment_due_v1` — `Hello {{1}}, this is a reminder that invoice {{2}} for {{3}} is due on {{4}}. If you have already paid, please ignore this message. — {{5}}`; `payment_overdue_v1` — `Hello {{1}}, invoice {{2}} for {{3}} is now {{4}} days past its due date. If you have already paid, please share the payment reference. — {{5}}`; `payment_overdue_msme_v1` — the same, plus: `{{5}} is registered under Udyam as a micro or small enterprise; payment to such suppliers is governed by section 15 of the MSMED Act, 2006 and section 43B(h) of the Income-tax Act, 1961.` Keep the wording factual and non-threatening or Meta will reclassify it.
- **Email:** implement `EmailSender` with Amazon SES (verified domain, SPF/DKIM). The dev server prints emails to the console.
- **Run `ReminderWorker`** (`runOnce` every minute is plenty) beside the other workers, using the system role.
- **Consent:** nothing is sent until a manager grants the DPDP purpose `CLIENT_PAYMENT_REMINDERS`; withdrawing it stops reminders immediately. Reminders carry no bank or UPI details.
- **Not built yet:** an automatic email fallback when WhatsApp reports "not delivered" (see the receipts launch tasks for what is built).

## Launch tasks for the MSME ODR pack
- **Portal mapping:** the numbered folder layout (`01_Udyam_Certificate.pdf` … `06_Ledger_Extract.csv`) is a working mapping to the document headings on odr.msme.gov.in. Check it against the live portal before release and every quarter. The app never files; the artist uploads the files.
- **CA/legal sign-off (OQ-20):** when interest starts, how a part month is counted, and the rate (3x RBI Bank Rate, default 17.25%, a dated parameter) need confirming. The notice wording should be reviewed by a lawyer.
- **Not built yet:** contract file and the 15-day deemed-acceptance marker (the gentle s.43B(h) notice and the BSA certificate are built).

## Launch tasks for TDS and Form 26AS
- **What it does:** the TDS ledger (by FY, quarter, deductor TAN; CSV export; readable by the CA, not by crew) and the 26AS / AIS check. A manager picks a file; the API parses it in memory and keeps only its SHA-256, the counts and any entries no invoice claimed (`tds_imports`, append-only). Each ledger row gets `MATCHED`, `MISSING_IN_26AS`, `MISMATCH`, `TIMING_LAG` or stays `PENDING`, with a plain-language note. The drafted email to a deductor opens in the phone's mail app; the app never sends it.
- **Formats:** AIS JSON, CSV, the `^`-separated Form 26AS text file and Excel (.xlsx). Column names are matched loosely. The tests use invented samples with made-up TANs. **Before release, run a real, anonymised file of each kind from the portal and TRACES through `parseTdsFile`** — the real layouts are the likeliest thing to differ, and any row that cannot be read is listed, not dropped.
- **CA sign-off (OQ-03/19):** sections and rates are `DEFAULT_TDS_RULES`; 194J and s.393(1) are treated as the same charge when matching. Matching tolerates ₹1 and accepts either the pre-GST fee or the invoice total as the gross, since some deductors ignore Circular 23/2017. A different quarter inside the same FY counts as a mismatch for now; the CA may prefer to match on the payment quarter.
- **Not built yet:** TDS ledger rows are created at invoice issue, so an invoice paid in a later quarter is still filed under its invoice quarter; no Form 16A tracking; no web view of the ledger.

## Launch tasks for the gentle notice and the court bundle
- **Gentle s.43B(h) notice (US-08.09):** shown only once an MSME invoice is past the 45-day limit and still owed. The artist reads and edits the email, then confirms (the API refuses without `confirm: true`). It needs the DPDP purpose `CLIENT_PAYMENT_REMINDERS`, one notice per 7 days, and goes with the invoice PDF attached (which carries the UPI QR when the amount is within the UPI cap). The exact text and its SHA-256 are kept in the vault and in the append-only `invoice_notices` log whether or not delivery worked, and sent notices appear in the ODR pack's delivery proof.
  - **WhatsApp template (Utility):** `msme_gentle_notice_v1` with five parameters: client, invoice number, amount, days overdue, supplier. The wording is the `whatsappText` in `packages/domain/src/notice43b.ts`; submit exactly that to Meta. WhatsApp text cannot be edited by the artist.
  - **Email:** the real `EmailSender` (SES) must now send attachments; the dev sender prints the file name. Wording needs lawyer/CA review (OQ-20).
- **BSA s.63(4)(c) bundle (US-09.04):** a manager picks up to 50 vault items; the API re-checks each file's SHA-256 against its record (it refuses to bundle one that no longer matches), and returns a ZIP of the originals, `MANIFEST.csv/.json`, a hash list and `Certificate_s63_4_c.pdf`. The bundle's hash is logged in the append-only `bsa_bundles` table and the ZIP is itself stored in the vault. The same selection on the same day gives the same ZIP.
  - **Release gate (AC-4):** the certificate template (`BSA_TEMPLATE_VERSION`, currently `v0-draft`, marked as unreviewed on the page) must be reviewed by an Indian litigation advocate before release. Part B is blank and says so prominently.
  - **Not built yet:** the system and server metadata in Part A is limited to region, storage key and timestamps; an advocate may want more. A decision on how WORM retention interacts with DPDP erasure is still open (OQ-11).

## Launch tasks for delivery receipts, the payment gateway and "Send reminder now"
- **WhatsApp delivery receipts:** in Meta Business Manager subscribe the webhook to the `messages` field (it carries the `statuses` callbacks too). Reminders, gentle notices and "Send reminder now" messages are linked to Meta's message id in `wa_messages`; callbacks only move a message forward (sent, delivered, read), a late "failed" never undoes a delivery, and ids we did not send are ignored. The timeline and notice history show "Delivered" or "Read", and the MSME pack's delivery proof lists the receipts. A "failed" receipt is shown but does not trigger an automatic email fallback yet.
- **Payment gateway (Razorpay):** set `RAZORPAY_WEBHOOK_SECRET` and point a webhook for `payment.captured`, `payment_link.paid` and `order.paid` at `POST /webhooks/payments/razorpay` (HMAC-SHA256 of the raw body in `X-Razorpay-Signature`; without the secret the route is not served). **Whoever creates the payment link must put the invoice id in the payment notes as `invoice_id`** — there is no link creation in this app yet. Each Razorpay payment id is applied once; amounts above what is owed, payments on a paid, cancelled or credit-noted invoice, unknown invoices, non-INR or non-captured payments are kept in `gateway_events` as REJECTED or IGNORED and shown to managers at `GET /workspaces/:id/gateway-events` (no mobile screen yet). Applied payments are marked `source = GATEWAY` with no TDS, and the invoice-paid trigger cancels pending reminders as for a manual payment. The raw callback is stored write-once and hashed.
- **Send reminder now (`GET/POST /invoices/:id/reminders/send-now`):** the artist sees the exact message and recipient, then confirms (`confirm: true` required). Needs consent, a reachable client and money still owed; at most one a day; WhatsApp first, then email if WhatsApp fails; every attempt is logged on the timeline as "Sent by you" and does not disturb the automatic schedule. Uses the same WhatsApp templates as the automatic reminders.

## Launch tasks for payment links
- **Razorpay keys:** set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` (a live key only after the sandbox run below). Without them the invoice shows no payment-link button and the API says online payment is not set up. The webhook secret (`RAZORPAY_WEBHOOK_SECRET`) is separate and must also be set for payments to come back and mark invoices paid.
- **What it does:** `GET/POST /invoices/:id/payment-link` and `POST .../cancel`. One live link per invoice, for exactly what is still owed (Razorpay `accept_partial` is off), valid 30 days, with `notes.invoice_id` set so the webhook can find the invoice. Razorpay does not message the client (`notify` is off); the artist shares the text from the app. If part of the invoice is paid later the link is marked out of date; asking again closes it at Razorpay first and makes a new one. If Razorpay will not close the old link, no new one is made. The payment that settles the invoice marks the link PAID.
- **Check in the Razorpay sandbox before release:** the request body in `RazorpayLinks` follows the published Payment Links API but has only been tested against a fake. Create a link, pay it with a test UPI/card, and confirm the webhook marks the invoice paid.
- **Not built yet:** the link is not printed on the invoice PDF or put into the automatic WhatsApp reminders (that needs template changes and re-approval by Meta), and cancelling an invoice does not close its link.

## Launch tasks for the GSTR-1 export
- **What it makes:** for one calendar month, or one calendar quarter (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec) for QRMP filers, `GET /workspaces/:id/gstr1/export?from&to&format=zip|json` gives either a ZIP (the portal JSON, the CSV working papers table by table, and a README for the CA) or just the JSON the GST portal accepts. `GET .../gstr1/summary` shows counts and totals first. The same period gives the same bytes; the SHA-256 is in `X-Export-Sha256`. Owners, admins and the accountant can export; crew cannot. Only regular GST-registered suppliers can (composition taxpayers file CMP-08, unregistered ones file nothing). The app does not file the return.
- **Before release (CA sign-off, plan gate G6):** the portal JSON follows the offline-tool schema as we understand it (`b2b`, `b2cl`, `b2cs`, `nil`, `cdnr`, `cdnur`, `hsn`, `doc_issue`) and has **never been uploaded to the real portal or offline tool**. Upload a real month through both and fix any rejection. The 20-invoice CA-verified fixture in US-07.12 AC-4 does not exist yet; the tests use a small invented set.
- **Aggregate turnover (`gt`, `cur_gt`) is not worked out.** `gt` can be passed as `&gt=<paise>` for the previous year; `cur_gt` stays 0. The CA confirms both. HSN rows are per SAC, not per SAC and rate. Debit notes, amendments (b2ba etc.), exports and advances received (`at`/`txpd`) are not covered.

## Settings the API reads
- `PUBLIC_BASE_URL`: the address clients and producers open for the signing pages (`/c/:token` for credits, `/k/:token` for contracts). Without it the links point at localhost.
- `IP_HASH_SECRET`: key used to hash signers' IP addresses in the contract audit trail. Set a long random value in production.
- Contract and credit-sheet messages are sent through console stand-ins in `main.ts` until real WhatsApp and email senders are wired in.
- `OPS_TOKEN`: protects the operations endpoints (breach register, drills, `/ops/status`, `/metrics`, `POST /ops/provider-signals`), sent as the `x-ops-token` header. Leave it unset in development. `/ready` is open and checks the database.
- `AI_DOC_CAP` and `FREE_AI_DOC_CAP`: how many documents a workspace may send to the AI reader each month (defaults 150 paid, 20 Free; the Free figure is a placeholder). Past the cap a document is still stored and hashed, then goes to manual review.
- `PRIVACY_CONTACT_EMAIL`: shown on the `/privacy` page and added, with a link, to every email we send to a client, promoter or other third party.
- `AVIATIONSTACK_KEY`: turns on the flight watcher (delay and gate alerts). Without it the watcher is off and flights show no live status.
- `SES_TOPIC_ARNS`: comma-separated SNS topic ARNs the `/webhooks/ses` endpoint accepts. A message from any other topic is refused.

## Launch tasks for plans, notice, sync and monitoring
- **Plans:** a Free workspace gets 5 gigs a month (cancelled ones still count). The plan changes only through billing (system role), never from the app, and no payment flow exists yet, so nothing can upgrade a workspace except a database update.
- **Privacy notice:** the wording on `/privacy` and in the email footer is a draft and needs counsel before release. The WhatsApp notice template `privacy_notice_v1` still needs Meta approval, as do `sub_offer_v1` and `sub_filled_v1` for substitute offers.
- **Offline sync:** the phone queues gig edits and "I have seen this" acknowledgements while offline (`POST /sync/writes`, idempotent by write id). A clash is shown as Before / Theirs / Mine and nothing is overwritten until the person chooses. Notes fields are merged line by line. Issued invoices are never changed from the queue. A new gig added offline (`GIG_CREATE`) is created when the phone reconnects; if the Free plan limit or a crew rule refuses it, it stays in the queue marked "could not be applied" for the person to see. **Not built:** the full local copy (PowerSync), offline reading and search. Draft invoices cannot be edited online either, so there is nothing to queue.
- **Monitoring:** `/metrics` and `/ops/status` give request counts, latency percentiles, RLS violations and the error budget against a 99.5% availability target. Nothing pages anyone yet: connect the alert output to a pager. Bounces and complaints arrive through `POST /webhooks/ses`: create an SNS topic for SES events, subscribe `https://<api>/webhooks/ses` to it and list the topic in `SES_TOPIC_ARNS`. Signatures are verified; the subscription is confirmed automatically for a listed topic. A permanent bounce or a complaint puts the address on a suppression list and we never email it again. This has been tested only against signed test messages, not a live SES account. Template-quality figures still come in through `/ops/provider-signals` until the Meta webhook is connected.
- **Show day:** drift alerts and the safe-gig log are built, including voice notes (up to 4 minutes) and photos. Entries are sealed on the phone and the server holds only ciphertext, so a lost key means lost entries. Recording and playback have not been run on a real device.
- **Plans:** managers see the plan and this month's usage on the plan screen (opened from the Band screen).
- **Flight alerts:** a pasted ticket or hotel voucher is read into travel legs for the person to check (rules only, no AI). The flight watcher uses AviationStack, which has **not** been checked against the live service: confirm the plan you buy includes live flights, and check how it labels local times against UTC. Alerts go to the traveler and the managers by push, falling back to WhatsApp template `flight_alert_v1` (needs Meta approval).
- **Inbound WhatsApp:** messages from a known number are read by simple rules into proposals (a gig enquiry, a travel booking, a note, or a stored file) that a manager approves or dismisses in the inbox. Nothing is written without approval. Voice notes are stored but not transcribed, and images and documents are not read: there is no speech-to-text or OCR yet. Pasted UPI payment text is read; screenshots are not.
- **Payout messages:** a band member is told by push, falling back to WhatsApp template `payout_recorded_v1` (needs Meta approval), when their payout is recorded.
- **Substitutes:** an invited sub with no account gets an invitation only; the bandleader adds them to the lineup after they join.

## Launch tasks for session credits and contracts
- **WhatsApp templates to submit to Meta:** `credit_cosign_v1`, `credit_cosigned_v1`, `contract_sign_v1` and `privacy_notice_v1`, plus `flight_alert_v1` and `payout_recorded_v1`, and the earlier ones for reminders, receipts and invitations. Until each is approved, sending falls back to email where an address exists, and a failed send puts the document back to draft.
- **Lawyer sign-off:** the contract wording (`contract-v0.1-draft`) has not been reviewed by a lawyer and says so in its footer. `CONTRACT_TEMPLATE_VETTED` stays false until counsel approves the text and the cancellation tiers. Counsel must also confirm that an OTP plus link signature is enough for these agreements (OQ-21).
- **SMS or WhatsApp delivery of the signing OTP** needs a live provider. Tests use a fake.
- A signed contract does **not** issue the advance invoice by itself. The artist is shown the advance amount and confirms it, because issued invoices cannot be edited.

## Launch tasks for insights, commission and band payouts
- **Tally:** the import file follows Tally's voucher XML as we understand it and has never been loaded into a real Tally Prime company. Import one month into a test company and fix any ledger or voucher rejection. The ledger names are editable in the insight settings.
- **Commission:** rate caps (booking agent 15%, manager 20%, both 35%) and the sunset tiers are the product's own defaults. A confirmed gig keeps the rules it was confirmed with. If a gig is changed back to a hold and re-confirmed, it takes the rules in force then. Late expense approvals need "Recalculate commission" on a completed gig (a button on the payouts screen).
- **Band payouts:** the pool shared out is the gig's fee after approved costs and commission. Payouts are worked out the first time a manager opens the gig after every client invoice is paid. The app only builds the `upi://pay` link and records the UTR the manager types in. It never holds or moves money. A manager can paste the UPI success text to fill in the UTR; reading a screenshot is **not built**. Members are messaged when a payment is recorded and see the amount and UTR in the app.
- **Day Sheet PDF:** made by the server, so it needs a connection. Making it on the phone when offline is not built.

## Not built yet
The agency suite, riders, promoter advance link, drift alerts, safe-gig toolkit (text, voice and photo), substitute cascade, plan limits and plan screen, privacy notice, observability, the offline write queue (edits, acknowledgements and new gigs), voucher parsing, flight alerts, WhatsApp ingestion proposals, payout messages and SES bounce handling are built (see the launch tasks above for what each still needs from outside). What is left:
- Google Calendar push and busy sync (needs Google OAuth credentials).
- Speech-to-text for voice notes, reading images and documents, and OCR of UPI payment screenshots (only text is read today). No Flow endpoint yet.
- Full offline-first: PowerSync local replication, offline reading and search.
- A pager hooked to the alert output, and a payment flow for plan upgrades.
- Anything needing sign-off or credentials: CA, lawyer and advocate review, Meta template approval, GST portal, Razorpay and Tally trials, device runs, S3/SES/SMS accounts, and counsel on e-signature (OQ-21) and erasure against WORM retention (OQ-11).
