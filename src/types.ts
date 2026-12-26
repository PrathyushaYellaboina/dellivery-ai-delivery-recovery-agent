export type NavSection =
  | "overview"
  | "shipments"
  | "ndr"
  | "conversations"
  | "analytics"
  | "settings";

export interface ShipmentAddress {
  line1: string;
  landmark?: string | null;
  city: string;
  pincode: string;
}

export interface ShipmentItem {
  sku: string;
  name: string;
  qty: number;
}

export interface ShipmentDTO {
  awb: string;
  ndr_id: string | null;
  brand: string;
  reason_code: string;
  courier_remark: string | null;
  attempt_no: number;
  attempted_at: string | null;
  payment_mode: string;
  payment_link: string | null;
  cod_amount: number;
  customer_name: string;
  customer_phone_masked: string | null;
  preferred_language: string | null;
  address: ShipmentAddress;
  items: ShipmentItem[];
  tms_status: string;
  internal_status: string;
  outcome: string | null;
  next_attempt: { date: string; slot: string } | null;
  opted_out: boolean;
  source: string;
  conversation_id: string | null;
  conversation_owner: string | null;
  conversation_status: string | null;
  conversation_language: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface ConversationDTO {
  id: string;
  awb: string;
  channel: string;
  language: string;
  status: string;
  owner: string;
  is_eval?: boolean;
  last_outcome: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface ConversationSummaryDTO {
  id: string;
  awb: string;
  channel: string;
  language: string;
  status: string;
  owner: string;
  last_outcome: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  brand: string;
  customer_name: string;
  reason_code: string;
  cod_amount: number;
  payment_mode: string;
  shipment_status: string;
  tms_status: string;
  message_count: number;
  last_message_text: string | null;
  last_message_role: string | null;
  last_message_at: string | null;
}

export interface MessageDTO {
  id: number;
  conversation_id: string;
  role: "customer" | "agent" | "human_operator" | "system";
  text: string;
  masked_text: string;
  language: string | null;
  intent: string | null;
  tms_action: string | null;
  tms_verified: number;
  created_at: string;
}

export interface TimelineEventDTO {
  id: number;
  awb: string;
  source: string;
  event_type: string;
  detail: string;
  metadata?: Record<string, unknown> | null;
  created_at: string;
  brand?: string | null;
  customer_name?: string | null;
}

export interface OutcomeDTO {
  id: number;
  outcome_type: string;
  details: Record<string, unknown>;
  tms_write_status: string;
  created_at: string;
}

export interface MetricsDTO {
  total_ndr: number;
  contacted: number;
  resolved: number;
  rescued: number;
  rto_confirmed: number;
  human_review: number;
  opted_out: number;
  rescued_percentage: number;
  avg_time_to_resolve_minutes: number;
  by_reason: Record<string, number>;
  by_outcome: Record<string, number>;
  by_status: Record<string, number>;
  by_language: Record<string, number>;
  daily_trend: Array<{ date: string; ndrs: number; resolved: number; rescued: number }>;
  idempotency_total: number;
  idempotency_reconciled: number;
  valid_ist_dates: string[];
  rate_limit: { used: number; limit: number; reset_in_ms: number };
  tms_connected: boolean;
}

export interface IdempotencyRecordDTO {
  idempotency_key: string;
  awb: string;
  operation: string;
  request_hash: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface OptOutRecordDTO {
  awb: string;
  conversation_id: string | null;
  reason: string;
  tms_synced: number;
  created_at: string;
}

export interface TmsStatusDTO {
  connected: boolean;
  tenant_id: string | null;
  tenant_name: string | null;
  api_key_masked: string | null;
  last_synced_at: string | null;
  total_remote_ndrs: number;
  has_env_key: boolean;
  base_url: string;
  rate_limit: { used: number; limit: number; reset_in_ms: number };
  valid_ist_dates: string[];
  recent_idempotency: IdempotencyRecordDTO[];
  opt_outs: OptOutRecordDTO[];
}

export function formatReason(code: string): string {
  switch (code) {
    case "CUSTOMER_NOT_REACHABLE":
      return "Unreachable";
    case "ADDRESS_ISSUE":
    case "WRONG_ADDRESS":
      return "Address issue";
    case "CUSTOMER_REFUSED":
      return "Refused";
    case "COD_NOT_READY":
      return "COD not ready";
    case "FUTURE_DELIVERY_REQUESTED":
      return "Future delivery";
    default:
      return code.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  }
}

export function formatStatus(status: string): string {
  switch (status) {
    case "OPEN":
      return "Open";
    case "CONTACTED":
      return "Contacted";
    case "RESOLVED":
      return "Resolved";
    case "CLOSED":
      return "Closed";
    case "RTO":
      return "RTO";
    case "HUMAN_REVIEW":
      return "Escalated";
    case "OPTED_OUT":
      return "Opted out";
    default:
      return status.replace(/_/g, " ");
  }
}

export function formatOutcome(outcome: string | null): string {
  if (!outcome) return "Pending";
  switch (outcome) {
    case "REATTEMPT_SCHEDULED":
      return "Reattempt scheduled";
    case "ADDRESS_UPDATED":
      return "Address updated";
    case "PREPAID_REQUESTED":
      return "Prepaid requested";
    case "RTO_CONFIRMED":
      return "RTO confirmed";
    case "CUSTOMER_UNREACHABLE":
      return "Unreachable";
    case "HUMAN_REVIEW":
      return "Human review";
    default:
      return outcome.replace(/_/g, " ");
  }
}

export function formatLang(lang?: string | null): string {
  switch (lang) {
    case "hi":
      return "Hindi";
    case "hinglish":
      return "Hinglish";
    case "ta":
      return "Tamil";
    case "en":
      return "English";
    default:
      return "Auto";
  }
}

export function statusBadgeTextClass(status: string): string {
  switch (status) {
    case "RESOLVED":
      return "text-[#15803D]";
    case "HUMAN_REVIEW":
      return "text-[#B45309]";
    case "CONTACTED":
      return "text-[#1D4ED8]";
    case "RTO":
    case "OPTED_OUT":
      return "text-[#B91C1C]";
    default:
      return "text-[#475569]";
  }
}

export function formatEventLabel(type: string): string {
  return type
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function formatTimeShort(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatDateShort(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function formatCurrencyInr(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}
