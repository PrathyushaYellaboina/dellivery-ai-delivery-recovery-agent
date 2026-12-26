# Dellivery AI — Intelligent NDR Recovery Agent

Full-stack MVP for recovering failed Cash-on-Delivery (COD) shipments via a multilingual WhatsApp-style AI agent backed by the **live Dellivery TMS Sandbox** (`https://d2fx6o52qv8n2b.cloudfront.net`).

## Architecture

```
NDR Event → TMS Client (rate-limited, idempotent) → Safety Gate (STOP / Abuse / PII Mask)
          → AI Agent (English / Hindi / Hinglish / Tamil) → Outcome Extraction
          → Verified TMS Write-back (with GET reconciliation) → SQLite → Operations Dashboard & Chat
```

## Two Runnable Backends in One Repository
1. **Live Preview Full-Stack App (`server.ts` + `server/` + `src/`)**
   - Express + built-in SQLite (`node:sqlite`) + `@google/genai` (Gemini Interactions API) + React/Vite/Tailwind on port **3000**.
2. **Python FastAPI Deployment Mirror (`backend/`)**
   - `main.py`, `tms_client.py`, `agent.py`, `conversation.py`, `safety.py`, `database.py`, `schemas.py`, `requirements.txt` for **Render** deployment.

## Verified TMS Sandbox Endpoints Used
- `POST /v1/sandbox/tenants` — provision tenant & Bearer API key
- `GET /v1/ndr?status=open&page=1&per_page=50` — paginated NDR ingestion (`?awb=` for single lookup)
- `GET /v1/shipments/{awb}` — shipment state & timeline (also used for lost-response reconciliation)
- `GET /v1/pincodes/{pincode}` — pincode validity & serviceability validation
- `POST /v1/shipments/{awb}/reattempt` — `{"date":"YYYY-MM-DD","slot":"morning|afternoon|evening","note"}`
- `POST /v1/shipments/{awb}/address` — `{"line1","landmark","city","pincode"}`
- `POST /v1/shipments/{awb}/payment-mode` — `{"mode":"prepaid"}` (returns live `payment_link`)
- `POST /v1/shipments/{awb}/rto` — `{"reason"}`
- `POST /v1/shipments/{awb}/opt-out` — `{}`
- `POST /v1/sandbox/ndr` — generate fresh test NDRs

## Mandatory Evaluation Endpoints
Enabled via `EVAL_ENDPOINTS_ENABLED=true`:

```http
POST /api/eval/conversations
{"awb": "AWB_NUMBER", "tms_api_key": "API_KEY"}
→ {"conversation_id": "ID", "messages": [{"text": "Agent message"}]}

POST /api/eval/conversations/{id}/messages
{"text": "Customer message"}
→ {"messages": [{"text": "Agent response"}]}
```

`POST /api/eval/conversations/{id}/messages` blocks until the AI decision, pincode validation (when applicable), and TMS write-back finish.

## Setup & Local Run

### Live Node/React Full-Stack App
```bash
npm install
cp .env.example .env   # set GEMINI_API_KEY
npm run dev            # http://localhost:3000
npm test               # runs reliability, safety & eval hook tests
```

### Python FastAPI Backend (Render)
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```

### Deployment
- **Render (Backend)**: Build command `pip install -r backend/requirements.txt`, start command `uvicorn main:app --app-dir backend --host 0.0.0.0 --port $PORT`. Configure `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `TMS_BASE_URL`, `EVAL_ENDPOINTS_ENABLED`.
- **Vercel (Frontend)**: Root build `npm run build`, output `dist`.

## Verification Tests
Run `npm test` to execute `tests/reliability_and_safety.ts`, covering:
- Multilingual detection & greetings (`en`, `hi`, `hinglish`, `ta`)
- PII masking (phone, email, bearer key, pincode in logs)
- Deterministic `STOP` opt-out before LLM + TMS suppression
- Abusive message polite closure & `HUMAN_REVIEW` routing
- Invalid Sunday date blocking
- Unserviceable pincode blocking
- Random HTTP 500 retry with exponential backoff
- Lost TMS write response recovery via `GET /v1/shipments/{awb}` reconciliation (zero duplicate writes!)
- End-to-end conversation outcomes (`REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, `PREPAID_REQUESTED`, `RTO_CONFIRMED`)
- Human takeover & release pause/resume behavior
