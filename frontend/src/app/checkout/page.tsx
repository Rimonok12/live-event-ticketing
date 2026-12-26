"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, ArrowLeft, CreditCard, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { HoldDetail } from "@/lib/types";
import { Countdown } from "@/components/Countdown";
import { PriceBreakdownCard } from "@/components/PriceBreakdown";
import { formatWholeBdt } from "@/lib/format";

function CheckoutContent() {
  const router = useRouter();
  const params = useSearchParams();
  const holdIdParam = params.get("hold");
  const holdId = holdIdParam && /^\d+$/.test(holdIdParam) ? Number(holdIdParam) : null;

  const [hold, setHold] = useState<HoldDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!holdId) {
      setError("No hold selected.");
      setLoading(false);
      return;
    }
    let alive = true;
    api
      .getHold(holdId)
      .then((res) => {
        if (!alive) return;
        setHold(res);
        setExpired(res.remaining_seconds <= 0 || res.status !== "ACTIVE");
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 401) {
          router.push("/login");
          return;
        }
        setError(err instanceof Error ? err.message : "Could not load hold.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [holdId, router]);

  const handleProceedToPay = async () => {
    if (!hold) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createCheckout(hold.hold_id, hold.coupon_code || undefined);
      router.push(`/pay/${encodeURIComponent(res.payment.payment_ref)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setExpired(true);
      }
      setError(err instanceof Error ? err.message : "Could not start payment.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex flex-col items-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading checkout details…
        </p>
      </div>
    );
  }

  if (error && !hold) {
    return (
      <div
        className="max-w-lg mx-auto rounded-2xl border p-8 text-center space-y-4"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <AlertCircle className="w-7 h-7 mx-auto" style={{ color: "var(--danger)" }} />
        <p className="text-sm font-medium">{error}</p>
        <Link
          href="/"
          className="pressable focus-ring inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold"
          style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
        >
          <ArrowLeft className="w-4 h-4" />
          Back to seat map
        </Link>
      </div>
    );
  }

  if (!hold) return null;

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium rounded-lg"
          style={{ color: "var(--ink-secondary)" }}
        >
          <ArrowLeft className="w-4 h-4" />
          Back to seat map
        </Link>
        <Countdown
          expiresAt={hold.expires_at}
          serverTime={hold.server_time}
          onExpire={() => setExpired(true)}
        />
      </div>

      {expired && (
        <div
          role="alert"
          className="rounded-2xl border p-4 space-y-2 text-sm"
          style={{
            backgroundColor: "var(--danger-bg)",
            borderColor: "var(--danger-border)",
            color: "var(--danger)",
          }}
        >
          <p className="font-semibold">Your hold has expired</p>
          <p>
            These seats have been released immediately so other customers can book them. Return to
            the seat map to pick available seats and start a fresh hold.
          </p>
          <Link
            href="/"
            className="pressable focus-ring inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border mt-1"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--danger-border)",
              color: "var(--ink)",
            }}
          >
            Choose seats again
          </Link>
        </div>
      )}

      <div
        className="rounded-2xl border p-5 sm:p-6 space-y-5"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="space-y-1">
          <h1 className="text-xl font-bold tracking-tight">Review and pay</h1>
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            Your price is locked to the server time when this hold was created.
          </p>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
            Held seats ({hold.seats.length})
          </p>
          <div className="flex flex-wrap gap-2">
            {hold.seats.map((s) => (
              <span
                key={s.seat_id}
                className="px-3 py-1.5 rounded-lg border text-xs font-mono-num font-semibold"
                style={{
                  backgroundColor: "var(--surface-muted)",
                  borderColor: "var(--border)",
                }}
              >
                {s.label} · {s.section}
              </span>
            ))}
          </div>
        </div>

        <div className="pt-4 border-t" style={{ borderColor: "var(--border)" }}>
          <PriceBreakdownCard breakdown={hold.price_breakdown} showSeatSplit />
        </div>

        {error && (
          <p
            role="alert"
            className="text-xs rounded-lg border px-3 py-2"
            style={{
              backgroundColor: "var(--danger-bg)",
              borderColor: "var(--danger-border)",
              color: "var(--danger)",
            }}
          >
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={expired || submitting}
          onClick={handleProceedToPay}
          className="pressable focus-ring w-full h-11 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
        >
          {submitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Opening payment gateway…
            </>
          ) : (
            <>
              <CreditCard className="w-4 h-4" />
              Continue to payment · {formatWholeBdt(hold.price_breakdown.payable_bdt)}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense
      fallback={
        <div className="py-16 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
        </div>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
