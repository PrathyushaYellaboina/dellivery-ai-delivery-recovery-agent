import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Search,
  Send,
  Loader2,
  CheckCheck,
  UserCheck,
  Bot,
  MessageSquarePlus,
  ShieldCheck,
} from "lucide-react";
import { api } from "../api";
import {
  formatCurrencyInr,
  formatLang,
  formatOutcome,
  formatReason,
  formatStatus,
  formatTimeShort,
  statusBadgeTextClass,
  type ConversationDTO,
  type ConversationSummaryDTO,
  type MessageDTO,
  type OutcomeDTO,
  type ShipmentDTO,
} from "../types";

interface ConversationsViewProps {
  shipments: ShipmentDTO[];
  initialAwb: string | null;
  validIstDates: string[];
  onDataChanged: () => Promise<void>;
  onCreateNdr: () => void;
  onNotify: (kind: "success" | "error", text: string) => void;
}

type QueueFilter = "ALL" | "ACTIVE" | "PENDING" | "ESCALATED" | "RESOLVED";

export function ConversationsView({
  shipments,
  initialAwb,
  validIstDates,
  onDataChanged,
  onCreateNdr,
  onNotify,
}: ConversationsViewProps) {
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("ALL");
  const [queueSearch, setQueueSearch] = useState("");
  const [convList, setConvList] = useState<ConversationSummaryDTO[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);

  const [activeAwb, setActiveAwb] = useState<string | null>(initialAwb);
  const [conversation, setConversation] = useState<ConversationDTO | null>(null);
  const [shipment, setShipment] = useState<ShipmentDTO | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [outcomes, setOutcomes] = useState<OutcomeDTO[]>([]);

  const [draft, setDraft] = useState("");
  const [operatorDraft, setOperatorDraft] = useState("");
  const [startLang, setStartLang] = useState<"en" | "hi" | "hinglish" | "ta">("en");
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [busyOwner, setBusyOwner] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadQueue = useCallback(async () => {
    setQueueLoading(true);
    try {
      const res = await api.getConversations({ status: queueFilter, search: queueSearch });
      setConvList(res.conversations);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Could not load conversations");
    } finally {
      setQueueLoading(false);
    }
  }, [queueFilter, queueSearch, onNotify]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (initialAwb) {
      setActiveAwb(initialAwb);
    } else if (!activeAwb && convList.length > 0) {
      setActiveAwb(convList[0].awb);
    } else if (!activeAwb && shipments.length > 0) {
      setActiveAwb(shipments[0].awb);
    }
  }, [initialAwb, activeAwb, convList, shipments]);

  const loadThread = useCallback(
    async (awb: string) => {
      setLoadingThread(true);
      try {
        const detail = await api.getShipmentDetail(awb);
        setShipment(detail.shipment);
        setConversation(detail.conversation);
        setMessages(detail.messages);
        setOutcomes(detail.outcomes);
      } catch (err) {
        onNotify("error", err instanceof Error ? err.message : "Could not load shipment thread");
      } finally {
        setLoadingThread(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (!activeAwb) return;
    void loadThread(activeAwb);
  }, [activeAwb, loadThread]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  async function handleStartConversation() {
    if (!activeAwb) return;
    setStarting(true);
    try {
      const res = await api.startConversation(activeAwb, startLang);
      setConversation(res.conversation);
      setShipment(res.shipment);
      setMessages(res.messages);
      onNotify("success", `Started recovery conversation for ${activeAwb}`);
      await Promise.all([loadQueue(), onDataChanged()]);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Failed to start conversation");
    } finally {
      setStarting(false);
    }
  }

  async function handleSendCustomer(text: string) {
    if (!conversation || !text.trim() || sending) return;
    setSending(true);
    try {
      const res = await api.sendCustomerMessage(conversation.id, text.trim());
      setMessages(res.messages);
      setConversation(res.conversation);
      setShipment(res.shipment);
      setDraft("");
      if (res.tms_verified && res.outcome) {
        onNotify("success", `Verified courier update: ${formatOutcome(res.outcome)}`);
      }
      await Promise.all([loadQueue(), onDataChanged()]);
      if (activeAwb) {
        const refreshed = await api.getShipmentDetail(activeAwb);
        setOutcomes(refreshed.outcomes);
      }
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Message processing failed");
    } finally {
      setSending(false);
    }
  }

  async function handleSendOperator(e: React.FormEvent) {
    e.preventDefault();
    if (!conversation || !operatorDraft.trim() || sending) return;
    setSending(true);
    try {
      const res = await api.sendOperatorReply(conversation.id, operatorDraft.trim());
      setMessages(res.messages);
      setOperatorDraft("");
      onNotify("success", "Operator reply sent to customer");
      await loadQueue();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Failed to send operator reply");
    } finally {
      setSending(false);
    }
  }

  async function handleOwnershipToggle() {
    if (!conversation) return;
    setBusyOwner(true);
    try {
      if (conversation.owner === "AI") {
        const res = await api.takeoverConversation(conversation.id);
        setConversation(res.conversation);
        onNotify("success", `Human operator took over ${conversation.awb}`);
      } else {
        const res = await api.releaseConversation(conversation.id);
        setConversation(res.conversation);
        onNotify("success", `Conversation ${conversation.awb} released back to Dellivery AI`);
      }
      await Promise.all([loadQueue(), onDataChanged()]);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Unable to switch ownership");
    } finally {
      setBusyOwner(false);
    }
  }

  const nextDate = validIstDates[0] || "2026-12-28";
  const secondDate = validIstDates[1] || nextDate;

  const quickCustomerPrompts = [
    { label: "Reschedule (EN)", text: `Please deliver on ${nextDate} in the evening` },
    { label: "Hinglish", text: `Bhaiya ${secondDate} morning bhej do please` },
    { label: "Hindi address", text: "मेरा पता गलत था: 42 MG Road, Metro Station के पास, Mumbai 400013" },
    { label: "Tamil", text: `தயவுசெய்து ${nextDate} மதியம் டெலிவரி செய்யவும்` },
    { label: "Prepaid", text: "Can I pay online using UPI instead of cash?" },
    { label: "Refuse / RTO", text: "I did not order this item. Please cancel and return it." },
    { label: "STOP", text: "STOP" },
  ];

  // Include uncontacted shipments when browsing ALL so user can start fresh chats directly
  const uncontactedShipments =
    queueFilter === "ALL"
      ? shipments.filter((s) => !convList.some((c) => c.awb === s.awb)).slice(0, 15)
      : [];

  const filterTabs: Array<{ id: QueueFilter; label: string }> = [
    { id: "ALL", label: "All" },
    { id: "ACTIVE", label: "Active" },
    { id: "PENDING", label: "Pending" },
    { id: "ESCALATED", label: "Escalated" },
    { id: "RESOLVED", label: "Resolved" },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">Conversations</h1>
          <p className="mt-0.5 text-sm text-[#64748B]">
            Manage multilingual WhatsApp recovery threads, verified courier updates, and human escalations.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateNdr}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          New NDR chat
        </button>
      </div>

      {/* Main 3-pane SaaS Messaging Console */}
      <div className="grid grid-cols-1 lg:grid-cols-[310px_1fr_300px] gap-5 items-stretch min-h-[650px]">
        {/* Left: Conversation Queue */}
        <aside className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col max-h-[720px]">
          <div className="p-3.5 border-b border-[#E2E8F0] space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                placeholder="Search customer or AWB"
                aria-label="Search conversations"
                className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {filterTabs.map((tab) => {
                const active = queueFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQueueFilter(tab.id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-[#EFF6FF] text-[#1D4ED8]"
                        : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
            {queueLoading && convList.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#64748B]">Loading threads…</div>
            ) : convList.length === 0 && uncontactedShipments.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#64748B]">
                No conversations match this filter.
              </div>
            ) : (
              <>
                {convList.map((c) => {
                  const isActive = c.awb === activeAwb;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setActiveAwb(c.awb)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        isActive ? "bg-[#EFF6FF]" : "hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0F172A] truncate">
                          {c.customer_name}
                        </span>
                        <span className={`text-[11px] font-medium shrink-0 ${statusBadgeTextClass(c.status)}`}>
                          {c.owner === "HUMAN" ? "Escalated" : formatStatus(c.status)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                        <span className="font-mono tabular-nums truncate">{c.awb}</span>
                        <span className="shrink-0">{formatLang(c.language)}</span>
                      </div>
                      {c.last_message_text && (
                        <p className="mt-1 text-[11px] text-[#475569] truncate">
                          {c.last_message_text}
                        </p>
                      )}
                    </button>
                  );
                })}

                {uncontactedShipments.length > 0 && (
                  <>
                    <div className="px-4 py-2 bg-[#F8FAFC] text-[11px] font-medium text-[#64748B]">
                      Ready for outreach
                    </div>
                    {uncontactedShipments.map((s) => {
                      const isActive = s.awb === activeAwb;
                      return (
                        <button
                          key={s.awb}
                          type="button"
                          onClick={() => setActiveAwb(s.awb)}
                          className={`w-full text-left px-4 py-3 transition-colors ${
                            isActive ? "bg-[#EFF6FF]" : "hover:bg-[#F8FAFC]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#0F172A] truncate">
                              {s.customer_name}
                            </span>
                            <span className="text-[11px] text-[#64748B]">Not started</span>
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-[#64748B] truncate">
                            {s.awb} · {s.brand}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#64748B] truncate">
                            {formatReason(s.reason_code)} · {formatLang(s.preferred_language)}
                          </div>
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </aside>

        {/* Center: WhatsApp-Style Support Thread */}
        <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col max-h-[720px]">
          {/* Thread Header */}
          <header className="px-5 py-3.5 bg-[#0F172A] text-white flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                {shipment ? `${shipment.customer_name} · ${shipment.brand}` : "Select a conversation"}
              </h2>
              {shipment && (
                <p className="text-xs text-[#CBD5E1] font-mono tabular-nums truncate">
                  {shipment.awb} · {formatCurrencyInr(shipment.cod_amount)} {shipment.payment_mode} ·{" "}
                  {formatReason(shipment.reason_code)}
                </p>
              )}
            </div>
            {conversation && (
              <div className="text-right shrink-0">
                <div className="text-xs font-medium text-white">
                  {formatStatus(conversation.status)}
                </div>
                <div className="text-[11px] text-[#94A3B8]">
                  {formatLang(conversation.language)} · {conversation.owner === "HUMAN" ? "Human operator" : "Automated"}
                </div>
              </div>
            )}
          </header>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto chat-canvas-pattern p-5 space-y-3">
            {loadingThread ? (
              <div className="h-full flex items-center justify-center gap-2 text-xs text-[#475569]">
                <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                Loading conversation…
              </div>
            ) : !activeAwb ? (
              <div className="h-full flex items-center justify-center text-sm text-[#475569]">
                Select a customer from the left queue to review or start recovery.
              </div>
            ) : !conversation ? (
              <div className="h-full flex items-center justify-center">
                <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 max-w-md w-full text-center shadow-sm">
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    Start WhatsApp outreach for {activeAwb}
                  </h3>
                  <p className="mt-1.5 text-xs text-[#64748B]">
                    Choose an opening language. Replies automatically match English, Hindi, Hinglish, or Tamil.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {(["en", "hi", "hinglish", "ta"] as const).map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setStartLang(code)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                          startLang === code
                            ? "bg-[#2563EB] text-white border-[#2563EB]"
                            : "bg-white text-[#334155] border-[#CBD5E1] hover:bg-[#F8FAFC]"
                        }`}
                      >
                        {formatLang(code)}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => void handleStartConversation()}
                    className="mt-5 w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors"
                  >
                    {starting && <Loader2 className="w-4 h-4 animate-spin" />}
                    Send opening message
                  </button>
                </div>
              </div>
            ) : (
              <>
                {messages.map((m) => {
                  const isCustomer = m.role === "customer";
                  const isSystem = m.role === "system";
                  const isOperator = m.role === "human_operator";

                  if (isSystem) {
                    return (
                      <div key={m.id} className="flex justify-center">
                        <div className="max-w-[85%] bg-[#FFFBEB] border border-[#FDE68A] text-[#78350F] text-xs px-3.5 py-2 rounded-lg text-center">
                          {m.text}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={m.id} className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[78%] px-3.5 py-2.5 rounded-xl shadow-[0_1px_1px_rgba(15,23,42,0.06)] text-sm leading-relaxed ${
                          isCustomer
                            ? "bg-[#DCFCE7] text-[#0F172A] rounded-tr-xs"
                            : isOperator
                              ? "bg-[#EFF6FF] border border-[#BFDBFE] text-[#0F172A] rounded-tl-xs"
                              : "bg-white border border-[#E2E8F0] text-[#0F172A] rounded-tl-xs"
                        }`}
                      >
                        {!isCustomer && (
                          <div className="text-[11px] font-semibold text-[#1D4ED8] mb-1">
                            {isOperator ? "Support operator" : "Dellivery AI"}
                          </div>
                        )}
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                        <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[11px] text-[#64748B] font-mono tabular-nums">
                          {m.tms_verified === 1 && (
                            <span className="font-sans font-medium text-[#15803D]">Confirmed</span>
                          )}
                          <span>{formatTimeShort(m.created_at)}</span>
                          {isCustomer && <CheckCheck className="w-3.5 h-3.5 text-[#2563EB]" />}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {sending && (
                  <div className="flex justify-start">
                    <div className="bg-white border border-[#E2E8F0] rounded-xl rounded-tl-xs px-4 py-2.5 text-xs text-[#475569] inline-flex items-center gap-2 shadow-xs">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />
                      Processing reply and updating delivery record…
                    </div>
                  </div>
                )}
                <div ref={bottomRef} />
              </>
            )}
          </div>

          {/* Quick Replies Strip for Interactive Testing */}
          {conversation && conversation.owner === "AI" && (
            <div className="px-4 py-2 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center gap-2 overflow-x-auto">
              {quickCustomerPrompts.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSendCustomer(q.text)}
                  className="px-2.5 py-1 text-[11px] font-medium text-[#334155] bg-white border border-[#CBD5E1] hover:border-[#2563EB] hover:text-[#2563EB] rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {q.label}
                </button>
              ))}
            </div>
          )}

          {/* Composer */}
          {conversation && conversation.owner === "HUMAN" ? (
            <form
              onSubmit={handleSendOperator}
              className="px-4 py-3 bg-[#EFF6FF] border-t border-[#BFDBFE] flex items-center gap-2.5"
            >
              <input
                type="text"
                value={operatorDraft}
                onChange={(e) => setOperatorDraft(e.target.value)}
                disabled={sending || Boolean(shipment?.opted_out)}
                placeholder={
                  shipment?.opted_out
                    ? "Customer opted out of messages"
                    : "Send manual reply as support operator…"
                }
                aria-label="Operator reply"
                className="flex-1 px-3.5 py-2 text-sm border border-[#93C5FD] bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              />
              <button
                type="submit"
                disabled={sending || !operatorDraft.trim() || Boolean(shipment?.opted_out)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-4 h-4" />
                Reply
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendCustomer(draft);
              }}
              className="px-4 py-3 bg-white border-t border-[#E2E8F0] flex items-center gap-2.5"
            >
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={!conversation || sending}
                placeholder={
                  conversation
                    ? "Type a customer message in English, Hindi, Hinglish, or Tamil…"
                    : "Start the conversation above to send messages"
                }
                aria-label="Customer message"
                className="flex-1 px-3.5 py-2 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB] disabled:bg-[#F8FAFC]"
              />
              <button
                type="submit"
                disabled={!conversation || sending || !draft.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                Send
              </button>
            </form>
          )}
        </section>

        {/* Right: Shipment Context, Agent Decisions & Controls */}
        <aside className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col gap-5 max-h-[720px] overflow-y-auto">
          <div>
            <h3 className="text-xs font-semibold text-[#0F172A] mb-3">Shipment summary</h3>
            {shipment ? (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B]">AWB</dt>
                  <dd className="font-mono text-[#0F172A] tabular-nums">{shipment.awb}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B]">Courier status</dt>
                  <dd className="font-medium text-[#0F172A]">{shipment.tms_status}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B]">Resolution</dt>
                  <dd className="font-medium text-[#15803D]">{formatOutcome(shipment.outcome)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B]">Payment</dt>
                  <dd className="font-mono text-[#0F172A]">
                    {shipment.payment_mode} · {formatCurrencyInr(shipment.cod_amount)}
                  </dd>
                </div>
                {shipment.next_attempt && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Scheduled slot</dt>
                    <dd className="font-mono text-[#2563EB] font-medium">
                      {shipment.next_attempt.date} ({shipment.next_attempt.slot})
                    </dd>
                  </div>
                )}
                {shipment.payment_link && (
                  <div className="pt-1">
                    <dt className="text-[#64748B]">Payment link</dt>
                    <dd className="mt-0.5 font-mono text-[11px] text-[#2563EB] break-all">
                      {shipment.payment_link}
                    </dd>
                  </div>
                )}
                <div className="pt-1">
                  <dt className="text-[#64748B]">Delivery address</dt>
                  <dd className="mt-0.5 text-[#334155]">
                    {shipment.address.line1}
                    {shipment.address.landmark ? `, ${shipment.address.landmark}` : ""},{" "}
                    {shipment.address.city} {shipment.address.pincode}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-xs text-[#64748B]">No shipment selected.</p>
            )}
          </div>

          <div className="pt-4 border-t border-[#E2E8F0]">
            <h3 className="text-xs font-semibold text-[#0F172A] mb-2">Recorded decisions</h3>
            {outcomes.length === 0 ? (
              <p className="text-xs text-[#64748B]">No final decision recorded yet.</p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {outcomes.map((o) => (
                  <div key={o.id} className="p-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg">
                    <div className="font-medium text-[#0F172A]">{formatOutcome(o.outcome_type)}</div>
                    <div className="mt-0.5 text-[11px] text-[#64748B]">
                      Courier write-back: <span className="font-medium text-[#15803D]">{o.tms_write_status}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#64748B] font-mono">
                      {formatTimeShort(o.created_at)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[#E2E8F0] space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
              <ShieldCheck className="w-4 h-4 text-[#2563EB]" />
              Customer protection
            </div>
            <p className="text-[11px] text-[#64748B] leading-relaxed">
              Personal contact details are masked automatically, opt-out requests are enforced immediately, and delivery updates are only confirmed after courier verification.
            </p>
          </div>

          {conversation && (
            <div className="pt-4 border-t border-[#E2E8F0]">
              <button
                type="button"
                disabled={busyOwner}
                onClick={() => void handleOwnershipToggle()}
                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors"
              >
                {conversation.owner === "AI" ? (
                  <>
                    <UserCheck className="w-3.5 h-3.5" />
                    Take over conversation
                  </>
                ) : (
                  <>
                    <Bot className="w-3.5 h-3.5" />
                    Release to automated recovery
                  </>
                )}
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
