"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CalendarDays,
  Loader2,
  MapPin,
  RefreshCw,
  Tag,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatDateTimeDhaka, formatWholeBdt, generateIdempotencyKey } from "@/lib/format";
import { connectSeatWebSocket, type WsStatus } from "@/lib/ws";
import type {
  EventSummary,
  PriceBreakdown,
  RuleViolation,
  SeatInfo,
  SeatMapSnapshot,
  SeatState,
} from "@/lib/types";
import { SeatMap } from "@/components/SeatMap";
import { PriceBreakdownCard } from "@/components/PriceBreakdown";
import { useAuth } from "@/components/AuthProvider";

export default function SeatMapPage() {
  const router = useRouter();
  const { user } = useAuth();

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<SeatMapSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");

  const [selectedLabels, setSelectedLabels] = useState<Set<string>>(new Set());
  const [coupon, setCoupon] = useState("");
  const [quote, setQuote] = useState<PriceBreakdown | null>(null);
  const [quoting, setQuoting] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [violations, setViolations] = useState<RuleViolation[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [takenNotice, setTakenNotice] = useState<string | null>(null);

  const seqRef = useRef<number>(0);
  const idemKeyRef = useRef<string>(generateIdempotencyKey());
  const selectedRef = useRef<Set<string>>(new Set());
  selectedRef.current = selectedLabels;

  // Load event list
  useEffect(() => {
    let alive = true;
    api
      .listEvents()
      .then((res) => {
        if (!alive) return;
        setEvents(res.events);
        const firstConcert =
          res.events.find((e) => e.slug !== "stadium-200k-bench") || res.events[0];
        if (firstConcert) setSelectedEventId(firstConcert.id);
        else setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : "Could not load events.");
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const applySeatChanges = useCallback(
    (changes: Array<{ seat_labels: string[]; state: SeatState }>) => {
      const stateByLabel = new Map<string, SeatState>();
      for (const c of changes) {
        for (const lbl of c.seat_labels) {
          stateByLabel.set(lbl, c.state);
        }
      }
      if (stateByLabel.size === 0) return;

      const dropped: string[] = [];
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          rows: prev.rows.map((r) => ({
            ...r,
            seats: r.seats.map((s) => {
              const nextState = stateByLabel.get(s.label);
              if (!nextState) return s;
              return {
                ...s,
                state: nextState,
                held_by_me: nextState === "AVAILABLE" ? false : s.held_by_me,
              };
            }),
          })),
        };
      });

      const currentSel = selectedRef.current;
      const nextSel = new Set(currentSel);
      for (const [lbl, st] of stateByLabel.entries()) {
        if (st !== "AVAILABLE" && nextSel.has(lbl)) {
          nextSel.delete(lbl);
          dropped.push(lbl);
        }
      }
      if (dropped.length > 0) {
        setSelectedLabels(nextSel);
        idemKeyRef.current = generateIdempotencyKey();
        setTakenNotice(
          `${dropped.join(", ")} ${dropped.length === 1 ? "was" : "were"} just taken by another customer. Your remaining selection is kept.`
        );
      }
    },
    []
  );

  const loadSnapshot = useCallback(async (eventId: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getSeatMap(eventId);
      if (data.mode === "snapshot") {
        setSnapshot(data);
        seqRef.current = data.seq;
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load seat map.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Load snapshot + connect WebSocket for selected event
  useEffect(() => {
    if (!selectedEventId) return;
    setSelectedLabels(new Set());
    setQuote(null);
    setViolations([]);
    setActionError(null);
    setTakenNotice(null);
    void loadSnapshot(selectedEventId);

    const disconnect = connectSeatWebSocket(selectedEventId, {
      getLastSeq: () => seqRef.current,
      onStatus: (st) => setWsStatus(st),
      onSeatChanged: (msg) => {
        if (msg.seq > seqRef.current) {
          seqRef.current = msg.seq;
        }
        applySeatChanges([{ seat_labels: msg.seat_labels, state: msg.state }]);
      },
      onSync: (msg) => {
        if (msg.mode === "snapshot") {
          setSnapshot(msg);
          seqRef.current = msg.seq;
        } else if (msg.mode === "delta") {
          seqRef.current = Math.max(seqRef.current, msg.seq);
          applySeatChanges(msg.changes);
        }
      },
      onNeedSync: () => {
        // Fallback snapshot request if delta misses
        void api.getSeatMap(selectedEventId).then((res) => {
          if (res.mode === "snapshot") {
            setSnapshot(res);
            seqRef.current = res.seq;
          }
        });
      },
    });

    return () => {
      disconnect();
    };
  }, [selectedEventId, loadSnapshot, applySeatChanges]);

  // Live price quote whenever selected seats or coupon change
  useEffect(() => {
    if (!selectedEventId || selectedLabels.size === 0) {
      setQuote(null);
      return;
    }
    const labels = Array.from(selectedLabels).sort();
    const timer = setTimeout(() => {
      setQuoting(true);
      api
        .quotePrice(selectedEventId, labels, coupon.trim())
        .then((q) => setQuote(q))
        .catch(() => setQuote(null))
        .finally(() => setQuoting(false));
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedEventId, selectedLabels, coupon]);

  const maxSeats = snapshot?.event.max_seats_per_booking ?? 6;

  const handleToggleSeat = (seat: SeatInfo) => {
    setViolations([]);
    setActionError(null);
    setTakenNotice(null);
    idemKeyRef.current = generateIdempotencyKey();

    setSelectedLabels((prev) => {
      const next = new Set(prev);
      if (next.has(seat.label)) {
        next.delete(seat.label);
        return next;
      }
      if (next.size >= maxSeats) {
        setViolations([
          {
            rule_id: "MAX_SEATS",
            seats: Array.from(next).concat(seat.label),
            message: `You can select at most ${maxSeats} seats in one booking.`,
          },
        ]);
        return prev;
      }
      next.add(seat.label);
      return next;
    });
  };

  const handleHold = async () => {
    if (!selectedEventId || selectedLabels.size === 0) return;
    if (!user) {
      router.push("/login?next=/");
      return;
    }
    setSubmitting(true);
    setViolations([]);
    setActionError(null);
    try {
      const hold = await api.createHold(
        selectedEventId,
        Array.from(selectedLabels).sort(),
        coupon.trim(),
        idemKeyRef.current
      );
      router.push(`/checkout?hold=${hold.hold_id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          router.push("/login?next=/");
          return;
        }
        setViolations(err.violations);
        setActionError(err.message);
        if (err.status === 409 && err.seats.length > 0) {
          applySeatChanges([{ seat_labels: err.seats, state: "HELD" }]);
        }
      } else {
        setActionError(err instanceof Error ? err.message : "Could not hold seats.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const totalStats = useMemo(() => {
    if (!snapshot) return { total: 0, free: 0, held: 0, sold: 0 };
    let total = 0;
    let free = 0;
    let held = 0;
    let sold = 0;
    for (const r of snapshot.rows) {
      for (const s of r.seats) {
        total += 1;
        if (s.state === "AVAILABLE") free += 1;
        else if (s.state === "HELD") held += 1;
        else sold += 1;
      }
    }
    return { total, free, held, sold };
  }, [snapshot]);

  const sortedSelected = useMemo(
    () => Array.from(selectedLabels).sort(),
    [selectedLabels]
  );

  const activePromos = snapshot?.promotions ?? [];
  const selectableEvents = events.filter((e) => e.slug !== "stadium-200k-bench");

  return (
    <div className="space-y-5 pb-24 lg:pb-8">
      {/* Event hero header */}
      <div
        className="rounded-2xl border p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border"
              style={{
                backgroundColor:
                  wsStatus === "live" ? "var(--ok-bg)" : "var(--warn-bg)",
                borderColor:
                  wsStatus === "live" ? "var(--ok-border)" : "var(--warn-border)",
                color: wsStatus === "live" ? "var(--ok)" : "var(--warn)",
              }}
              aria-live="polite"
            >
              {wsStatus === "live" ? (
                <Wifi className="w-3 h-3" />
              ) : (
                <WifiOff className="w-3 h-3" />
              )}
              {wsStatus === "live"
                ? "Live updates"
                : wsStatus === "connecting"
                  ? "Connecting…"
                  : "Reconnecting…"}
            </span>
            {snapshot && (
              <span className="font-mono-num text-xs" style={{ color: "var(--ink-muted)" }}>
                {totalStats.free} free · {totalStats.sold} sold
              </span>
            )}
          </div>

          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            {snapshot?.event.title || "Live Event Seat Map"}
          </h1>

          {snapshot && (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm"
              style={{ color: "var(--ink-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="w-4 h-4 shrink-0" />
                {formatDateTimeDhaka(snapshot.event.starts_at)} (BST)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-4 h-4 shrink-0" />
                {snapshot.event.venue_name}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectableEvents.length > 1 && (
            <select
              aria-label="Choose event"
              value={selectedEventId ?? ""}
              onChange={(e) => setSelectedEventId(Number(e.target.value))}
              className="focus-ring h-9 px-3 rounded-lg border text-sm"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            >
              {selectableEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => selectedEventId && void loadSnapshot(selectedEventId)}
            className="pressable focus-ring h-9 px-3 rounded-lg border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--border)",
              color: "var(--ink)",
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Reconnecting banner (D6) */}
      {wsStatus === "reconnecting" && (
        <div
          role="status"
          className="rounded-xl border px-4 py-3 text-sm flex items-center gap-2.5"
          style={{
            backgroundColor: "var(--warn-bg)",
            borderColor: "var(--warn-border)",
            color: "var(--warn)",
          }}
        >
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>
            Connection interrupted. Reconnecting automatically and catching up missed seat changes…
          </span>
        </div>
      )}

      {/* Seat taken notice */}
      {takenNotice && (
        <div
          role="alert"
          className="rounded-xl border px-4 py-3 text-sm flex items-start justify-between gap-3"
          style={{
            backgroundColor: "var(--warn-bg)",
            borderColor: "var(--warn-border)",
            color: "var(--warn)",
          }}
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{takenNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setTakenNotice(null)}
            className="text-xs underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Loading / error / empty states */}
      {loading ? (
        <div
          className="rounded-2xl border p-12 flex flex-col items-center justify-center gap-3"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            Loading live seat availability…
          </p>
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="rounded-2xl border p-8 text-center space-y-3"
          style={{
            backgroundColor: "var(--danger-bg)",
            borderColor: "var(--danger-border)",
            color: "var(--danger)",
          }}
        >
          <AlertCircle className="w-6 h-6 mx-auto" />
          <p className="text-sm font-medium">{loadError}</p>
          <button
            type="button"
            onClick={() => selectedEventId && void loadSnapshot(selectedEventId)}
            className="pressable focus-ring px-4 py-2 rounded-lg text-sm font-semibold border cursor-pointer"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--danger-border)",
              color: "var(--ink)",
            }}
          >
            Try again
          </button>
        </div>
      ) : !snapshot || snapshot.rows.length === 0 ? (
        <div
          className="rounded-2xl border p-12 text-center space-y-2"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
        >
          <p className="text-base font-semibold">No seats configured for this event yet</p>
          <p className="text-sm" style={{ color: "var(--ink-muted)" }}>
            Please check back once the organizer publishes the seating chart.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-5 items-start min-w-0">
          <SeatMap
            sections={snapshot.sections}
            rows={snapshot.rows}
            selectedLabels={selectedLabels}
            maxSelectable={maxSeats}
            onToggleSeat={handleToggleSeat}
          />

          {/* Sticky order summary panel */}
          <aside
            className="lg:sticky lg:top-20 rounded-2xl border p-4 sm:p-5 space-y-4"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            aria-label="Booking summary"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Your selection</h2>
              <span className="font-mono-num text-xs" style={{ color: "var(--ink-muted)" }}>
                {sortedSelected.length}/{maxSeats} seats
              </span>
            </div>

            {sortedSelected.length === 0 ? (
              <p className="text-sm py-3" style={{ color: "var(--ink-muted)" }}>
                Tap or use arrow keys + Enter on available seats to hold them for{" "}
                {Math.round((snapshot.event.hold_duration_seconds ?? 480) / 60)} minutes while you pay.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {sortedSelected.map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    onClick={() =>
                      setSelectedLabels((prev) => {
                        const next = new Set(prev);
                        next.delete(lbl);
                        return next;
                      })
                    }
                    className="pressable focus-ring px-2.5 py-1 rounded-md border text-xs font-mono-num font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--accent-soft)",
                      borderColor: "var(--accent)",
                      color: "var(--accent)",
                    }}
                    aria-label={`Remove seat ${lbl}`}
                  >
                    {lbl} ×
                  </button>
                ))}
              </div>
            )}

            {/* Coupon input */}
            <div className="space-y-1.5">
              <label htmlFor="coupon-input" className="text-xs font-medium flex items-center gap-1.5" style={{ color: "var(--ink-secondary)" }}>
                <Tag className="w-3.5 h-3.5" />
                Promo code (optional)
              </label>
              <input
                id="coupon-input"
                type="text"
                value={coupon}
                onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                placeholder="Enter code (e.g. STAGE15)"
                className="focus-ring w-full h-10 px-3 rounded-lg border text-sm font-mono-num uppercase"
                style={{
                  backgroundColor: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--ink)",
                }}
              />
            </div>

            {/* Active promotions loaded from DB */}
            {activePromos.length > 0 && (
              <div
                className="rounded-lg border p-2.5 space-y-1 text-xs"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--surface-muted)",
                  color: "var(--ink-secondary)",
                }}
              >
                <p className="font-semibold" style={{ color: "var(--ink)" }}>
                  Active offers
                </p>
                {activePromos.map((p) => (
                  <p key={p.code}>
                    <span className="font-mono-num font-semibold">{p.coupon_code || p.code}</span>{" "}
                    — {p.name}
                  </p>
                ))}
              </div>
            )}

            {/* Rule violations / conflict errors */}
            {(violations.length > 0 || actionError) && (
              <div
                role="alert"
                className="rounded-xl border p-3 space-y-1.5 text-xs"
                style={{
                  backgroundColor: "var(--danger-bg)",
                  borderColor: "var(--danger-border)",
                  color: "var(--danger)",
                }}
              >
                {actionError && <p className="font-semibold">{actionError}</p>}
                {violations.map((v, i) => (
                  <p key={`${v.rule_id}-${i}`}>
                    <strong className="font-mono-num">{v.rule_id}</strong>: {v.message}
                    {v.seats.length > 0 && (
                      <span className="font-mono-num"> ({v.seats.join(", ")})</span>
                    )}
                  </p>
                ))}
              </div>
            )}

            {/* Quote breakdown */}
            {quoting && sortedSelected.length > 0 ? (
              <div className="py-4 flex items-center justify-center gap-2 text-xs" style={{ color: "var(--ink-muted)" }}>
                <Loader2 className="w-4 h-4 animate-spin" /> Calculating exact total…
              </div>
            ) : quote ? (
              <div className="pt-2 border-t" style={{ borderColor: "var(--border)" }}>
                <PriceBreakdownCard breakdown={quote} />
              </div>
            ) : null}

            <button
              type="button"
              disabled={sortedSelected.length === 0 || submitting}
              onClick={handleHold}
              className="pressable focus-ring w-full h-11 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-ink)",
              }}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Holding seats…
                </>
              ) : user ? (
                <>
                  Hold {sortedSelected.length > 0 ? `${sortedSelected.length} seat${sortedSelected.length > 1 ? "s" : ""}` : "seats"}
                  {quote ? ` · ${formatWholeBdt(quote.payable_bdt)}` : ""}
                </>
              ) : (
                "Sign in to hold seats"
              )}
            </button>

            {!user && (
              <p className="text-[11px] text-center" style={{ color: "var(--ink-muted)" }}>
                You can browse freely;{" "}
                <Link href="/login" className="underline">
                  sign in
                </Link>{" "}
                when you are ready to hold.
              </p>
            )}
          </aside>
        </div>
      )}

      {/* Mobile sticky quick-bar */}
      {sortedSelected.length > 0 && (
        <div
          className="fixed bottom-0 inset-x-0 lg:hidden z-20 border-t px-3 py-3 flex items-center justify-between gap-3"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--border)",
          }}
        >
          <div className="min-w-0">
            <p className="text-xs font-mono-num truncate" style={{ color: "var(--ink-secondary)" }}>
              {sortedSelected.join(", ")}
            </p>
            <p className="font-mono-num text-base font-bold">
              {quote ? formatWholeBdt(quote.payable_bdt) : `${sortedSelected.length} selected`}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={handleHold}
            className="pressable focus-ring h-10 px-4 rounded-xl text-sm font-semibold shrink-0 cursor-pointer"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            {submitting ? "Holding…" : user ? "Hold seats" : "Sign in"}
          </button>
        </div>
      )}
    </div>
  );
}
