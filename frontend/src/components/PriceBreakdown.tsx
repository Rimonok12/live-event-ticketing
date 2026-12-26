"use client";

import React from "react";
import { formatBdtFromPoisha, formatWholeBdt } from "@/lib/format";
import type { PriceBreakdown } from "@/lib/types";

interface PriceBreakdownCardProps {
  breakdown: PriceBreakdown;
  showSeatSplit?: boolean;
}

export function PriceBreakdownCard({ breakdown, showSeatSplit = false }: PriceBreakdownCardProps) {
  const row = (label: string, value: string, opts?: { muted?: boolean; discount?: boolean }) => (
    <div
      className="flex items-center justify-between gap-3 py-1.5 text-sm"
      style={{
        color: opts?.discount
          ? "var(--ok)"
          : opts?.muted
            ? "var(--ink-secondary)"
            : "var(--ink)",
      }}
    >
      <span>{label}</span>
      <span className="font-mono-num font-medium whitespace-nowrap">{value}</span>
    </div>
  );

  return (
    <div className="space-y-1">
      {row("Gross seat price", formatBdtFromPoisha(breakdown.gross_poisha))}
      {breakdown.early_bird_poisha > 0 &&
        row("Early bird discount", `−${formatBdtFromPoisha(breakdown.early_bird_poisha)}`, {
          discount: true,
        })}
      {row("Subtotal", formatBdtFromPoisha(breakdown.subtotal_poisha), { muted: true })}
      {breakdown.discount_poisha > 0 &&
        row(
          `Discount (${breakdown.discount_code || "Applied"})`,
          `−${formatBdtFromPoisha(breakdown.discount_poisha)}`,
          { discount: true }
        )}
      {breakdown.coupon_rejected_reason && (
        <p
          className="text-xs px-2.5 py-1.5 rounded-md border my-1"
          style={{
            backgroundColor: "var(--warn-bg)",
            borderColor: "var(--warn-border)",
            color: "var(--warn)",
          }}
        >
          Coupon not applied: {breakdown.coupon_rejected_reason}
        </p>
      )}
      {row("Service fee", formatBdtFromPoisha(breakdown.service_fee_poisha), { muted: true })}
      {row("VAT", formatBdtFromPoisha(breakdown.vat_poisha), { muted: true })}

      <div
        className="pt-2.5 mt-2 border-t flex items-baseline justify-between gap-3"
        style={{ borderColor: "var(--border)" }}
      >
        <div>
          <span className="text-sm font-semibold">Total payable</span>
          <p className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
            Rounded to whole BDT (exact {formatBdtFromPoisha(breakdown.payable_exact_poisha)})
          </p>
        </div>
        <span className="font-mono-num text-xl font-bold tracking-tight">
          {formatWholeBdt(breakdown.payable_bdt)}
        </span>
      </div>

      {showSeatSplit && breakdown.seats.length > 0 && (
        <div
          className="mt-3 pt-3 border-t space-y-1"
          style={{ borderColor: "var(--border)" }}
        >
          <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
            Net price per seat (used for refunds)
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-1">
            {breakdown.seats.map((s) => (
              <div
                key={s.seat_id}
                className="flex items-center justify-between gap-2 px-2 py-1 rounded border text-xs"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--surface-muted)",
                }}
              >
                <span className="font-semibold">{s.label}</span>
                <span className="font-mono-num">{formatBdtFromPoisha(s.net_poisha)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
