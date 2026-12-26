import React from "react";
import {
  ResponsiveContainer,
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
import {
  formatLang,
  formatOutcome,
  formatReason,
  type MetricsDTO,
} from "../types";

interface AnalyticsViewProps {
  metrics: MetricsDTO | null;
}

const CHART_PALETTE = ["#2563EB", "#0F172A", "#16A34A", "#D97706", "#DC2626", "#64748B"];

export function AnalyticsView({ metrics }: AnalyticsViewProps) {
  const reasonData = Object.entries(metrics?.by_reason ?? {})
    .map(([reason, count]) => ({
      name: formatReason(reason),
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const outcomeData = Object.entries(metrics?.by_outcome ?? {})
    .map(([outcome, count], idx) => ({
      name: formatOutcome(outcome),
      value: count,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
    }));

  const languageData = Object.entries(metrics?.by_language ?? {})
    .map(([lang, count]) => ({
      name: formatLang(lang),
      count,
    }))
    .sort((a, b) => b.count - a.count);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">Analytics</h1>
        <p className="mt-0.5 text-sm text-[#64748B]">
          Breakdown of delivery failure drivers, resolution outcomes, and customer language mix.
        </p>
      </div>

      {/* Summary Ratios */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <p className="text-xs font-medium text-[#64748B]">Outreach coverage</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {metrics && metrics.total_ndr > 0
              ? `${((metrics.contacted / metrics.total_ndr) * 100).toFixed(1)}%`
              : "0.0%"}
          </p>
          <p className="mt-1 text-xs text-[#64748B]">
            {metrics?.contacted ?? 0} of {metrics?.total_ndr ?? 0} NDRs contacted
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <p className="text-xs font-medium text-[#64748B]">Rescue conversion</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {(metrics?.rescued_percentage ?? 0).toFixed(1)}%
          </p>
          <p className="mt-1 text-xs text-[#64748B]">
            {metrics?.rescued ?? 0} rescued shipments
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <p className="text-xs font-medium text-[#64748B]">RTO confirmed</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#B91C1C]">
            {metrics?.rto_confirmed ?? 0}
          </p>
          <p className="mt-1 text-xs text-[#64748B]">Customer refused or unconfirmed</p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <p className="text-xs font-medium text-[#64748B]">Opt-out compliance</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {metrics?.opted_out ?? 0}
          </p>
          <p className="mt-1 text-xs text-[#64748B]">Automated messaging suppressed</p>
        </div>
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Failure Reasons */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <h2 className="text-sm font-semibold text-[#0F172A]">Failure Reasons</h2>
          <p className="text-xs text-[#64748B] mb-4">Volume of NDR events grouped by courier reason code</p>
          <div className="h-[260px]">
            {reasonData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#64748B]">
                No NDR data available yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={reasonData} layout="vertical" margin={{ top: 4, right: 20, left: 20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11, fill: "#334155" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#FFFFFF",
                      borderColor: "#E2E8F0",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="count" name="Shipments" fill="#2563EB" radius={[0, 6, 6, 0]} maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Language Distribution */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <h2 className="text-sm font-semibold text-[#0F172A]">Customer Language Mix</h2>
          <p className="text-xs text-[#64748B] mb-4">Preferred communication languages across synced shipments</p>
          <div className="h-[260px]">
            {languageData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#64748B]">
                No language records available yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={languageData} margin={{ top: 4, right: 16, left: -14, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#334155" }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#FFFFFF",
                      borderColor: "#E2E8F0",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="count" name="Shipments" fill="#0F172A" radius={[6, 6, 0, 0]} maxBarSize={44} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Outcome Breakdown */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <h2 className="text-sm font-semibold text-[#0F172A]">Resolution Outcomes</h2>
        <p className="text-xs text-[#64748B] mb-4">Verified outcomes recorded after customer conversations</p>
        {outcomeData.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#64748B]">
            No resolved outcomes recorded yet. Complete a conversation to populate this breakdown.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] items-center gap-6">
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={outcomeData} dataKey="value" nameKey="name" innerRadius={56} outerRadius={84} paddingAngle={2} stroke="none">
                    {outcomeData.map((o) => (
                      <Cell key={o.name} fill={o.color} />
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {outcomeData.map((o) => (
                <div key={o.name} className="flex items-center justify-between px-3.5 py-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg">
                  <div className="flex items-center gap-2 text-[#334155]">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: o.color }} />
                    <span>{o.name}</span>
                  </div>
                  <span className="font-mono font-semibold text-[#0F172A] tabular-nums">{o.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
