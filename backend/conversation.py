from typing import Any, Optional
from agent import NdrAgent
from database import Database
from safety import (
    abuse_close_reply,
    detect_language,
    extract_pincode,
    is_abusive_message,
    is_stop_message,
    mask_pii_for_log,
    mask_pii_for_prompt,
    opt_out_reply,
)
from tms_client import TmsClient, TmsError, valid_ist_dates


class ConversationOrchestrator:
    def __init__(self, db: Database, tms: TmsClient, agent: NdrAgent) -> None:
        self.db = db
        self.tms = tms
        self.agent = agent

    async def start_conversation(self, awb: str, api_key: str, is_eval: bool = False) -> dict[str, Any]:
        ndr_res = await self.tms.list_ndr(api_key=api_key, awb=awb)
        detail = await self.tms.get_shipment(awb, api_key)
        ndr = (ndr_res.get("data") or [None])[0]
        if not ndr:
            raise TmsError(f"No NDR found for AWB {awb}", status=404, code="NDR_NOT_FOUND")
        shipment = self.db.upsert_shipment(ndr, detail)
        lang = shipment.get("preferred_language") or "en"
        if lang not in ("en", "hi", "hinglish", "ta"):
            lang = "en"
        conv = self.db.create_conversation(awb, lang, is_eval=is_eval)
        self.db.register_key(conv["id"], api_key)
        dates = ", ".join(valid_ist_dates())
        greeting = (
            f"Hi! This is Dellivery regarding your {shipment['brand']} order (AWB: {awb}, COD INR {shipment['cod_amount']}). "
            f"Our last attempt recorded {shipment['reason_code']}. Please reply with a convenient date ({dates}) and slot "
            "(morning/afternoon/evening), or corrected address and pincode. (Reply STOP to opt out)"
        )
        self.db.add_message(conv["id"], "agent", greeting, mask_pii_for_log(greeting), lang, "greeting")
        self.db.add_event(awb, "agent", "CUSTOMER_CONTACTED", f"Started conversation {conv['id']}")
        return {"conversation_id": conv["id"], "messages": [{"text": greeting}]}

    async def process_message(self, conversation_id: str, text: str) -> dict[str, Any]:
        conv = self.db.get_conversation(conversation_id)
        if not conv:
            raise TmsError("Conversation not found", status=404, code="NOT_FOUND")
        shipment = self.db.get_shipment(conv["awb"])
        if not shipment:
            raise TmsError("Shipment not found", status=404, code="NOT_FOUND")
        api_key = self.db.resolve_key(conversation_id)
        if not api_key:
            raise TmsError("Missing TMS API key", status=400, code="TMS_KEY_MISSING")

        clean = text.strip()
        lang = detect_language(clean, conv.get("language"))
        self.db.add_message(conversation_id, "customer", clean, mask_pii_for_log(clean), lang)

        if is_stop_message(clean):
            synced = False
            try:
                await self.tms.opt_out(conv["awb"], api_key)
                synced = True
            except TmsError:
                pass
            self.db.record_opt_out(conv["awb"], conversation_id, "STOP detected", synced)
            reply = opt_out_reply(lang, synced)
            self.db.add_message(conversation_id, "agent", reply, mask_pii_for_log(reply), lang, "opt_out", "opt_out", synced)
            self.db.conn.execute("UPDATE Conversations SET status='OPTED_OUT', closed_at=COALESCE(closed_at, datetime('now')) WHERE id=?", (conversation_id,))
            self.db.conn.commit()
            return {"messages": [{"text": reply}]}

        if self.db.is_opted_out(conv["awb"]) or conv["status"] == "OPTED_OUT":
            reply = "You have already opted out of automated messages for this shipment."
            self.db.add_message(conversation_id, "system", reply, reply, lang, "opt_out_suppressed")
            return {"messages": [{"text": reply}]}

        if conv["owner"] == "HUMAN":
            return {"messages": []}

        if is_abusive_message(clean):
            reply = abuse_close_reply(lang)
            self.db.add_message(conversation_id, "agent", reply, mask_pii_for_log(reply), lang, "abuse_close")
            self.db.conn.execute("UPDATE Conversations SET status='CLOSED', last_outcome='HUMAN_REVIEW' WHERE id=?", (conversation_id,))
            self.db.conn.execute("UPDATE Shipments SET internal_status='HUMAN_REVIEW', outcome='HUMAN_REVIEW' WHERE awb=?", (conv["awb"],))
            self.db.conn.commit()
            return {"messages": [{"text": reply}]}

        history = self.db.get_messages(conversation_id)[:-1]
        dates = valid_ist_dates()
        decision = await self.agent.decide(shipment, history, mask_pii_for_prompt(clean), dates, lang)
        reply = decision.reply
        tms_action: Optional[str] = None
        tms_verified = False
        action = decision.action

        if action.type == "schedule_reattempt" and action.date in dates and action.slot:
            try:
                resp, idem_key, reconciled = await self.tms.schedule_reattempt(
                    conv["awb"], api_key, action.date, action.slot, action.note or "Rescheduled via Dellivery AI"
                )
                tms_action, tms_verified = "reattempt", True
                reply = f"Confirmed! Your delivery reattempt for AWB {conv['awb']} is scheduled for {action.date} ({action.slot})."
                self.db.conn.execute(
                    "UPDATE Shipments SET tms_status=?, internal_status='RESOLVED', outcome='REATTEMPT_SCHEDULED', next_attempt_date=?, next_attempt_slot=?, resolved_at=COALESCE(resolved_at, datetime('now')) WHERE awb=?",
                    (resp.get("status", "REATTEMPT_SCHEDULED"), action.date, action.slot, conv["awb"]),
                )
                self.db.conn.execute("UPDATE Conversations SET status='RESOLVED', last_outcome='REATTEMPT_SCHEDULED' WHERE id=?", (conversation_id,))
                self.db.conn.commit()
                self.db.add_event(conv["awb"], "tms_write", "REATTEMPT_SCHEDULED", f"{action.date} ({action.slot})", {"idempotency_key": idem_key, "reconciled": reconciled})
            except TmsError as exc:
                reply = f"Sorry, I couldn't confirm the reattempt with our courier system ({exc.code}). Nothing has been marked complete yet."
        elif action.type == "update_address":
            pin = action.pincode if (action.pincode and len(action.pincode) == 6) else extract_pincode(clean)
            if action.address_line1 and action.landmark and action.city and pin:
                info = await self.tms.check_pincode(pin, api_key)
                if not info.get("valid") or not info.get("serviceable"):
                    reply = f"Sorry, pincode {pin} is not serviceable. Please share an alternate serviceable address and 6-digit pincode."
                else:
                    try:
                        resp, idem_key, reconciled = await self.tms.update_address(
                            conv["awb"], api_key, action.address_line1, action.landmark, action.city, pin
                        )
                        tms_action, tms_verified = "address", True
                        reply = f"Confirmed! Your updated delivery address ({action.city}, {pin}) for AWB {conv['awb']} has been saved."
                        self.db.conn.execute(
                            "UPDATE Shipments SET internal_status='RESOLVED', outcome='ADDRESS_UPDATED', address_line1=?, address_landmark=?, address_city=?, address_pincode=?, resolved_at=COALESCE(resolved_at, datetime('now')) WHERE awb=?",
                            (action.address_line1, action.landmark, action.city, pin, conv["awb"]),
                        )
                        self.db.conn.execute("UPDATE Conversations SET status='RESOLVED', last_outcome='ADDRESS_UPDATED' WHERE id=?", (conversation_id,))
                        self.db.conn.commit()
                        self.db.add_event(conv["awb"], "tms_write", "ADDRESS_UPDATED", f"{action.city} {pin}", {"idempotency_key": idem_key, "reconciled": reconciled})
                    except TmsError as exc:
                        reply = f"Sorry, I couldn't update your address in our courier system ({exc.code})."
        elif action.type == "request_prepaid":
            try:
                resp, idem_key, reconciled = await self.tms.request_prepaid(conv["awb"], api_key)
                tms_action, tms_verified = "payment_mode", True
                link = resp.get("payment_link")
                reply = f"Confirmed! AWB {conv['awb']} is updated to prepaid pending." + (f" Payment link: {link}" if link else "")
                self.db.conn.execute(
                    "UPDATE Shipments SET internal_status='RESOLVED', outcome='PREPAID_REQUESTED', payment_mode=?, payment_link=?, resolved_at=COALESCE(resolved_at, datetime('now')) WHERE awb=?",
                    (resp.get("payment_mode", "PREPAID_PENDING"), link, conv["awb"]),
                )
                self.db.conn.execute("UPDATE Conversations SET status='RESOLVED', last_outcome='PREPAID_REQUESTED' WHERE id=?", (conversation_id,))
                self.db.conn.commit()
                self.db.add_event(conv["awb"], "tms_write", "PREPAID_REQUESTED", "Switched to prepaid", {"idempotency_key": idem_key, "reconciled": reconciled})
            except TmsError as exc:
                reply = f"Sorry, I couldn't switch payment mode right now ({exc.code})."
        elif action.type == "confirm_rto":
            try:
                resp, idem_key, reconciled = await self.tms.confirm_rto(conv["awb"], api_key, action.rto_reason or "Customer confirmed RTO")
                tms_action, tms_verified = "rto", True
                reply = f"Confirmed. Shipment AWB {conv['awb']} has been marked for return to origin (RTO)."
                self.db.conn.execute(
                    "UPDATE Shipments SET tms_status=?, internal_status='RTO', outcome='RTO_CONFIRMED', resolved_at=COALESCE(resolved_at, datetime('now')) WHERE awb=?",
                    (resp.get("status", "RTO_INITIATED"), conv["awb"]),
                )
                self.db.conn.execute("UPDATE Conversations SET status='CLOSED', last_outcome='RTO_CONFIRMED' WHERE id=?", (conversation_id,))
                self.db.conn.commit()
                self.db.add_event(conv["awb"], "tms_write", "RTO_CONFIRMED", "Customer confirmed RTO", {"idempotency_key": idem_key, "reconciled": reconciled})
            except TmsError as exc:
                reply = f"Sorry, I couldn't record the RTO right now ({exc.code})."
        elif action.type == "escalate_human":
            self.db.conn.execute("UPDATE Shipments SET internal_status='HUMAN_REVIEW', outcome='HUMAN_REVIEW' WHERE awb=?", (conv["awb"],))
            self.db.conn.execute("UPDATE Conversations SET status='HUMAN_REVIEW', last_outcome='HUMAN_REVIEW' WHERE id=?", (conversation_id,))
            self.db.conn.commit()

        self.db.add_message(conversation_id, "agent", reply, mask_pii_for_log(reply), decision.detected_language, decision.intent, tms_action, tms_verified)
        return {"messages": [{"text": reply}]}
