from __future__ import annotations

import json
import time
from datetime import date, timedelta
from typing import Any

import redis
from django.conf import settings
from django.contrib.auth import authenticate, login, logout
from django.db import connection
from django.db.models import Count, Q
from django.http import HttpRequest, HttpResponse
from django.middleware.csrf import get_token
from django.views.decorators.csrf import csrf_exempt
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response

from . import clock
from .gateway import deliver_webhook_once, new_event_id
from .models import (
    Booking,
    BookingSeat,
    Event,
    Hold,
    Payment,
    Seat,
    User,
    WebhookEvent,
)
from .pricing import SeatInput, calculate_refund, price_booking
from .services import (
    HoldConflictError,
    HoldRuleError,
    StateTransitionError,
    _event_fee_config,
    _event_promotions,
    _event_refund_tiers,
    cancel_booking_seats,
    create_booking_from_hold,
    create_hold,
    get_seat_map_snapshot,
    process_payment_webhook,
    serialize_hold,
)

# Simple Redis-backed sliding rate limit for POST /holds (falls back to in-process if Redis down)
_local_rl: dict[str, list[float]] = {}


def _check_hold_rate_limit(user_id: int) -> bool:
    limit = settings.HOLD_RATE_LIMIT_MAX
    window = settings.HOLD_RATE_LIMIT_WINDOW_SECONDS
    key = f"rl:hold:{user_id}"
    now_ts = time.time()
    try:
        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1, socket_timeout=1)
        pipe = r.pipeline()
        pipe.zremrangebyscore(key, 0, now_ts - window)
        pipe.zadd(key, {f"{now_ts}": now_ts})
        pipe.zcard(key)
        pipe.expire(key, window)
        _, _, count, _ = pipe.execute()
        return count <= limit
    except Exception:
        hits = [t for t in _local_rl.get(key, []) if t > now_ts - window]
        hits.append(now_ts)
        _local_rl[key] = hits
        return len(hits) <= limit


def _serialize_user(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "role": user.role,
    }


def _serialize_booking(booking: Booking, include_tickets: bool = True) -> dict[str, Any]:
    seats = [
        {
            "seat_id": bs.seat_id,
            "label": bs.seat_label,
            "section_code": bs.section.code,
            "gross_poisha": bs.gross_poisha,
            "early_bird_poisha": bs.early_bird_poisha,
            "discount_share_poisha": bs.discount_share_poisha,
            "net_poisha": bs.net_poisha,
            "status": bs.status,
            "refund_poisha": bs.refund_poisha,
            "cancelled_at": bs.cancelled_at.isoformat() if bs.cancelled_at else None,
        }
        for bs in booking.booking_seats.select_related("section").order_by("seat__row__display_order", "seat__number")
    ]
    tickets = []
    if include_tickets:
        tickets = [
            {
                "ticket_code": t.ticket_code,
                "seat_label": t.booking_seat.seat_label,
                "issued_at": t.issued_at.isoformat(),
            }
            for t in booking.tickets.select_related("booking_seat").order_by("booking_seat__seat_label")
        ]
    return {
        "id": booking.id,
        "event_id": booking.event_id,
        "event_title": booking.event.title,
        "event_starts_at": booking.event.starts_at.isoformat(),
        "venue_name": booking.event.venue_name,
        "payment_ref": booking.payment_ref,
        "status": booking.status,
        "coupon_code": booking.coupon_code,
        "gross_poisha": booking.gross_poisha,
        "early_bird_poisha": booking.early_bird_poisha,
        "subtotal_poisha": booking.subtotal_poisha,
        "discount_poisha": booking.discount_poisha,
        "discount_code": booking.discount_code,
        "service_fee_poisha": booking.service_fee_poisha,
        "vat_poisha": booking.vat_poisha,
        "payable_bdt": booking.payable_bdt,
        "payable_poisha": booking.payable_poisha,
        "refunded_poisha": booking.refunded_poisha,
        "mismatch_reason": booking.mismatch_reason,
        "priced_at": booking.priced_at.isoformat(),
        "paid_at": booking.paid_at.isoformat() if booking.paid_at else None,
        "business_day": booking.business_day.isoformat(),
        "created_at": booking.created_at.isoformat(),
        "seats": seats,
        "tickets": tickets,
    }


@api_view(["GET"])
@permission_classes([AllowAny])
def health(request):
    with connection.cursor() as cur:
        cur.execute("SELECT 1")
    return Response({"status": "ok", "server_time": clock.now().isoformat()})


@api_view(["GET"])
@permission_classes([AllowAny])
def auth_me(request):
    csrf_token = get_token(request._request)
    if request.user is None or not request.user.is_authenticated:
        return Response({"user": None, "csrf_token": csrf_token, "server_time": clock.now().isoformat()})
    return Response({"user": _serialize_user(request.user), "csrf_token": csrf_token, "server_time": clock.now().isoformat()})


@api_view(["POST"])
@permission_classes([AllowAny])
def auth_login(request):
    email = (request.data.get("email") or "").strip().lower()
    password = request.data.get("password") or ""
    user = authenticate(request._request, username=email, password=password)
    if user is None:
        return Response({"error": "Invalid email or password."}, status=status.HTTP_401_UNAUTHORIZED)
    login(request._request, user)
    csrf_token = get_token(request._request)
    return Response({"user": _serialize_user(user), "csrf_token": csrf_token})


@api_view(["POST"])
@permission_classes([AllowAny])
def auth_register(request):
    email = (request.data.get("email") or "").strip().lower()
    password = request.data.get("password") or ""
    full_name = (request.data.get("full_name") or "").strip()
    if not email or len(password) < 6:
        return Response(
            {"error": "Valid email and password (at least 6 characters) are required."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if User.objects.filter(email=email).exists():
        return Response({"error": "An account with this email already exists."}, status=status.HTTP_409_CONFLICT)
    user = User.objects.create_user(email=email, password=password, full_name=full_name, role=User.Role.CUSTOMER)
    login(request._request, user)
    csrf_token = get_token(request._request)
    return Response({"user": _serialize_user(user), "csrf_token": csrf_token}, status=status.HTTP_201_CREATED)


@api_view(["POST"])
@permission_classes([AllowAny])
def auth_logout(request):
    logout(request._request)
    return Response({"status": "logged_out"})


@api_view(["GET"])
@permission_classes([AllowAny])
def list_events(request):
    qs = Event.objects.all().order_by("starts_at")
    return Response(
        {
            "server_time": clock.now().isoformat(),
            "events": [
                {
                    "id": e.id,
                    "slug": e.slug,
                    "title": e.title,
                    "venue_name": e.venue_name,
                    "starts_at": e.starts_at.isoformat(),
                    "timezone": e.timezone_name,
                    "max_seats_per_booking": e.max_seats_per_booking,
                }
                for e in qs
            ],
        }
    )


@api_view(["GET"])
@permission_classes([AllowAny])
def event_seats(request, event_id: int):
    event = Event.objects.filter(id=event_id).first()
    if not event:
        return Response({"error": "Event not found."}, status=status.HTTP_404_NOT_FOUND)
    since_raw = request.query_params.get("since_seq")
    since_seq = int(since_raw) if (since_raw is not None and since_raw.isdigit()) else None
    user = request.user if (request.user and request.user.is_authenticated) else None
    return Response(get_seat_map_snapshot(event, user=user, since_seq=since_seq))


@api_view(["POST"])
@permission_classes([AllowAny])
def quote_price(request):
    event_id = request.data.get("event_id")
    seat_refs = request.data.get("seats") or []
    coupon = (request.data.get("coupon") or "").strip() or None
    event = Event.objects.filter(id=event_id).first()
    if not event:
        return Response({"error": "Event not found."}, status=status.HTTP_404_NOT_FOUND)
    if not seat_refs:
        return Response({"error": "Select at least one seat."}, status=status.HTTP_400_BAD_REQUEST)

    int_ids = [int(r) for r in seat_refs if isinstance(r, int) or (isinstance(r, str) and r.isdigit())]
    str_labels = [str(r).strip().upper() for r in seat_refs if not (isinstance(r, int) or (isinstance(r, str) and r.isdigit()))]
    seats = list(
        Seat.objects.select_related("row", "section")
        .filter(event=event)
        .filter(Q(id__in=int_ids) | Q(label__in=str_labels))
    )
    if not seats:
        return Response({"error": "No matching seats found."}, status=status.HTTP_400_BAD_REQUEST)
    ts = clock.now()
    breakdown = price_booking(
        seats=[
            SeatInput(
                seat_id=s.id,
                label=s.label,
                row_label=s.row.label,
                seat_number=s.number,
                section_code=s.section.code,
                price_poisha=s.section.price_poisha,
            )
            for s in seats
        ],
        promotions=_event_promotions(event),
        coupon=coupon,
        at=ts,
        fee_config=_event_fee_config(event),
    )
    return Response({"server_time": ts.isoformat(), **breakdown.to_dict()})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def hold_create(request):
    if not _check_hold_rate_limit(request.user.id):
        return Response(
            {"error": "Too many hold requests. Please wait a moment and try again."},
            status=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    event_id = request.data.get("event_id")
    event = Event.objects.filter(id=event_id).first()
    if not event:
        return Response({"error": "Event not found."}, status=status.HTTP_404_NOT_FOUND)

    idem_key = request.headers.get("Idempotency-Key") or request.data.get("idempotency_key") or ""
    seat_refs = request.data.get("seats") or []
    coupon = request.data.get("coupon") or ""

    try:
        hold, created = create_hold(
            user=request.user,
            event=event,
            seat_refs=seat_refs,
            idempotency_key=idem_key,
            coupon_code=coupon,
        )
    except HoldConflictError as exc:
        all_v = [v.to_dict() for v in exc.conflicts + exc.violations]
        return Response(
            {
                "error": "One or more selected seats are already taken.",
                "seats": exc.conflicts[0].seats if exc.conflicts else [],
                "violations": all_v,
            },
            status=status.HTTP_409_CONFLICT,
        )
    except HoldRuleError as exc:
        return Response(
            {
                "error": "Selection violates booking rules.",
                "violations": [v.to_dict() for v in exc.violations],
            },
            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
        )

    return Response(
        serialize_hold(hold),
        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def hold_detail(request, hold_id: int):
    hold = Hold.objects.filter(id=hold_id, user=request.user).first()
    if not hold:
        return Response({"error": "Hold not found."}, status=status.HTTP_404_NOT_FOUND)
    return Response(serialize_hold(hold))


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def checkout_create(request):
    hold_id = request.data.get("hold_id")
    coupon = request.data.get("coupon")
    try:
        booking, payment = create_booking_from_hold(request.user, int(hold_id), coupon_code=coupon)
    except (Booking.DoesNotExist, TypeError, ValueError):
        return Response({"error": "Hold not found."}, status=status.HTTP_404_NOT_FOUND)
    except HoldRuleError as exc:
        return Response(
            {"error": exc.violations[0].message, "violations": [v.to_dict() for v in exc.violations]},
            status=status.HTTP_409_CONFLICT,
        )
    return Response(
        {
            "booking": _serialize_booking(booking),
            "payment": {
                "payment_ref": payment.payment_ref,
                "expected_amount_bdt": payment.expected_amount_bdt,
                "status": payment.status,
            },
        },
        status=status.HTTP_201_CREATED,
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def my_bookings(request):
    qs = (
        Booking.objects.filter(user=request.user)
        .select_related("event")
        .prefetch_related("booking_seats__section", "tickets__booking_seat")
        .order_by("-created_at", "-id")
    )
    return Response({"server_time": clock.now().isoformat(), "bookings": [_serialize_booking(b) for b in qs]})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def booking_detail(request, booking_id: int):
    # TC-20: Another customer's booking answers 404!
    booking = (
        Booking.objects.filter(id=booking_id, user=request.user)
        .select_related("event")
        .prefetch_related("booking_seats__section", "tickets__booking_seat")
        .first()
    )
    if not booking:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)
    tiers = _event_refund_tiers(booking.event)
    sold_nets = {bs.seat_label: bs.net_poisha for bs in booking.booking_seats.all() if bs.status == BookingSeat.Status.SOLD}
    preview_total, preview_rate, preview_tier, preview_per_seat = (
        calculate_refund(sold_nets, booking.event.starts_at, clock.now(), tiers)
        if sold_nets
        else (0, 0, "N/A", {})
    )
    data = _serialize_booking(booking)
    data["refund_preview"] = {
        "tier_label": preview_tier,
        "rate_bps": preview_rate,
        "total_poisha": preview_total,
        "per_seat_poisha": preview_per_seat,
    }
    return Response(data)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def booking_cancel(request, booking_id: int):
    seat_labels = request.data.get("seats")
    try:
        result = cancel_booking_seats(user=request.user, booking_id=booking_id, seat_labels=seat_labels)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)
    except StateTransitionError as exc:
        return Response({"error": str(exc)}, status=status.HTTP_409_CONFLICT)
    except HoldRuleError as exc:
        return Response({"error": exc.violations[0].message, "violations": [v.to_dict() for v in exc.violations]}, status=status.HTTP_400_BAD_REQUEST)
    return Response(result)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def gateway_payment_info(request, payment_ref: str):
    payment = Payment.objects.select_related("booking", "booking__event").filter(payment_ref=payment_ref, booking__user=request.user).first()
    if not payment:
        return Response({"error": "Payment not found."}, status=status.HTTP_404_NOT_FOUND)
    hold = payment.booking.hold
    return Response(
        {
            "payment_ref": payment.payment_ref,
            "event_title": payment.booking.event.title,
            "expected_amount_bdt": payment.expected_amount_bdt,
            "status": payment.status,
            "booking_id": payment.booking_id,
            "booking_status": payment.booking.status,
            "hold_expires_at": hold.expires_at.isoformat() if hold else None,
            "server_time": clock.now().isoformat(),
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def gateway_simulate(request, payment_ref: str):
    """Appendix C fake payment gateway simulator: succeed | fail | double | delayed."""
    action = (request.data.get("action") or "succeed").strip().lower()
    payment = Payment.objects.select_related("booking", "booking__hold").filter(payment_ref=payment_ref, booking__user=request.user).first()
    if not payment:
        return Response({"error": "Payment not found."}, status=status.HTTP_404_NOT_FOUND)

    amount = int(request.data.get("amount", payment.expected_amount_bdt))
    evt_id = new_event_id()
    results: list[dict[str, Any]] = []

    if action == "succeed":
        code, body = deliver_webhook_once(event_id=evt_id, event_type="payment.succeeded", payment_ref=payment_ref, amount_bdt=amount)
        results.append({"event_id": evt_id, "http_status": code, "response": body})
    elif action == "fail":
        code, body = deliver_webhook_once(event_id=evt_id, event_type="payment.failed", payment_ref=payment_ref, amount_bdt=amount)
        results.append({"event_id": evt_id, "http_status": code, "response": body})
    elif action == "double":
        for _ in range(2):
            code, body = deliver_webhook_once(event_id=evt_id, event_type="payment.succeeded", payment_ref=payment_ref, amount_bdt=amount)
            results.append({"event_id": evt_id, "http_status": code, "response": body})
    elif action == "delayed":
        # Option to skip the 9-minute wait for interactive testing
        skip_wait = bool(request.data.get("skip_wait", True))
        if skip_wait:
            # Force hold expiry to simulate 9 minutes having passed
            if payment.booking.hold_id:
                past = clock.now() - timedelta(minutes=9)
                Hold.objects.filter(id=payment.booking.hold_id).update(expires_at=past)
            code, body = deliver_webhook_once(event_id=evt_id, event_type="payment.succeeded", payment_ref=payment_ref, amount_bdt=amount)
            results.append({"event_id": evt_id, "http_status": code, "response": body, "simulated_delay_minutes": 9})
        else:
            from .tasks import enqueue_delayed_webhook

            enqueue_delayed_webhook(evt_id, "payment.succeeded", payment_ref, amount, delay_seconds=540)
            results.append({"event_id": evt_id, "queued_in_seconds": 540})
    else:
        return Response({"error": "Invalid action. Use succeed, fail, double, or delayed."}, status=status.HTTP_400_BAD_REQUEST)

    payment.booking.refresh_from_db()
    return Response(
        {
            "action": action,
            "booking_id": payment.booking_id,
            "booking_status": payment.booking.status,
            "deliveries": results,
        }
    )


@csrf_exempt
def payment_webhook_view(request: HttpRequest) -> HttpResponse:
    """Raw-body webhook receiver (Appendix C). Never trusts browser state."""
    if request.method != "POST":
        return HttpResponse(json.dumps({"error": "Method not allowed"}), status=405, content_type="application/json")
    code, payload = process_payment_webhook(
        raw_body=request.body,
        timestamp_header=request.headers.get("X-Timestamp", ""),
        signature_header=request.headers.get("X-Signature", ""),
    )
    return HttpResponse(json.dumps(payload), status=code, content_type="application/json")


def _require_organizer_event(request, event_id: int) -> tuple[Event | None, Response | None]:
    if request.user is None or not request.user.is_authenticated:
        return None, Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)
    if request.user.role != User.Role.ORGANIZER:
        return None, Response({"error": "Organizer access required."}, status=status.HTTP_403_FORBIDDEN)
    event = Event.objects.filter(id=event_id, organizer=request.user).first()
    if not event:
        return None, Response({"error": "Event not found."}, status=status.HTTP_404_NOT_FOUND)
    return event, None


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def organizer_events(request):
    if request.user.role != User.Role.ORGANIZER:
        return Response({"error": "Organizer access required."}, status=status.HTTP_403_FORBIDDEN)
    events = Event.objects.filter(organizer=request.user).order_by("-starts_at")
    return Response(
        {
            "events": [
                {
                    "id": e.id,
                    "slug": e.slug,
                    "title": e.title,
                    "venue_name": e.venue_name,
                    "starts_at": e.starts_at.isoformat(),
                    "timezone": e.timezone_name,
                }
                for e in events
            ]
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_summary(request, event_id: int):
    """Fast aggregated summary (daily revenue in Asia/Dhaka + occupancy + refunds).

    Uses constant SQL query count (does not scale with row count).
    """
    event, err = _require_organizer_event(request, event_id)
    if err:
        return err

    start_raw = request.query_params.get("start")
    end_raw = request.query_params.get("end")
    try:
        start_day = date.fromisoformat(start_raw) if start_raw else clock.to_dhaka(event.starts_at - timedelta(days=30)).date()
        end_day = date.fromisoformat(end_raw) if end_raw else clock.to_dhaka(event.starts_at).date()
    except ValueError:
        return Response({"error": "Invalid date format. Use YYYY-MM-DD."}, status=status.HTTP_400_BAD_REQUEST)

    # Single SQL query using generate_series + precomputed indexed business_day (no row-loop!)
    with connection.cursor() as cur:
        cur.execute(
            """
            WITH agg AS (
                SELECT
                    business_day,
                    SUM(payable_poisha)::bigint AS revenue_poisha,
                    COUNT(id)::bigint AS bookings_count,
                    SUM(refunded_poisha)::bigint AS refunded_poisha
                FROM ticketing_booking
                WHERE event_id = %s
                  AND business_day BETWEEN %s::date AND %s::date
                  AND status IN ('PAID', 'PARTIALLY_CANCELLED', 'CANCELLED')
                GROUP BY business_day
            )
            SELECT
                d::date AS day,
                COALESCE(a.revenue_poisha, 0)::bigint AS revenue_poisha,
                COALESCE(a.bookings_count, 0)::bigint AS bookings_count,
                COALESCE(a.refunded_poisha, 0)::bigint AS refunded_poisha
            FROM generate_series(%s::date, %s::date, interval '1 day') AS d
            LEFT JOIN agg a ON a.business_day = d::date
            ORDER BY d::date
            """,
            [event.id, start_day, end_day, start_day, end_day],
        )
        daily_rows = [
            {
                "date": r[0].isoformat(),
                "revenue_poisha": int(r[1]),
                "bookings_count": int(r[2]),
                "refunded_poisha": int(r[3]),
            }
            for r in cur.fetchall()
        ]

    # Single SQL query for section capacity, sold seats, and refunds
    with connection.cursor() as cur:
        cur.execute(
            """
            SELECT
                sec.code,
                sec.name,
                sec.price_poisha,
                COUNT(DISTINCT s.id)::bigint AS total_seats,
                COALESCE(bs_agg.sold_seats, 0)::bigint AS sold_seats,
                COALESCE(bs_agg.cancelled_seats, 0)::bigint AS cancelled_seats,
                COALESCE(bs_agg.refund_poisha, 0)::bigint AS refund_poisha
            FROM ticketing_section sec
            LEFT JOIN ticketing_seat s ON s.section_id = sec.id
            LEFT JOIN (
                SELECT
                    section_id,
                    COUNT(*) FILTER (WHERE status = 'SOLD') AS sold_seats,
                    COUNT(*) FILTER (WHERE status = 'CANCELLED') AS cancelled_seats,
                    COALESCE(SUM(refund_poisha), 0) AS refund_poisha
                FROM ticketing_bookingseat
                GROUP BY section_id
            ) bs_agg ON bs_agg.section_id = sec.id
            WHERE sec.event_id = %s
            GROUP BY sec.id, sec.code, sec.name, sec.price_poisha, sec.display_order,
                     bs_agg.sold_seats, bs_agg.cancelled_seats, bs_agg.refund_poisha
            ORDER BY sec.display_order, sec.id
            """,
            [event.id],
        )
        sections_rows = []
        for code, name, price_poisha, total_seats, sold_seats, cancelled_seats, refund_poisha in cur.fetchall():
            occ = round((sold_seats / total_seats) * 100, 2) if total_seats > 0 else 0.0
            sections_rows.append(
                {
                    "code": code,
                    "name": name,
                    "price_poisha": int(price_poisha),
                    "total_seats": int(total_seats),
                    "sold_seats": int(sold_seats),
                    "cancelled_seats": int(cancelled_seats),
                    "occupancy_pct": occ,
                    "refund_poisha": int(refund_poisha),
                }
            )

    alerts_qs = Booking.objects.filter(
        event=event,
        status__in=[Booking.Status.NEEDS_REFUND, Booking.Status.AMOUNT_MISMATCH],
    ).values("status").annotate(cnt=Count("id"))
    alerts = {row["status"]: row["cnt"] for row in alerts_qs}

    total_rev = sum(r["revenue_poisha"] for r in daily_rows)
    total_bookings = sum(r["bookings_count"] for r in daily_rows)
    total_refunds = sum(r["refunded_poisha"] for r in daily_rows)

    return Response(
        {
            "event_id": event.id,
            "start": start_day.isoformat(),
            "end": end_day.isoformat(),
            "timezone": event.timezone_name,
            "totals": {
                "revenue_poisha": total_rev,
                "bookings_count": total_bookings,
                "refunded_poisha": total_refunds,
            },
            "alerts": alerts,
            "daily": daily_rows,
            "sections": sections_rows,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_bookings(request, event_id: int):
    """Constant-query-count booking list with search, filters, and keyset (cursor) pagination (C4)."""
    event, err = _require_organizer_event(request, event_id)
    if err:
        return err

    email_q = (request.query_params.get("email") or "").strip().lower()
    status_q = (request.query_params.get("status") or "").strip().upper()
    day_q = (request.query_params.get("date") or "").strip()
    limit_raw = request.query_params.get("limit") or "25"
    limit = min(max(int(limit_raw) if limit_raw.isdigit() else 25, 1), 100)
    cursor_raw = request.query_params.get("cursor")  # keyset: "<id>"

    qs = Booking.objects.filter(event=event).select_related("user")
    if status_q:
        qs = qs.filter(status=status_q)
    if day_q:
        try:
            qs = qs.filter(business_day=date.fromisoformat(day_q))
        except ValueError:
            return Response({"error": "Invalid date filter."}, status=status.HTTP_400_BAD_REQUEST)
    if email_q:
        qs = qs.filter(user__email__icontains=email_q)
    if cursor_raw and cursor_raw.isdigit():
        qs = qs.filter(id__lt=int(cursor_raw))

    rows = list(qs.order_by("-id").values(
        "id",
        "payment_ref",
        "user__email",
        "status",
        "business_day",
        "payable_bdt",
        "payable_poisha",
        "refunded_poisha",
        "mismatch_reason",
        "created_at",
    )[: limit + 1])

    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = str(page[-1]["id"]) if (has_more and page) else None

    return Response(
        {
            "event_id": event.id,
            "limit": limit,
            "has_more": has_more,
            "next_cursor": next_cursor,
            "bookings": [
                {
                    "id": r["id"],
                    "payment_ref": r["payment_ref"],
                    "email": r["user__email"],
                    "status": r["status"],
                    "business_day": r["business_day"].isoformat(),
                    "payable_bdt": r["payable_bdt"],
                    "payable_poisha": r["payable_poisha"],
                    "refunded_poisha": r["refunded_poisha"],
                    "mismatch_reason": r["mismatch_reason"],
                    "created_at": r["created_at"].isoformat(),
                }
                for r in page
            ],
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_webhooks(request, event_id: int):
    event, err = _require_organizer_event(request, event_id)
    if err:
        return err
    refs = Booking.objects.filter(event=event).values_list("payment_ref", flat=True)[:200]
    events = WebhookEvent.objects.filter(payment_ref__in=refs).order_by("-received_at")[:50]
    return Response(
        {
            "webhooks": [
                {
                    "id": w.id,
                    "event_id": w.event_id,
                    "event_type": w.event_type,
                    "payment_ref": w.payment_ref,
                    "amount_bdt": w.amount_bdt,
                    "signature_valid": w.signature_valid,
                    "timestamp_valid": w.timestamp_valid,
                    "outcome": w.outcome,
                    "received_at": w.received_at.isoformat(),
                }
                for w in events
            ]
        }
    )
