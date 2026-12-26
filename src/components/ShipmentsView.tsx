import React, { useEffect, useMemo, useState } from "react";
import {
  Search,
  RefreshCw,
  MessageSquare,
  UserCheck,
  Bot,
  Send,
  Loader2,
  X,
  ChevronLeft,
  ChevronRight,
  Plus,
} from "lucide-react";
import { api } from "../api";
import {
  formatCurrencyInr,
  formatEventLabel,
  formatLang,
  formatOutcome,
  formatReason,
  formatStatus,
  formatTimeShort,
  statusBadgeTextClass,
  type ConversationDTO,
  type MessageDTO,
  type OutcomeDTO,
  type ShipmentDTO,
  type TimelineEventDTO,
} from "../types";

interface ShipmentsViewProps {
  mode: "shipments" | "ndr";
  shipments: ShipmentDTO[];
  loading: boolean;
  filters: { status: string; reason: string; search: string };
  initialSelectedAwb?: string | null;
  onFilterChange: (next: { status: string; reason: string; search: string }) => void;
  onRefresh: () => Promise<void>;
  onOpenChat: (awb: string) => void;
  onCreateNdr: () => void;
  onNotify: (kind: "success" | "error", text: string) => void;
}

const PAGE_SIZE = 12;

export function ShipmentsView({
  mode,
  shipments,
  loading,
  filters,
  initialSelectedAwb,
  onFilterChange,
  onRefresh,
  onOpenChat,
  onCreateNdr,
  onNotify,
}: ShipmentsViewProps) {
  const [selectedAwb, setSelectedAwb] = useState<string | null>(initialSelectedAwb || null);
  const [page, setPage] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedShipment, setSelectedShipment] = useState<ShipmentDTO | null>(null);
  const [selectedConv, setSelectedConv] = useState<ConversationDTO | null>(null);
  const [selectedMessages, setSelectedMessages] = useState<MessageDTO[]>([]);
  const [selectedOutcomes, setSelectedOutcomes] = useState<OutcomeDTO[]>([]);
  const [timeline, setTimeline] = useState<TimelineEventDTO[]>([]);
  const [drawerTab, setDrawerTab] = useState<"timeline" | "conversation">("timeline");
  const [operatorDraft, setOperatorDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialSelectedAwb) setSelectedAwb(initialSelectedAwb);
  }, [initialSelectedAwb]);

  useEffect(() => {
    setPage(1);
  }, [filters, mode]);

  const displayedShipments = useMemo(() => {
    if (mode === "ndr") {
      return shipments.filter((s) => s.internal_status !== "RESOLVED" || Boolean(s.outcome));
    }
    return shipments;
  }, [shipments, mode]);

  const totalPages = Math.max(1, Math.ceil(displayedShipments.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = displayedShipments.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    if (!selectedAwb) {
      setSelectedShipment(null);
      setSelectedConv(null);
      setSelectedMessages([]);
      setSelectedOutcomes([]);
      setTimeline([]);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    Promise.all([api.getShipmentDetail(selectedAwb), api.getShipmentTimeline(selectedAwb)])
      .then(([detail, tl]) => {
        if (cancelled) return;
        setSelectedShipment(detail.shipment);
        setSelectedConv(detail.conversation);
        setSelectedMessages(detail.messages);
        setSelectedOutcomes(detail.outcomes);
        setTimeline(tl.timeline);
      })
      .catch((err) => {
        if (!cancelled) onNotify("error", err instanceof Error ? err.message : "Could not load shipment");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedAwb, onNotify]);

  async function reloadSelected() {
    if (!selectedAwb) return;
    const [detail, tl] = await Promise.all([
      api.getShipmentDetail(selectedAwb),
      api.getShipmentTimeline(selectedAwb),
    ]);
    setSelectedShipment(detail.shipment);
    setSelectedConv(detail.conversation);
    setSelectedMessages(detail.messages);
    setSelectedOutcomes(detail.outcomes);
    setTimeline(tl.timeline);
    await onRefresh();
  }

  async function handleTakeoverToggle() {
    if (!selectedConv) return;
    setBusy(true);
    try {
      if (selectedConv.owner === "AI") {
        await api.takeoverConversation(selectedConv.id);
        onNotify("success", `Human takeover enabled for ${selectedConv.awb}`);
      } else {
        await api.releaseConversation(selectedConv.id);
        onNotify("success", `Conversation ${selectedConv.awb} released back to automated recovery`);
      }
      await reloadSelected();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleOperatorSend(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv || !operatorDraft.trim()) return;
    setBusy(true);
    try {
      await api.sendOperatorReply(selectedConv.id, operatorDraft.trim());
      setOperatorDraft("");
      onNotify("success", "Operator reply sent");
      await reloadSelected();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Failed to send reply");
    } finally {
      setBusy(false);
    }
  }

  const quickReasonSummary = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of shipments) {
      counts[s.reason_code] = (counts[s.reason_code] || 0) + 1;
    }
    return counts;
  }, [shipments]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">
            {mode === "ndr" ? "NDR Management" : "Shipment Management"}
          </h1>
          <p className="mt-0.5 text-sm text-[#64748B]">
            {mode === "ndr"
              ? "Triage failed COD attempts by failure reason and track verified courier actions."
              : "Inspect all synced shipments, payment modes, conversation states, and timelines."}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={onCreateNdr}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New NDR case
          </button>
        </div>
      </div>

      {mode === "ndr" && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            { code: "ALL", label: "All NDRs", count: shipments.length },
            { code: "CUSTOMER_NOT_REACHABLE", label: "Unreachable", count: quickReasonSummary.CUSTOMER_NOT_REACHABLE || 0 },
            { code: "ADDRESS_ISSUE", label: "Address issue", count: (quickReasonSummary.ADDRESS_ISSUE || 0) + (quickReasonSummary.WRONG_ADDRESS || 0) },
            { code: "CUSTOMER_REFUSED", label: "Refused", count: quickReasonSummary.CUSTOMER_REFUSED || 0 },
            { code: "COD_NOT_READY", label: "COD not ready", count: quickReasonSummary.COD_NOT_READY || 0 },
          ].map((item) => {
            const active = filters.reason === item.code;
            return (
              <button
                key={item.code}
                type="button"
                onClick={() => onFilterChange({ ...filters, reason: item.code })}
                className={`text-left px-4 py-3 rounded-xl border transition-colors ${
                  active
                    ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8]"
                    : "bg-white border-[#E2E8F0] hover:border-[#CBD5E1] text-[#0F172A]"
                }`}
              >
                <div className="text-xs font-medium text-[#64748B]">{item.label}</div>
                <div className="mt-1 text-xl font-semibold font-mono tabular-nums">{item.count}</div>
              </button>
            );
          })}
        </div>
      )}

      <div className={`grid gap-5 ${selectedAwb ? "xl:grid-cols-[1fr_400px]" : "grid-cols-1"} items-start`}>
        {/* Main Table */}
        <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[220px]">
              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={filters.search}
                  onChange={(e) => onFilterChange({ ...filters, search: e.target.value })}
                  placeholder="Search AWB, customer, brand, city"
                  aria-label="Search shipments"
                  className="w-full pl-9 pr-3 py-1.5 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
                />
              </div>

              <select
                value={filters.status}
                onChange={(e) => onFilterChange({ ...filters, status: e.target.value })}
                aria-label="Filter by shipment status"
                className="px-3 py-1.5 text-sm border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              >
                <option value="ALL">All statuses</option>
                <option value="OPEN">Open</option>
                <option value="CONTACTED">Contacted</option>
                <option value="RESOLVED">Resolved</option>
                <option value="HUMAN_REVIEW">Escalated</option>
                <option value="RTO">RTO</option>
                <option value="OPTED_OUT">Opted out</option>
              </select>

              <select
                value={filters.reason}
                onChange={(e) => onFilterChange({ ...filters, reason: e.target.value })}
                aria-label="Filter by delivery failure reason"
                className="px-3 py-1.5 text-sm border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              >
                <option value="ALL">All reasons</option>
                <option value="CUSTOMER_NOT_REACHABLE">Unreachable</option>
                <option value="ADDRESS_ISSUE">Address issue</option>
                <option value="CUSTOMER_REFUSED">Refused</option>
                <option value="COD_NOT_READY">COD not ready</option>
                <option value="FUTURE_DELIVERY_REQUESTED">Future delivery</option>
              </select>
            </div>

            <span className="text-xs text-[#64748B] tabular-nums">
              {displayedShipments.length} record{displayedShipments.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                  <th className="py-2.5 px-5 whitespace-nowrap">AWB number</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Customer</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Brand</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Failure reason</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Payment</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Shipment status</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Conversation</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Updated</th>
                  <th className="py-2.5 px-5 whitespace-nowrap text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-xs">
                {loading && pageRows.length === 0 ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={9} className="py-3 px-5">
                        <div className="h-5 bg-[#F1F5F9] rounded animate-pulse w-full" />
                      </td>
                    </tr>
                  ))
                ) : pageRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 px-5 text-center">
                      <p className="text-sm font-medium text-[#0F172A]">No matching shipments found</p>
                      <p className="mt-1 text-xs text-[#64748B]">
                        Try clearing your search filter or sync new NDR shipments in Settings.
                      </p>
                    </td>
                  </tr>
                ) : (
                  pageRows.map((s) => {
                    const isSelected = selectedAwb === s.awb;
                    return (
                      <tr
                        key={s.awb}
                        onClick={() => setSelectedAwb(s.awb)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? "bg-[#EFF6FF]" : "hover:bg-[#F8FAFC]"
                        }`}
                      >
                        <td className="py-3 px-5 font-mono font-medium text-[#0F172A] tabular-nums whitespace-nowrap">
                          {s.awb}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-medium text-[#0F172A] whitespace-nowrap">{s.customer_name}</div>
                          <div className="text-[11px] text-[#64748B]">{s.address.city}</div>
                        </td>
                        <td className="py-3 px-3 text-[#475569] whitespace-nowrap">{s.brand}</td>
                        <td className="py-3 px-3 text-[#334155] whitespace-nowrap">
                          {formatReason(s.reason_code)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono tabular-nums text-[#0F172A]">
                          {s.payment_mode} · {formatCurrencyInr(s.cod_amount)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`font-medium ${statusBadgeTextClass(s.internal_status)}`}>
                            {formatStatus(s.internal_status)}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-[#475569]">
                          {s.conversation_id
                            ? `${formatStatus(s.conversation_status || "OPEN")} · ${s.conversation_owner === "HUMAN" ? "Human" : "Auto"}`
                            : "Not started"}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                          {formatTimeShort(s.updated_at)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedAwb(s.awb);
                            }}
                            className="font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap"
                          >
                            View details
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-4 text-xs text-[#64748B]">
            <span className="tabular-nums">
              Page {safePage} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-[#CBD5E1] rounded-md text-[#334155] disabled:opacity-40 hover:bg-[#F1F5F9]"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-[#CBD5E1] rounded-md text-[#334155] disabled:opacity-40 hover:bg-[#F1F5F9]"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* Right Details Panel */}
        {selectedAwb && (
          <aside className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)] sticky top-20">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
              <div>
                <h2 className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                  {selectedAwb}
                </h2>
                {selectedShipment && (
                  <p className="mt-0.5 text-xs text-[#64748B]">
                    {selectedShipment.brand} · {selectedShipment.customer_name}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedAwb(null)}
                aria-label="Close details panel"
                className="p-1 text-[#64748B] hover:text-[#0F172A] rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {detailLoading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                Loading shipment record…
              </div>
            ) : (
              <div>
                {selectedShipment && (
                  <div className="px-5 py-3.5 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-2 text-xs">
                    <div className="flex justify-between gap-3">
                      <span className="text-[#64748B]">Courier status</span>
                      <span className="font-mono font-medium text-[#0F172A]">{selectedShipment.tms_status}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#64748B]">Outcome</span>
                      <span className="font-medium text-[#15803D]">{formatOutcome(selectedShipment.outcome)}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#64748B]">Failure reason</span>
                      <span className="text-[#0F172A]">{formatReason(selectedShipment.reason_code)}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#64748B]">Language</span>
                      <span className="text-[#0F172A]">
                        {formatLang(selectedShipment.conversation_language || selectedShipment.preferred_language)}
                      </span>
                    </div>
                    {selectedShipment.next_attempt && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#64748B]">Next attempt</span>
                        <span className="font-mono text-[#2563EB] font-medium">
                          {selectedShipment.next_attempt.date} · {selectedShipment.next_attempt.slot}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-3">
                      <span className="text-[#64748B]">Address</span>
                      <span className="text-right text-[#0F172A] max-w-[220px]">
                        {selectedShipment.address.line1}, {selectedShipment.address.city}{" "}
                        {selectedShipment.address.pincode}
                      </span>
                    </div>
                    {selectedShipment.opted_out && (
                      <p className="pt-1 text-[#B91C1C] font-medium">
                        Customer opted out — automated messaging paused.
                      </p>
                    )}
                  </div>
                )}

                <div className="px-5 py-3 border-b border-[#E2E8F0] flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenChat(selectedAwb)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    {selectedConv ? "Open conversation" : "Start recovery chat"}
                  </button>
                  {selectedConv && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTakeoverToggle()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#334155] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors whitespace-nowrap"
                    >
                      {selectedConv.owner === "AI" ? (
                        <>
                          <UserCheck className="w-3.5 h-3.5" />
                          Take over
                        </>
                      ) : (
                        <>
                          <Bot className="w-3.5 h-3.5" />
                          Release
                        </>
                      )}
                    </button>
                  )}
                </div>

                <div className="px-5 pt-3 border-b border-[#E2E8F0] flex gap-5 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setDrawerTab("timeline")}
                    className={`pb-2.5 border-b-2 transition-colors ${
                      drawerTab === "timeline"
                        ? "border-[#2563EB] text-[#0F172A]"
                        : "border-transparent text-[#64748B] hover:text-[#0F172A]"
                    }`}
                  >
                    Timeline ({timeline.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab("conversation")}
                    className={`pb-2.5 border-b-2 transition-colors ${
                      drawerTab === "conversation"
                        ? "border-[#2563EB] text-[#0F172A]"
                        : "border-transparent text-[#64748B] hover:text-[#0F172A]"
                    }`}
                  >
                    Messages ({selectedMessages.length})
                  </button>
                </div>

                <div className="p-5 max-h-[340px] overflow-y-auto space-y-3 text-xs">
                  {drawerTab === "timeline" ? (
                    <>
                      {selectedOutcomes.length > 0 && (
                        <div className="pb-3 border-b border-[#E2E8F0] space-y-1">
                          <div className="font-semibold text-[#0F172A]">Verified outcomes</div>
                          {selectedOutcomes.map((o) => (
                            <div key={o.id} className="text-[#334155]">
                              <span className="font-medium text-[#15803D]">{formatOutcome(o.outcome_type)}</span>
                              <span> · {o.tms_write_status}</span>
                              <span className="text-[#64748B]"> · {formatTimeShort(o.created_at)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {timeline.length === 0 ? (
                        <p className="text-[#64748B]">No timeline events yet.</p>
                      ) : (
                        timeline.map((ev) => (
                          <div key={ev.id} className="pb-2.5 border-b border-[#F1F5F9] last:border-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[#0F172A]">{formatEventLabel(ev.event_type)}</span>
                              <span className="font-mono text-[#64748B] tabular-nums">
                                {formatTimeShort(ev.created_at)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[#475569]">{ev.detail}</p>
                          </div>
                        ))
                      )}
                    </>
                  ) : selectedMessages.length === 0 ? (
                    <p className="text-[#64748B]">No messages yet.</p>
                  ) : (
                    selectedMessages.map((m) => (
                      <div key={m.id} className="pb-2.5 border-b border-[#F1F5F9] last:border-0">
                        <div className="flex items-center justify-between gap-2 text-[#64748B]">
                          <span className="font-medium text-[#0F172A]">
                            {m.role === "customer"
                              ? "Customer"
                              : m.role === "human_operator"
                                ? "Operator"
                                : m.role === "system"
                                  ? "System"
                                  : "Dellivery AI"}
                          </span>
                          <span className="font-mono tabular-nums">{formatTimeShort(m.created_at)}</span>
                        </div>
                        <p className="mt-1 text-[#334155] leading-relaxed">{m.text}</p>
                      </div>
                    ))
                  )}
                </div>

                {selectedConv && selectedConv.owner === "HUMAN" && !selectedShipment?.opted_out && (
                  <form
                    onSubmit={handleOperatorSend}
                    className="px-4 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={operatorDraft}
                      onChange={(e) => setOperatorDraft(e.target.value)}
                      placeholder="Reply as support operator…"
                      className="flex-1 px-3 py-1.5 text-xs border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
                    />
                    <button
                      type="submit"
                      disabled={busy || !operatorDraft.trim()}
                      className="p-2 text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg"
                      aria-label="Send operator reply"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
