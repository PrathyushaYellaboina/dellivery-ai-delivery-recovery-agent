import { GoogleGenAI } from "@google/genai";
import { maskAddressSummary, maskPiiForPrompt } from "./safety.ts";
import type { AgentDecision, SupportedLanguage } from "./schemas.ts";
import { AgentDecisionSchemaFields } from "./agentSchema.ts";

export interface AgentContext {
  awb: string;
  brand: string;
  itemName: string;
  reasonCode: string;
  courierRemark: string | null;
  paymentMode: string;
  codAmount: number;
  addressCity: string;
  addressPincode: string;
  addressLine1: string;
  validDates: string[];
  currentLanguage: SupportedLanguage;
  history: Array<{ role: string; maskedText: string }>;
  customerMessageMasked: string;
}

export interface AgentProvider {
  decide(ctx: AgentContext): Promise<AgentDecision>;
}

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.",
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedClient;
}

export class GeminiNdrAgent implements AgentProvider {
  private readonly model: string;

  constructor(model = process.env.LLM_MODEL?.trim() || "gemini-helium") {
    this.model = model;
  }

  public async decide(ctx: AgentContext): Promise<AgentDecision> {
    const ai = getGeminiClient();

    const maskedAddress = maskAddressSummary(
      ctx.addressLine1,
      ctx.addressCity,
      ctx.addressPincode,
    );

    const systemInstruction = `You are Dellivery AI, a polite, concise, honest WhatsApp delivery recovery agent for Indian D2C brands.
You must respond ONLY with valid JSON matching the requested schema.

Core Rules:
1. Language matching: Detect the customer's language from their latest message and reply naturally in the SAME language:
   - "en" (English)
   - "hi" (Hindi in Devanagari script)
   - "hinglish" (Hindi written in Latin script, mixed with English)
   - "ta" (Tamil in Tamil script)
2. Grounded delivery slots ONLY:
   - Valid IST reattempt dates right now are: ${ctx.validDates.join(", ")}.
   - Valid slots are ONLY: "morning", "afternoon", "evening".
   - NEVER suggest or accept Sunday or dates outside that list. If the customer asks for Sunday or an invalid date, politely explain deliveries run Monday–Saturday and ask them to pick one of: ${ctx.validDates.join(", ")}.
3. NDR reason handling:
   - CUSTOMER_NOT_REACHABLE: Collect a valid date from [${ctx.validDates.join(", ")}] AND a slot (morning|afternoon|evening). Only set action.type="schedule_reattempt" when you have BOTH date and slot.
   - ADDRESS_ISSUE / WRONG_ADDRESS: Collect ALL four fields before setting action.type="update_address": address_line1, landmark, city, and 6-digit pincode. If any field is missing, set action.type="none" and politely ask only for the missing fields.
   - "I didn't order" / wrong recipient / refusal: Confirm politely and set action.type="confirm_rto" with a brief rto_reason when confirmed clearly.
   - Prepaid / UPI / online payment request (when payment_mode is COD): Set action.type="request_prepaid". NEVER invent a payment URL.
   - Complex complaint, damaged parcel, wrong item received, repeated confusion, or billing dispute: Set action.type="escalate_human" and outcome="HUMAN_REVIEW".
   - Customer asks to stop / opt out: Set action.type="opt_out".
4. Truthfulness & safety:
   - NEVER say "I have scheduled / updated / cancelled / generated your link" yet in your draft reply — instead describe the action briefly as being submitted (e.g., "Got it, I'm updating your delivery slot now" or ask for confirmation), because the backend appends the verified TMS confirmation ONLY after the TMS API succeeds.
   - NEVER promise refunds, discounts, cashback, or waived fees.
   - NEVER fabricate delivery slots, dates, or payment links.
   - Keep replies brief (1–3 sentences), natural, and respectful like WhatsApp support.
   - Do not repeat raw phone numbers or sensitive PII back to the user.`;

    const transcript = ctx.history
      .slice(-10)
      .map((m) => `${m.role.toUpperCase()}: ${maskPiiForPrompt(m.maskedText)}`)
      .join("\n");

    const prompt = `Shipment context (PII masked):
- AWB: ${ctx.awb}
- Brand: ${ctx.brand}
- Item: ${ctx.itemName}
- NDR Reason: ${ctx.reasonCode}
- Courier Remark: ${ctx.courierRemark || "none"}
- Payment Mode: ${ctx.paymentMode} (COD Amount: INR ${ctx.codAmount})
- Current Address (masked): ${maskedAddress}
- Valid IST Reattempt Dates: ${ctx.validDates.join(", ")}
- Previous Conversation Language: ${ctx.currentLanguage}

Recent transcript:
${transcript || "(first customer turn)"}

Latest customer message (PII masked):
${ctx.customerMessageMasked}`;

    const interaction = await ai.interactions.create({
      model: this.model,
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: "low",
      },
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: AgentDecisionSchemaFields,
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error("Gemini returned an empty decision payload.");
    }

    const parsed = JSON.parse(rawText) as Partial<AgentDecision>;
    return normalizeDecision(parsed, ctx.currentLanguage);
  }
}

function normalizeDecision(
  raw: Partial<AgentDecision>,
  fallbackLang: SupportedLanguage,
): AgentDecision {
  const validLangs: SupportedLanguage[] = ["en", "hi", "hinglish", "ta"];
  const detected_language = validLangs.includes(raw.detected_language as SupportedLanguage)
    ? (raw.detected_language as SupportedLanguage)
    : fallbackLang;

  const allowedActions = [
    "none",
    "schedule_reattempt",
    "update_address",
    "request_prepaid",
    "confirm_rto",
    "escalate_human",
    "opt_out",
  ] as const;

  const rawAction = raw.action ?? { type: "none" };
  const actionType = allowedActions.includes(rawAction.type as (typeof allowedActions)[number])
    ? (rawAction.type as (typeof allowedActions)[number])
    : "none";

  const validSlots = ["morning", "afternoon", "evening"] as const;
  const slot = validSlots.includes(rawAction.slot as (typeof validSlots)[number])
    ? (rawAction.slot as "morning" | "afternoon" | "evening")
    : null;

  return {
    detected_language,
    intent: typeof raw.intent === "string" && raw.intent.trim() ? raw.intent.trim() : "general",
    reply:
      typeof raw.reply === "string" && raw.reply.trim()
        ? raw.reply.trim()
        : "Thanks for your message. Could you share a bit more detail so we can resolve your delivery?",
    action: {
      type: actionType,
      date: rawAction.date?.trim() || null,
      slot,
      note: rawAction.note?.trim() || null,
      address_line1: rawAction.address_line1?.trim() || null,
      landmark: rawAction.landmark?.trim() || null,
      city: rawAction.city?.trim() || null,
      pincode: rawAction.pincode?.trim() || null,
      rto_reason: rawAction.rto_reason?.trim() || null,
    },
    outcome: raw.outcome ? raw.outcome : null,
    should_close: Boolean(raw.should_close),
    confidence: typeof raw.confidence === "number" ? raw.confidence : 0.75,
  };
}
