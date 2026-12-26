import { z } from "zod";

export const SupportedLanguageSchema = z.enum(["en", "hi", "hinglish", "ta"]);
export type SupportedLanguage = z.infer<typeof SupportedLanguageSchema>;

export const OutcomeTypeSchema = z.enum([
  "REATTEMPT_SCHEDULED",
  "ADDRESS_UPDATED",
  "PREPAID_REQUESTED",
  "RTO_CONFIRMED",
  "CUSTOMER_UNREACHABLE",
  "HUMAN_REVIEW",
]);
export type OutcomeType = z.infer<typeof OutcomeTypeSchema>;

export const DeliverySlotSchema = z.enum(["morning", "afternoon", "evening"]);
export type DeliverySlot = z.infer<typeof DeliverySlotSchema>;

export const EvalCreateConversationRequestSchema = z.object({
  awb: z.string().trim().min(3).max(64),
  tms_api_key: z.string().trim().min(8).max(256),
});

export const EvalSendMessageRequestSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

export const CreateConversationRequestSchema = z.object({
  awb: z.string().trim().min(3).max(64),
  language: SupportedLanguageSchema.optional(),
});

export const OperatorMessageRequestSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

export const SandboxNdrRequestSchema = z.object({
  reason_code: z.enum([
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "WRONG_ADDRESS",
    "CUSTOMER_REFUSED",
  ]),
  language: z.enum(["en", "hi", "ta"]).default("en"),
  customer_name: z.string().trim().min(1).max(100).default("Aarav Mehta"),
});

export const TmsConnectRequestSchema = z.object({
  name: z.string().trim().min(2).max(80).default("dellivery-ai-ops"),
});

export interface TmsAddress {
  line1: string;
  landmark?: string | null;
  city: string;
  pincode: string;
}

export interface TmsItem {
  sku: string;
  name: string;
  qty: number;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark?: string | null;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: {
    name: string;
    phone?: string | null;
    preferred_language?: string | null;
  };
  address: TmsAddress;
  items?: TmsItem[];
  status?: string;
}

export interface TmsShipmentDetail {
  awb: string;
  brand: string;
  status: string;
  payment_mode: string;
  cod_amount: number;
  address: TmsAddress;
  next_attempt: { date: string; slot: DeliverySlot } | null;
  payment_link?: string | null;
  opted_out: boolean;
  timeline: Array<{ at: string; event: string; detail: string }>;
}

export interface TmsWriteResponse {
  awb: string;
  status: string;
  next_attempt: { date: string; slot: DeliverySlot } | null;
  address: TmsAddress;
  payment_mode: string;
  payment_link: string | null;
  opted_out: boolean;
}

export interface TmsPincodeResponse {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export interface AgentAction {
  type:
    | "none"
    | "schedule_reattempt"
    | "update_address"
    | "request_prepaid"
    | "confirm_rto"
    | "escalate_human"
    | "opt_out";
  date?: string | null;
  slot?: DeliverySlot | null;
  note?: string | null;
  address_line1?: string | null;
  landmark?: string | null;
  city?: string | null;
  pincode?: string | null;
  rto_reason?: string | null;
}

export interface AgentDecision {
  detected_language: SupportedLanguage;
  intent: string;
  reply: string;
  action: AgentAction;
  outcome: OutcomeType | null;
  should_close: boolean;
  confidence: number;
}
