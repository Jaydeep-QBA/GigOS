# StageLedger / GigOS India

Mobile-first operations, scheduling, travel and tax platform for Indian independent musicians. Requirements, user stories and the delivery plan are in [docs/](docs/README.md).

## Stack
TypeScript everywhere · **PostgreSQL 16** (RLS, money as BIGINT paise) · React Native (Expo SDK 54) · Next.js 15 · Fastify · PowerSync (planned) · AWS ap-south-1.

## Layout
| Path | What it is | Status |
|---|---|---|
| `packages/domain` | Pure rules shared by phone and server: money (paise), GST/place-of-supply, Rule 33, TDS, MSME interest, conflicts, deal P&L, baggage, UPI, Day Sheet timeline and curfew meter | 69 golden tests, encode the acceptance-criteria worked examples |
| `packages/schemas` | Zod enums and the strict AI-extraction contract | tested |
| `packages/db` | SQL migrations (`0001_core`, `0002_rls`, `0003_blackouts`, `0004_daysheet`) and the permission-matrix tests | 36 permission-matrix tests on in-process Postgres |
| `apps/api` | Fastify API: WhatsApp evidence webhook, phone-OTP auth + DPDP consent, gigs / holds / conflicts / blackouts, Day Sheet with before→after diffs and acknowledgements (all queries run under row-level security) | 85 tests; S3 Object Lock store and production wiring still to do |
| `apps/mobile` | Expo app: sign-in and consent (EN/HI), Calendar with holds, clash banner and add-gig form, Day Sheet from real gigs with CHANGED badges, acknowledge and edit-times | 47 logic tests; bundles for Android; not yet run on a device |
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

## Rules of the road
- Money is integer paise. Never use floats for rupees.
- Tax and legal rules are data (`DEFAULT_GST_RULES`, `DEFAULT_TDS_RULES` …), pending CA sign-off (docs/open-questions.docx).
- AI output never writes to gigs, invoices or calendars; only an explicit approval does.
- Evidence is hashed before anything else touches it.
- No restricted Google scopes (`pnpm guard:scopes`).
