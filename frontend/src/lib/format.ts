export function formatBdtFromPoisha(poisha: number, showDecimals = true): string {
  const neg = poisha < 0;
  const abs = Math.abs(poisha);
  const bdt = Math.floor(abs / 100);
  const rem = abs % 100;
  const intStr = bdt.toLocaleString("en-US");
  const sign = neg ? "−" : "";
  if (!showDecimals && rem === 0) {
    return `${sign}৳${intStr}`;
  }
  return `${sign}৳${intStr}.${String(rem).padStart(2, "0")}`;
}

export function formatWholeBdt(bdt: number): string {
  return `৳${bdt.toLocaleString("en-US")}`;
}

export function formatDateTimeDhaka(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatShortDate(ymd: string): string {
  try {
    const [y, m, d] = ymd.split("-").map(Number);
    if (!y || !m || !d) return ymd;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
    }).format(dt);
  } catch {
    return ymd;
  }
}

export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `hold-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
