"use client";

import React, { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { formatCountdown } from "@/lib/format";

interface CountdownProps {
  expiresAt: string;
  serverTime: string;
  onExpire?: () => void;
}

/**
 * Server-time synced countdown that survives browser refreshes.
 * Computes delta from server_time at mount so wrong device clocks never skew the timer.
 */
export function Countdown({ expiresAt, serverTime, onExpire }: CountdownProps) {
  const [remaining, setRemaining] = useState<number>(() => {
    const exp = new Date(expiresAt).getTime();
    const srv = new Date(serverTime).getTime();
    return Math.max(0, Math.floor((exp - srv) / 1000));
  });

  useEffect(() => {
    const expMs = new Date(expiresAt).getTime();
    const serverOffsetMs = new Date(serverTime).getTime() - Date.now();
    let fired = false;

    const tick = () => {
      const nowServerMs = Date.now() + serverOffsetMs;
      const secs = Math.max(0, Math.floor((expMs - nowServerMs) / 1000));
      setRemaining(secs);
      if (secs === 0 && !fired) {
        fired = true;
        onExpire?.();
      }
    };

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt, serverTime, onExpire]);

  const urgent = remaining > 0 && remaining <= 60;
  const expired = remaining === 0;

  return (
    <div
      role="timer"
      aria-live="polite"
      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm font-medium"
      style={{
        backgroundColor: expired
          ? "var(--danger-bg)"
          : urgent
            ? "var(--warn-bg)"
            : "var(--surface-muted)",
        borderColor: expired
          ? "var(--danger-border)"
          : urgent
            ? "var(--warn-border)"
            : "var(--border)",
        color: expired ? "var(--danger)" : urgent ? "var(--warn)" : "var(--ink)",
      }}
    >
      <Clock className="w-4 h-4 shrink-0" />
      {expired ? (
        <span>Hold expired</span>
      ) : (
        <span>
          Hold expires in{" "}
          <strong className="font-mono-num">{formatCountdown(remaining)}</strong>
        </span>
      )}
    </div>
  );
}
