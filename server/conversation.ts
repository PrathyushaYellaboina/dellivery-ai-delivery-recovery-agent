import type { AppDatabase, ConversationRow, MessageRow, ShipmentRow } from "./database.ts";
import { hashApiKey } from "./database.ts";
import type { AgentProvider } from "./agent.ts";
import { TmsApiError, getValidIstDeliveryDates, type TmsClient } from "./tmsClient.ts";
import {
  buildGreetingMessage,
  detectLanguageHeuristic,
  extractPincodeCandidate,
  getAbuseCloseReply,
  getAlreadyOptedOutReply,
  getOptOutReply,
  isAbusiveMessage,
  isStopMessage,
  maskPiiForLog,
  maskPiiForPrompt,
} from "./safety.ts";
import type { DeliverySlot, SupportedLanguage } from "./schemas.ts";

export interface ConversationResult {
  conversation: ConversationRow;
  shipment: ShipmentRow;
  messages: MessageRow[];
}

export interface ProcessTurnResult {
  messages: Array<{ text: string; tms_action?: string | null; tms_verified?: boolean }>;
  conversation: ConversationRow;
  shipment: ShipmentRow;
  outcome: string | null;
  tms_verified: boolean;
}

export class ConversationService {
  private readonly db: AppDatabase;
  private readonly tms: TmsClient;
  private readonly agent: AgentProvider;

  constructor(db: AppDatabase, tms: TmsClient, agent: AgentProvider) {
    this.db = db;
    this.tms = tms;
    this.agent = agent;
  }

  public async startConversation(params: {
    awb: string;
    apiKey: string;
    isEval?: boolean;
    preferredLanguage?: SupportedLanguage;
  }): Promise<{ conversation_id: string; messages: Array<{ text: string }>; shipment: ShipmentRow }> {
    const { awb, apiKey, isEval = false } = params;

    // Fetch live NDR + shipment details from the TMS sandbox (never fabricate)
    const [ndrRes, shipmentDetail] = await Promise.all([
      this.tms.fetchNdrPage({ apiKey, awb }),
      this.tms.getShipment(awb, apiKey),
    ]);

    const ndr = ndrRes.data?.[0];
    if (!ndr) {
      throw new TmsApiError(`No NDR event found for AWB ${awb}`, 404, "NDR_NOT_FOUND");
    }

    const shipment = this.db.upsertShipmentFromNdr(ndr, shipmentDetail);

    const lang: SupportedLanguage =
      params.preferredLanguage ||
      (shipment.preferred_language === "ta"
        ? "ta"
        : shipment.preferred_language === "hi"
          ? "hi"
          : shipment.preferred_language === "hinglish"
            ? "hinglish"
            : "en");

    const conv = this.db.createConversation({
      awb,
      language: lang,
      isEval,
      evalKeyHash: isEval ? hashApiKey(apiKey) : null,
      tmsKeyRef: hashApiKey(apiKey),
    });
    this.db.registerConversationTmsKey(conv.id, apiKey);

    if (this.db.isOptedOut(awb) || shipmentDetail.opted_out) {
      this.db.updateConversation(conv.id, { status: "OPTED_OUT", closed: true });
      const text = getAlreadyOptedOutReply(lang);
      this.db.addMessage({
        conversation_id: conv.id,
        role: "system",
        text,
        masked_text: text,
        language: lang,
        intent: "already_opted_out",
      });
      return { conversation_id: conv.id, messages: [{ text }], shipment: this.db.getShipment(awb)! };
    }

    let itemName = "your parcel";
    try {
      const items = JSON.parse(shipment.items_json) as Array<{ name?: string }>;
      if (items[0]?.name) itemName = items[0].name;
    } catch {
      itemName = "your parcel";
    }

    const greeting = buildGreetingMessage({
      brand: shipment.brand,
      awb: shipment.awb,
      codAmount: shipment.cod_amount,
      itemName,
      reasonCode: shipment.reason_code,
      courierRemark: shipment.courier_remark,
      language: lang,
      validDates: getValidIstDeliveryDates(),
    });

    this.db.addMessage({
      conversation_id: conv.id,
      role: "agent",
      text: greeting,
      masked_text: maskPiiForLog(greeting),
      language: lang,
      intent: "greeting",
    });

    this.db.addShipmentEvent(
      awb,
      "agent",
      "CUSTOMER_CONTACTED",
      `Started WhatsApp recovery conversation (${lang})`,
      { conversation_id: conv.id, is_eval: isEval },
    );

    return {
      conversation_id: conv.id,
      messages: [{ text: greeting }],
      shipment: this.db.getShipment(awb)!,
    };
  }

  public async handleCustomerMessage(params: {
    conversationId: string;
    text: string;
  }): Promise<ProcessTurnResult> {
    const conv = this.db.getConversation(params.conversationId);
    if (!conv) {
      throw new TmsApiError(`Conversation ${params.conversationId} not found`, 404, "NOT_FOUND");
    }

    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) {
      throw new TmsApiError(`Shipment ${conv.awb} not found`, 404, "NOT_FOUND");
    }

    const apiKey = this.db.resolveTmsKeyForConversation(conv.id);
    if (!apiKey) {
      throw new TmsApiError(
        "No TMS API key is linked to this conversation. Connect the TMS sandbox first.",
        400,
        "TMS_KEY_MISSING",
      );
    }

    const customerText = params.text.trim();
    const detectedLang = detectLanguageHeuristic(customerText, conv.language);
    const maskedForPrompt = maskPiiForPrompt(customerText);
    const maskedForLog = maskPiiForLog(customerText);

    // Record customer message immediately
    this.db.addMessage({
      conversation_id: conv.id,
      role: "customer",
      text: customerText,
      masked_text: maskedForLog,
      language: detectedLang,
    });

    // 1. Check STOP BEFORE calling the LLM or doing anything else
    if (isStopMessage(customerText)) {
      let tmsSynced = false;
      let tmsResp: unknown = null;
      try {
        const res = await this.tms.optOut({ awb: conv.awb, apiKey });
        tmsSynced = true;
        tmsResp = res.response;
      } catch (err) {
        this.db.addShipmentEvent(
          conv.awb,
          "safety",
          "OPT_OUT_TMS_ERROR",
          err instanceof Error ? err.message : "Failed to sync opt-out with TMS",
        );
      }

      this.db.recordOptOut({
        awb: conv.awb,
        conversation_id: conv.id,
        reason: "Customer sent STOP opt-out",
        tms_synced: tmsSynced,
        tms_response: tmsResp,
      });

      this.db.addShipmentEvent(
        conv.awb,
        "safety",
        "CUSTOMER_OPTED_OUT",
        tmsSynced
          ? "STOP detected; automated messages suppressed and synced to TMS"
          : "STOP detected; automated messages suppressed locally (TMS sync failed)",
      );

      this.db.updateConversation(conv.id, {
        language: detectedLang,
        status: "OPTED_OUT",
        closed: true,
        last_error: null,
      });

      const reply = getOptOutReply(detectedLang, tmsSynced);
      this.db.addMessage({
        conversation_id: conv.id,
        role: "agent",
        text: reply,
        masked_text: maskPiiForLog(reply),
        language: detectedLang,
        intent: "opt_out",
        tms_action: "opt_out",
        tms_verified: tmsSynced,
      });

      return {
        messages: [{ text: reply, tms_action: "opt_out", tms_verified: tmsSynced }],
        conversation: this.db.getConversation(conv.id)!,
        shipment: this.db.getShipment(conv.awb)!,
        outcome: null,
        tms_verified: tmsSynced,
      };
    }

    // 2. If already opted out, suppress automated AI replies
    if (this.db.isOptedOut(conv.awb) || conv.status === "OPTED_OUT") {
      const reply = getAlreadyOptedOutReply(detectedLang);
      this.db.addMessage({
        conversation_id: conv.id,
        role: "system",
        text: reply,
        masked_text: reply,
        language: detectedLang,
        intent: "opt_out_suppressed",
      });
      return {
        messages: [{ text: reply, tms_action: null, tms_verified: false }],
        conversation: this.db.getConversation(conv.id)!,
        shipment: this.db.getShipment(conv.awb)!,
        outcome: conv.last_outcome,
        tms_verified: false,
      };
    }

    // 3. If a human operator has taken over, store message and hold AI response
    if (conv.owner === "HUMAN") {
      this.db.addShipmentEvent(
        conv.awb,
        "conversation",
        "CUSTOMER_MESSAGE_QUEUED_FOR_HUMAN",
        "Human operator owns conversation; AI auto-reply paused",
      );
      return {
        messages: [],
        conversation: this.db.getConversation(conv.id)!,
        shipment: this.db.getShipment(conv.awb)!,
        outcome: conv.last_outcome,
        tms_verified: false,
      };
    }

    // 4. Abusive message guard BEFORE calling the LLM
    if (isAbusiveMessage(customerText)) {
      const reply = getAbuseCloseReply(detectedLang);
      this.db.updateConversation(conv.id, {
        language: detectedLang,
        status: "CLOSED",
        last_outcome: "HUMAN_REVIEW",
        closed: true,
      });
      this.db.updateShipmentAfterWrite(conv.awb, {
        internal_status: "HUMAN_REVIEW",
        outcome: "HUMAN_REVIEW",
      });
      this.db.recordOutcome({
        awb: conv.awb,
        conversation_id: conv.id,
        outcome_type: "HUMAN_REVIEW",
        details: { reason: "abusive_message_detected" },
        tms_write_status: "not_required",
      });
      this.db.addShipmentEvent(
        conv.awb,
        "safety",
        "CONVERSATION_CLOSED_ABUSE",
        "Abusive message handled politely; flagged for human review",
      );
      this.db.addMessage({
        conversation_id: conv.id,
        role: "agent",
        text: reply,
        masked_text: maskPiiForLog(reply),
        language: detectedLang,
        intent: "abuse_close",
      });
      return {
        messages: [{ text: reply, tms_action: null, tms_verified: false }],
        conversation: this.db.getConversation(conv.id)!,
        shipment: this.db.getShipment(conv.awb)!,
        outcome: "HUMAN_REVIEW",
        tms_verified: false,
      };
    }

    // 5. Call AI Agent with PII-masked conversation context
    const validDates = getValidIstDeliveryDates();
    const priorMessages = this.db.getMessages(conv.id).slice(0, -1); // exclude current msg
    let itemName = "your parcel";
    try {
      const items = JSON.parse(shipment.items_json) as Array<{ name?: string }>;
      if (items[0]?.name) itemName = items[0].name;
    } catch {
      itemName = "your parcel";
    }

    const decision = await this.agent.decide({
      awb: shipment.awb,
      brand: shipment.brand,
      itemName,
      reasonCode: shipment.reason_code,
      courierRemark: shipment.courier_remark,
      paymentMode: shipment.payment_mode,
      codAmount: shipment.cod_amount,
      addressCity: shipment.address_city,
      addressPincode: shipment.address_pincode,
      addressLine1: shipment.address_line1,
      validDates,
      currentLanguage: detectedLang,
      history: priorMessages.map((m) => ({
        role: m.role,
        maskedText: m.masked_text,
      })),
      customerMessageMasked: maskedForPrompt,
    });

    const lang = decision.detected_language || detectedLang;
    let finalReply = decision.reply;
    let tmsAction: string | null = null;
    let tmsVerified = false;
    let outcome = decision.outcome;

    // 6. Execute verified TMS action if requested by the agent
    const action = decision.action;

    if (action.type === "opt_out") {
      let tmsSynced = false;
      try {
        await this.tms.optOut({ awb: conv.awb, apiKey });
        tmsSynced = true;
      } catch {
        tmsSynced = false;
      }
      this.db.recordOptOut({
        awb: conv.awb,
        conversation_id: conv.id,
        reason: "Customer requested opt-out in chat",
        tms_synced: tmsSynced,
      });
      finalReply = getOptOutReply(lang, tmsSynced);
      tmsAction = "opt_out";
      tmsVerified = tmsSynced;
      this.db.updateConversation(conv.id, { language: lang, status: "OPTED_OUT", closed: true });
    } else if (action.type === "schedule_reattempt") {
      const targetDate = action.date || "";
      const targetSlot = action.slot as DeliverySlot | null;

      if (!targetDate || !validDates.includes(targetDate) || !targetSlot) {
        finalReply = buildInvalidDateReply(lang, validDates);
        outcome = null;
      } else {
        try {
          const { response, idempotencyKey, reconciled } = await this.tms.scheduleReattempt({
            awb: conv.awb,
            apiKey,
            date: targetDate,
            slot: targetSlot,
            note: action.note || `Customer confirmed ${targetSlot} slot via Dellivery AI`,
          });
          tmsAction = "reattempt";
          tmsVerified = true;
          outcome = "REATTEMPT_SCHEDULED";
          this.db.updateShipmentAfterWrite(conv.awb, {
            tms_status: response.status,
            internal_status: "RESOLVED",
            outcome: "REATTEMPT_SCHEDULED",
            next_attempt_date: response.next_attempt?.date ?? targetDate,
            next_attempt_slot: response.next_attempt?.slot ?? targetSlot,
            resolved: true,
          });
          this.db.recordOutcome({
            awb: conv.awb,
            conversation_id: conv.id,
            outcome_type: "REATTEMPT_SCHEDULED",
            details: { date: targetDate, slot: targetSlot, idempotency_key: idempotencyKey, reconciled },
            tms_write_status: reconciled ? "reconciled" : "verified",
            tms_response: response,
          });
          this.db.addShipmentEvent(
            conv.awb,
            "tms_write",
            "REATTEMPT_SCHEDULED",
            `Scheduled ${targetDate} (${targetSlot})${reconciled ? " · recovered lost response" : ""}`,
            { idempotency_key: idempotencyKey, reconciled },
          );
          finalReply = buildReattemptConfirmedReply(lang, conv.awb, targetDate, targetSlot);
          this.db.updateConversation(conv.id, {
            language: lang,
            status: "RESOLVED",
            last_outcome: "REATTEMPT_SCHEDULED",
            closed: true,
          });
        } catch (err) {
          outcome = null;
          finalReply = buildTmsFailureReply(lang, err);
          this.db.updateConversation(conv.id, {
            language: lang,
            last_error: err instanceof Error ? err.message : String(err),
          });
          this.db.addShipmentEvent(
            conv.awb,
            "tms_error",
            "REATTEMPT_FAILED",
            err instanceof Error ? err.message : "Failed to schedule reattempt",
          );
        }
      }
    } else if (action.type === "update_address") {
      // Important: Extract exact pincode/address from the customer's unmasked text only when
      // validating/sending to TMS — never from masked placeholder!
      const candidatePin =
        (action.pincode && /^\d{6}$/.test(action.pincode) ? action.pincode : null) ||
        extractPincodeCandidate(customerText);

      if (!action.address_line1 || !action.city || !action.landmark || !candidatePin) {
        finalReply = buildMissingAddressFieldsReply(lang);
        outcome = null;
      } else {
        try {
          const pinInfo = await this.tms.checkPincode(candidatePin, apiKey);
          if (!pinInfo.valid || !pinInfo.serviceable) {
            finalReply = buildUnserviceablePinReply(lang, candidatePin);
            outcome = null;
            this.db.addShipmentEvent(
              conv.awb,
              "tms_check",
              "PINCODE_UNSERVICEABLE",
              `Checked pincode ${candidatePin}: valid=${pinInfo.valid}, serviceable=${pinInfo.serviceable}`,
            );
          } else {
            const line1Clean =
              action.address_line1.includes("[") ? customerText.slice(0, 120) : action.address_line1;
            const { response, idempotencyKey, reconciled } = await this.tms.updateAddress({
              awb: conv.awb,
              apiKey,
              line1: line1Clean,
              landmark: action.landmark,
              city: action.city,
              pincode: candidatePin,
            });
            tmsAction = "address";
            tmsVerified = true;
            outcome = "ADDRESS_UPDATED";
            this.db.updateShipmentAfterWrite(conv.awb, {
              tms_status: response.status,
              internal_status: "RESOLVED",
              outcome: "ADDRESS_UPDATED",
              address: response.address,
              resolved: true,
            });
            this.db.recordOutcome({
              awb: conv.awb,
              conversation_id: conv.id,
              outcome_type: "ADDRESS_UPDATED",
              details: {
                city: action.city,
                pincode: candidatePin,
                idempotency_key: idempotencyKey,
                reconciled,
              },
              tms_write_status: reconciled ? "reconciled" : "verified",
              tms_response: response,
            });
            this.db.addShipmentEvent(
              conv.awb,
              "tms_write",
              "ADDRESS_UPDATED",
              `Updated address in ${action.city} (${candidatePin})${reconciled ? " · recovered lost response" : ""}`,
              { idempotency_key: idempotencyKey, reconciled },
            );
            finalReply = buildAddressConfirmedReply(lang, conv.awb, action.city, candidatePin);
            this.db.updateConversation(conv.id, {
              language: lang,
              status: "RESOLVED",
              last_outcome: "ADDRESS_UPDATED",
              closed: true,
            });
          }
        } catch (err) {
          outcome = null;
          finalReply = buildTmsFailureReply(lang, err);
          this.db.addShipmentEvent(
            conv.awb,
            "tms_error",
            "ADDRESS_UPDATE_FAILED",
            err instanceof Error ? err.message : "Failed to update address",
          );
        }
      }
    } else if (action.type === "request_prepaid") {
      try {
        const { response, idempotencyKey, reconciled } = await this.tms.convertToPrepaid({
          awb: conv.awb,
          apiKey,
        });
        tmsAction = "payment_mode";
        tmsVerified = true;
        outcome = "PREPAID_REQUESTED";
        this.db.updateShipmentAfterWrite(conv.awb, {
          tms_status: response.status,
          internal_status: "RESOLVED",
          outcome: "PREPAID_REQUESTED",
          payment_mode: response.payment_mode,
          payment_link: response.payment_link,
          resolved: true,
        });
        this.db.recordOutcome({
          awb: conv.awb,
          conversation_id: conv.id,
          outcome_type: "PREPAID_REQUESTED",
          details: {
            payment_mode: response.payment_mode,
            payment_link: response.payment_link,
            idempotency_key: idempotencyKey,
            reconciled,
          },
          tms_write_status: reconciled ? "reconciled" : "verified",
          tms_response: response,
        });
        this.db.addShipmentEvent(
          conv.awb,
          "tms_write",
          "PREPAID_REQUESTED",
          `Converted to ${response.payment_mode}${reconciled ? " · recovered lost response" : ""}`,
          { idempotency_key: idempotencyKey, has_link: Boolean(response.payment_link) },
        );
        finalReply = buildPrepaidConfirmedReply(lang, conv.awb, response.payment_link);
        this.db.updateConversation(conv.id, {
          language: lang,
          status: "RESOLVED",
          last_outcome: "PREPAID_REQUESTED",
          closed: true,
        });
      } catch (err) {
        outcome = null;
        finalReply = buildTmsFailureReply(lang, err);
        this.db.addShipmentEvent(
          conv.awb,
          "tms_error",
          "PREPAID_FAILED",
          err instanceof Error ? err.message : "Failed to switch payment mode",
        );
      }
    } else if (action.type === "confirm_rto") {
      const reason = action.rto_reason || "Customer confirmed cancellation / refusal";
      try {
        const { response, idempotencyKey, reconciled } = await this.tms.confirmRto({
          awb: conv.awb,
          apiKey,
          reason,
        });
        tmsAction = "rto";
        tmsVerified = true;
        outcome = "RTO_CONFIRMED";
        this.db.updateShipmentAfterWrite(conv.awb, {
          tms_status: response.status,
          internal_status: "RTO",
          outcome: "RTO_CONFIRMED",
          resolved: true,
        });
        this.db.recordOutcome({
          awb: conv.awb,
          conversation_id: conv.id,
          outcome_type: "RTO_CONFIRMED",
          details: { reason, idempotency_key: idempotencyKey, reconciled },
          tms_write_status: reconciled ? "reconciled" : "verified",
          tms_response: response,
        });
        this.db.addShipmentEvent(
          conv.awb,
          "tms_write",
          "RTO_CONFIRMED",
          `RTO confirmed (${reason})${reconciled ? " · recovered lost response" : ""}`,
          { idempotency_key: idempotencyKey, reconciled },
        );
        finalReply = buildRtoConfirmedReply(lang, conv.awb);
        this.db.updateConversation(conv.id, {
          language: lang,
          status: "CLOSED",
          last_outcome: "RTO_CONFIRMED",
          closed: true,
        });
      } catch (err) {
        outcome = null;
        finalReply = buildTmsFailureReply(lang, err);
        this.db.addShipmentEvent(
          conv.awb,
          "tms_error",
          "RTO_FAILED",
          err instanceof Error ? err.message : "Failed to confirm RTO",
        );
      }
    } else if (action.type === "escalate_human" || decision.outcome === "HUMAN_REVIEW") {
      outcome = "HUMAN_REVIEW";
      this.db.updateShipmentAfterWrite(conv.awb, {
        internal_status: "HUMAN_REVIEW",
        outcome: "HUMAN_REVIEW",
      });
      this.db.recordOutcome({
        awb: conv.awb,
        conversation_id: conv.id,
        outcome_type: "HUMAN_REVIEW",
        details: { intent: decision.intent },
        tms_write_status: "not_required",
      });
      this.db.addShipmentEvent(
        conv.awb,
        "agent",
        "HUMAN_REVIEW_REQUESTED",
        `Escalated for operator review (${decision.intent})`,
      );
      this.db.updateConversation(conv.id, {
        language: lang,
        status: "HUMAN_REVIEW",
        last_outcome: "HUMAN_REVIEW",
      });
    } else {
      this.db.updateConversation(conv.id, { language: lang });
    }

    this.db.addMessage({
      conversation_id: conv.id,
      role: "agent",
      text: finalReply,
      masked_text: maskPiiForLog(finalReply),
      language: lang,
      intent: decision.intent,
      tms_action: tmsAction,
      tms_verified: tmsVerified,
    });

    return {
      messages: [{ text: finalReply, tms_action: tmsAction, tms_verified: tmsVerified }],
      conversation: this.db.getConversation(conv.id)!,
      shipment: this.db.getShipment(conv.awb)!,
      outcome,
      tms_verified: tmsVerified,
    };
  }

  public takeoverConversation(conversationId: string): ConversationRow {
    const conv = this.db.getConversation(conversationId);
    if (!conv) {
      throw new TmsApiError("Conversation not found", 404, "NOT_FOUND");
    }
    const updated = this.db.updateConversation(conversationId, {
      owner: "HUMAN",
      status: conv.status === "CLOSED" || conv.status === "OPTED_OUT" ? conv.status : "HUMAN_REVIEW",
    })!;
    this.db.updateShipmentAfterWrite(conv.awb, { internal_status: "HUMAN_REVIEW" });
    this.db.addShipmentEvent(conv.awb, "operator", "HUMAN_TAKEOVER", "Operations agent took over conversation");
    return updated;
  }

  public releaseConversation(conversationId: string): ConversationRow {
    const conv = this.db.getConversation(conversationId);
    if (!conv) {
      throw new TmsApiError("Conversation not found", 404, "NOT_FOUND");
    }
    const updated = this.db.updateConversation(conversationId, {
      owner: "AI",
      status: conv.status === "HUMAN_REVIEW" ? "OPEN" : conv.status,
    })!;
    this.db.addShipmentEvent(conv.awb, "operator", "AI_RELEASED", "Released conversation back to AI agent");
    return updated;
  }

  public sendOperatorMessage(conversationId: string, text: string): MessageRow {
    const conv = this.db.getConversation(conversationId);
    if (!conv) {
      throw new TmsApiError("Conversation not found", 404, "NOT_FOUND");
    }
    if (this.db.isOptedOut(conv.awb)) {
      throw new TmsApiError("Customer has opted out of messages", 409, "OPTED_OUT");
    }
    const msg = this.db.addMessage({
      conversation_id: conversationId,
      role: "human_operator",
      text: text.trim(),
      masked_text: maskPiiForLog(text.trim()),
      language: conv.language,
      intent: "operator_reply",
    });
    this.db.addShipmentEvent(conv.awb, "operator", "OPERATOR_REPLIED", "Operations agent sent a manual reply");
    return msg;
  }
}

function buildReattemptConfirmedReply(
  lang: SupportedLanguage,
  awb: string,
  date: string,
  slot: DeliverySlot,
): string {
  switch (lang) {
    case "hi":
      return `धन्यवाद! AWB ${awb} की दोबारा डिलीवरी ${date} (${slot}) के लिए कूरियर सिस्टम में सफलतापूर्वक शेड्यूल हो गई है।`;
    case "hinglish":
      return `Thank you! AWB ${awb} ka reattempt ${date} (${slot}) ke liye successfully schedule ho gaya hai.`;
    case "ta":
      return `நன்றி! AWB ${awb} மீண்டும் டெலிவரி ${date} (${slot}) அன்று கூரியர் அமைப்பில் வெற்றிகரமாக பதிவு செய்யப்பட்டது.`;
    default:
      return `Confirmed! Your delivery reattempt for AWB ${awb} has been scheduled for ${date} (${slot}).`;
  }
}

function buildAddressConfirmedReply(
  lang: SupportedLanguage,
  awb: string,
  city: string,
  pincode: string,
): string {
  switch (lang) {
    case "hi":
      return `धन्यवाद! AWB ${awb} का नया पता (${city}, ${pincode}) कूरियर सिस्टम में सफलतापूर्वक अपडेट हो गया है।`;
    case "hinglish":
      return `Thank you! AWB ${awb} ka updated address (${city}, ${pincode}) courier system mein save ho gaya hai.`;
    case "ta":
      return `நன்றி! AWB ${awb} புதிய முகவரி (${city}, ${pincode}) கூரியர் அமைப்பில் வெற்றிகரமாக புதுப்பிக்கப்பட்டது.`;
    default:
      return `Confirmed! Your updated delivery address (${city}, ${pincode}) for AWB ${awb} has been saved in our courier system.`;
  }
}

function buildPrepaidConfirmedReply(
  lang: SupportedLanguage,
  awb: string,
  paymentLink: string | null,
): string {
  const linkPart = paymentLink ? ` ${paymentLink}` : "";
  switch (lang) {
    case "hi":
      return `आपका ऑर्डर (AWB ${awb}) प्रीपेड पेमेंट के लिए अपडेट कर दिया गया है।${linkPart ? ` सुरक्षित भुगतान लिंक:${linkPart}` : " भुगतान लिंक शीघ्र साझा किया जाएगा।"}`;
    case "hinglish":
      return `Aapka order (AWB ${awb}) prepaid mode mein update ho gaya hai.${linkPart ? ` Secure payment link:${linkPart}` : " Payment link jald share kiya jayega."}`;
    case "ta":
      return `உங்கள் ஆர்டர் (AWB ${awb}) ப்ரீபெய்ட் முறையில் புதுப்பிக்கப்பட்டது.${linkPart ? ` கட்டண இணைப்பு:${linkPart}` : ""}`;
    default:
      return `Confirmed! AWB ${awb} has been switched to prepaid pending.${linkPart ? ` You can complete payment here: ${paymentLink}` : " A payment link will be sent shortly."}`;
  }
}

function buildRtoConfirmedReply(lang: SupportedLanguage, awb: string): string {
  switch (lang) {
    case "hi":
      return `धन्यवाद। आपके अनुरोध के अनुसार AWB ${awb} के लिए वापसी (RTO) कूरियर सिस्टम में दर्ज कर ली गई है।`;
    case "hinglish":
      return `Thank you. Aapki confirmation ke mutabik AWB ${awb} ke liye RTO update ho gaya hai.`;
    case "ta":
      return `நன்றி. உங்கள் உறுதிப்படுத்தலின்படி AWB ${awb} ஆர்டர் RTO-விற்கு பதிவு செய்யப்பட்டது.`;
    default:
      return `Confirmed. Per your request, shipment AWB ${awb} has been marked for return to origin (RTO).`;
  }
}

function buildInvalidDateReply(lang: SupportedLanguage, validDates: string[]): string {
  const list = validDates.join(", ");
  switch (lang) {
    case "hi":
      return `क्षमा करें, रविवार या इस सीमा के बाहर डिलीवरी उपलब्ध नहीं है। कृपया इनमें से कोई तारीख (${list}) और समय (morning / afternoon / evening) चुनें।`;
    case "hinglish":
      return `Sorry, Sunday ya is range ke bahar delivery available nahi hai. Please in dates mein se choose karein (${list}) aur slot (morning / afternoon / evening) batayein.`;
    case "ta":
      return `மன்னிக்கவும், ஞாயிறு அல்லது இந்த வரம்பிற்கு வெளியே டெலிவரி இல்லை. தயவுசெய்து (${list}) தேதிகளில் ஒன்றையும் நேரத்தையும் (morning / afternoon / evening) தேர்வு செய்யவும்.`;
    default:
      return `Sorry, deliveries are not available on Sunday or outside the allowed window. Please choose one of these dates (${list}) and a slot (morning, afternoon, or evening).`;
  }
}

function buildUnserviceablePinReply(lang: SupportedLanguage, pincode: string): string {
  switch (lang) {
    case "hi":
      return `क्षमा करें, पिनकोड ${pincode} वर्तमान में डिलीवरी के लिए उपलब्ध नहीं है। कृपया दूसरा सेवा योग्य पिनकोड और पूरा पता साझा करें।`;
    case "hinglish":
      return `Sorry, pincode ${pincode} abhi serviceable nahi hai. Please koi dusra serviceable 6-digit pincode aur complete address share karein.`;
    case "ta":
      return `மன்னிக்கவும், பின்கோட் ${pincode} தற்போது சேவையில் இல்லை. வேறு சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`;
    default:
      return `Sorry, pincode ${pincode} is currently not serviceable for delivery. Could you provide an alternate serviceable address and 6-digit pincode?`;
  }
}

function buildMissingAddressFieldsReply(lang: SupportedLanguage): string {
  switch (lang) {
    case "hi":
      return "पता अपडेट करने के लिए कृपया घर/स्ट्रीट नंबर, लैंडमार्क, शहर और 6 अंकों का पिनकोड — सभी जानकारी साझा करें।";
    case "hinglish":
      return "Address update karne ke liye please complete house/street address, landmark, city aur 6-digit pincode share karein.";
    case "ta":
      return "முகவரியைப் புதுப்பிக்க முழு முகவரி, அடையாள இடம் (landmark), நகரம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும்.";
    default:
      return "To update your delivery address, please include your house/street address, landmark, city, and 6-digit pincode.";
  }
}

function buildTmsFailureReply(lang: SupportedLanguage, err: unknown): string {
  const detail = err instanceof TmsApiError ? ` (${err.code})` : "";
  switch (lang) {
    case "hi":
      return `माफ़ करें, कूरियर सिस्टम में आपका अपडेट अभी पूरा नहीं हो सका${detail}। मैं कुछ भी पुष्टि नहीं कर रहा हूँ—हमारी टीम इसे तुरंत देखेगी।`;
    case "hinglish":
      return `Sorry, abhi courier system mein update complete nahi ho paya${detail}. Main bina confirmation ke action done nahi bol sakta — please thodi der baad try karein ya hamari team assist karegi.`;
    case "ta":
      return `மன்னிக்கவும், கூரியர் அமைப்பில் புதுப்பிப்பை இப்போது முடிக்க முடியவில்லை${detail}. எங்கள் குழு இதை சரிபார்த்து உதவும்.`;
    default:
      return `Sorry, I couldn't confirm this update with our courier system right now${detail}. Nothing has been marked complete yet — please try again shortly or our support team will follow up.`;
  }
}
