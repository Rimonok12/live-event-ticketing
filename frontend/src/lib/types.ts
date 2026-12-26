export type UserRole = "CUSTOMER" | "ORGANIZER";

export interface AuthUser {
  id: number;
  email: string;
  full_name: string;
  role: UserRole;
}

export interface EventSummary {
  id: number;
  slug: string;
  title: string;
  venue_name: string;
  starts_at: string;
  timezone: string;
  max_seats_per_booking?: number;
  hold_duration_seconds?: number;
  allow_splitting_final_pair?: boolean;
  service_fee_bps?: number;
  service_fee_min_poisha?: number;
  service_fee_max_poisha?: number;
  vat_bps?: number;
}

export interface SectionInfo {
  id: number;
  code: string;
  name: string;
  price_poisha: number;
  color_hex: string;
  display_order: number;
}

export interface PromotionInfo {
  code: string;
  name: string;
  promo_type: "EARLY_BIRD" | "GROUP" | "COUPON";
  rate_bps: number;
  valid_until: string | null;
  section_codes: string[];
  min_seats: number;
  min_subtotal_poisha: number;
  max_discount_poisha: number | null;
  coupon_code: string;
}

export type SeatState = "AVAILABLE" | "HELD" | "SOLD";

export interface SeatInfo {
  id: number;
  label: string;
  number: number;
  section_code: string;
  price_poisha: number;
  state: SeatState;
  held_by_me: boolean;
  hold_expires_at: string | null;
}

export interface RowInfo {
  id: number;
  label: string;
  section_code: string;
  seats: SeatInfo[];
}

export interface SeatMapSnapshot {
  mode: "snapshot";
  event: EventSummary;
  seq: number;
  server_time: string;
  sections: SectionInfo[];
  promotions: PromotionInfo[];
  rows: RowInfo[];
}

export interface SeatDeltaResponse {
  mode: "delta";
  event_id: number;
  seq: number;
  server_time: string;
  changes: Array<{
    seq: number;
    seat_ids: number[];
    seat_labels: string[];
    state: SeatState;
  }>;
}

export interface SeatPriceBreakdown {
  seat_id: number;
  label: string;
  section_code: string;
  gross_poisha: number;
  early_bird_poisha: number;
  after_early_bird_poisha: number;
  discount_share_poisha: number;
  net_poisha: number;
}

export interface PriceBreakdown {
  gross_poisha: number;
  early_bird_poisha: number;
  subtotal_poisha: number;
  discount_poisha: number;
  discount_code: string | null;
  group_discount_poisha: number;
  coupon_discount_poisha: number;
  coupon_rejected_reason: string | null;
  after_discount_poisha: number;
  service_fee_poisha: number;
  vat_poisha: number;
  payable_exact_poisha: number;
  payable_bdt: number;
  payable_poisha: number;
  seats: SeatPriceBreakdown[];
  server_time?: string;
}

export interface RuleViolation {
  rule_id: string;
  seats: string[];
  message: string;
}

export interface HoldDetail {
  hold_id: number;
  event_id: number;
  status: string;
  idempotency_key: string;
  coupon_code: string;
  seats: Array<{ seat_id: number; label: string; section: string }>;
  price_breakdown: PriceBreakdown;
  created_at: string;
  expires_at: string;
  server_time: string;
  remaining_seconds: number;
}

export interface BookingSeatInfo {
  seat_id: number;
  label: string;
  section_code: string;
  gross_poisha: number;
  early_bird_poisha: number;
  discount_share_poisha: number;
  net_poisha: number;
  status: "PENDING" | "SOLD" | "CANCELLED";
  refund_poisha: number;
  cancelled_at: string | null;
}

export interface TicketInfo {
  ticket_code: string;
  seat_label: string;
  issued_at: string;
}

export interface RefundPreview {
  tier_label: string;
  rate_bps: number;
  total_poisha: number;
  per_seat_poisha: Record<string, number>;
}

export interface BookingDetail {
  id: number;
  event_id: number;
  event_title: string;
  event_starts_at: string;
  venue_name: string;
  payment_ref: string;
  status:
    | "PENDING_PAYMENT"
    | "PAID"
    | "PAYMENT_FAILED"
    | "EXPIRED"
    | "PARTIALLY_CANCELLED"
    | "CANCELLED"
    | "NEEDS_REFUND"
    | "AMOUNT_MISMATCH";
  coupon_code: string;
  gross_poisha: number;
  early_bird_poisha: number;
  subtotal_poisha: number;
  discount_poisha: number;
  discount_code: string;
  service_fee_poisha: number;
  vat_poisha: number;
  payable_bdt: number;
  payable_poisha: number;
  refunded_poisha: number;
  mismatch_reason: string;
  priced_at: string;
  paid_at: string | null;
  business_day: string;
  created_at: string;
  seats: BookingSeatInfo[];
  tickets: TicketInfo[];
  refund_preview?: RefundPreview;
}

export interface GatewayPaymentInfo {
  payment_ref: string;
  event_title: string;
  expected_amount_bdt: number;
  status: string;
  booking_id: number;
  booking_status: string;
  hold_expires_at: string | null;
  server_time: string;
}

export interface ReportSummary {
  event_id: number;
  start: string;
  end: string;
  timezone: string;
  totals: {
    revenue_poisha: number;
    bookings_count: number;
    refunded_poisha: number;
  };
  alerts: Record<string, number>;
  daily: Array<{
    date: string;
    revenue_poisha: number;
    bookings_count: number;
    refunded_poisha: number;
  }>;
  sections: Array<{
    code: string;
    name: string;
    price_poisha: number;
    total_seats: number;
    sold_seats: number;
    cancelled_seats: number;
    occupancy_pct: number;
    refund_poisha: number;
  }>;
}

export interface ReportBookingsResponse {
  event_id: number;
  limit: number;
  has_more: boolean;
  next_cursor: string | null;
  bookings: Array<{
    id: number;
    payment_ref: string;
    email: string;
    status: string;
    business_day: string;
    payable_bdt: number;
    payable_poisha: number;
    refunded_poisha: number;
    mismatch_reason: string;
    created_at: string;
  }>;
}

export interface WebhookLogItem {
  id: number;
  event_id: string;
  event_type: string;
  payment_ref: string;
  amount_bdt: number;
  signature_valid: boolean;
  timestamp_valid: boolean;
  outcome: string;
  received_at: string;
}
