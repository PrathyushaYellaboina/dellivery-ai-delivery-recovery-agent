import React, { useState } from "react";
import { X, Loader2 } from "lucide-react";
import { api } from "../api";
import type { ShipmentDTO } from "../types";

interface NewNdrModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (shipment: ShipmentDTO, openChat: boolean) => void;
}

export function NewNdrModal({ open, onClose, onCreated }: NewNdrModalProps) {
  const [reasonCode, setReasonCode] = useState<
    "CUSTOMER_NOT_REACHABLE" | "ADDRESS_ISSUE" | "WRONG_ADDRESS" | "CUSTOMER_REFUSED"
  >("CUSTOMER_NOT_REACHABLE");
  const [language, setLanguage] = useState<"en" | "hi" | "ta">("en");
  const [customerName, setCustomerName] = useState("Rohan Kulkarni");
  const [openChatImmediately, setOpenChatImmediately] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await api.createSandboxNdr({
        reason_code: reasonCode,
        language,
        customer_name: customerName.trim() || "Customer",
      });
      onCreated(res.shipment, openChatImmediately);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create NDR shipment");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-ndr-title"
        className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl shadow-xl p-6"
      >
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
          <h2 id="new-ndr-title" className="text-base font-semibold text-[#0F172A]">
            New NDR Recovery Case
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <p className="text-sm text-[#475569]">
            Register a failed COD delivery attempt in your connected courier system and optionally open the customer chat immediately.
          </p>

          <div>
            <label htmlFor="ndr-customer-name" className="block text-xs font-medium text-[#334155] mb-1.5">
              Customer name
            </label>
            <input
              id="ndr-customer-name"
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              required
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ndr-reason" className="block text-xs font-medium text-[#334155] mb-1.5">
                Failure reason
              </label>
              <select
                id="ndr-reason"
                value={reasonCode}
                onChange={(e) =>
                  setReasonCode(
                    e.target.value as
                      | "CUSTOMER_NOT_REACHABLE"
                      | "ADDRESS_ISSUE"
                      | "WRONG_ADDRESS"
                      | "CUSTOMER_REFUSED",
                  )
                }
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              >
                <option value="CUSTOMER_NOT_REACHABLE">Unreachable</option>
                <option value="ADDRESS_ISSUE">Address issue</option>
                <option value="WRONG_ADDRESS">Wrong address</option>
                <option value="CUSTOMER_REFUSED">Customer refused</option>
              </select>
            </div>

            <div>
              <label htmlFor="ndr-language" className="block text-xs font-medium text-[#334155] mb-1.5">
                Customer language
              </label>
              <select
                id="ndr-language"
                value={language}
                onChange={(e) => setLanguage(e.target.value as "en" | "hi" | "ta")}
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              >
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="ta">Tamil</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={openChatImmediately}
              onChange={(e) => setOpenChatImmediately(e.target.checked)}
              className="rounded border-[#CBD5E1] text-[#2563EB] focus:ring-[#2563EB]"
            />
            Open customer conversation immediately
          </label>

          {error && (
            <p className="text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-[#334155] hover:bg-[#F1F5F9] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              Create NDR case
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
