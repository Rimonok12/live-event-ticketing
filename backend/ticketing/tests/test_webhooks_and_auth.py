"""TC-17, TC-18, TC-19, TC-20: webhook ordering, late payment, HMAC checks, RBAC."""

from datetime import datetime, timedelta, timezone

import pytest
from rest_framework.test import APIClient

from ticketing import clock
from ticketing.gateway import build_webhook_payload, sign_webhook
from ticketing.models import Booking, Payment, RefundRecord, WebhookEvent
from ticketing.services import create_booking_from_hold, create_hold, process_payment_webhook


@pytest.mark.django_db
def test_tc17_failed_after_succeeded_stays_paid(concert, customer):
    hold, _ = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="tc17")
    booking, _ = create_booking_from_hold(customer, hold.id)
    ts_str = str(int(clock.now().timestamp()))

    ok_raw = build_webhook_payload("evt_ok", "payment.succeeded", booking.payment_ref, booking.payable_bdt)
    code1, _ = process_payment_webhook(raw_body=ok_raw, timestamp_header=ts_str, signature_header=sign_webhook(ok_raw, ts_str))
    assert code1 == 200

    fail_raw = build_webhook_payload("evt_fail", "payment.failed", booking.payment_ref, booking.payable_bdt)
    code2, _ = process_payment_webhook(raw_body=fail_raw, timestamp_header=ts_str, signature_header=sign_webhook(fail_raw, ts_str))
    assert code2 == 200

    booking.refresh_from_db()
    assert booking.status == Booking.Status.PAID
    assert WebhookEvent.objects.filter(payment_ref=booking.payment_ref).count() == 2


@pytest.mark.django_db
def test_tc18_late_payment_after_resold_marked_for_refund(concert, customer, customer2):
    t0 = datetime(2026, 12, 31, 10, 0, 0, tzinfo=timezone.utc)
    with clock.freeze_clock(t0):
        h1, _ = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="tc18-a")
        b1, _ = create_booking_from_hold(customer, h1.id)

    # Hold expires; customer2 buys C-1 and C-2
    t1 = t0 + timedelta(minutes=9)
    with clock.freeze_clock(t1):
        h2, _ = create_hold(user=customer2, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="tc18-b")
        b2, _ = create_booking_from_hold(customer2, h2.id)
        ts_str = str(int(t1.timestamp()))
        raw2 = build_webhook_payload("evt_c2", "payment.succeeded", b2.payment_ref, b2.payable_bdt)
        code2, _ = process_payment_webhook(raw_body=raw2, timestamp_header=ts_str, signature_header=sign_webhook(raw2, ts_str))
        assert code2 == 200

        # Customer 1's late payment webhook arrives now!
        raw1 = build_webhook_payload("evt_c1_late", "payment.succeeded", b1.payment_ref, b1.payable_bdt)
        code1, data1 = process_payment_webhook(raw_body=raw1, timestamp_header=ts_str, signature_header=sign_webhook(raw1, ts_str))
        assert code1 == 200
        assert data1["booking_status"] == Booking.Status.NEEDS_REFUND

    b1.refresh_from_db()
    b2.refresh_from_db()
    assert b2.status == Booking.Status.PAID
    assert b1.status == Booking.Status.NEEDS_REFUND
    assert Payment.objects.get(payment_ref=b1.payment_ref).status == Payment.Status.LATE_REFUND_PENDING
    assert RefundRecord.objects.filter(booking=b1, reason="LATE_PAYMENT").exists()


@pytest.mark.django_db
def test_tc19_bad_signature_and_stale_timestamp_rejected(concert, customer):
    hold, _ = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="tc19")
    booking, _ = create_booking_from_hold(customer, hold.id)

    now_ts = int(clock.now().timestamp())
    raw = build_webhook_payload("evt_19", "payment.succeeded", booking.payment_ref, booking.payable_bdt)
    good_sig = sign_webhook(raw, now_ts)

    # One changed character in body -> 401
    tampered = raw.replace(b"evt_19", b"evt_1X")
    c_sig, _ = process_payment_webhook(raw_body=tampered, timestamp_header=str(now_ts), signature_header=good_sig)
    assert c_sig == 401

    # 6-minute-old timestamp -> 400
    old_ts = now_ts - 360
    c_ts, _ = process_payment_webhook(raw_body=raw, timestamp_header=str(old_ts), signature_header=sign_webhook(raw, old_ts))
    assert c_ts == 400

    booking.refresh_from_db()
    assert booking.status == Booking.Status.PENDING_PAYMENT
    assert WebhookEvent.objects.filter(outcome__startswith="REJECTED_").count() == 2


@pytest.mark.django_db
def test_tc20_rbac_customer_404_and_403(concert, customer, customer2):
    hold, _ = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="tc20")
    booking, _ = create_booking_from_hold(customer, hold.id)

    client = APIClient()
    client.force_authenticate(user=customer2)
    r_other = client.get(f"/api/bookings/{booking.id}")
    assert r_other.status_code == 404

    r_rep = client.get(f"/api/organizer/events/{concert.id}/reports/summary")
    assert r_rep.status_code == 403
