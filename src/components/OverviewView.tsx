import React from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { ArrowRight, MessageSquare, Clock, PackageCheck, PhoneCall, CheckCircle2, AlertTriangle, TrendingUp } from "lucide-react";
import {
  formatCurrencyInr,
  formatDateShort,
  formatEventLabel,
  formatReason,
  formatStatus,
  formatTimeShort,
  statusBadgeTextClass,
  type MetricsDTO,
  type ShipmentDTO,
  type TimelineEventDTO,
} from "../types";

interface OverviewViewProps {
  metrics: MetricsDTO | null;
  shipments: ShipmentDTO[];
  activity: TimelineEventDTO[];
  loading: boolean;
  onViewAllShipments: () => void;
  onSelectShipment: (awb: string) => void;
  onOpenChat: (awb: string) => void;
  onCreateNdr: () => void;
}

const STATUS_COLORS: Record<string, string> = {
  OPEN: "#64748B",
  CONTACTED: "#2563EB",
  RESOLVED: "#16A34A",
  HUMAN_REVIEW: "#D97706",
  RTO: "#DC2626",
  OPTED_OUT: "#94A3B8",
};

export function OverviewView({
  metrics,
  shipments,
  activity,
  loading,
  onViewAllShipments,
  onSelectShipment,
  onOpenChat,
  onCreateNdr,
}: OverviewViewProps) {
  const kpis = [
    {
      label: "Total NDR Shipments",
      value: metrics ? metrics.total_ndr.toLocaleString("en-IN") : "—",
      hint: "Synced from TMS",
      icon: PackageCheck,
    },
    {
      label: "Customers Contacted",
      value: metrics ? metrics.contacted.toLocaleString("en-IN") : "—",
      hint: "Outreach started",
      icon: PhoneCall,
    },
    {
      label: "Successfully Resolved",
      value: metrics ? metrics.resolved.toLocaleString("en-IN") : "—",
      hint: "Closed with outcome",
      icon: CheckCircle2,
    },
    {
      label: "Rescued Shipments",
      value: metrics ? metrics.rescued.toLocaleString("en-IN") : "—",
      hint: "Reattempt, address, prepaid",
      icon: TrendingUp,
    },
    {
      label: "Rescue Percentage",
      value: metrics ? `${metrics.rescued_percentage.toFixed(1)}%` : "—",
      hint: "Share of resolved NDRs",
      icon: CheckCircle2,
    },
    {
      label: "Avg Resolution Time",
      value: metrics ? `${metrics.avg_time_to_resolve_minutes.toFixed(1)} min` : "—",
      hint: `${metrics?.human_review ?? 0} awaiting review`,
      icon: Clock,
    },
  ];

  const trendData = (metrics?.daily_trend ?? []).map((d) => ({
    ...d,
    label: formatDateShort(d.date),
  }));

  const recoveryData = [
    { stage: "Contacted", count: metrics?.contacted ?? 0, fill: "#2563EB" },
    { stage: "Resolved", count: metrics?.resolved ?? 0, fill: "#1D4ED8" },
    { stage: "Rescued", count: metrics?.rescued ?? 0, fill: "#16A34A" },
    { stage: "RTO", count: metrics?.rto_confirmed ?? 0, fill: "#DC2626" },
    { stage: "Escalated", count: metrics?.human_review ?? 0, fill: "#D97706" },
  ];

  const statusData = Object.entries(metrics?.by_status ?? {})
    .filter(([, count]) => count > 0)
    .map(([status, value]) => ({
      name: formatStatus(status),
      raw: status,
      value,
      color: STATUS_COLORS[status] || "#475569",
    }));

  const recentShipments = shipments.slice(0, 6);

  return (
    <div className="space-y-6">
      {/* Page Heading */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">
            Operations Overview
          </h1>
          <p className="mt-0.5 text-sm text-[#64748B]">
            Live delivery recovery performance across your active NDR shipments.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onViewAllShipments}
            className="px-3.5 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            View all shipments
          </button>
          <button
            type="button"
            onClick={onCreateNdr}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            New NDR case
          </button>
        </div>
      </div>

      {/* 6 KPI Metric Cards */}
      <section aria-label="Key metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="bg-white border border-[#E2E8F0] rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-[#64748B] truncate">{item.label}</p>
                <Icon className="w-4 h-4 text-[#64748B] shrink-0" />
              </div>
              <p className="mt-2.5 text-2xl font-semibold text-[#0F172A] font-mono tabular-nums tracking-tight">
                {loading && !metrics ? "…" : item.value}
              </p>
              <p className="mt-1 text-[11px] text-[#64748B] truncate">{item.hint}</p>
            </div>
          );
        })}
      </section>

      {/* Trend & Recovery Charts */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">NDR Volume Trend</h2>
              <p className="text-xs text-[#64748B]">Daily failed attempts and resolved shipments</p>
            </div>
            <span className="text-xs text-[#64748B] tabular-nums">
              {trendData.length} day{trendData.length === 1 ? "" : "s"} recorded
            </span>
          </div>
          <div className="h-[240px]">
            {trendData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#64748B]">
                No trend data available yet. Sync shipments to populate this chart.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="ndrFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563EB" stopOpacity={0.18} />
                      <stop offset="95%" stopColor="#2563EB" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#FFFFFF",
                      borderColor: "#E2E8F0",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Area type="monotone" dataKey="ndrs" name="NDR Events" stroke="#2563EB" strokeWidth={2} fill="url(#ndrFill)" />
                  <Area type="monotone" dataKey="resolved" name="Resolved" stroke="#16A34A" strokeWidth={2} fill="transparent" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#0F172A]">Recovery Performance</h2>
            <p className="text-xs text-[#64748B]">Pipeline outcomes across contacted shipments</p>
          </div>
          <div className="h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={recoveryData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="stage" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#FFFFFF",
                    borderColor: "#E2E8F0",
                    borderRadius: "8px",
                    fontSize: "12px",
                  }}
                />
                <Bar dataKey="count" name="Shipments" radius={[6, 6, 0, 0]} maxBarSize={42}>
                  {recoveryData.map((entry) => (
                    <Cell key={entry.stage} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Distribution + Recent Activity */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#0F172A]">Shipment Status Distribution</h2>
            <p className="text-xs text-[#64748B]">Current breakdown of all tracked NDR orders</p>
          </div>
          {statusData.length === 0 ? (
            <div className="h-[210px] flex items-center justify-center text-xs text-[#64748B]">
              No shipment status records available yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] items-center gap-4">
              <div className="h-[190px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={52}
                      outerRadius={78}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {statusData.map((entry) => (
                        <Cell key={entry.raw} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#FFFFFF",
                        borderColor: "#E2E8F0",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-2.5 text-xs">
                {statusData.map((s) => {
                  const total = metrics?.total_ndr || 1;
                  const pct = ((s.value / total) * 100).toFixed(0);
                  return (
                    <div key={s.raw} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-[#334155]">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: s.color }}
                        />
                        <span>{s.name}</span>
                      </div>
                      <span className="font-mono tabular-nums text-[#0F172A] font-medium">
                        {s.value} <span className="text-[#64748B] font-normal">({pct}%)</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">Recent Activity</h2>
              <p className="text-xs text-[#64748B]">Latest customer outreach, safety, and courier updates</p>
            </div>
          </div>
          {activity.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#64748B]">
              No activity recorded yet. Start a customer conversation or sync NDRs.
            </div>
          ) : (
            <div className="divide-y divide-[#F1F5F9] max-h-[210px] overflow-y-auto">
              {activity.slice(0, 8).map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      {ev.event_type.includes("ERROR") || ev.event_type.includes("ABUSE") ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectShipment(ev.awb)}
                        className="font-mono font-medium text-[#0F172A] hover:text-[#2563EB] transition-colors"
                      >
                        {ev.awb}
                      </button>
                      <span className="text-[#64748B]">·</span>
                      <span className="text-[#334155] font-medium truncate">
                        {formatEventLabel(ev.event_type)}
                      </span>
                    </div>
                    <p className="mt-0.5 pl-5.5 text-xs text-[#64748B] truncate">{ev.detail}</p>
                  </div>
                  <span className="text-[11px] text-[#64748B] font-mono tabular-nums whitespace-nowrap shrink-0">
                    {formatTimeShort(ev.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Recent NDR Shipments Table */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Recent NDR Shipments</h2>
            <p className="text-xs text-[#64748B]">Most recently updated orders requiring delivery recovery</p>
          </div>
          <button
            type="button"
            onClick={onViewAllShipments}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap shrink-0"
          >
            See all
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                <th className="py-2.5 px-5 whitespace-nowrap">AWB</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Customer</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Brand</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Failure reason</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">COD value</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-5 whitespace-nowrap text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-sm">
              {recentShipments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 px-5 text-center text-xs text-[#64748B]">
                    No NDR shipments found. Sync from your connected courier system in Settings.
                  </td>
                </tr>
              ) : (
                recentShipments.map((s) => (
                  <tr
                    key={s.awb}
                    onClick={() => onSelectShipment(s.awb)}
                    className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-5 font-mono text-xs font-medium text-[#0F172A] tabular-nums whitespace-nowrap">
                      {s.awb}
                    </td>
                    <td className="py-3 px-3 text-xs text-[#0F172A]">{s.customer_name}</td>
                    <td className="py-3 px-3 text-xs text-[#475569]">{s.brand}</td>
                    <td className="py-3 px-3 text-xs text-[#334155]">{formatReason(s.reason_code)}</td>
                    <td className="py-3 px-3 text-right font-mono text-xs text-[#0F172A] tabular-nums whitespace-nowrap">
                      {formatCurrencyInr(s.cod_amount)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`text-xs font-medium ${statusBadgeTextClass(s.internal_status)}`}>
                        {formatStatus(s.internal_status)}
                      </span>
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenChat(s.awb);
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        {s.conversation_id ? "Open chat" : "Recover"}
                      </button>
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
