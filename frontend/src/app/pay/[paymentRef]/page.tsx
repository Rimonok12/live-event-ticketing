"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CopyCheck,
  Loader2,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { GatewayPaymentInfo } from "@/lib/types";
import { formatWholeBdt } from "@/lib/format";
import { Countdown } from "@/components/Countdown";

export default function FakePaymentGatewayPage() {
  const params = useParams<{ paymentRef: string }>();
  const router = useRouter();
  const paymentRef = decodeURIComponent(params.paymentRef || "");

  const [info, setInfo] = useState<GatewayPaymentInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    action: string;
    booking_status: string;
    deliveries: Array<Record<string, unknown>>;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getGatewayPayment(paymentRef)
      .then((res) => {
        if (alive) setInfo(res);
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 401) {
          router.push("/login");
          return;
        }
        setError(err instanceof Error ? err.message : "Payment reference not found.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [paymentRef, router]);

  const trigger = async (action: "succeed" | "fail" | "double" | "delayed") => {
    setRunning(action);
    setError(null);
    try {
      const res = await api.simulateGateway(paymentRef, action, true);
      setResult(res);
      setInfo((prev) =>
        prev ? { ...prev, booking_status: res.booking_status } : prev
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Webhook delivery failed.");
    } finally {
      setRunning(null);
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex flex-col items-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--accent)" }} />
        <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
          Loading payment simulator…
        </p>
      </div>
    );
  }

  if (!info) {
    return (
      <div
        className="max-w-lg mx-auto rounded-2xl border p-8 text-center space-y-3"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <p className="text-sm font-medium">{error || "Payment not found."}</p>
        <Link href="/bookings" className="text-sm underline">
          Go to My Bookings
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border"
          style={{
            backgroundColor: "var(--surface-muted)",
            borderColor: "var(--border)",
            color: "var(--ink-secondary)",
          }}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Simulated payment gateway (no real money)
        </span>
        {info.hold_expires_at && info.booking_status === "PENDING_PAYMENT" && (
          <Countdown expiresAt={info.hold_expires_at} serverTime={info.server_time} />
        )}
      </div>

      <div
        className="rounded-2xl border p-5 sm:p-6 space-y-5"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="space-y-1">
          <p className="text-xs font-mono-num uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
            Reference {info.payment_ref}
          </p>
          <h1 className="text-xl font-bold tracking-tight">{info.event_title}</h1>
          <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2">
            <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              Amount to confirm
            </span>
            <span className="font-mono-num text-2xl font-bold">
              {formatWholeBdt(info.expected_amount_bdt)}
            </span>
          </div>
          <p className="text-xs" style={{ color: "var(--ink-muted)" }}>
            Current booking status:{" "}
            <strong className="font-mono-num" style={{ color: "var(--ink)" }}>
              {info.booking_status}
            </strong>
          </p>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
          This screen signs a real HMAC-SHA256 webhook and posts it to{" "}
          <code className="font-mono-num">POST /webhooks/payment</code>. Your booking becomes paid
          only after the server verifies the signature, timestamp, and amount.
        </p>

        {/* Four Appendix C buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={running !== null}
            onClick={() => trigger("succeed")}
            className="pressable focus-ring p-3.5 rounded-xl border text-left space-y-1 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: "var(--ok-bg)",
              borderColor: "var(--ok-border)",
              color: "var(--ok)",
            }}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {running === "succeed" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              Succeed
            </span>
            <span className="block text-[11px] opacity-85">
              Send one signed payment.succeeded webhook.
            </span>
          </button>

          <button
            type="button"
            disabled={running !== null}
            onClick={() => trigger("fail")}
            className="pressable focus-ring p-3.5 rounded-xl border text-left space-y-1 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: "var(--danger-bg)",
              borderColor: "var(--danger-border)",
              color: "var(--danger)",
            }}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {running === "fail" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <XCircle className="w-4 h-4" />
              )}
              Fail
            </span>
            <span className="block text-[11px] opacity-85">
              Send a signed payment.failed webhook.
            </span>
          </button>

          <button
            type="button"
            disabled={running !== null}
            onClick={() => trigger("double")}
            className="pressable focus-ring p-3.5 rounded-xl border text-left space-y-1 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: "var(--surface-muted)",
              borderColor: "var(--border-strong)",
              color: "var(--ink)",
            }}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {running === "double" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CopyCheck className="w-4 h-4" />
              )}
              Succeed ×2 (duplicate)
            </span>
            <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
              Deliver the exact same event_id twice.
            </span>
          </button>

          <button
            type="button"
            disabled={running !== null}
            onClick={() => trigger("delayed")}
            className="pressable focus-ring p-3.5 rounded-xl border text-left space-y-1 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: "var(--warn-bg)",
              borderColor: "var(--warn-border)",
              color: "var(--warn)",
            }}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {running === "delayed" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Clock className="w-4 h-4" />
              )}
              Succeed after 9 min
            </span>
            <span className="block text-[11px] opacity-85">
              Skip the wait, expire hold, then send webhook.
            </span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border p-3 text-xs flex items-center gap-2"
            style={{
              backgroundColor: "var(--danger-bg)",
              borderColor: "var(--danger-border)",
              color: "var(--danger)",
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div
            className="rounded-xl border p-4 space-y-2.5"
            style={{ backgroundColor: "var(--surface-muted)", borderColor: "var(--border)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide">
                Webhook response
              </p>
              <span className="font-mono-num text-xs font-bold">
                {result.booking_status}
              </span>
            </div>
            <pre
              className="text-[11px] font-mono-num overflow-x-auto p-2.5 rounded-lg border"
              style={{
                backgroundColor: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--ink-secondary)",
              }}
            >
              {JSON.stringify(result.deliveries, null, 2)}
            </pre>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link
                href="/bookings"
                className="pressable focus-ring inline-flex items-center px-4 py-2 rounded-lg text-xs font-semibold"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
              >
                View My Bookings
              </Link>
              <Link
                href="/"
                className="pressable focus-ring inline-flex items-center px-4 py-2 rounded-lg border text-xs font-medium"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                Back to seat map
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
