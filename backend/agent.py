import json
import os
from typing import Any
import httpx
from safety import mask_address_summary, mask_pii_for_prompt
from schemas import AgentDecision, SupportedLanguage


class NdrAgent:
    def __init__(self) -> None:
        self.provider = os.getenv("LLM_PROVIDER", "gemini").lower()
        self.api_key = os.getenv("LLM_API_KEY") or os.getenv("GEMINI_API_KEY") or ""
        self.model = os.getenv("LLM_MODEL", "gemini-3.5-flash-lite")

    async def decide(
        self,
        shipment: dict[str, Any],
        history: list[dict[str, Any]],
        customer_message_masked: str,
        valid_dates: list[str],
        current_language: SupportedLanguage,
    ) -> AgentDecision:
        if not self.api_key:
            raise RuntimeError("LLM_API_KEY or GEMINI_API_KEY must be configured on the server")

        masked_addr = mask_address_summary(
            shipment.get("address_line1"), shipment.get("address_city"), shipment.get("address_pincode")
        )
        transcript = "\n".join(
            f"{m['role'].upper()}: {mask_pii_for_prompt(m['masked_text'])}" for m in history[-10:]
        )
        system_prompt = (
            "You are Dellivery AI, a polite multilingual WhatsApp NDR recovery agent.\n"
            "Return ONLY valid JSON with keys: detected_language (en|hi|hinglish|ta), intent, reply, "
            "action ({type, date, slot, note, address_line1, landmark, city, pincode, rto_reason}), "
            "outcome (REATTEMPT_SCHEDULED|ADDRESS_UPDATED|PREPAID_REQUESTED|RTO_CONFIRMED|CUSTOMER_UNREACHABLE|HUMAN_REVIEW|null), "
            "should_close, confidence.\n"
            f"Valid IST dates ONLY: {', '.join(valid_dates)}. Never accept Sundays.\n"
            "Valid slots ONLY: morning, afternoon, evening.\n"
            "Never claim a TMS update already succeeded in your reply; the backend appends confirmation only after TMS HTTP 200.\n"
            "Never promise refunds, discounts, or fabricate payment links."
        )
        user_prompt = (
            f"AWB: {shipment['awb']} | Brand: {shipment['brand']} | Reason: {shipment['reason_code']} | "
            f"Remark: {shipment.get('courier_remark') or 'none'} | Payment: {shipment['payment_mode']} INR {shipment['cod_amount']}\n"
            f"Address (masked): {masked_addr} | Language: {current_language}\n"
            f"History:\n{transcript or '(first turn)'}\n\nLatest customer message (masked):\n{customer_message_masked}"
        )

        if self.provider == "openai":
            url = "https://api.openai.com/v1/chat/completions"
            headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}
            payload = {
                "model": self.model or "gpt-4o-mini",
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            }
            async with httpx.AsyncClient(timeout=25.0) as client:
                r = await client.post(url, headers=headers, json=payload)
                r.raise_for_status()
                raw = r.json()["choices"][0]["message"]["content"]
            return AgentDecision.model_validate(json.loads(raw))

        # Default: Gemini Interactions API
        url = "https://generativelanguage.googleapis.com/v1beta/interactions"
        headers = {"x-goog-api-key": self.api_key, "Content-Type": "application/json"}
        payload = {
            "model": self.model,
            "system_instruction": system_prompt,
            "input": user_prompt,
            "store": False,
            "response_format": {"type": "text", "mime_type": "application/json"},
        }
        async with httpx.AsyncClient(timeout=25.0) as client:
            r = await client.post(url, headers=headers, json=payload)
            r.raise_for_status()
            body = r.json()
        raw_text = body.get("output_text") or ""
        if not raw_text:
            for step in body.get("steps", []):
                if step.get("type") == "model_output":
                    for block in step.get("content", []):
                        if block.get("type") == "text":
                            raw_text += block.get("text", "")
        return AgentDecision.model_validate(json.loads(raw_text.strip()))
