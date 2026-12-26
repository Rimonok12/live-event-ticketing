"use client";

import React, { useMemo, useRef, useState } from "react";
import { Check, Lock, X } from "lucide-react";
import { formatBdtFromPoisha } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RowInfo, SeatInfo, SectionInfo } from "@/lib/types";

interface SeatMapProps {
  sections: SectionInfo[];
  rows: RowInfo[];
  selectedLabels: Set<string>;
  maxSelectable: number;
  onToggleSeat: (seat: SeatInfo) => void;
}

export function SeatMap({
  sections,
  rows,
  selectedLabels,
  maxSelectable,
  onToggleSeat,
}: SeatMapProps) {
  const [activeSection, setActiveSection] = useState<string>("ALL");
  const seatBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const sectionCounts = useMemo(() => {
    const map: Record<string, { total: number; available: number; sold: number }> = {};
    for (const r of rows) {
      const entry = (map[r.section_code] ??= { total: 0, available: 0, sold: 0 });
      for (const s of r.seats) {
        entry.total += 1;
        if (s.state === "AVAILABLE") entry.available += 1;
        else if (s.state === "SOLD") entry.sold += 1;
      }
    }
    return map;
  }, [rows]);

  const visibleSections = useMemo(
    () =>
      activeSection === "ALL"
        ? sections
        : sections.filter((sec) => sec.code === activeSection),
    [sections, activeSection]
  );

  const rowsBySection = useMemo(() => {
    const map: Record<string, RowInfo[]> = {};
    for (const r of rows) {
      (map[r.section_code] ??= []).push(r);
    }
    return map;
  }, [rows]);

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    rowSeats: SeatInfo[],
    idx: number
  ) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = rowSeats[idx + 1];
      if (next) seatBtnRefs.current.get(next.label)?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = rowSeats[idx - 1];
      if (prev) seatBtnRefs.current.get(prev.label)?.focus();
    }
  };

  return (
    <div className="space-y-4 min-w-0 w-full max-w-full">
      {/* Segmented shadcn-style section filter tabs */}
      <div
        className="flex items-center gap-1.5 overflow-x-auto pb-1 seat-scroll"
        role="tablist"
        aria-label="Filter seating sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === "ALL"}
          onClick={() => setActiveSection("ALL")}
          className={cn(
            "focus-ring px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-medium whitespace-nowrap cursor-pointer shrink-0 transition-all active:scale-[0.98]",
            activeSection === "ALL"
              ? "bg-[var(--ink)] border-[var(--ink)] text-[var(--bg)] shadow-sm"
              : "bg-[var(--surface)] border-[var(--border)] text-[var(--ink)] hover:border-[var(--border-strong)]"
          )}
        >
          All sections
        </button>
        {sections.map((sec) => {
          const active = activeSection === sec.code;
          const cnt = sectionCounts[sec.code] ?? { total: 0, available: 0, sold: 0 };
          return (
            <button
              key={sec.code}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveSection(sec.code)}
              className={cn(
                "focus-ring px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-medium whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-2 transition-all active:scale-[0.98]",
                active
                  ? "bg-[var(--ink)] border-[var(--ink)] text-[var(--bg)] shadow-sm"
                  : "bg-[var(--surface)] border-[var(--border)] text-[var(--ink)] hover:border-[var(--border-strong)]"
              )}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: active ? "var(--bg)" : sec.color_hex || "var(--accent)" }}
                aria-hidden="true"
              />
              <span>{sec.name}</span>
              <span className="font-mono-num opacity-80">
                {formatBdtFromPoisha(sec.price_poisha, false)}
              </span>
              <span className="font-mono-num text-[11px] opacity-70">
                {cnt.available}/{cnt.total}
              </span>
            </button>
          );
        })}
      </div>

      {/* Accessible Legend — color + border style + icon + chair silhouette */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs px-3.5 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-5 h-5 seat-chair border flex items-center justify-center font-mono-num text-[10px] font-semibold"
            style={{
              backgroundColor: "var(--seat-available-bg)",
              borderColor: "var(--seat-available-border)",
              color: "var(--seat-available-ink)",
            }}
          >
            1
          </span>
          Available
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-5 h-5 seat-chair border-2 flex items-center justify-center"
            style={{
              backgroundColor: "var(--seat-selected-bg)",
              borderColor: "var(--seat-selected-border)",
              color: "var(--seat-selected-ink)",
            }}
          >
            <Check className="w-3 h-3" strokeWidth={3} />
          </span>
          Selected (max {maxSelectable})
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-5 h-5 seat-chair border border-dashed seat-held-pattern flex items-center justify-center"
            style={{
              backgroundColor: "var(--seat-held-bg)",
              borderColor: "var(--seat-held-border)",
              color: "var(--seat-held-ink)",
            }}
          >
            <Lock className="w-2.5 h-2.5" />
          </span>
          Held
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-5 h-5 seat-chair border border-dotted flex items-center justify-center"
            style={{
              backgroundColor: "var(--seat-sold-bg)",
              borderColor: "var(--seat-sold-border)",
              color: "var(--seat-sold-ink)",
            }}
          >
            <X className="w-2.5 h-2.5" strokeWidth={2.5} />
          </span>
          Sold
        </span>
      </div>

      {/* Realistic architectural venue container */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-5 space-y-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] min-w-0 w-full max-w-full overflow-hidden">
        {/* Curved architectural stage */}
        <div className="relative flex flex-col items-center pt-1 pb-2" aria-hidden="true">
          <svg
            viewBox="0 0 640 52"
            className="w-full max-w-xl h-12 sm:h-14"
            preserveAspectRatio="xMidYMid meet"
          >
            <path
              d="M 24 42 Q 320 4 616 42"
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            <path
              d="M 48 44 Q 320 12 592 44 L 592 50 Q 320 22 48 50 Z"
              fill="var(--surface-muted)"
            />
            <text
              x="320"
              y="39"
              textAnchor="middle"
              fill="var(--ink-secondary)"
              fontSize="12"
              fontWeight="700"
              letterSpacing="5"
              style={{ fontFamily: "var(--font-sans)" }}
            >
              STAGE
            </text>
          </svg>
          <span className="text-[10px] font-mono-num uppercase tracking-[0.2em] text-[var(--ink-muted)] mt-1">
            All eyes toward stage · Rows run left to right
          </span>
        </div>

        {/* Tiered section zones */}
        <div className="space-y-4">
          {visibleSections.map((sec) => {
            const secRows = rowsBySection[sec.code] ?? [];
            const cnt = sectionCounts[sec.code] ?? { total: 0, available: 0, sold: 0 };
            const fillPct = cnt.total > 0 ? Math.round((cnt.sold / cnt.total) * 100) : 0;

            return (
              <section
                key={sec.code}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/55 p-3 sm:p-4 min-w-0 w-full max-w-full overflow-hidden"
                aria-label={`${sec.name} section`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3.5 pb-2.5 border-b border-[var(--border)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3 h-3 rounded-[4px] shrink-0 shadow-xs"
                      style={{ backgroundColor: sec.color_hex || "var(--accent)" }}
                      aria-hidden="true"
                    />
                    <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                      {sec.name}
                    </h2>
                    <span className="font-mono-num text-xs font-semibold px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)]">
                      {formatBdtFromPoisha(sec.price_poisha, false)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="w-20 h-1.5 rounded-full bg-[var(--border)] overflow-hidden hidden xs:block sm:block">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${fillPct}%`,
                          backgroundColor: sec.color_hex || "var(--accent)",
                        }}
                      />
                    </div>
                    <span className="font-mono-num text-xs text-[var(--ink-muted)]">
                      {cnt.available} of {cnt.total} free
                    </span>
                  </div>
                </div>

                <div className="space-y-2 overflow-x-auto seat-scroll pb-1 w-full max-w-full">
                  {secRows.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-center gap-2 sm:gap-2.5 min-w-max mx-auto w-fit"
                    >
                      <span
                        className="w-6 text-xs font-mono-num font-bold text-right shrink-0 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      >
                        {row.label}
                      </span>

                      <div
                        className="flex items-center gap-1.5"
                        role="group"
                        aria-label={`Row ${row.label}`}
                      >
                        {row.seats.map((seat, idx) => {
                          const isSelected = selectedLabels.has(seat.label);
                          const isSold = seat.state === "SOLD";
                          const isHeld = seat.state === "HELD" && !seat.held_by_me;
                          const isHeldByMe = seat.state === "HELD" && seat.held_by_me;
                          const disabled = isSold || isHeld;

                          let bg = "var(--seat-available-bg)";
                          let border = "var(--seat-available-border)";
                          let ink = "var(--seat-available-ink)";
                          let borderStyle: "solid" | "dashed" | "dotted" = "solid";
                          let stateLabel = "available";

                          if (isSelected) {
                            bg = "var(--seat-selected-bg)";
                            border = "var(--seat-selected-border)";
                            ink = "var(--seat-selected-ink)";
                            stateLabel = "selected";
                          } else if (isSold) {
                            bg = "var(--seat-sold-bg)";
                            border = "var(--seat-sold-border)";
                            ink = "var(--seat-sold-ink)";
                            borderStyle = "dotted";
                            stateLabel = "sold";
                          } else if (isHeld || isHeldByMe) {
                            bg = "var(--seat-held-bg)";
                            border = "var(--seat-held-border)";
                            ink = "var(--seat-held-ink)";
                            borderStyle = "dashed";
                            stateLabel = isHeldByMe ? "held by you" : "held by another customer";
                          }

                          return (
                            <button
                              key={seat.id}
                              ref={(el) => {
                                if (el) seatBtnRefs.current.set(seat.label, el);
                                else seatBtnRefs.current.delete(seat.label);
                              }}
                              type="button"
                              disabled={disabled}
                              aria-pressed={isSelected}
                              title={`${seat.label} · ${sec.name} · ${formatBdtFromPoisha(seat.price_poisha, false)} (${stateLabel})`}
                              aria-label={`Seat ${seat.label}, ${sec.name}, ${formatBdtFromPoisha(seat.price_poisha, false)}, ${stateLabel}`}
                              onClick={() => onToggleSeat(seat)}
                              onKeyDown={(e) => handleKeyDown(e, row.seats, idx)}
                              className={cn(
                                "seat-chair focus-ring relative w-9 h-9 sm:w-10 sm:h-10 flex flex-col items-center justify-center font-mono-num text-[11px] sm:text-xs font-semibold shrink-0",
                                (isHeld || isHeldByMe) && "seat-held-pattern",
                                disabled ? "cursor-not-allowed opacity-90" : "cursor-pointer"
                              )}
                              style={{
                                backgroundColor: bg,
                                borderColor: border,
                                borderStyle,
                                borderWidth: isSelected ? "2px" : "1.5px",
                                color: ink,
                              }}
                            >
                              {isSold ? (
                                <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
                                  <X className="w-2.5 h-2.5" strokeWidth={2.5} />
                                  <span className="text-[9px] line-through opacity-80">{seat.number}</span>
                                </span>
                              ) : isHeld || isHeldByMe ? (
                                <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
                                  <Lock className="w-2.5 h-2.5" strokeWidth={2.5} />
                                  <span className="text-[9px]">{seat.number}</span>
                                </span>
                              ) : isSelected ? (
                                <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
                                  <Check className="w-3 h-3" strokeWidth={3} />
                                  <span className="text-[10px]">{seat.number}</span>
                                </span>
                              ) : (
                                <span>{seat.number}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <span
                        className="w-6 text-xs font-mono-num font-bold text-left shrink-0 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      >
                        {row.label}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-2.5 text-[11px] sm:hidden text-center text-[var(--ink-muted)]">
                  Swipe sideways inside a section to see every seat.
                </p>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
