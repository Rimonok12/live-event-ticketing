import type {
  AuthUser,
  BookingDetail,
  EventSummary,
  GatewayPaymentInfo,
  HoldDetail,
  PriceBreakdown,
  ReportBookingsResponse,
  ReportSummary,
  RuleViolation,
  SeatDeltaResponse,
  SeatMapSnapshot,
  WebhookLogItem,
} from "./types";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "") || "http://localhost:8000/api";

export const WS_BASE =
  process.env.NEXT_PUBLIC_WS_BASE_URL?.replace(/\/$/, "") || "ws://localhost:8000";

let memoryCsrfToken: string | null = null;

function setCsrfToken(token?: string | null) {
  if (typeof token === "string" && token.length > 0) {
    memoryCsrfToken = token;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      return decodeURIComponent(trimmed.slice(name.length + 1));
    }
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  violations: RuleViolation[];
  seats: string[];

  constructor(status: number, message: string, violations: RuleViolation[] = [], seats: string[] = []) {
    super(message);
    this.status = status;
    this.violations = violations;
    this.seats = seats;
  }
}

async function request<T>(
  path: string,
  options: RequestInit & { json?: unknown } = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const headers = new Headers(options.headers);
  if (options.json !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const csrf = memoryCsrfToken || readCookie("csrftoken");
    if (csrf) {
      headers.set("X-CSRFToken", csrf);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    method,
    headers,
    credentials: "include",
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    cache: "no-store",
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    const msg =
      typeof data.error === "string"
        ? data.error
        : typeof data.detail === "string"
          ? data.detail
          : `Request failed (${res.status})`;
    const violations = Array.isArray(data.violations) ? (data.violations as RuleViolation[]) : [];
    const seats = Array.isArray(data.seats) ? (data.seats as string[]) : [];
    throw new ApiError(res.status, msg, violations, seats);
  }
  return data as unknown as T;
}

export const api = {
  me: async () => {
    const res = await request<{ user: AuthUser | null; csrf_token?: string; server_time: string }>("/auth/me");
    setCsrfToken(res.csrf_token);
    return res;
  },
  login: async (email: string, password: string) => {
    const res = await request<{ user: AuthUser; csrf_token?: string }>("/auth/login", { method: "POST", json: { email, password } });
    setCsrfToken(res.csrf_token);
    return res;
  },
  register: async (email: string, password: string, full_name: string) => {
    const res = await request<{ user: AuthUser; csrf_token?: string }>("/auth/register", {
      method: "POST",
      json: { email, password, full_name },
    });
    setCsrfToken(res.csrf_token);
    return res;
  },
  logout: async () => {
    const res = await request<{ status: string }>("/auth/logout", { method: "POST" });
    memoryCsrfToken = null;
    return res;
  },

  listEvents: () => request<{ server_time: string; events: EventSummary[] }>("/events"),
  getSeatMap: (eventId: number, sinceSeq?: number) =>
    request<SeatMapSnapshot | SeatDeltaResponse>(
      `/events/${eventId}/seats${sinceSeq !== undefined ? `?since_seq=${sinceSeq}` : ""}`
    ),

  quotePrice: (eventId: number, seats: string[], coupon: string) =>
    request<PriceBreakdown>("/pricing/quote", {
      method: "POST",
      json: { event_id: eventId, seats, coupon: coupon || undefined },
    }),

  createHold: (eventId: number, seats: string[], coupon: string, idempotencyKey: string) =>
    request<HoldDetail>("/holds", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      json: { event_id: eventId, seats, coupon: coupon || "" },
    }),
  getHold: (holdId: number) => request<HoldDetail>(`/holds/${holdId}`),

  createCheckout: (holdId: number, coupon?: string) =>
    request<{
      booking: BookingDetail;
      payment: { payment_ref: string; expected_amount_bdt: number; status: string };
    }>("/checkout", {
      method: "POST",
      json: { hold_id: holdId, coupon },
    }),

  listBookings: () => request<{ server_time: string; bookings: BookingDetail[] }>("/bookings"),
  getBooking: (bookingId: number) => request<BookingDetail>(`/bookings/${bookingId}`),
  cancelBookingSeats: (bookingId: number, seats?: string[]) =>
    request<{
      booking_id: number;
      status: string;
      tier_label: string;
      rate_bps: number;
      total_refund_poisha: number;
      per_seat_refund_poisha: Record<string, number>;
      booking_refunded_poisha: number;
      cancelled_at: string;
    }>(`/bookings/${bookingId}/cancel`, {
      method: "POST",
      json: seats && seats.length > 0 ? { seats } : {},
    }),

  getGatewayPayment: (paymentRef: string) =>
    request<GatewayPaymentInfo>(`/gateway/${encodeURIComponent(paymentRef)}`),
  simulateGateway: (
    paymentRef: string,
    action: "succeed" | "fail" | "double" | "delayed",
    skipWait = true
  ) =>
    request<{
      action: string;
      booking_id: number;
      booking_status: string;
      deliveries: Array<Record<string, unknown>>;
    }>(`/gateway/${encodeURIComponent(paymentRef)}/simulate`, {
      method: "POST",
      json: { action, skip_wait: skipWait },
    }),

  organizerEvents: () => request<{ events: EventSummary[] }>("/organizer/events"),
  reportSummary: (eventId: number, start?: string, end?: string) => {
    const params = new URLSearchParams();
    if (start) params.set("start", start);
    if (end) params.set("end", end);
    const qs = params.toString();
    return request<ReportSummary>(`/organizer/events/${eventId}/reports/summary${qs ? `?${qs}` : ""}`);
  },
  reportBookings: (
    eventId: number,
    opts: { email?: string; status?: string; date?: string; limit?: number; cursor?: string }
  ) => {
    const params = new URLSearchParams();
    if (opts.email) params.set("email", opts.email);
    if (opts.status) params.set("status", opts.status);
    if (opts.date) params.set("date", opts.date);
    if (opts.limit) params.set("limit", String(opts.limit));
    if (opts.cursor) params.set("cursor", opts.cursor);
    const qs = params.toString();
    return request<ReportBookingsResponse>(
      `/organizer/events/${eventId}/reports/bookings${qs ? `?${qs}` : ""}`
    );
  },
  reportWebhooks: (eventId: number) =>
    request<{ webhooks: WebhookLogItem[] }>(`/organizer/events/${eventId}/reports/webhooks`),
};
