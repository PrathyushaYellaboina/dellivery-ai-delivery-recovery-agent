import React, { useCallback, useEffect, useState } from "react";
import {
  LayoutDashboard,
  Package,
  AlertOctagon,
  MessageSquare,
  BarChart3,
  Settings,
  Search,
  Bell,
  Menu,
  X,
  Loader2,
} from "lucide-react";
import { api } from "./api";
import {
  formatEventLabel,
  formatTimeShort,
  type MetricsDTO,
  type NavSection,
  type ShipmentDTO,
  type TimelineEventDTO,
} from "./types";
import { BrandLogo } from "./components/BrandLogo";
import { OverviewView } from "./components/OverviewView";
import { ShipmentsView } from "./components/ShipmentsView";
import { ConversationsView } from "./components/ConversationsView";
import { AnalyticsView } from "./components/AnalyticsView";
import { SettingsView } from "./components/SettingsView";
import { NewNdrModal } from "./components/NewNdrModal";
import { ToastBanner, type ToastMessage } from "./components/Toast";

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "shipments", label: "Shipments", icon: Package },
  { id: "ndr", label: "NDR Management", icon: AlertOctagon },
  { id: "conversations", label: "Conversations", icon: MessageSquare },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function App() {
  const [section, setSection] = useState<NavSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const [metrics, setMetrics] = useState<MetricsDTO | null>(null);
  const [shipments, setShipments] = useState<ShipmentDTO[]>([]);
  const [activity, setActivity] = useState<TimelineEventDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [bootLoaded, setBootLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filters, setFilters] = useState({ status: "ALL", reason: "ALL", search: "" });
  const [globalSearch, setGlobalSearch] = useState("");
  const [selectedAwb, setSelectedAwb] = useState<string | null>(null);
  const [chatAwb, setChatAwb] = useState<string | null>(null);
  const [newNdrOpen, setNewNdrOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const notify = useCallback((kind: "success" | "error", text: string) => {
    setToast({ id: Date.now(), kind, text });
  }, []);

  const refreshData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, s, a] = await Promise.all([
        api.getMetrics(),
        api.getShipments({ ...filters, limit: 150 }),
        api.getActivity(18),
      ]);
      setMetrics(m);
      setShipments(s.shipments);
      setActivity(a.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reach Dellivery AI backend");
    } finally {
      setLoading(false);
      setBootLoaded(true);
    }
  }, [filters]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  function navigateTo(next: NavSection) {
    setSection(next);
    setMobileMenuOpen(false);
    setNotificationsOpen(false);
  }

  function handleGlobalSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFilters((prev) => ({ ...prev, search: globalSearch.trim() }));
    setSection("shipments");
  }

  function handleOpenChat(awb: string) {
    setChatAwb(awb);
    setSection("conversations");
  }

  function handleSelectShipment(awb: string) {
    setSelectedAwb(awb);
    setSection("shipments");
  }

  async function handleNdrCreated(shipment: ShipmentDTO, openChat: boolean) {
    notify("success", `Created NDR case ${shipment.awb}`);
    await refreshData();
    if (openChat) {
      setChatAwb(shipment.awb);
      setSection("conversations");
    }
  }

  const todayFormatted = new Date().toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const unreadAlerts = activity.filter((e) =>
    ["CUSTOMER_OPTED_OUT", "CONVERSATION_CLOSED_ABUSE", "HUMAN_REVIEW_REQUESTED", "REATTEMPT_SCHEDULED", "ADDRESS_UPDATED", "PREPAID_REQUESTED", "RTO_CONFIRMED"].includes(
      e.event_type,
    ),
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0F172A] text-white">
      <div className="px-5 h-16 flex items-center justify-between border-b border-white/10">
        <a
          href="#overview"
          onClick={(e) => {
            e.preventDefault();
            navigateTo("overview");
          }}
          className="min-w-0"
        >
          <BrandLogo dark />
        </a>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-[#94A3B8] hover:text-white rounded-md"
          aria-label="Close navigation menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Main navigation" className="flex-1 px-3 py-5 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateTo(item.id)}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? "bg-[#2563EB] text-white shadow-xs"
                  : "text-[#CBD5E1] hover:bg-white/8 hover:text-white"
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
              {item.id === "ndr" && (metrics?.human_review ?? 0) > 0 && (
                <span className="ml-auto text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-white/15 text-white">
                  {metrics!.human_review}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-white/10 text-xs text-[#94A3B8]">
        <div className="font-medium text-white">Operations Team</div>
        <div className="mt-0.5 truncate">Intelligent Delivery Recovery</div>
      </div>
    </div>
  );

  if (!bootLoaded) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex flex-col items-center justify-center gap-4 px-4">
        <BrandLogo />
        <div className="flex items-center gap-2 text-sm text-[#475569]">
          <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
          Loading delivery operations workspace…
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F6F9] text-[#0F172A] flex">
      {/* Desktop Navy Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 fixed inset-y-0 left-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-[#0F172A]/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[82vw] h-full z-10 shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Navigation Bar */}
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-[#E2E8F0] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 min-w-0 max-w-md">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-[#475569] hover:text-[#0F172A] rounded-lg hover:bg-[#F1F5F9] shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <form onSubmit={handleGlobalSearchSubmit} className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search shipments by AWB, customer, brand…"
                aria-label="Global shipment search"
                className="w-full pl-9 pr-3 py-1.5 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#2563EB]"
              />
            </form>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden md:inline text-xs text-[#64748B] whitespace-nowrap">
              {todayFormatted}
            </span>

            <span
              className={`hidden sm:inline text-xs font-medium whitespace-nowrap ${
                metrics?.tms_connected ? "text-[#15803D]" : "text-[#B45309]"
              }`}
            >
              {metrics?.tms_connected ? "Operational" : "Reconnect TMS"}
            </span>

            {/* Notifications popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotificationsOpen((prev) => !prev)}
                aria-label="Notifications"
                className="relative p-2 text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded-lg transition-colors"
              >
                <Bell className="w-4 h-4" />
                {unreadAlerts.length > 0 && (
                  <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                )}
              </button>

              {notificationsOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white border border-[#E2E8F0] rounded-xl shadow-lg z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#0F172A]">Recent alerts</span>
                    <button
                      type="button"
                      onClick={() => setNotificationsOpen(false)}
                      className="text-xs text-[#64748B] hover:text-[#0F172A]"
                    >
                      Close
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#F1F5F9]">
                    {activity.length === 0 ? (
                      <div className="p-4 text-xs text-[#64748B] text-center">No notifications yet.</div>
                    ) : (
                      activity.slice(0, 6).map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => {
                            setNotificationsOpen(false);
                            handleSelectShipment(ev.awb);
                          }}
                          className="w-full text-left px-4 py-2.5 hover:bg-[#F8FAFC] transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-[#0F172A] truncate">
                              {formatEventLabel(ev.event_type)}
                            </span>
                            <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                              {formatTimeShort(ev.created_at)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-[#64748B] truncate">
                            {ev.awb} · {ev.detail}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Operator Profile */}
            <div className="hidden sm:flex items-center gap-2.5 pl-3 border-l border-[#E2E8F0]">
              <div className="w-8 h-8 rounded-full bg-[#0F172A] text-white text-xs font-semibold flex items-center justify-center shrink-0">
                OL
              </div>
              <div className="leading-tight hidden xl:block">
                <div className="text-xs font-semibold text-[#0F172A] whitespace-nowrap">
                  Operations Lead
                </div>
                <div className="text-[11px] text-[#64748B] whitespace-nowrap">Dellivery Ops</div>
              </div>
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 sm:px-6 py-6 max-w-[1440px] w-full mx-auto">
          {error && (
            <div className="mb-5 px-4 py-3 text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl flex items-center justify-between gap-4">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void refreshData()}
                className="text-xs font-medium underline whitespace-nowrap"
              >
                Retry
              </button>
            </div>
          )}

          {section === "overview" && (
            <OverviewView
              metrics={metrics}
              shipments={shipments}
              activity={activity}
              loading={loading}
              onViewAllShipments={() => navigateTo("shipments")}
              onSelectShipment={handleSelectShipment}
              onOpenChat={handleOpenChat}
              onCreateNdr={() => setNewNdrOpen(true)}
            />
          )}

          {(section === "shipments" || section === "ndr") && (
            <ShipmentsView
              mode={section}
              shipments={shipments}
              loading={loading}
              filters={filters}
              initialSelectedAwb={selectedAwb}
              onFilterChange={setFilters}
              onRefresh={refreshData}
              onOpenChat={handleOpenChat}
              onCreateNdr={() => setNewNdrOpen(true)}
              onNotify={notify}
            />
          )}

          {section === "conversations" && (
            <ConversationsView
              shipments={shipments}
              initialAwb={chatAwb}
              validIstDates={metrics?.valid_ist_dates || []}
              onDataChanged={refreshData}
              onCreateNdr={() => setNewNdrOpen(true)}
              onNotify={notify}
            />
          )}

          {section === "analytics" && <AnalyticsView metrics={metrics} />}

          {section === "settings" && (
            <SettingsView
              onSynced={refreshData}
              onCreateNdr={() => setNewNdrOpen(true)}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <NewNdrModal
        open={newNdrOpen}
        onClose={() => setNewNdrOpen(false)}
        onCreated={(s, openChat) => void handleNdrCreated(s, openChat)}
      />

      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
