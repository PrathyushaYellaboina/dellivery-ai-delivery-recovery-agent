from typing import Any, Literal, Optional
from pydantic import BaseModel, Field

SupportedLanguage = Literal["en", "hi", "hinglish", "ta"]
DeliverySlot = Literal["morning", "afternoon", "evening"]
OutcomeType = Literal[
    "REATTEMPT_SCHEDULED",
    "ADDRESS_UPDATED",
    "PREPAID_REQUESTED",
    "RTO_CONFIRMED",
    "CUSTOMER_UNREACHABLE",
    "HUMAN_REVIEW",
]


class EvalCreateConversationRequest(BaseModel):
    awb: str = Field(..., min_length=3, max_length=64)
    tms_api_key: str = Field(..., min_length=8, max_length=256)


class EvalMessageOut(BaseModel):
    text: str


class EvalCreateConversationResponse(BaseModel):
    conversation_id: str
    messages: list[EvalMessageOut]


class EvalSendMessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


class EvalSendMessageResponse(BaseModel):
    messages: list[EvalMessageOut]


class CreateConversationRequest(BaseModel):
    awb: str = Field(..., min_length=3, max_length=64)
    language: Optional[SupportedLanguage] = None


class OperatorReplyRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


class AgentAction(BaseModel):
    type: Literal[
        "none",
        "schedule_reattempt",
        "update_address",
        "request_prepaid",
        "confirm_rto",
        "escalate_human",
        "opt_out",
    ] = "none"
    date: Optional[str] = None
    slot: Optional[DeliverySlot] = None
    note: Optional[str] = None
    address_line1: Optional[str] = None
    landmark: Optional[str] = None
    city: Optional[str] = None
    pincode: Optional[str] = None
    rto_reason: Optional[str] = None


class AgentDecision(BaseModel):
    detected_language: SupportedLanguage = "en"
    intent: str = "general"
    reply: str
    action: AgentAction = Field(default_factory=AgentAction)
    outcome: Optional[OutcomeType] = None
    should_close: bool = False
    confidence: float = 0.8


class TmsAddress(BaseModel):
    line1: str
    landmark: Optional[str] = None
    city: str
    pincode: str


class TmsShipmentResponse(BaseModel):
    awb: str
    brand: str
    status: str
    payment_mode: str
    cod_amount: float
    address: TmsAddress
    next_attempt: Optional[dict[str, str]] = None
    payment_link: Optional[str] = None
    opted_out: bool = False
    timeline: list[dict[str, Any]] = Field(default_factory=list)
