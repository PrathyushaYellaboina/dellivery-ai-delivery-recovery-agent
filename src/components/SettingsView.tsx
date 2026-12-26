import React, { useEffect, useState } from "react";
import { RefreshCw, Plus, Loader2 } from "lucide-react";
import { api } from "../api";
import { formatTimeShort, type TmsStatusDTO } from "../types";

interface SettingsViewProps {
  onSynced: () => Promise<void>;
  onCreateNdr: () => void;
  onNotify: (kind: "success" | "error", text: string) => void;
}

export function SettingsView({ onSynced, onCreateNdr, onNotify }: SettingsViewProps) {
  const [status, setStatus] = useState<TmsStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [tenantName, setTenantName] = useState("dellivery-ops-workspace");

  async function loadStatus() {
    setLoading(true);
    try {
      const data = await api.getTmsStatus();
      setStatus(data);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Failed to load connection settings");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadStatus();
  }, []);

  async function handleSync() {
    setBusy(true);
    try {
      const res = await api.syncTmsNdrs(1, 50);
      onNotify("success", `Synced ${res.synced_count} NDR shipment records.`);
      await loadStatus();
      await onSynced();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Courier sync failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.connectTmsSandbox(tenantName.trim() || "dellivery-ops-workspace");
      onNotify("success", `Connected workspace ${res.tenant_id} and synced ${res.ndr_events_synced} shipments.`);
      await loadStatus();
      await onSynced();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Failed to initialize courier workspace");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">Settings</h1>
        <p className="mt-0.5 text-sm text-[#64748B]">
          Manage your connected Transport Management System, sync schedule, delivery reliability log, and opt-out controls.
        </p>
      </div>

      {/* TMS Integration Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">Courier TMS Integration</h2>
            <p className="mt-1 text-xs text-[#64748B]">
              Real-time shipment ingestion and verified outcome write-backs.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={busy || !status?.connected}
              onClick={() => void handleSync()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#334155] border border-[#CBD5E1] hover:bg-[#F8FAFC] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
              Sync shipments
            </button>
            <button
              type="button"
              disabled={busy || !status?.connected}
              onClick={onCreateNdr}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New NDR case
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 text-sm">
          <div>
            <p className="text-xs text-[#64748B]">Workspace status</p>
            <p className={`mt-1 text-sm font-semibold ${status?.connected ? "text-[#15803D]" : "text-[#B45309]"}`}>
              {loading ? "Checking…" : status?.connected ? "Connected" : "Not connected"}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64748B]">Tenant reference</p>
            <p className="mt-1 font-mono text-sm text-[#0F172A]">{status?.tenant_id || "—"}</p>
          </div>
          <div>
            <p className="text-xs text-[#64748B]">API rate window</p>
            <p className="mt-1 font-mono text-sm text-[#0F172A] tabular-nums">
              {status?.rate_limit.used ?? 0} / {status?.rate_limit.limit ?? 28} req/min
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64748B]">Last sync</p>
            <p className="mt-1 font-mono text-sm text-[#0F172A] tabular-nums">
              {formatTimeShort(status?.last_synced_at)}
            </p>
          </div>
        </div>

        <form onSubmit={handleReconnect} className="mt-6 pt-5 border-t border-[#E2E8F0] flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px] max-w-sm">
            <label htmlFor="workspace-name" className="block text-xs font-medium text-[#334155] mb-1.5">
              Workspace label
            </label>
            <input
              id="workspace-name"
              type="text"
              value={tenantName}
              onChange={(e) => setTenantName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-[#2563EB] border border-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {status?.connected ? "Re-sync workspace" : "Connect workspace"}
          </button>
        </form>
      </section>

      {/* Delivery Windows & Privacy Policy */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <h3 className="text-sm font-semibold text-[#0F172A]">Allowed Delivery Dates (IST)</h3>
          <p className="mt-1 text-xs text-[#64748B]">
            Reattempts are scheduled only for serviceable dates excluding Sundays.
          </p>
          <p className="mt-3 font-mono text-xs text-[#0F172A] tabular-nums">
            {status?.valid_ist_dates.join("  ·  ") || "—"}
          </p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <h3 className="text-sm font-semibold text-[#0F172A]">Privacy & Opt-Out Safeguards</h3>
          <p className="mt-1 text-xs text-[#64748B] leading-relaxed">
            Customer phone numbers and personal emails are automatically masked across operational logs and outbound processing. Opt-out keywords halt automated outreach immediately.
          </p>
        </div>
      </section>

      {/* Reliability Ledger */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Write-Back Reliability Log</h3>
            <p className="text-xs text-[#64748B]">
              Idempotent delivery mutations reconciled against courier state to prevent duplicates.
            </p>
          </div>
          <span className="text-xs font-mono text-[#64748B] tabular-nums">
            {status?.recent_idempotency.length ?? 0} entries
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B] font-medium">
                <th className="py-2.5 px-6 whitespace-nowrap">Reference key</th>
                <th className="py-2.5 px-3 whitespace-nowrap">AWB</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Operation</th>
                <th className="py-2.5 px-3 whitespace-nowrap">State</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">Attempts</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {(status?.recent_idempotency.length ?? 0) === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-6 text-center text-[#64748B]">
                    No write-backs recorded yet.
                  </td>
                </tr>
              ) : (
                status!.recent_idempotency.map((r) => (
                  <tr key={r.idempotency_key} className="hover:bg-[#F8FAFC]">
                    <td className="py-2.5 px-6 font-mono text-[#0F172A] max-w-[260px] truncate">
                      {r.idempotency_key}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#334155] tabular-nums">{r.awb}</td>
                    <td className="py-2.5 px-3 text-[#334155]">{r.operation}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`font-medium ${
                          r.status === "SUCCEEDED" || r.status === "RECONCILED"
                            ? "text-[#15803D]"
                            : r.status === "FAILED"
                              ? "text-[#B91C1C]"
                              : "text-[#B45309]"
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#334155]">
                      {r.attempts}
                    </td>
                    <td className="py-2.5 px-6 text-right font-mono tabular-nums text-[#64748B]">
                      {formatTimeShort(r.updated_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Opt-outs */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="px-6 py-4 border-b border-[#E2E8F0]">
          <h3 className="text-sm font-semibold text-[#0F172A]">Customer Opt-Out Registry</h3>
          <p className="text-xs text-[#64748B]">Shipments with automated outreach permanently suppressed.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B] font-medium">
                <th className="py-2.5 px-6 whitespace-nowrap">AWB</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Reason</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Courier sync</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Recorded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {(status?.opt_outs.length ?? 0) === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 px-6 text-center text-[#64748B]">
                    No opt-outs recorded.
                  </td>
                </tr>
              ) : (
                status!.opt_outs.map((o) => (
                  <tr key={o.awb}>
                    <td className="py-2.5 px-6 font-mono text-[#0F172A]">{o.awb}</td>
                    <td className="py-2.5 px-3 text-[#334155]">{o.reason}</td>
                    <td className="py-2.5 px-3">
                      <span className={o.tms_synced ? "text-[#15803D] font-medium" : "text-[#B45309]"}>
                        {o.tms_synced ? "Synced" : "Pending"}
                      </span>
                    </td>
                    <td className="py-2.5 px-6 text-right font-mono tabular-nums text-[#64748B]">
                      {formatTimeShort(o.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
