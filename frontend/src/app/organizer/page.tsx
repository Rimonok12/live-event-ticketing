"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  ChevronRight,
  Loader2,
  Search,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type {
  EventSummary,
  ReportBookingsResponse,
  ReportSummary,
  WebhookLogItem,
} from "@/lib/types";
import { formatBdtFromPoisha, formatShortDate, formatWholeBdt } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";

export default function OrganizerDashboardPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [startDate, setStartDate] = useState("2026-12-28");
  const [endDate, setEndDate] = useState("2027-01-12");

  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [bookingsRes, setBookingsRes] = useState<ReportBookingsResponse | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookLogItem[]>([]);

  const [emailFilter, setEmailFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([undefined]);

  const [loading, setLoading] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    if (user.role !== "ORGANIZER") {
      setError("Organizer role required to view reports.");
      setLoading(false);
      return;
    }
    api
      .organizerEvents()
      .then((res) => {
        setEvents(res.events);
        if (res.events[0]) setSelectedEventId(res.events[0].id);
        else setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not load organizer events.");
        setLoading(false);
      });
  }, [authLoading, user, router]);

  const loadSummary = useCallback(async () => {
    if (!selectedEventId) return;
    setLoading(true);
    setError(null);
    try {
      const [sum, hooks] = await Promise.all([
        api.reportSummary(selectedEventId, startDate, endDate),
        api.reportWebhooks(selectedEventId),
      ]);
      setSummary(sum);
      setWebhooks(hooks.webhooks);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setError("You do not have permission to view this event report.");
      } else {
        setError(err instanceof Error ? err.message : "Could not load report summary.");
      }
    } finally {
      setLoading(false);
    }
  }, [selectedEventId, startDate, endDate]);

  const loadBookings = useCallback(
    async (cursor?: string) => {
      if (!selectedEventId) return;
      setLoadingList(true);
      try {
        const res = await api.reportBookings(selectedEventId, {
          email: emailFilter.trim() || undefined,
          status: statusFilter || undefined,
          limit: 25,
          cursor,
        });
        setBookingsRes(res);
      } finally {
        setLoadingList(false);
      }
    },
    [selectedEventId, emailFilter, statusFilter]
  );

  useEffect(() => {
    if (!selectedEventId) return;
    setCursorStack([undefined]);
    void loadSummary();
    void loadBookings(undefined);
  }, [selectedEventId, loadSummary, loadBookings]);

  const maxDailyRev = useMemo(() => {
    if (!summary) return 1;
    return Math.max(1, ...summary.daily.map((d) => d.revenue_poisha));
  }, [summary]);

  const activeAlerts = useMemo(() => {
    if (!summary) return 0;
    return Object.values(summary.alerts).reduce((a, b) => a + b, 0);
  }, [summary]);

  if (authLoading || (loading && !summary && !error)) {
    return (
      <div className="py-16 flex flex-col items-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading organizer dashboard…
        </p>
      </div>
    );
  }

  if (error && !summary) {
    return (
      <div
        role="alert"
        className="max-w-lg mx-auto rounded-2xl border p-8 text-center space-y-2"
        style={{
          backgroundColor: "var(--danger-bg)",
          borderColor: "var(--danger-border)",
          color: "var(--danger)",
        }}
      >
        <AlertTriangle className="w-6 h-6 mx-auto" />
        <p className="text-sm font-semibold">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header + filters */}
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
            <BarChart3 className="w-4 h-4" />
            Organizer Reports (Asia/Dhaka)
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Sales & occupancy</h1>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="org-event" className="text-[11px] font-medium block" style={{ color: "var(--ink-muted)" }}>
              Event
            </label>
            <select
              id="org-event"
              value={selectedEventId ?? ""}
              onChange={(e) => {
                const evId = Number(e.target.value);
                setSelectedEventId(evId);
                const chosen = events.find((ev) => ev.id === evId);
                if (chosen?.slug === "stadium-200k-bench") {
                  setStartDate("2026-10-01");
                  setEndDate("2026-12-25");
                } else {
                  setStartDate("2026-12-28");
                  setEndDate("2027-01-12");
                }
              }}
              className="focus-ring h-9 px-3 rounded-lg border text-sm"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            >
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="start-dt" className="text-[11px] font-medium block" style={{ color: "var(--ink-muted)" }}>
              From
            </label>
            <input
              id="start-dt"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="focus-ring h-9 px-2.5 rounded-lg border text-xs font-mono-num"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="end-dt" className="text-[11px] font-medium block" style={{ color: "var(--ink-muted)" }}>
              To
            </label>
            <input
              id="end-dt"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="focus-ring h-9 px-2.5 rounded-lg border text-xs font-mono-num"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="pressable focus-ring h-9 px-3.5 rounded-lg text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
          >
            Apply
          </button>
        </div>
      </div>

      {/* KPI cards */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              label: "Revenue (payable)",
              value: formatBdtFromPoisha(summary.totals.revenue_poisha, false),
            },
            {
              label: "Paid bookings",
              value: summary.totals.bookings_count.toLocaleString("en-US"),
            },
            {
              label: "Refunds paid",
              value: formatBdtFromPoisha(summary.totals.refunded_poisha),
            },
            {
              label: "Review alerts",
              value: String(activeAlerts),
              warn: activeAlerts > 0,
            },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="rounded-2xl border p-4 space-y-1"
              style={{
                backgroundColor: kpi.warn ? "var(--warn-bg)" : "var(--surface)",
                borderColor: kpi.warn ? "var(--warn-border)" : "var(--border)",
              }}
            >
              <p className="text-xs font-medium" style={{ color: kpi.warn ? "var(--warn)" : "var(--ink-muted)" }}>
                {kpi.label}
              </p>
              <p className="font-mono-num text-xl sm:text-2xl font-bold tracking-tight">
                {kpi.value}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Daily revenue chart (includes zero-sale days!) */}
      {summary && (
        <section
          className="rounded-2xl border p-4 sm:p-5 space-y-4"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Daily revenue (Asia/Dhaka)</h2>
            <span className="text-xs font-mono-num" style={{ color: "var(--ink-muted)" }}>
              {summary.daily.length} days (including zero-sale days)
            </span>
          </div>
          <div className="overflow-x-auto seat-scroll pb-2">
            <div className="flex items-end gap-1.5 min-w-max h-44 px-1">
              {summary.daily.map((d) => {
                const pct = d.revenue_poisha > 0 ? Math.max(6, Math.round((d.revenue_poisha / maxDailyRev) * 100)) : 2;
                return (
                  <div
                    key={d.date}
                    className="flex flex-col items-center justify-end h-full w-9 group"
                    title={`${d.date}: ${formatBdtFromPoisha(d.revenue_poisha, false)} (${d.bookings_count} bookings)`}
                  >
                    <div
                      className="w-6 rounded-t-md transition-all"
                      style={{
                        height: `${pct}%`,
                        backgroundColor: d.revenue_poisha > 0 ? "var(--accent)" : "var(--border)",
                      }}
                    />
                    <span
                      className="mt-1.5 text-[9px] font-mono-num whitespace-nowrap -rotate-45 origin-top-left translate-x-2"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      {formatShortDate(d.date)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Section occupancy */}
      {summary && (
        <section
          className="rounded-2xl border p-4 sm:p-5 space-y-3"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <h2 className="text-base font-semibold">Occupancy by section</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {summary.sections.map((sec) => (
              <div
                key={sec.code}
                className="rounded-xl border p-3.5 space-y-2"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-muted)" }}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold">{sec.name}</span>
                  <span className="font-mono-num text-sm font-bold">
                    {sec.occupancy_pct.toFixed(2)}%
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: "var(--border)" }}>
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(100, sec.occupancy_pct)}%`,
                      backgroundColor: "var(--accent)",
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs font-mono-num" style={{ color: "var(--ink-secondary)" }}>
                  <span>
                    {sec.sold_seats.toLocaleString("en-US")}/{sec.total_seats.toLocaleString("en-US")} sold
                  </span>
                  <span>Refunds {formatBdtFromPoisha(sec.refund_poisha)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Bookings table with keyset pagination */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-4"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-base font-semibold">Bookings (keyset paginated)</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setCursorStack([undefined]);
              void loadBookings(undefined);
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: "var(--ink-muted)" }} />
              <input
                type="search"
                value={emailFilter}
                onChange={(e) => setEmailFilter(e.target.value)}
                placeholder="Search email…"
                className="focus-ring h-9 pl-8 pr-3 rounded-lg border text-xs w-44"
                style={{
                  backgroundColor: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--ink)",
                }}
              />
            </div>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="focus-ring h-9 px-2.5 rounded-lg border text-xs"
              style={{
                backgroundColor: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            >
              <option value="">All statuses</option>
              <option value="PAID">PAID</option>
              <option value="PARTIALLY_CANCELLED">PARTIALLY_CANCELLED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="PENDING_PAYMENT">PENDING_PAYMENT</option>
              <option value="NEEDS_REFUND">NEEDS_REFUND</option>
              <option value="AMOUNT_MISMATCH">AMOUNT_MISMATCH</option>
              <option value="PAYMENT_FAILED">PAYMENT_FAILED</option>
            </select>
            <button
              type="submit"
              className="pressable focus-ring h-9 px-3 rounded-lg border text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--surface-muted)", borderColor: "var(--border)" }}
            >
              Filter
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b" style={{ borderColor: "var(--border)", color: "var(--ink-muted)" }}>
                <th className="py-2 pr-3 font-medium">ID</th>
                <th className="py-2 pr-3 font-medium">Payment Ref</th>
                <th className="py-2 pr-3 font-medium">Customer</th>
                <th className="py-2 pr-3 font-medium">Day</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium text-right">Payable</th>
                <th className="py-2 font-medium text-right">Refunded</th>
              </tr>
            </thead>
            <tbody>
              {loadingList ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center" style={{ color: "var(--ink-muted)" }}>
                    Loading bookings…
                  </td>
                </tr>
              ) : !bookingsRes || bookingsRes.bookings.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center" style={{ color: "var(--ink-muted)" }}>
                    No bookings match these filters.
                  </td>
                </tr>
              ) : (
                bookingsRes.bookings.map((b) => (
                  <tr key={b.id} className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
                    <td className="py-2.5 pr-3 font-mono-num">{b.id}</td>
                    <td className="py-2.5 pr-3 font-mono-num whitespace-nowrap">{b.payment_ref}</td>
                    <td className="py-2.5 pr-3 truncate max-w-[180px]">{b.email}</td>
                    <td className="py-2.5 pr-3 font-mono-num whitespace-nowrap">{b.business_day}</td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded border text-[10px] font-semibold" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-muted)" }}>
                        {b.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono-num text-right whitespace-nowrap">
                      {formatWholeBdt(b.payable_bdt)}
                    </td>
                    <td className="py-2.5 font-mono-num text-right whitespace-nowrap">
                      {b.refunded_poisha > 0 ? formatBdtFromPoisha(b.refunded_poisha) : "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            disabled={cursorStack.length <= 1 || loadingList}
            onClick={() => {
              const nextStack = cursorStack.slice(0, -1);
              setCursorStack(nextStack);
              void loadBookings(nextStack[nextStack.length - 1]);
            }}
            className="pressable focus-ring h-9 px-3 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
          >
            Previous
          </button>
          <span className="font-mono-num text-xs" style={{ color: "var(--ink-muted)" }}>
            Page {cursorStack.length}
          </span>
          <button
            type="button"
            disabled={!bookingsRes?.has_more || !bookingsRes.next_cursor || loadingList}
            onClick={() => {
              if (!bookingsRes?.next_cursor) return;
              setCursorStack((prev) => [...prev, bookingsRes.next_cursor ?? undefined]);
              void loadBookings(bookingsRes.next_cursor);
            }}
            className="pressable focus-ring h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
          >
            Next <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>

      {/* Append-only webhook log */}
      {webhooks.length > 0 && (
        <section
          className="rounded-2xl border p-4 sm:p-5 space-y-3"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <h2 className="text-base font-semibold">Recent webhook events (append-only)</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b" style={{ borderColor: "var(--border)", color: "var(--ink-muted)" }}>
                  <th className="py-2 pr-3 font-medium">Event ID</th>
                  <th className="py-2 pr-3 font-medium">Type</th>
                  <th className="py-2 pr-3 font-medium">Ref</th>
                  <th className="py-2 pr-3 font-medium text-right">Amount</th>
                  <th className="py-2 pr-3 font-medium">Sig</th>
                  <th className="py-2 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {webhooks.map((w) => (
                  <tr key={w.id} className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
                    <td className="py-2 pr-3 font-mono-num">{w.event_id}</td>
                    <td className="py-2 pr-3 font-mono-num">{w.event_type}</td>
                    <td className="py-2 pr-3 font-mono-num">{w.payment_ref}</td>
                    <td className="py-2 pr-3 font-mono-num text-right">{formatWholeBdt(w.amount_bdt)}</td>
                    <td className="py-2 pr-3 font-mono-num">
                      {w.signature_valid && w.timestamp_valid ? "OK" : "BAD"}
                    </td>
                    <td className="py-2 font-mono-num">{w.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
