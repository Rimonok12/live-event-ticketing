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
  ShieldCheck,
  Tag,
  Ticket,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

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
    if (!snapshot) return { total: 0, free: 0, held: 0, sold: 0, pctSold: 0 };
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
    const pctSold = total > 0 ? Math.round((sold / total) * 100) : 0;
    return { total, free, held, sold, pctSold };
  }, [snapshot]);

  const sortedSelected = useMemo(
    () => Array.from(selectedLabels).sort(),
    [selectedLabels]
  );

  const activePromos = snapshot?.promotions ?? [];
  const selectableEvents = events.filter((e) => e.slug !== "stadium-200k-bench");

  return (
    <div className="space-y-5 pb-24 lg:pb-8">
      {/* Event hero card (shadcn Card + structured metadata) */}
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={wsStatus === "live" ? "success" : "warning"} aria-live="polite">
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
              </Badge>
              {snapshot && (
                <Badge variant="default" className="font-mono-num">
                  {totalStats.free} free · {totalStats.held} held · {totalStats.sold} sold
                </Badge>
              )}
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
              {snapshot?.event.title || "Live Event Seat Map"}
            </h1>

            {snapshot && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm text-[var(--ink-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays className="w-4 h-4 shrink-0 text-[var(--accent)]" />
                  {formatDateTimeDhaka(snapshot.event.starts_at)} (BST)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 shrink-0 text-[var(--accent)]" />
                  {snapshot.event.venue_name}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row md:flex-col items-start sm:items-center md:items-end gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {selectableEvents.length > 1 && (
                <select
                  aria-label="Choose event"
                  value={selectedEventId ?? ""}
                  onChange={(e) => setSelectedEventId(Number(e.target.value))}
                  className="focus-ring h-9 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm text-[var(--ink)]"
                >
                  {selectableEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => selectedEventId && void loadSnapshot(selectedEventId)}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </Button>
            </div>

            {snapshot && (
              <div className="w-full sm:w-44 space-y-1">
                <div className="flex items-center justify-between text-[11px] font-mono-num text-[var(--ink-muted)]">
                  <span>Venue filled</span>
                  <span>{totalStats.pctSold}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden border border-[var(--border)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                    style={{ width: `${totalStats.pctSold}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Reconnecting banner (D6) */}
      {wsStatus === "reconnecting" && (
        <div
          role="status"
          className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn)] px-4 py-3 text-sm flex items-center gap-2.5"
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
          className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn)] px-4 py-3 text-sm flex items-start justify-between gap-3"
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
        <Card className="p-14 flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
          <p className="text-sm text-[var(--ink-secondary)]">Loading live seat availability…</p>
        </Card>
      ) : loadError ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)] p-8 text-center space-y-3"
        >
          <AlertCircle className="w-6 h-6 mx-auto" />
          <p className="text-sm font-medium">{loadError}</p>
          <Button
            variant="outline"
            onClick={() => selectedEventId && void loadSnapshot(selectedEventId)}
          >
            Try again
          </Button>
        </div>
      ) : !snapshot || snapshot.rows.length === 0 ? (
        <Card className="p-12 text-center space-y-2">
          <p className="text-base font-semibold">No seats configured for this event yet</p>
          <p className="text-sm text-[var(--ink-muted)]">
            Please check back once the organizer publishes the seating chart.
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_350px] gap-5 items-start min-w-0">
          <SeatMap
            sections={snapshot.sections}
            rows={snapshot.rows}
            selectedLabels={selectedLabels}
            maxSelectable={maxSeats}
            onToggleSeat={handleToggleSeat}
          />

          {/* Realistic perforated ticket-stub summary card */}
          <aside className="lg:sticky lg:top-20" aria-label="Booking summary">
            <Card className="overflow-hidden p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                    <Ticket className="w-4 h-4" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold tracking-tight">Ticket stub</h2>
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      {Math.round((snapshot.event.hold_duration_seconds ?? 480) / 60)}-min hold while paying
                    </p>
                  </div>
                </div>
                <Badge variant="default" className="font-mono-num">
                  {sortedSelected.length}/{maxSeats}
                </Badge>
              </div>

              {sortedSelected.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg)]/60 p-4 text-center space-y-1">
                  <p className="text-xs font-medium text-[var(--ink-secondary)]">
                    No seats selected yet
                  </p>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Tap seats or use arrow keys + Enter to start your hold.
                  </p>
                </div>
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
                      className="focus-ring px-2.5 py-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-mono-num font-semibold cursor-pointer transition-all hover:border-[var(--accent)] active:scale-95"
                      aria-label={`Remove seat ${lbl}`}
                    >
                      {lbl} ×
                    </button>
                  ))}
                </div>
              )}

              {/* Promo code input */}
              <div className="space-y-1.5">
                <label
                  htmlFor="coupon-input"
                  className="text-xs font-medium flex items-center gap-1.5 text-[var(--ink-secondary)]"
                >
                  <Tag className="w-3.5 h-3.5" />
                  Promo code (optional)
                </label>
                <Input
                  id="coupon-input"
                  type="text"
                  value={coupon}
                  onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                  placeholder="Enter code (e.g. STAGE15)"
                  className="font-mono-num uppercase bg-[var(--surface)]"
                />
              </div>

              {/* Active promotions loaded from DB (with quick-apply for coupon) */}
              {activePromos.length > 0 && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 space-y-1.5 text-xs text-[var(--ink-secondary)]">
                  <p className="font-semibold text-[var(--ink)]">Active offers</p>
                  {activePromos.map((p) => (
                    <div key={p.code} className="flex items-start justify-between gap-2">
                      <p className="leading-snug">
                        <span className="font-mono-num font-semibold text-[var(--ink)]">
                          {p.coupon_code || p.code}
                        </span>{" "}
                        — {p.name}
                      </p>
                      {p.coupon_code && (
                        <button
                          type="button"
                          onClick={() => setCoupon(p.coupon_code)}
                          className="shrink-0 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded border border-[var(--accent)]/40 text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                        >
                          Apply
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Rule violations / conflict errors */}
              {(violations.length > 0 || actionError) && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)] p-3 space-y-1.5 text-xs"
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

              {/* Perforated tear divider */}
              <div className="ticket-divider my-1" aria-hidden="true" />

              {/* Quote breakdown */}
              {quoting && sortedSelected.length > 0 ? (
                <div className="py-4 flex items-center justify-center gap-2 text-xs text-[var(--ink-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" /> Calculating exact total…
                </div>
              ) : quote ? (
                <PriceBreakdownCard breakdown={quote} />
              ) : (
                <p className="text-[11px] text-center text-[var(--ink-muted)] py-1">
                  Price breakdown updates live as you pick seats.
                </p>
              )}

              <Button
                size="lg"
                className="w-full"
                disabled={sortedSelected.length === 0 || submitting}
                onClick={handleHold}
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Holding seats…
                  </>
                ) : user ? (
                  <>
                    Hold{" "}
                    {sortedSelected.length > 0
                      ? `${sortedSelected.length} seat${sortedSelected.length > 1 ? "s" : ""}`
                      : "seats"}
                    {quote ? ` · ${formatWholeBdt(quote.payable_bdt)}` : ""}
                  </>
                ) : (
                  "Sign in to hold seats"
                )}
              </Button>

              <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--ok)]" />
                <span>Atomic DB lock · price fixed at hold time</span>
              </div>

              {!user && (
                <p className="text-[11px] text-center text-[var(--ink-muted)]">
                  Browse freely;{" "}
                  <Link href="/login" className="underline text-[var(--ink)]">
                    sign in
                  </Link>{" "}
                  when ready to hold.
                </p>
              )}
            </Card>
          </aside>
        </div>
      )}

      {/* Mobile sticky quick-bar */}
      {sortedSelected.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 lg:hidden z-20 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md px-3.5 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-mono-num truncate text-[var(--ink-secondary)]">
              {sortedSelected.join(", ")}
            </p>
            <p className="font-mono-num text-base font-bold">
              {quote ? formatWholeBdt(quote.payable_bdt) : `${sortedSelected.length} selected`}
            </p>
          </div>
          <Button disabled={submitting} onClick={handleHold} className="shrink-0">
            {submitting ? "Holding…" : user ? "Hold seats" : "Sign in"}
          </Button>
        </div>
      )}
    </div>
  );
}
