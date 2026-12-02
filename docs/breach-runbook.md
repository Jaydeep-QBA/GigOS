# Personal-data breach runbook (DPDP Rules, Rule 7) — US-01.06

**Draft for the DPO and counsel to approve (plan gate G9).** There is no materiality threshold: every breach is reported.

## Clock
| When | What |
|---|---|
| Detection (T0) | Anyone who suspects a breach tells the on-call engineer and the DPO at once. Write down the time. |
| T0 + 1 h | Contain: rotate keys and tokens, disable the affected route or account, keep logs. |
| T0 + 4 h | Declare the incident (below). The tool works out who is affected and sets the 72-hour deadline. |
| As soon as known | Tell affected users (below) and the Data Protection Board (intimation). |
| T0 + 72 h | Full report to the Board: what happened, when, which data, how many people, what we did, who to contact. |

## Using the tooling
All calls need the operator token in `X-Ops-Token` (env `OPS_TOKEN`; the routes do not exist without it).
1. **Declare:** `POST /ops/breaches` with `{ "description": "...", "categories": ["IDENTITY" | "SCHEDULE" | "FINANCIAL" | "CLIENT_CONTACTS" | "FILES"], "detectedAt": "<ISO time>" }`. The answer has the incident id, the report deadline (T0 + 72 h) and the number of affected users.
2. **Tell users:** `POST /ops/breaches/:id/notify-users`. Every affected user gets the templated notice on WhatsApp (template `privacy_notice_v1`), email and in the app (shown in their Privacy list). It refuses to run twice.
3. **Record the Board report:** `POST /ops/breaches/:id/board-reported` once the report is filed.
4. **Drill:** `POST /ops/breach-drills` with `{ "summary": "...", "heldOn": "YYYY-MM-DD" }` records the tabletop drill and returns the date the next one is due (six months later).

## Before public launch (Phase 1 exit gate)
- [ ] DPO and counsel approve this runbook and the notice wording.
- [ ] Run and record one tabletop drill; repeat every 6 months.
- [ ] Get the WhatsApp Utility template `privacy_notice_v1` approved (two variables: name, message).
- [ ] Put the Board's intimation channel and the DPO's contact details here.

## Not covered by the tool
Deciding what counts as affected beyond the five categories, the Board filing itself, and any notice to non-users (clients and promoters) whose details were exposed.
