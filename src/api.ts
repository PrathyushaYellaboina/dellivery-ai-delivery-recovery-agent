import type {
  ConversationDTO,
  ConversationSummaryDTO,
  MessageDTO,
  MetricsDTO,
  OutcomeDTO,
  ShipmentDTO,
  TimelineEventDTO,
  TmsStatusDTO,
} from "./types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      data?.error?.message || data?.message || `Request failed with status ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  getMetrics: () => requestJson<MetricsDTO>("/api/metrics"),

  getActivity: (limit = 16) =>
    requestJson<{ events: TimelineEventDTO[]; count: number }>(`/api/activity?limit=${limit}`),

  getShipments: (filters?: { status?: string; reason?: string; search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (filters?.status && filters.status !== "ALL") qs.set("status", filters.status);
    if (filters?.reason && filters.reason !== "ALL") qs.set("reason", filters.reason);
    if (filters?.search?.trim()) qs.set("search", filters.search.trim());
    if (filters?.limit) qs.set("limit", String(filters.limit));
    const q = qs.toString();
    return requestJson<{ shipments: ShipmentDTO[]; count: number }>(
      `/api/shipments${q ? `?${q}` : ""}`,
    );
  },

  getShipmentDetail: (awb: string) =>
    requestJson<{
      shipment: ShipmentDTO;
      outcomes: OutcomeDTO[];
      conversation: ConversationDTO | null;
      messages: MessageDTO[];
    }>(`/api/shipments/${encodeURIComponent(awb)}`),

  getShipmentTimeline: (awb: string) =>
    requestJson<{ awb: string; timeline: TimelineEventDTO[] }>(
      `/api/shipments/${encodeURIComponent(awb)}/timeline`,
    ),

  getConversations: (filters?: { status?: string; search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (filters?.status && filters.status !== "ALL") qs.set("status", filters.status);
    if (filters?.search?.trim()) qs.set("search", filters.search.trim());
    if (filters?.limit) qs.set("limit", String(filters.limit));
    const q = qs.toString();
    return requestJson<{ conversations: ConversationSummaryDTO[]; count: number }>(
      `/api/conversations${q ? `?${q}` : ""}`,
    );
  },

  startConversation: (awb: string, language?: "en" | "hi" | "hinglish" | "ta") =>
    requestJson<{
      conversation: ConversationDTO;
      shipment: ShipmentDTO;
      messages: MessageDTO[];
    }>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ awb, language }),
    }),

  getConversation: (id: string) =>
    requestJson<{
      conversation: ConversationDTO;
      shipment: ShipmentDTO | null;
      messages: MessageDTO[];
    }>(`/api/conversations/${encodeURIComponent(id)}`),

  sendCustomerMessage: (conversationId: string, text: string) =>
    requestJson<{
      messages: MessageDTO[];
      latest_reply: Array<{ text: string; tms_action?: string | null; tms_verified?: boolean }>;
      conversation: ConversationDTO;
      shipment: ShipmentDTO;
      outcome: string | null;
      tms_verified: boolean;
    }>(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  takeoverConversation: (id: string) =>
    requestJson<{ conversation: ConversationDTO }>(
      `/api/conversations/${encodeURIComponent(id)}/takeover`,
      { method: "POST" },
    ),

  releaseConversation: (id: string) =>
    requestJson<{ conversation: ConversationDTO }>(
      `/api/conversations/${encodeURIComponent(id)}/release`,
      { method: "POST" },
    ),

  sendOperatorReply: (id: string, text: string) =>
    requestJson<{ message: MessageDTO; messages: MessageDTO[] }>(
      `/api/conversations/${encodeURIComponent(id)}/operator-reply`,
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
    ),

  getTmsStatus: () => requestJson<TmsStatusDTO>("/api/tms/status"),

  connectTmsSandbox: (name = "dellivery-ai-ops") =>
    requestJson<{
      connected: boolean;
      tenant_id: string;
      ndr_events_synced: number;
      total_remote_ndrs: number;
    }>("/api/tms/connect", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  syncTmsNdrs: (maxPages = 1, perPage = 50) =>
    requestJson<{
      synced_count: number;
      pages_fetched: number;
      total_remote_ndrs: number;
      rate_limit: { used: number; limit: number; reset_in_ms: number };
    }>("/api/tms/sync", {
      method: "POST",
      body: JSON.stringify({ max_pages: maxPages, per_page: perPage }),
    }),

  createSandboxNdr: (payload: {
    reason_code: "CUSTOMER_NOT_REACHABLE" | "ADDRESS_ISSUE" | "WRONG_ADDRESS" | "CUSTOMER_REFUSED";
    language: "en" | "hi" | "ta";
    customer_name: string;
  }) =>
    requestJson<{ shipment: ShipmentDTO }>("/api/tms/sandbox-ndr", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
