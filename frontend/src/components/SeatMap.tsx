"use client";

import React, { useMemo, useRef, useState } from "react";
import { Check, Lock, X } from "lucide-react";
import { formatBdtFromPoisha } from "@/lib/format";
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
    const map: Record<string, { total: number; available: number }> = {};
    for (const r of rows) {
      const entry = (map[r.section_code] ??= { total: 0, available: 0 });
      for (const s of r.seats) {
        entry.total += 1;
        if (s.state === "AVAILABLE") entry.available += 1;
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
      {/* Section filter chips (data-driven from DB) */}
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
          className="pressable focus-ring px-3 py-1.5 rounded-lg border text-xs sm:text-sm font-medium whitespace-nowrap cursor-pointer shrink-0"
          style={{
            backgroundColor: activeSection === "ALL" ? "var(--ink)" : "var(--surface)",
            borderColor: activeSection === "ALL" ? "var(--ink)" : "var(--border)",
            color: activeSection === "ALL" ? "var(--bg)" : "var(--ink)",
          }}
        >
          All sections
        </button>
        {sections.map((sec) => {
          const active = activeSection === sec.code;
          const cnt = sectionCounts[sec.code] ?? { total: 0, available: 0 };
          return (
            <button
              key={sec.code}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveSection(sec.code)}
              className="pressable focus-ring px-3 py-1.5 rounded-lg border text-xs sm:text-sm font-medium whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-2"
              style={{
                backgroundColor: active ? "var(--ink)" : "var(--surface)",
                borderColor: active ? "var(--ink)" : "var(--border)",
                color: active ? "var(--bg)" : "var(--ink)",
              }}
            >
              <span>{sec.name}</span>
              <span className="font-mono-num opacity-80">
                {formatBdtFromPoisha(sec.price_poisha, false)}
              </span>
              <span className="font-mono-num text-[11px] opacity-75">
                {cnt.available}/{cnt.total}
              </span>
            </button>
          );
        })}
      </div>

      {/* Accessible Legend — color + border style + icon/pattern */}
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs px-3 py-2 rounded-lg border"
        style={{
          borderColor: "var(--border)",
          backgroundColor: "var(--surface-muted)",
          color: "var(--ink-secondary)",
        }}
      >
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-5 h-5 rounded border flex items-center justify-center font-mono-num text-[10px] font-semibold"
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
            className="w-5 h-5 rounded border-2 flex items-center justify-center"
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
            className="w-5 h-5 rounded border border-dashed seat-held-pattern flex items-center justify-center"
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
            className="w-5 h-5 rounded border border-dotted flex items-center justify-center"
            style={{
              backgroundColor: "var(--seat-sold-bg)",
              borderColor: "var(--seat-sold-border)",
              color: "var(--seat-sold-ink)",
            }}
          >
            <X className="w-3 h-3" />
          </span>
          Sold
        </span>
      </div>

      {/* Stage orientation indicator */}
      <div className="pt-1">
        <div
          className="mx-auto max-w-md py-2 text-center text-xs font-semibold uppercase tracking-[0.22em] border-b-4 rounded-b-xl"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--surface-muted)",
            color: "var(--ink-secondary)",
          }}
        >
          Stage
        </div>
      </div>

      {/* Section bands */}
      <div className="space-y-4">
        {visibleSections.map((sec) => {
          const secRows = rowsBySection[sec.code] ?? [];
          const cnt = sectionCounts[sec.code] ?? { total: 0, available: 0 };
          return (
            <section
              key={sec.code}
              className="rounded-xl border p-3 sm:p-4 min-w-0 w-full max-w-full overflow-hidden"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--border)",
              }}
              aria-label={`${sec.name} section`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3 pb-2 border-b" style={{ borderColor: "var(--border)" }}>
                <div className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: sec.color_hex || "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                    {sec.name}
                  </h2>
                  <span className="font-mono-num text-xs sm:text-sm font-medium" style={{ color: "var(--ink-secondary)" }}>
                    {formatBdtFromPoisha(sec.price_poisha, false)}
                  </span>
                </div>
                <span className="font-mono-num text-xs" style={{ color: "var(--ink-muted)" }}>
                  {cnt.available} of {cnt.total} free
                </span>
              </div>

              <div className="space-y-2 overflow-x-auto seat-scroll pb-1 w-full max-w-full">
                {secRows.map((row) => (
                  <div key={row.id} className="flex items-center gap-2 min-w-max">
                    <span
                      className="w-6 text-xs font-mono-num font-semibold text-right shrink-0"
                      style={{ color: "var(--ink-muted)" }}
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
                            aria-label={`Seat ${seat.label}, ${sec.name}, ${formatBdtFromPoisha(seat.price_poisha, false)}, ${stateLabel}`}
                            onClick={() => onToggleSeat(seat)}
                            onKeyDown={(e) => handleKeyDown(e, row.seats, idx)}
                            className={`pressable focus-ring relative w-9 h-9 sm:w-10 sm:h-10 rounded-md flex flex-col items-center justify-center font-mono-num text-[11px] sm:text-xs font-semibold shrink-0 ${
                              isHeld || isHeldByMe ? "seat-held-pattern" : ""
                            } ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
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
                              <span className="flex flex-col items-center leading-none">
                                <Lock className="w-2.5 h-2.5 mb-0.5" strokeWidth={2.5} />
                                <span className="text-[9px]">{seat.number}</span>
                              </span>
                            ) : isSelected ? (
                              <span className="flex flex-col items-center leading-none">
                                <Check className="w-3 h-3 mb-0.5" strokeWidth={3} />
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
                      className="w-6 text-xs font-mono-num font-semibold text-left shrink-0"
                      style={{ color: "var(--ink-muted)" }}
                      aria-hidden="true"
                    >
                      {row.label}
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] sm:hidden" style={{ color: "var(--ink-muted)" }}>
                Swipe sideways inside a section to see every seat.
              </p>
            </section>
          );
        })}
      </div>
    </div>
  );
}
