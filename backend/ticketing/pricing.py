"""Pure pricing and refund engine.

Zero database calls and zero internal clock reads.
All monetary inputs and outputs are integer poisha (1 BDT = 100 poisha).
Every percentage step rounds half-up to the nearest poisha;
only the final payable rounds half-up to whole BDT.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Iterable, Mapping


@dataclass(frozen=True)
class SeatInput:
    seat_id: int
    label: str
    row_label: str
    seat_number: int
    section_code: str
    price_poisha: int


@dataclass(frozen=True)
class PromotionInput:
    code: str
    name: str
    promo_type: str  # "EARLY_BIRD" | "GROUP" | "COUPON"
    rate_bps: int  # basis points: 12% = 1200, 8% = 800, 15% = 1500
    valid_until: datetime | None = None
    section_codes: tuple[str, ...] = ()
    min_seats: int = 0
    min_subtotal_poisha: int = 0
    max_discount_poisha: int | None = None
    coupon_code: str | None = None


@dataclass(frozen=True)
class FeeConfig:
    service_fee_bps: int = 250  # 2.5%
    service_fee_min_poisha: int = 4000  # 40 BDT
    service_fee_max_poisha: int = 15000  # 150 BDT
    vat_bps: int = 500  # 5%


@dataclass(frozen=True)
class RefundTier:
    min_hours_before: int
    rate_bps: int  # 90% = 9000, 50% = 5000, 0% = 0


@dataclass(frozen=True)
class SeatPriceBreakdown:
    seat_id: int
    label: str
    section_code: str
    gross_poisha: int
    early_bird_poisha: int
    after_early_bird_poisha: int
    discount_share_poisha: int
    net_poisha: int


@dataclass(frozen=True)
class PriceBreakdown:
    gross_poisha: int
    early_bird_poisha: int
    subtotal_poisha: int
    discount_poisha: int
    discount_code: str | None
    group_discount_poisha: int
    coupon_discount_poisha: int
    coupon_rejected_reason: str | None
    after_discount_poisha: int
    service_fee_poisha: int
    vat_poisha: int
    payable_exact_poisha: int
    payable_bdt: int
    payable_poisha: int
    seats: tuple[SeatPriceBreakdown, ...]

    def to_dict(self) -> dict:
        return {
            "gross_poisha": self.gross_poisha,
            "early_bird_poisha": self.early_bird_poisha,
            "subtotal_poisha": self.subtotal_poisha,
            "discount_poisha": self.discount_poisha,
            "discount_code": self.discount_code,
            "group_discount_poisha": self.group_discount_poisha,
            "coupon_discount_poisha": self.coupon_discount_poisha,
            "coupon_rejected_reason": self.coupon_rejected_reason,
            "after_discount_poisha": self.after_discount_poisha,
            "service_fee_poisha": self.service_fee_poisha,
            "vat_poisha": self.vat_poisha,
            "payable_exact_poisha": self.payable_exact_poisha,
            "payable_bdt": self.payable_bdt,
            "payable_poisha": self.payable_poisha,
            "seats": [
                {
                    "seat_id": s.seat_id,
                    "label": s.label,
                    "section_code": s.section_code,
                    "gross_poisha": s.gross_poisha,
                    "early_bird_poisha": s.early_bird_poisha,
                    "after_early_bird_poisha": s.after_early_bird_poisha,
                    "discount_share_poisha": s.discount_share_poisha,
                    "net_poisha": s.net_poisha,
                }
                for s in self.seats
            ],
        }


def round_half_up_div(numerator: int, denominator: int) -> int:
    """Round exact non-negative fraction numerator/denominator half-up to int."""
    if denominator <= 0:
        raise ValueError("denominator must be positive")
    if numerator < 0:
        return -round_half_up_div(-numerator, denominator)
    return (numerator * 2 + denominator) // (2 * denominator)


def apply_bps(amount_poisha: int, bps: int) -> int:
    """Multiply poisha by basis points (10000 bps = 100%), rounded half-up."""
    return round_half_up_div(amount_poisha * bps, 10_000)


def _utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def price_booking(
    seats: Iterable[SeatInput],
    promotions: Iterable[PromotionInput],
    coupon: str | None,
    at: datetime,
    fee_config: FeeConfig | None = None,
) -> PriceBreakdown:
    """Compute exact integer-poisha booking price breakdown.

    Order of operations:
      1. Gross = sum of seat section prices
      2. Early bird per eligible seat if at < valid_until
      3. Booking discount: pick larger of best GROUP promo vs matching COUPON promo
         (on a tie, pick GROUP / P2)
      4. Service fee = bps of (subtotal - discount), clamped to [min, max]
      5. VAT = bps of (subtotal - discount + service fee)
      6. Payable = subtotal - discount + service fee + VAT, rounded half-up to whole BDT
    """
    cfg = fee_config or FeeConfig()
    at_utc = _utc(at)
    seat_list = sorted(seats, key=lambda s: (s.row_label, s.seat_number))
    if not seat_list:
        raise ValueError("at least one seat is required")

    promo_list = list(promotions)
    early_bird_promos = [
        p
        for p in promo_list
        if p.promo_type == "EARLY_BIRD" and (p.valid_until is None or at_utc < _utc(p.valid_until))
    ]
    group_promos = [
        p
        for p in promo_list
        if p.promo_type == "GROUP"
        and len(seat_list) >= p.min_seats
        and (p.valid_until is None or at_utc < _utc(p.valid_until))
    ]

    gross = 0
    eb_total = 0
    per_seat_eb: list[tuple[SeatInput, int, int]] = []
    for seat in seat_list:
        gross += seat.price_poisha
        eb_amount = 0
        for promo in early_bird_promos:
            if not promo.section_codes or seat.section_code in promo.section_codes:
                candidate = apply_bps(seat.price_poisha, promo.rate_bps)
                if candidate > eb_amount:
                    eb_amount = candidate
        eb_total += eb_amount
        per_seat_eb.append((seat, eb_amount, seat.price_poisha - eb_amount))

    subtotal = gross - eb_total

    # Best GROUP discount
    best_group = 0
    best_group_code: str | None = None
    for promo in group_promos:
        amt = apply_bps(subtotal, promo.rate_bps)
        if promo.max_discount_poisha is not None:
            amt = min(amt, promo.max_discount_poisha)
        if amt > best_group:
            best_group = amt
            best_group_code = promo.code

    # Matching COUPON discount
    coupon_norm = (coupon or "").strip().upper()
    best_coupon = 0
    best_coupon_code: str | None = None
    coupon_rejected_reason: str | None = None
    if coupon_norm:
        matching = [
            p
            for p in promo_list
            if p.promo_type == "COUPON" and (p.coupon_code or "").strip().upper() == coupon_norm
        ]
        if not matching:
            coupon_rejected_reason = f"Coupon '{coupon_norm}' is not valid for this event."
        else:
            valid_found = False
            for promo in matching:
                if promo.valid_until is not None and at_utc >= _utc(promo.valid_until):
                    coupon_rejected_reason = f"Coupon '{coupon_norm}' has expired."
                    continue
                if subtotal < promo.min_subtotal_poisha:
                    min_bdt = promo.min_subtotal_poisha // 100
                    coupon_rejected_reason = (
                        f"Coupon '{coupon_norm}' requires a minimum subtotal of {min_bdt:,} BDT."
                    )
                    continue
                if len(seat_list) < promo.min_seats:
                    coupon_rejected_reason = (
                        f"Coupon '{coupon_norm}' requires at least {promo.min_seats} seats."
                    )
                    continue
                valid_found = True
                amt = apply_bps(subtotal, promo.rate_bps)
                if promo.max_discount_poisha is not None:
                    amt = min(amt, promo.max_discount_poisha)
                if amt > best_coupon:
                    best_coupon = amt
                    best_coupon_code = promo.code
            if valid_found:
                coupon_rejected_reason = None

    # Only one booking discount applies; on tie, pick group (P2)
    if best_coupon > best_group:
        discount = best_coupon
        discount_code = best_coupon_code
    elif best_group > 0:
        discount = best_group
        discount_code = best_group_code
    else:
        discount = 0
        discount_code = None

    after_discount = subtotal - discount

    raw_fee = apply_bps(after_discount, cfg.service_fee_bps)
    service_fee = max(cfg.service_fee_min_poisha, min(cfg.service_fee_max_poisha, raw_fee))

    vat = apply_bps(after_discount + service_fee, cfg.vat_bps)

    payable_exact_poisha = after_discount + service_fee + vat
    payable_bdt = round_half_up_div(payable_exact_poisha, 100)
    payable_poisha = payable_bdt * 100

    # Largest-remainder split of booking discount across seats (tie: row then seat number)
    floor_shares: list[int] = []
    remainders: list[int] = []
    if subtotal > 0 and discount > 0:
        for _, _, after_eb in per_seat_eb:
            num = discount * after_eb
            floor_shares.append(num // subtotal)
            remainders.append(num % subtotal)
    else:
        floor_shares = [0] * len(per_seat_eb)
        remainders = [0] * len(per_seat_eb)

    leftover = discount - sum(floor_shares)
    # Seat list is already sorted by (row_label, seat_number), so tie breaks by index ascending
    order = sorted(range(len(per_seat_eb)), key=lambda i: (-remainders[i], i))
    for i in order[:leftover]:
        floor_shares[i] += 1

    seat_breakdowns = tuple(
        SeatPriceBreakdown(
            seat_id=seat.seat_id,
            label=seat.label,
            section_code=seat.section_code,
            gross_poisha=seat.price_poisha,
            early_bird_poisha=eb_amt,
            after_early_bird_poisha=after_eb,
            discount_share_poisha=floor_shares[idx],
            net_poisha=after_eb - floor_shares[idx],
        )
        for idx, (seat, eb_amt, after_eb) in enumerate(per_seat_eb)
    )

    return PriceBreakdown(
        gross_poisha=gross,
        early_bird_poisha=eb_total,
        subtotal_poisha=subtotal,
        discount_poisha=discount,
        discount_code=discount_code,
        group_discount_poisha=best_group,
        coupon_discount_poisha=best_coupon,
        coupon_rejected_reason=coupon_rejected_reason,
        after_discount_poisha=after_discount,
        service_fee_poisha=service_fee,
        vat_poisha=vat,
        payable_exact_poisha=payable_exact_poisha,
        payable_bdt=payable_bdt,
        payable_poisha=payable_poisha,
        seats=seat_breakdowns,
    )


def refund_rate_bps(
    event_starts_at: datetime,
    cancelled_at: datetime,
    tiers: Iterable[RefundTier] | None = None,
) -> tuple[int, str]:
    """Return (rate_bps, tier_label) for cancelling at cancelled_at."""
    tier_list = sorted(
        tiers or (RefundTier(72, 9000), RefundTier(24, 5000), RefundTier(0, 0)),
        key=lambda t: -t.min_hours_before,
    )
    delta_seconds = (_utc(event_starts_at) - _utc(cancelled_at)).total_seconds()
    for tier in tier_list:
        if delta_seconds >= tier.min_hours_before * 3600:
            pct = tier.rate_bps / 100
            label = f"{pct:g}% (>= {tier.min_hours_before}h before)" if tier.min_hours_before > 0 else f"{pct:g}% (< 24h)"
            return tier.rate_bps, label
    return 0, "0%"


def calculate_refund(
    seat_net_poisha: Mapping[str, int],
    event_starts_at: datetime,
    cancelled_at: datetime,
    tiers: Iterable[RefundTier] | None = None,
) -> tuple[int, int, str, dict[str, int]]:
    """Calculate per-seat and total refund (service fee & VAT are never refunded).

    Returns (total_refund_poisha, rate_bps, tier_label, per_seat_refund_poisha).
    """
    rate_bps, tier_label = refund_rate_bps(event_starts_at, cancelled_at, tiers)
    per_seat = {
        label: apply_bps(net_poisha, rate_bps)
        for label, net_poisha in seat_net_poisha.items()
    }
    return sum(per_seat.values()), rate_bps, tier_label, per_seat
