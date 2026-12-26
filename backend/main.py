import os
from typing import Optional
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from agent import NdrAgent
from conversation import ConversationOrchestrator
from database import Database
from schemas import (
    CreateConversationRequest,
    EvalCreateConversationRequest,
    EvalCreateConversationResponse,
    EvalSendMessageRequest,
    EvalSendMessageResponse,
    OperatorReplyRequest,
)
from tms_client import TmsClient, TmsError

load_dotenv()

EVAL_ENDPOINTS_ENABLED = os.getenv("EVAL_ENDPOINTS_ENABLED", "true").lower() == "true"

app = FastAPI(title="Dellivery AI — NDR Recovery Agent", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000").split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

db = Database()
tms = TmsClient(db)
agent = NdrAgent()
orchestrator = ConversationOrchestrator(db, tms, agent)


@app.get("/api/health")
async def health() -> dict[str, object]:
    return {"ok": True, "eval_endpoints_enabled": EVAL_ENDPOINTS_ENABLED}


@app.post("/api/eval/conversations", response_model=EvalCreateConversationResponse)
async def eval_create_conversation(req: EvalCreateConversationRequest) -> dict[str, object]:
    if not EVAL_ENDPOINTS_ENABLED:
        raise HTTPException(status_code=403, detail="Evaluation endpoints disabled")
    try:
        return await orchestrator.start_conversation(req.awb, req.tms_api_key, is_eval=True)
    except TmsError as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "message": str(exc)}) from exc


@app.post("/api/eval/conversations/{conversation_id}/messages", response_model=EvalSendMessageResponse)
async def eval_send_message(conversation_id: str, req: EvalSendMessageRequest) -> dict[str, object]:
    if not EVAL_ENDPOINTS_ENABLED:
        raise HTTPException(status_code=403, detail="Evaluation endpoints disabled")
    try:
        return await orchestrator.process_message(conversation_id, req.text)
    except TmsError as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "message": str(exc)}) from exc


@app.get("/api/shipments")
async def list_shipments(status: Optional[str] = Query(None), reason: Optional[str] = Query(None)) -> dict[str, object]:
    rows = db.list_shipments(status=status, reason=reason)
    return {"shipments": rows, "count": len(rows)}


@app.get("/api/shipments/{awb}")
async def get_shipment(awb: str) -> dict[str, object]:
    ship = db.get_shipment(awb)
    if not ship:
        raise HTTPException(status_code=404, detail="Shipment not found")
    return {"shipment": ship}


@app.get("/api/shipments/{awb}/timeline")
async def get_timeline(awb: str) -> dict[str, object]:
    if not db.get_shipment(awb):
        raise HTTPException(status_code=404, detail="Shipment not found")
    return {"awb": awb, "timeline": db.get_timeline(awb)}


@app.post("/api/conversations")
async def create_conversation(req: CreateConversationRequest) -> dict[str, object]:
    api_key = os.getenv("TMS_API_KEY")
    if not api_key:
        raise HTTPException(status_code=400, detail="TMS_API_KEY not configured")
    try:
        return await orchestrator.start_conversation(req.awb, api_key, is_eval=False)
    except TmsError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.get("/api/conversations/{conversation_id}")
async def get_conversation(conversation_id: str) -> dict[str, object]:
    conv = db.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {
        "conversation": conv,
        "shipment": db.get_shipment(conv["awb"]),
        "messages": db.get_messages(conversation_id),
    }


@app.post("/api/conversations/{conversation_id}/takeover")
async def takeover_conversation(conversation_id: str) -> dict[str, object]:
    if not db.get_conversation(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found")
    db.conn.execute("UPDATE Conversations SET owner='HUMAN', status='HUMAN_REVIEW' WHERE id=?", (conversation_id,))
    db.conn.commit()
    return {"conversation": db.get_conversation(conversation_id)}


@app.post("/api/conversations/{conversation_id}/release")
async def release_conversation(conversation_id: str) -> dict[str, object]:
    if not db.get_conversation(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found")
    db.conn.execute("UPDATE Conversations SET owner='AI', status='OPEN' WHERE id=?", (conversation_id,))
    db.conn.commit()
    return {"conversation": db.get_conversation(conversation_id)}


@app.post("/api/conversations/{conversation_id}/operator-reply")
async def operator_reply(conversation_id: str, req: OperatorReplyRequest) -> dict[str, object]:
    conv = db.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if db.is_opted_out(conv["awb"]):
        raise HTTPException(status_code=409, detail="Customer opted out")
    db.add_message(conversation_id, "human_operator", req.text, req.text, conv["language"], "operator_reply")
    return {"messages": db.get_messages(conversation_id)}


@app.get("/api/metrics")
async def metrics() -> dict[str, object]:
    return db.get_metrics()
