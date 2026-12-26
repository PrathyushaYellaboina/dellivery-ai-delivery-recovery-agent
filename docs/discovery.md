# Discovery Note: Dellivery AI — Intelligent NDR Recovery Agent

## 1. Context & Problem
Dellivery powers last-mile delivery operations for roughly 2,000 Indian D2C brands. Approximately **18% of Cash-on-Delivery (COD) orders** fail on the first delivery attempt, generating Non-Delivery Reports (NDRs) for four recurring causes:
1. Customer unreachable (phone off, no answer at door)
2. Address issues (missing house number, wrong landmark, pincode mismatch)
3. Customer claims they did not place the order
4. Delivery refused at doorstep

Every unresolved NDR adds reverse-logistics cost, delays inventory return, and depresses brand conversion.

## 2. Primary Users
- **D2C End Customers**: Prefer fast, low-friction WhatsApp replies in English, Hindi, Hinglish, or Tamil rather than missed IVR calls.
- **Dellivery Operations Agents**: Monitor queues, handle escalated disputes or abusive conversations, and intervene with human takeover/release when AI automation should pause.
- **D2C Brand Ops Leads**: Track rescue rate, RTO drivers, and time-to-resolve across COD shipments.

## 3. Current Workflow vs. Target Workflow
- **Current**: Courier records NDR → manual call-center follow-up hours later → inconsistent notes → missed reattempt windows → premature RTOs.
- **Target**: `NDR Event → TMS Client (rate-limited, idempotent) → Multilingual AI Agent (PII-masked) → WhatsApp-Style Chat → Structured Outcome Extraction → Verified TMS Write-back → Operations Dashboard`.

## 4. Success Metrics
- **Rescue Rate**: Percentage of resolved NDRs converted to `REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, or `PREPAID_REQUESTED`.
- **Contact Coverage**: Share of open NDR shipments with an initiated recovery conversation.
- **Time to Resolve**: Median/average minutes from NDR ingestion to verified TMS outcome.
- **Safety & Reliability**: 0 duplicate reattempts after lost TMS responses, 0 automated messages sent after `STOP`, 0 fabricated slots or payment links.

## 5. MVP Scope
- Real Dellivery TMS sandbox integration (`https://d2fx6o52qv8n2b.cloudfront.net`): tenant provisioning, paginated NDR fetch, shipment timelines, pincode serviceability validation, reattempt, address update, prepaid conversion, RTO, and opt-out.
- Mandatory synchronous evaluation endpoints (`POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`) gated by `EVAL_ENDPOINTS_ENABLED`.
- Multilingual AI agent supporting **English, Hindi, Hinglish, and Tamil**.
- PII masking before LLM calls/logs, deterministic `STOP` suppression before LLM invocation, and polite abuse escalation.
- Operations dashboard and WhatsApp-style customer chat with human takeover/release.
- Persistent SQLite database (`Shipments`, `Conversations`, `Messages`, `ShipmentEvents`, `Outcomes`, `IdempotencyRecords`, `CustomerOptOuts`).

## 6. Non-Scope (Out of MVP)
- Production WhatsApp Business API webhook provisioning and Meta template approvals.
- Voice/IVR calling or automated refund execution.
- Multi-tenant RBAC dashboard billing or brand self-serve portal.
- Custom ML forecasting for courier SLA prediction.

## 7. Key Risks & Mitigations
| Risk | Impact | Mitigation |
| --- | --- | --- |
| Lost TMS write response / random HTTP 500s | Duplicate reattempts or false confirmations | Deterministic `Idempotency-Key`, GET reconciliation before retrying, confirm to customer only after verified write |
| Exceeding 30 req/min rate limit | Blocked syncs & stalled chats | Per-key sliding-window limiter capped at 28 req/min + `Retry-After` backoff |
| Invalid delivery dates (Sunday / >3 days IST) | Failed TMS reattempt calls | Pre-compute valid IST dates (Mon–Sat) and reject invalid dates before write-back |
| PII leakage to LLM or logs | Privacy compliance risk | Regex masking of phones, emails, keys, and street numbers prior to prompt construction and logging |
| Post-opt-out messages | Regulatory/trust violation | Check `STOP` deterministically prior to LLM call, suppress locally immediately, sync `/opt-out` to TMS |
| Unserviceable corrected pincode | Dead delivery attempt | Call `GET /v1/pincodes/{pincode}` before updating address |
