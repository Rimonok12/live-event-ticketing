from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import F

from . import clock
from .models import (
    Booking,
    BookingSeat,
    Event,
    Hold,
    HoldSeat,
    Payment,
    Promotion,
    RefundRecord,
    RefundRule,
    Row,
    Seat,
    SeatChangeLog,
    Section,
    Ticket,
    User,
    WebhookEvent,
)
from .pricing import (
    FeeConfig,
    PromotionInput,
    RefundTier,
    SeatInput,
    calculate_refund,
    price_booking,
)
from .rules import RowSeat, RuleViolation, validate_seat_selection


class HoldConflictError(Exception):
    def __init__(self, conflicts: list[RuleViolation], violations: list[RuleViolation] | None = None):
        super().__init__("Seat conflict")
        self.conflicts = conflicts
        self.violations = violations or []


class HoldRuleError(Exception):
    def __init__(self, violations: list[RuleViolation]):
        super().__init__("Hold rule violation")
        self.violations = violations


class StateTransitionError(Exception):
    pass


# Decision D4: explicit state machine transitions
ALLOWED_BOOKING_TRANSITIONS: dict[str, set[str]] = {
    Booking.Status.PENDING_PAYMENT: {
        Booking.Status.PAID,
        Booking.Status.PAYMENT_FAILED,
        Booking.Status.EXPIRED,
        Booking.Status.NEEDS_REFUND,
        Booking.Status.AMOUNT_MISMATCH,
    },
    Booking.Status.PAYMENT_FAILED: {
        Booking.Status.PAID,
        Booking.Status.EXPIRED,
        Booking.Status.NEEDS_REFUND,
        Booking.Status.AMOUNT_MISMATCH,
    },
    Booking.Status.EXPIRED: {
        Booking.Status.PAID,
        Booking.Status.NEEDS_REFUND,
        Booking.Status.AMOUNT_MISMATCH,
    },
    Booking.Status.PAID: {
        Booking.Status.PARTIALLY_CANCELLED,
        Booking.Status.CANCELLED,
    },
    Booking.Status.PARTIALLY_CANCELLED: {
        Booking.Status.PARTIALLY_CANCELLED,
        Booking.Status.CANCELLED,
    },
    Booking.Status.CANCELLED: set(),
    Booking.Status.NEEDS_REFUND: set(),
    Booking.Status.AMOUNT_MISMATCH: {Booking.Status.NEEDS_REFUND},
}


def can_transition(current: str, target: str) -> bool:
    return target in ALLOWED_BOOKING_TRANSITIONS.get(current, set())


def _event_fee_config(event: Event) -> FeeConfig:
    return FeeConfig(
        service_fee_bps=event.service_fee_bps,
        service_fee_min_poisha=event.service_fee_min_poisha,
        service_fee_max_poisha=event.service_fee_max_poisha,
        vat_bps=event.vat_bps,
    )


def _event_promotions(event: Event) -> list[PromotionInput]:
    return [
        PromotionInput(
            code=p.code,
            name=p.name,
            promo_type=p.promo_type,
            rate_bps=p.rate_bps,
            valid_until=p.valid_until,
            section_codes=tuple(p.section_codes or ()),
            min_seats=p.min_seats,
            min_subtotal_poisha=p.min_subtotal_poisha,
            max_discount_poisha=p.max_discount_poisha,
            coupon_code=p.coupon_code,
        )
        for p in Promotion.objects.filter(event=event, is_active=True)
    ]


def _event_refund_tiers(event: Event) -> list[RefundTier]:
    rows = list(RefundRule.objects.filter(event=event).order_by("-min_hours_before"))
    if not rows:
        return [RefundTier(72, 9000), RefundTier(24, 5000), RefundTier(0, 0)]
    return [RefundTier(r.min_hours_before, r.rate_bps) for r in rows]


def _record_seat_change(event: Event, seat_ids: list[int], seat_labels: list[str], new_state: str, ts: datetime) -> int:
    Event.objects.filter(id=event.id).update(seat_version=F("seat_version") + 1)
    seq = Event.objects.values_list("seat_version", flat=True).get(id=event.id)
    SeatChangeLog.objects.create(
        event=event,
        seq=seq,
        seat_ids=seat_ids,
        seat_labels=seat_labels,
        new_state=new_state,
        created_at=ts,
    )

    def _broadcast() -> None:
        try:
            layer = get_channel_layer()
            if layer is None:
                return
            async_to_sync(layer.group_send)(
                f"event_{event.id}_seats",
                {
                    "type": "seat_update",
                    "payload": {
                        "type": "seat.changed",
                        "seq": seq,
                        "event_id": event.id,
                        "seat_ids": seat_ids,
                        "seat_labels": seat_labels,
                        "state": new_state,
                        "server_time": ts.isoformat(),
                    },
                },
            )
        except Exception:
            # WebSocket clients always recover via seq gap catch-up on reconnect
            pass

    transaction.on_commit(_broadcast)
    return seq


def _expire_stale_holds_for_rows(event: Event, row_ids: list[int], ts: datetime) -> list[int]:
    """Immediately release expired active holds on locked rows (TC-14)."""
    stale_hold_seats = list(
        HoldSeat.objects.select_related("hold", "seat")
        .filter(
            is_active=True,
            hold__event=event,
            hold__status=Hold.Status.ACTIVE,
            hold__expires_at__lte=ts,
            seat__row_id__in=row_ids,
        )
    )
    if not stale_hold_seats:
        return []
    hold_ids = {hs.hold_id for hs in stale_hold_seats}
    hs_ids = [hs.id for hs in stale_hold_seats]
    seat_ids = [hs.seat_id for hs in stale_hold_seats]
    seat_labels = [hs.seat.label for hs in stale_hold_seats]

    HoldSeat.objects.filter(id__in=hs_ids).update(is_active=False)
    # Mark hold expired if no active seats remain on it
    for hid in hold_ids:
        if not HoldSeat.objects.filter(hold_id=hid, is_active=True).exists():
            Hold.objects.filter(id=hid, status=Hold.Status.ACTIVE).update(status=Hold.Status.EXPIRED)
            Booking.objects.filter(hold_id=hid, status=Booking.Status.PENDING_PAYMENT).update(
                status=Booking.Status.EXPIRED
            )
    _record_seat_change(event, seat_ids, seat_labels, "AVAILABLE", ts)
    return seat_ids


def serialize_hold(hold: Hold, server_time: datetime | None = None) -> dict[str, Any]:
    ts = server_time or clock.now()
    seats = list(
        hold.hold_seats.select_related("seat", "seat__section")
        .order_by("seat__row__display_order", "seat__number")
    )
    return {
        "hold_id": hold.id,
        "event_id": hold.event_id,
        "status": hold.status,
        "idempotency_key": hold.idempotency_key,
        "coupon_code": hold.coupon_code,
        "seats": [
            {
                "seat_id": hs.seat_id,
                "label": hs.seat.label,
                "section": hs.seat.section.code,
            }
            for hs in seats
        ],
        "price_breakdown": hold.price_snapshot,
        "created_at": hold.created_at.isoformat(),
        "expires_at": hold.expires_at.isoformat(),
        "server_time": ts.isoformat(),
        "remaining_seconds": max(0, int((hold.expires_at - ts).total_seconds())),
    }


def _resolve_requested_seats(seat_refs: list[Any], fallback_event: Event | None = None) -> list[Seat]:
    """Accept seat IDs (int) or seat labels (str like 'C-7')."""
    if not seat_refs:
        return []
    int_ids = [r for r in seat_refs if isinstance(r, int) or (isinstance(r, str) and r.isdigit())]
    str_labels = [str(r).strip().upper() for r in seat_refs if not (isinstance(r, int) or (isinstance(r, str) and r.isdigit()))]

    found: dict[int, Seat] = {}
    if int_ids:
        for s in Seat.objects.select_related("row", "section", "event").filter(id__in=[int(x) for x in int_ids]):
            found[s.id] = s
    if str_labels:
        qs = Seat.objects.select_related("row", "section", "event").filter(label__in=str_labels)
        if fallback_event is not None:
            qs = qs.filter(event=fallback_event)
        for s in qs:
            found[s.id] = s
    if len(found) != len(set(str(r).strip().upper() for r in seat_refs)):
        raise HoldRuleError(
            [
                RuleViolation(
                    rule_id="SEAT_NOT_FOUND",
                    seats=[str(r) for r in seat_refs],
                    message="One or more requested seats do not exist for this event.",
                )
            ]
        )
    return list(found.values())


def create_hold(
    *,
    user: User,
    event: Event,
    seat_refs: list[Any],
    idempotency_key: str,
    coupon_code: str = "",
) -> tuple[Hold, bool]:
    """Atomically hold all requested seats or none. Returns (hold, created)."""
    key = (idempotency_key or "").strip()
    if not key:
        raise HoldRuleError(
            [RuleViolation(rule_id="MISSING_IDEMPOTENCY_KEY", seats=[], message="Idempotency-Key header is required.")]
        )

    # Fast-path idempotency check
    existing = Hold.objects.filter(user=user, event=event, idempotency_key=key).first()
    if existing:
        return existing, False

    requested = _resolve_requested_seats(seat_refs, fallback_event=event)
    if not requested:
        raise HoldRuleError(
            [RuleViolation(rule_id="EMPTY_SELECTION", seats=[], message="Select at least one seat to hold.")]
        )

    row_ids = sorted({s.row_id for s in requested})
    ts = clock.now()

    try:
        with transaction.atomic():
            # Re-check idempotency inside transaction
            existing = Hold.objects.select_for_update().filter(user=user, event=event, idempotency_key=key).first()
            if existing:
                return existing, False

            # C1 & D1: lock EVERY row touched by the selection in sorted id order (prevents race & deadlock!)
            list(Row.objects.select_for_update().filter(id__in=row_ids).order_by("id"))

            # TC-14: expire stale holds on these rows immediately (works even if worker is stopped)
            _expire_stale_holds_for_rows(event, row_ids, ts)

            all_row_seats = list(
                Seat.objects.select_related("row", "section").filter(row_id__in=row_ids).order_by("row__display_order", "number")
            )
            rows_map: dict[str, list[RowSeat]] = defaultdict(list)
            for s in all_row_seats:
                rows_map[s.row.label].append(
                    RowSeat(
                        seat_id=s.id,
                        label=s.label,
                        number=s.number,
                        row_label=s.row.label,
                        event_id=s.event_id,
                    )
                )

            all_row_seat_ids = [s.id for s in all_row_seats]
            active_held_ids = set(
                HoldSeat.objects.filter(
                    seat_id__in=all_row_seat_ids,
                    is_active=True,
                    hold__status=Hold.Status.ACTIVE,
                    hold__expires_at__gt=ts,
                ).values_list("seat_id", flat=True)
            )
            sold_ids = set(
                BookingSeat.objects.filter(
                    seat_id__in=all_row_seat_ids,
                    status=BookingSeat.Status.SOLD,
                ).values_list("seat_id", flat=True)
            )
            occupied = active_held_ids | sold_ids

            selected_row_seats = [
                RowSeat(
                    seat_id=s.id,
                    label=s.label,
                    number=s.number,
                    row_label=s.row.label,
                    event_id=s.event_id,
                )
                for s in sorted(requested, key=lambda x: (x.row.label, x.number))
            ]

            conflicts, violations = validate_seat_selection(
                selected=selected_row_seats,
                rows_seats=rows_map,
                occupied_seat_ids=occupied,
                max_seats=event.max_seats_per_booking,
                allow_splitting_final_pair=event.allow_splitting_final_pair,
            )
            if conflicts:
                raise HoldConflictError(conflicts, violations)
            if violations:
                raise HoldRuleError(violations)

            # Compute immutable price snapshot at hold creation time
            seat_inputs = [
                SeatInput(
                    seat_id=s.id,
                    label=s.label,
                    row_label=s.row.label,
                    seat_number=s.number,
                    section_code=s.section.code,
                    price_poisha=s.section.price_poisha,
                )
                for s in requested
            ]
            breakdown = price_booking(
                seats=seat_inputs,
                promotions=_event_promotions(event),
                coupon=coupon_code or None,
                at=ts,
                fee_config=_event_fee_config(event),
            )

            expires_at = ts + timedelta(seconds=event.hold_duration_seconds)
            hold = Hold.objects.create(
                event=event,
                user=user,
                idempotency_key=key,
                status=Hold.Status.ACTIVE,
                coupon_code=(coupon_code or "").strip().upper(),
                price_snapshot=breakdown.to_dict(),
                created_at=ts,
                expires_at=expires_at,
            )
            HoldSeat.objects.bulk_create([HoldSeat(hold=hold, seat=s, is_active=True) for s in requested])

            sorted_req = sorted(requested, key=lambda x: (x.row.label, x.number))
            _record_seat_change(
                event,
                [s.id for s in sorted_req],
                [s.label for s in sorted_req],
                "HELD",
                ts,
            )
            return hold, True
    except IntegrityError:
        existing = Hold.objects.filter(user=user, event=event, idempotency_key=key).first()
        if existing:
            return existing, False
        raise


def create_booking_from_hold(user: User, hold_id: int, coupon_code: str | None = None) -> tuple[Booking, Payment]:
    """Convert an active hold into a PENDING_PAYMENT booking + payment intent."""
    ts = clock.now()
    with transaction.atomic():
        hold = Hold.objects.select_for_update().select_related("event").filter(id=hold_id, user=user).first()
        if not hold:
            raise Booking.DoesNotExist("Hold not found")

        if hasattr(hold, "booking") and hold.booking is not None:
            booking = hold.booking
            payment = booking.payments.first()
            if payment is None:
                payment = Payment.objects.create(
                    booking=booking,
                    payment_ref=booking.payment_ref,
                    expected_amount_bdt=booking.payable_bdt,
                    status=Payment.Status.INITIATED,
                    created_at=ts,
                )
            return booking, payment

        if hold.status != Hold.Status.ACTIVE or hold.expires_at <= ts:
            if hold.status == Hold.Status.ACTIVE and hold.expires_at <= ts:
                row_ids = list(
                    HoldSeat.objects.filter(hold=hold).values_list("seat__row_id", flat=True).distinct()
                )
                _expire_stale_holds_for_rows(hold.event, sorted(row_ids), ts)
            raise HoldRuleError(
                [RuleViolation(rule_id="HOLD_EXPIRED", seats=[], message="Your hold has expired. Please select seats again.")]
            )

        hold_seats = list(
            HoldSeat.objects.select_related("seat", "seat__row", "seat__section").filter(hold=hold, is_active=True)
        )
        effective_coupon = (coupon_code if coupon_code is not None else hold.coupon_code).strip().upper()
        seat_inputs = [
            SeatInput(
                seat_id=hs.seat_id,
                label=hs.seat.label,
                row_label=hs.seat.row.label,
                seat_number=hs.seat.number,
                section_code=hs.seat.section.code,
                price_poisha=hs.seat.section.price_poisha,
            )
            for hs in hold_seats
        ]
        # Price stays fixed at hold.created_at!
        breakdown = price_booking(
            seats=seat_inputs,
            promotions=_event_promotions(hold.event),
            coupon=effective_coupon or None,
            at=hold.created_at,
            fee_config=_event_fee_config(hold.event),
        )
        hold.coupon_code = effective_coupon
        hold.price_snapshot = breakdown.to_dict()
        hold.save(update_fields=["coupon_code", "price_snapshot"])

        payment_ref = f"PAY-{secrets.token_hex(4).upper()}"
        bday = clock.to_dhaka(hold.created_at).date()
        booking = Booking.objects.create(
            event=hold.event,
            user=user,
            hold=hold,
            payment_ref=payment_ref,
            status=Booking.Status.PENDING_PAYMENT,
            coupon_code=effective_coupon,
            gross_poisha=breakdown.gross_poisha,
            early_bird_poisha=breakdown.early_bird_poisha,
            subtotal_poisha=breakdown.subtotal_poisha,
            discount_poisha=breakdown.discount_poisha,
            discount_code=breakdown.discount_code or "",
            service_fee_poisha=breakdown.service_fee_poisha,
            vat_poisha=breakdown.vat_poisha,
            payable_bdt=breakdown.payable_bdt,
            payable_poisha=breakdown.payable_poisha,
            priced_at=hold.created_at,
            business_day=bday,
            created_at=ts,
        )
        seat_by_id = {hs.seat_id: hs.seat for hs in hold_seats}
        BookingSeat.objects.bulk_create(
            [
                BookingSeat(
                    booking=booking,
                    seat_id=sb.seat_id,
                    section_id=seat_by_id[sb.seat_id].section_id,
                    seat_label=sb.label,
                    gross_poisha=sb.gross_poisha,
                    early_bird_poisha=sb.early_bird_poisha,
                    discount_share_poisha=sb.discount_share_poisha,
                    net_poisha=sb.net_poisha,
                    status=BookingSeat.Status.PENDING,
                )
                for sb in breakdown.seats
            ]
        )
        payment = Payment.objects.create(
            booking=booking,
            payment_ref=payment_ref,
            expected_amount_bdt=breakdown.payable_bdt,
            status=Payment.Status.INITIATED,
            created_at=ts,
        )
        return booking, payment


def verify_webhook_signature(raw_body: bytes, timestamp_header: str, signature_header: str, secret: str | None = None) -> tuple[bool, bool]:
    """Return (signature_valid, timestamp_valid) using constant-time HMAC compare."""
    sec = (secret or settings.PAYMENT_WEBHOOK_SECRET).encode("utf-8")
    try:
        ts_int = int(timestamp_header)
    except (TypeError, ValueError):
        return False, False

    now_int = int(clock.now().timestamp())
    ts_valid = abs(now_int - ts_int) <= settings.PAYMENT_WEBHOOK_TOLERANCE_SECONDS

    signed_payload = f"{timestamp_header}.".encode("utf-8") + raw_body
    expected = hmac.new(sec, signed_payload, hashlib.sha256).hexdigest()
    sig_valid = hmac.compare_digest(expected, (signature_header or "").strip())
    return sig_valid, ts_valid


def issue_tickets_for_booking(booking_id: int) -> int:
    """Idempotent ticket issuer (safe to call multiple times or concurrently)."""
    ts = clock.now()
    created_count = 0
    with transaction.atomic():
        booking = Booking.objects.select_for_update().filter(id=booking_id).first()
        if not booking or booking.status not in (
            Booking.Status.PAID,
            Booking.Status.PARTIALLY_CANCELLED,
        ):
            return 0
        for bs in BookingSeat.objects.filter(booking=booking, status=BookingSeat.Status.SOLD).order_by("id"):
            _, created = Ticket.objects.get_or_create(
                booking_seat=bs,
                defaults={
                    "booking": booking,
                    "ticket_code": f"TKT-{booking.id}-{bs.seat_label}-{secrets.token_hex(3).upper()}",
                    "issued_at": ts,
                },
            )
            if created:
                created_count += 1
    return created_count


def enqueue_ticket_job(booking_id: int) -> None:
    """Enqueue ticket job on Redis/RQ; run inline when RUN_INLINE_TICKETS=1 or queue is unavailable."""
    if getattr(settings, "RUN_INLINE_TICKETS", False):
        issue_tickets_for_booking(booking_id)
        return
    try:
        from .tasks import enqueue_issue_tickets

        enqueue_issue_tickets(booking_id)
    except Exception:
        issue_tickets_for_booking(booking_id)


def process_payment_webhook(
    *,
    raw_body: bytes,
    timestamp_header: str,
    signature_header: str,
) -> tuple[int, dict[str, Any]]:
    """Verify, persist, and process a payment gateway webhook atomically & idempotently."""
    ts = clock.now()
    sig_valid, ts_valid = verify_webhook_signature(raw_body, timestamp_header, signature_header)

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        payload = {}

    event_id = str(payload.get("event_id") or "")
    event_type = str(payload.get("type") or "")
    payment_ref = str(payload.get("payment_ref") or "")
    amount_raw = payload.get("amount")
    amount_bdt = int(amount_raw) if isinstance(amount_raw, int) and not isinstance(amount_raw, bool) else None

    # Always keep every received webhook event (nothing is deleted)
    wh = WebhookEvent.objects.create(
        event_id=event_id or f"invalid-{secrets.token_hex(4)}",
        event_type=event_type or "unknown",
        payment_ref=payment_ref,
        amount_bdt=amount_bdt,
        timestamp_header=str(timestamp_header or ""),
        signature_header=str(signature_header or ""),
        signature_valid=sig_valid,
        timestamp_valid=ts_valid,
        raw_body=raw_body.decode("utf-8", errors="replace"),
        outcome="PENDING",
        received_at=ts,
    )

    if not sig_valid:
        wh.outcome = "REJECTED_BAD_SIGNATURE"
        wh.save(update_fields=["outcome"])
        return 401, {"error": "Invalid webhook signature"}

    if not ts_valid:
        wh.outcome = "REJECTED_STALE_TIMESTAMP"
        wh.save(update_fields=["outcome"])
        return 400, {"error": "Webhook timestamp outside allowed tolerance"}

    if not event_id or not payment_ref or event_type not in ("payment.succeeded", "payment.failed"):
        wh.outcome = "REJECTED_INVALID_PAYLOAD"
        wh.save(update_fields=["outcome"])
        return 400, {"error": "Invalid webhook payload"}

    booking_id_for_tickets: int | None = None

    with transaction.atomic():
        booking = (
            Booking.objects.select_for_update(of=("self",))
            .select_related("event")
            .filter(payment_ref=payment_ref)
            .first()
        )
        if not booking:
            wh.outcome = "BOOKING_NOT_FOUND"
            wh.save(update_fields=["outcome"])
            return 404, {"error": "Booking not found"}

        payment = Payment.objects.select_for_update().filter(payment_ref=payment_ref).first()

        # Idempotent replay for already-paid booking (TC-16 & TC-17)
        if booking.status in (
            Booking.Status.PAID,
            Booking.Status.PARTIALLY_CANCELLED,
            Booking.Status.CANCELLED,
        ):
            if event_type == "payment.succeeded":
                wh.outcome = "DUPLICATE_ALREADY_PAID"
                wh.save(update_fields=["outcome"])
                booking_id_for_tickets = booking.id
                result = (200, {"status": "ok", "booking_status": booking.status, "duplicate": True})
            else:
                # TC-17: payment.failed after payment.succeeded MUST leave booking PAID!
                wh.outcome = "IGNORED_FAILED_AFTER_PAID"
                wh.save(update_fields=["outcome"])
                result = (200, {"status": "ignored", "booking_status": booking.status})
        elif event_type == "payment.failed":
            if can_transition(booking.status, Booking.Status.PAYMENT_FAILED):
                booking.status = Booking.Status.PAYMENT_FAILED
                booking.save(update_fields=["status", "updated_at"])
            if payment and payment.status == Payment.Status.INITIATED:
                payment.status = Payment.Status.FAILED
                payment.received_amount_bdt = amount_bdt
                payment.save(update_fields=["status", "received_amount_bdt", "updated_at"])
            wh.outcome = "MARKED_FAILED"
            wh.save(update_fields=["outcome"])
            result = (200, {"status": "ok", "booking_status": booking.status})
        else:
            # payment.succeeded — check exact amount match first
            if amount_bdt != booking.payable_bdt:
                reason = f"Expected {booking.payable_bdt} BDT, received {amount_bdt} BDT."
                if can_transition(booking.status, Booking.Status.AMOUNT_MISMATCH):
                    booking.status = Booking.Status.AMOUNT_MISMATCH
                    booking.mismatch_reason = reason
                    booking.save(update_fields=["status", "mismatch_reason", "updated_at"])
                if payment:
                    payment.status = Payment.Status.AMOUNT_MISMATCH
                    payment.received_amount_bdt = amount_bdt
                    payment.notes = reason
                    payment.save(update_fields=["status", "received_amount_bdt", "notes", "updated_at"])
                RefundRecord.objects.create(
                    booking=booking,
                    reason="AMOUNT_MISMATCH",
                    amount_poisha=(amount_bdt or 0) * 100,
                    tier_label=reason,
                    created_at=ts,
                )
                wh.outcome = "AMOUNT_MISMATCH"
                wh.save(update_fields=["outcome"])
                result = (200, {"status": "amount_mismatch", "booking_status": booking.status, "reason": reason})
            else:
                # Lock rows of this booking's seats in sorted order to handle D3/TC-18 safely
                bseats = list(
                    BookingSeat.objects.select_related("seat", "seat__row")
                    .filter(booking=booking)
                    .order_by("seat__row_id", "seat__number")
                )
                row_ids = sorted({bs.seat.row_id for bs in bseats})
                list(Row.objects.select_for_update().filter(id__in=row_ids).order_by("id"))
                _expire_stale_holds_for_rows(booking.event, row_ids, ts)

                seat_ids = [bs.seat_id for bs in bseats]
                sold_by_other = set(
                    BookingSeat.objects.filter(
                        seat_id__in=seat_ids,
                        status=BookingSeat.Status.SOLD,
                    )
                    .exclude(booking=booking)
                    .values_list("seat_id", flat=True)
                )
                held_by_other = set(
                    HoldSeat.objects.filter(
                        seat_id__in=seat_ids,
                        is_active=True,
                        hold__status=Hold.Status.ACTIVE,
                        hold__expires_at__gt=ts,
                    )
                    .exclude(hold_id=booking.hold_id)
                    .values_list("seat_id", flat=True)
                )

                if sold_by_other or held_by_other:
                    # D3 / TC-18: late payment after someone else took/bought seats -> refund pending!
                    conflict_labels = sorted(bs.seat_label for bs in bseats if bs.seat_id in (sold_by_other | held_by_other))
                    reason = f"Late payment after hold expiry; seats already taken: {', '.join(conflict_labels)}."
                    booking.status = Booking.Status.NEEDS_REFUND
                    booking.mismatch_reason = reason
                    booking.paid_at = ts
                    booking.save(update_fields=["status", "mismatch_reason", "paid_at", "updated_at"])
                    BookingSeat.objects.filter(booking=booking).update(status=BookingSeat.Status.RELEASED)
                    if payment:
                        payment.status = Payment.Status.LATE_REFUND_PENDING
                        payment.received_amount_bdt = amount_bdt
                        payment.notes = reason
                        payment.save(update_fields=["status", "received_amount_bdt", "notes", "updated_at"])
                    RefundRecord.objects.create(
                        booking=booking,
                        reason="LATE_PAYMENT",
                        amount_poisha=booking.payable_poisha,
                        tier_label="100% late payment refund",
                        created_at=ts,
                    )
                    wh.outcome = "LATE_PAYMENT_NEEDS_REFUND"
                    wh.save(update_fields=["outcome"])
                    result = (200, {"status": "needs_refund", "booking_status": booking.status, "reason": reason})
                else:
                    # Seats are free (or still held by this booking's hold) -> confirm sale!
                    if booking.hold_id:
                        HoldSeat.objects.filter(hold_id=booking.hold_id, is_active=True).update(is_active=False)
                        Hold.objects.filter(id=booking.hold_id).update(status=Hold.Status.CONVERTED)

                    BookingSeat.objects.filter(booking=booking).update(status=BookingSeat.Status.SOLD)
                    booking.status = Booking.Status.PAID
                    booking.paid_at = ts
                    booking.save(update_fields=["status", "paid_at", "updated_at"])
                    if payment:
                        payment.status = Payment.Status.SUCCEEDED
                        payment.received_amount_bdt = amount_bdt
                        payment.save(update_fields=["status", "received_amount_bdt", "updated_at"])
                    wh.outcome = "MARKED_PAID"
                    wh.save(update_fields=["outcome"])
                    _record_seat_change(
                        booking.event,
                        seat_ids,
                        [bs.seat_label for bs in bseats],
                        "SOLD",
                        ts,
                    )
                    booking_id_for_tickets = booking.id
                    result = (200, {"status": "ok", "booking_status": booking.status})

    if booking_id_for_tickets is not None:
        enqueue_ticket_job(booking_id_for_tickets)
    return result


def cancel_booking_seats(
    *,
    user: User,
    booking_id: int,
    seat_labels: list[str] | None = None,
) -> dict[str, Any]:
    """Cancel some or all SOLD seats of a PAID booking, computing exact tiered refunds."""
    ts = clock.now()
    with transaction.atomic():
        booking = (
            Booking.objects.select_for_update(of=("self",))
            .select_related("event")
            .filter(id=booking_id, user=user)
            .first()
        )
        if not booking:
            raise Booking.DoesNotExist("Booking not found")
        if booking.status not in (Booking.Status.PAID, Booking.Status.PARTIALLY_CANCELLED):
            raise StateTransitionError(f"Cannot cancel seats when booking status is {booking.status}.")

        sold_seats = list(
            BookingSeat.objects.select_related("seat", "seat__row")
            .filter(booking=booking, status=BookingSeat.Status.SOLD)
            .order_by("seat__row__display_order", "seat__number")
        )
        if not sold_seats:
            raise StateTransitionError("No active seats left to cancel.")

        if seat_labels:
            wanted = {s.strip().upper() for s in seat_labels}
            targets = [bs for bs in sold_seats if bs.seat_label.upper() in wanted]
            if len(targets) != len(wanted):
                raise HoldRuleError(
                    [RuleViolation(rule_id="INVALID_CANCEL_SEATS", seats=list(wanted), message="One or more seats cannot be cancelled.")]
                )
        else:
            targets = sold_seats

        net_map = {bs.seat_label: bs.net_poisha for bs in targets}
        tiers = _event_refund_tiers(booking.event)
        total_refund_poisha, rate_bps, tier_label, per_seat_refund = calculate_refund(
            seat_net_poisha=net_map,
            event_starts_at=booking.event.starts_at,
            cancelled_at=ts,
            tiers=tiers,
        )

        # Lock affected rows before releasing seats
        row_ids = sorted({bs.seat.row_id for bs in targets})
        list(Row.objects.select_for_update().filter(id__in=row_ids).order_by("id"))

        for bs in targets:
            refund_amt = per_seat_refund[bs.seat_label]
            bs.status = BookingSeat.Status.CANCELLED
            bs.cancelled_at = ts
            bs.refund_poisha = refund_amt
            bs.save(update_fields=["status", "cancelled_at", "refund_poisha"])
            RefundRecord.objects.create(
                booking=booking,
                booking_seat=bs,
                reason="CUSTOMER_CANCEL",
                amount_poisha=refund_amt,
                tier_label=tier_label,
                created_at=ts,
            )

        remaining_sold = BookingSeat.objects.filter(booking=booking, status=BookingSeat.Status.SOLD).count()
        booking.status = Booking.Status.CANCELLED if remaining_sold == 0 else Booking.Status.PARTIALLY_CANCELLED
        booking.refunded_poisha = F("refunded_poisha") + total_refund_poisha
        booking.save(update_fields=["status", "refunded_poisha", "updated_at"])
        booking.refresh_from_db(fields=["refunded_poisha"])

        _record_seat_change(
            booking.event,
            [bs.seat_id for bs in targets],
            [bs.seat_label for bs in targets],
            "AVAILABLE",
            ts,
        )

        return {
            "booking_id": booking.id,
            "status": booking.status,
            "tier_label": tier_label,
            "rate_bps": rate_bps,
            "total_refund_poisha": total_refund_poisha,
            "per_seat_refund_poisha": per_seat_refund,
            "booking_refunded_poisha": booking.refunded_poisha,
            "cancelled_at": ts.isoformat(),
        }


def get_seat_map_snapshot(event: Event, user: User | None = None, since_seq: int | None = None) -> dict[str, Any]:
    """Return full seat map snapshot (or delta when since_seq is provided and small)."""
    ts = clock.now()
    current_seq = event.seat_version

    if since_seq is not None and since_seq < current_seq:
        changes = list(
            SeatChangeLog.objects.filter(event=event, seq__gt=since_seq).order_by("seq")[:500]
        )
        if changes and changes[0].seq == since_seq + 1:
            return {
                "mode": "delta",
                "event_id": event.id,
                "seq": current_seq,
                "server_time": ts.isoformat(),
                "changes": [
                    {
                        "seq": c.seq,
                        "seat_ids": c.seat_ids,
                        "seat_labels": c.seat_labels,
                        "state": c.new_state,
                    }
                    for c in changes
                ],
            }

    sections = [
        {
            "id": sec.id,
            "code": sec.code,
            "name": sec.name,
            "price_poisha": sec.price_poisha,
            "color_hex": sec.color_hex,
            "display_order": sec.display_order,
        }
        for sec in Section.objects.filter(event=event).order_by("display_order", "id")
    ]
    active_holds_map: dict[int, tuple[int, int, str]] = {}
    for hs in HoldSeat.objects.select_related("hold").filter(
        is_active=True,
        hold__event=event,
        hold__status=Hold.Status.ACTIVE,
        hold__expires_at__gt=ts,
    ):
        active_holds_map[hs.seat_id] = (hs.hold_id, hs.hold.user_id, hs.hold.expires_at.isoformat())

    sold_ids = set(
        BookingSeat.objects.filter(
            booking__event=event,
            status=BookingSeat.Status.SOLD,
        ).values_list("seat_id", flat=True)
    )

    rows_data: list[dict[str, Any]] = []
    seats_by_row: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for s in Seat.objects.select_related("section").filter(event=event).order_by("row__display_order", "number"):
        if s.id in sold_ids:
            state = "SOLD"
            mine = False
            exp = None
        elif s.id in active_holds_map:
            hid, huser_id, exp = active_holds_map[s.id]
            state = "HELD"
            mine = bool(user is not None and huser_id == user.id)
        else:
            state = "AVAILABLE"
            mine = False
            exp = None
        seats_by_row[s.row_id].append(
            {
                "id": s.id,
                "label": s.label,
                "number": s.number,
                "section_code": s.section.code,
                "price_poisha": s.section.price_poisha,
                "state": state,
                "held_by_me": mine,
                "hold_expires_at": exp,
            }
        )

    for r in Row.objects.select_related("section").filter(event=event).order_by("display_order", "label"):
        rows_data.append(
            {
                "id": r.id,
                "label": r.label,
                "section_code": r.section.code,
                "seats": seats_by_row[r.id],
            }
        )

    return {
        "mode": "snapshot",
        "event": {
            "id": event.id,
            "slug": event.slug,
            "title": event.title,
            "venue_name": event.venue_name,
            "starts_at": event.starts_at.isoformat(),
            "timezone": event.timezone_name,
            "max_seats_per_booking": event.max_seats_per_booking,
            "hold_duration_seconds": event.hold_duration_seconds,
            "allow_splitting_final_pair": event.allow_splitting_final_pair,
            "service_fee_bps": event.service_fee_bps,
            "service_fee_min_poisha": event.service_fee_min_poisha,
            "service_fee_max_poisha": event.service_fee_max_poisha,
            "vat_bps": event.vat_bps,
        },
        "seq": current_seq,
        "server_time": ts.isoformat(),
        "sections": sections,
        "promotions": [
            {
                "code": p.code,
                "name": p.name,
                "promo_type": p.promo_type,
                "rate_bps": p.rate_bps,
                "valid_until": p.valid_until.isoformat() if p.valid_until else None,
                "section_codes": p.section_codes,
                "min_seats": p.min_seats,
                "min_subtotal_poisha": p.min_subtotal_poisha,
                "max_discount_poisha": p.max_discount_poisha,
                "coupon_code": p.coupon_code,
            }
            for p in Promotion.objects.filter(event=event, is_active=True)
        ],
        "rows": rows_data,
    }
