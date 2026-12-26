"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, CalendarDays, Loader2, Ticket } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { BookingDetail } from "@/lib/types";
import { formatBdtFromPoisha, formatDateTimeDhaka, formatWholeBdt } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";

function statusTone(status: string): { bg: string; border: string; ink: string } {
  switch (status) {
    case "PAID":
      return { bg: "var(--ok-bg)", border: "var(--ok-border)", ink: "var(--ok)" };
    case "PARTIALLY_CANCELLED":
    case "NEEDS_REFUND":
    case "AMOUNT_MISMATCH":
    case "PENDING_PAYMENT":
      return { bg: "var(--warn-bg)", border: "var(--warn-border)", ink: "var(--warn)" };
    case "PAYMENT_FAILED":
    case "EXPIRED":
    case "CANCELLED":
      return { bg: "var(--danger-bg)", border: "var(--danger-border)", ink: "var(--danger)" };
    default:
      return { bg: "var(--surface-muted)", border: "var(--border)", ink: "var(--ink-secondary)" };
  }
}

export default function MyBookingsPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [bookings, setBookings] = useState<BookingDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCancel, setSelectedCancel] = useState<Record<number, Set<string>>>({});
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listBookings();
      setBookings(res.bookings);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.push("/login");
        return;
      }
      setError(err instanceof Error ? err.message : "Could not load bookings.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    void load();
  }, [authLoading, user, router, load]);

  const toggleSeatToCancel = (bookingId: number, label: string) => {
    setSelectedCancel((prev) => {
      const current = new Set(prev[bookingId] ?? []);
      if (current.has(label)) current.delete(label);
      else current.add(label);
      return { ...prev, [bookingId]: current };
    });
  };

  const handleCancel = async (booking: BookingDetail) => {
    const picked = Array.from(selectedCancel[booking.id] ?? []);
    const activeLabels = booking.seats.filter((s) => s.status === "SOLD").map((s) => s.label);
    const targets = picked.length > 0 ? picked : activeLabels;
    if (targets.length === 0) return;

    setCancellingId(booking.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.cancelBookingSeats(booking.id, targets);
      setNotice(
        `Cancelled ${targets.join(", ")}. Refund tier: ${res.tier_label}. Refunded ${formatBdtFromPoisha(res.total_refund_poisha)}.`
      );
      setSelectedCancel((prev) => ({ ...prev, [booking.id]: new Set() }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel seats.");
    } finally {
      setCancellingId(null);
    }
  };

  if (loading || authLoading) {
    return (
      <div className="py-16 flex flex-col items-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading your bookings…
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">My bookings</h1>
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            View issued tickets, cancel individual seats, and check refund amounts.
          </p>
        </div>
        <Link
          href="/"
          className="pressable focus-ring px-4 py-2 rounded-xl text-sm font-semibold"
          style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
        >
          Book more seats
        </Link>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-xl border px-4 py-3 text-sm"
          style={{
            backgroundColor: "var(--ok-bg)",
            borderColor: "var(--ok-border)",
            color: "var(--ok)",
          }}
        >
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border px-4 py-3 text-sm flex items-center gap-2"
          style={{
            backgroundColor: "var(--danger-bg)",
            borderColor: "var(--danger-border)",
            color: "var(--danger)",
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {bookings.length === 0 ? (
        <div
          className="rounded-2xl border p-10 text-center space-y-3"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <Ticket className="w-7 h-7 mx-auto" style={{ color: "var(--ink-muted)" }} />
          <p className="text-base font-semibold">No bookings yet</p>
          <p className="text-sm" style={{ color: "var(--ink-muted)" }}>
            Select seats on the live seat map to make your first booking.
          </p>
          <Link
            href="/"
            className="pressable focus-ring inline-flex px-4 py-2 rounded-xl text-sm font-semibold"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
          >
            Browse seats
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {bookings.map((b) => {
            const tone = statusTone(b.status);
            const activeSeats = b.seats.filter((s) => s.status === "SOLD");
            const canCancel =
              (b.status === "PAID" || b.status === "PARTIALLY_CANCELLED") &&
              activeSeats.length > 0;
            const pickedSet = selectedCancel[b.id] ?? new Set<string>();

            return (
              <article
                key={b.id}
                className="rounded-2xl border p-4 sm:p-5 space-y-4"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b" style={{ borderColor: "var(--border)" }}>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-num text-xs font-semibold" style={{ color: "var(--ink-muted)" }}>
                        #{b.id} · {b.payment_ref}
                      </span>
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                        style={{
                          backgroundColor: tone.bg,
                          borderColor: tone.border,
                          color: tone.ink,
                        }}
                      >
                        {b.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <h2 className="text-base sm:text-lg font-semibold">{b.event_title}</h2>
                    <p className="text-xs flex items-center gap-1.5" style={{ color: "var(--ink-secondary)" }}>
                      <CalendarDays className="w-3.5 h-3.5" />
                      {formatDateTimeDhaka(b.event_starts_at)} (BST) · Business day{" "}
                      <span className="font-mono-num">{b.business_day}</span>
                    </p>
                  </div>

                  <div className="text-left sm:text-right">
                    <p className="font-mono-num text-lg font-bold">
                      {formatWholeBdt(b.payable_bdt)}
                    </p>
                    {b.refunded_poisha > 0 && (
                      <p className="font-mono-num text-xs" style={{ color: "var(--ok)" }}>
                        Refunded {formatBdtFromPoisha(b.refunded_poisha)}
                      </p>
                    )}
                  </div>
                </div>

                {b.status === "NEEDS_REFUND" && (
                  <p
                    className="text-xs rounded-lg border px-3 py-2"
                    style={{
                      backgroundColor: "var(--warn-bg)",
                      borderColor: "var(--warn-border)",
                      color: "var(--warn)",
                    }}
                  >
                    Payment arrived after your hold expired and the seats were sold to someone else.
                    Your payment is safely logged and flagged for a full refund.
                  </p>
                )}

                {b.status === "PENDING_PAYMENT" && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                      Waiting for payment confirmation from gateway webhook.
                    </p>
                    <Link
                      href={`/pay/${encodeURIComponent(b.payment_ref)}`}
                      className="pressable focus-ring px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                      style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
                    >
                      Complete payment
                    </Link>
                  </div>
                )}

                {/* Seats grid with partial cancel selection */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
                      Seats & net prices
                    </p>
                    {canCancel && (
                      <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                        Select seats to cancel partially, or click Cancel all active
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                    {b.seats.map((s) => {
                      const isActive = s.status === "SOLD";
                      const checked = pickedSet.has(s.label);
                      return (
                        <label
                          key={s.seat_id}
                          className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs ${
                            canCancel && isActive ? "cursor-pointer" : ""
                          }`}
                          style={{
                            borderColor: checked ? "var(--danger-border)" : "var(--border)",
                            backgroundColor: checked
                              ? "var(--danger-bg)"
                              : "var(--surface-muted)",
                            opacity: s.status === "CANCELLED" ? 0.7 : 1,
                          }}
                        >
                          <span className="flex items-center gap-2">
                            {canCancel && isActive && (
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSeatToCancel(b.id, s.label)}
                              />
                            )}
                            <span className="font-mono-num font-semibold">
                              {s.label}
                            </span>
                            <span style={{ color: "var(--ink-muted)" }}>
                              ({s.status})
                            </span>
                          </span>
                          <span className="font-mono-num text-right">
                            {s.status === "CANCELLED"
                              ? `−${formatBdtFromPoisha(s.refund_poisha)}`
                              : formatBdtFromPoisha(s.net_poisha)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Tickets */}
                {b.tickets.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
                      Issued tickets
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {b.tickets.map((t) => (
                        <span
                          key={t.ticket_code}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono-num"
                          style={{
                            backgroundColor: "var(--ok-bg)",
                            borderColor: "var(--ok-border)",
                            color: "var(--ok)",
                          }}
                        >
                          <Ticket className="w-3 h-3" />
                          {t.seat_label}: {t.ticket_code}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {canCancel && (
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t" style={{ borderColor: "var(--border)" }}>
                    <p className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                      Refund applies to seat net price only (service fee and VAT are non-refundable).
                    </p>
                    <button
                      type="button"
                      disabled={cancellingId === b.id}
                      onClick={() => handleCancel(b)}
                      className="pressable focus-ring px-3.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-60"
                      style={{
                        backgroundColor: "var(--danger-bg)",
                        borderColor: "var(--danger-border)",
                        color: "var(--danger)",
                      }}
                    >
                      {cancellingId === b.id
                        ? "Cancelling…"
                        : pickedSet.size > 0
                          ? `Cancel ${pickedSet.size} selected seat${pickedSet.size > 1 ? "s" : ""}`
                          : "Cancel all active seats"}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
