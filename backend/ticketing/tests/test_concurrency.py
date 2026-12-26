"""Real PostgreSQL parallel concurrency tests: TC-05, TC-06, TC-07, TC-14, TC-15, TC-16."""

from __future__ import annotations

import concurrent.futures
import threading
from datetime import datetime, timedelta, timezone

import pytest
from django.db import close_old_connections, connections

from ticketing import clock
from ticketing.gateway import build_webhook_payload, sign_webhook
from ticketing.management.commands.seed_demo import build_appendix_a_event
from ticketing.models import Booking, Hold, Ticket, User
from ticketing.services import (
    HoldConflictError,
    HoldRuleError,
    create_booking_from_hold,
    create_hold,
    issue_tickets_for_booking,
    process_payment_webhook,
)


def _fresh_conn_run(fn, *args, **kwargs):
    close_old_connections()
    try:
        return fn(*args, **kwargs)
    finally:
        connections.close_all()


@pytest.mark.django_db(transaction=True)
def test_tc05_50_parallel_holds_same_seats():
    org = User.objects.create_user(email="org-tc05@demo.local", password="pw", role=User.Role.ORGANIZER)
    event = build_appendix_a_event(org, slug="tc05-ev", seed_b=False)
    users = [
        User.objects.create_user(email=f"u{i}@tc05.local", password="pw", role=User.Role.CUSTOMER)
        for i in range(50)
    ]
    barrier = threading.Barrier(50)

    def attempt(idx: int):
        barrier.wait()
        try:
            hold, _ = create_hold(
                user=users[idx],
                event=event,
                seat_refs=["C-1", "C-2"],
                idempotency_key=f"k-{idx}",
            )
            return ("ok", hold.id)
        except HoldConflictError as exc:
            return ("409", sorted(exc.conflicts[0].seats))

    with concurrent.futures.ThreadPoolExecutor(max_workers=50) as ex:
        results = list(ex.map(lambda i: _fresh_conn_run(attempt, i), range(50)))

    ok = [r for r in results if r[0] == "ok"]
    conflicts = [r for r in results if r[0] == "409"]
    assert len(ok) == 1
    assert len(conflicts) == 49
    assert all(r[1] == ["C-1", "C-2"] for r in conflicts)


@pytest.mark.django_db(transaction=True)
def test_tc06_row_lock_prevents_lonely_seat_race_20x():
    org = User.objects.create_user(email="org-tc06@demo.local", password="pw", role=User.Role.ORGANIZER)
    u1 = User.objects.create_user(email="u1@tc06.local", password="pw", role=User.Role.CUSTOMER)
    u2 = User.objects.create_user(email="u2@tc06.local", password="pw", role=User.Role.CUSTOMER)

    for run in range(20):
        event = build_appendix_a_event(org, slug=f"tc06-ev-{run}", seed_b=False)
        barrier = threading.Barrier(2)

        def attempt(user, seats, key):
            barrier.wait()
            try:
                create_hold(user=user, event=event, seat_refs=seats, idempotency_key=key)
                return "ok"
            except (HoldRuleError, HoldConflictError):
                return "blocked"

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            f1 = ex.submit(_fresh_conn_run, attempt, u1, ["E-1", "E-2"], f"a-{run}")
            f2 = ex.submit(_fresh_conn_run, attempt, u2, ["E-4", "E-5"], f"b-{run}")
            outcomes = sorted([f1.result(), f2.result()])
        assert outcomes == ["blocked", "ok"], f"run {run}: {outcomes}"


@pytest.mark.django_db(transaction=True)
def test_tc07_no_deadlock_opposite_order_20x():
    org = User.objects.create_user(email="org-tc07@demo.local", password="pw", role=User.Role.ORGANIZER)
    u1 = User.objects.create_user(email="u1@tc07.local", password="pw", role=User.Role.CUSTOMER)
    u2 = User.objects.create_user(email="u2@tc07.local", password="pw", role=User.Role.CUSTOMER)

    for run in range(20):
        event = build_appendix_a_event(org, slug=f"tc07-ev-{run}", seed_b=False)
        barrier = threading.Barrier(2)

        def attempt(user, seats, key):
            barrier.wait()
            try:
                create_hold(user=user, event=event, seat_refs=seats, idempotency_key=key)
                return "ok"
            except HoldConflictError:
                return "409"

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            f1 = ex.submit(_fresh_conn_run, attempt, u1, ["C-1", "C-2", "C-3"], f"a-{run}")
            f2 = ex.submit(_fresh_conn_run, attempt, u2, ["C-3", "C-2", "C-1"], f"b-{run}")
            outcomes = sorted([f1.result(), f2.result()])
        assert outcomes == ["409", "ok"], f"run {run}: {outcomes}"


@pytest.mark.django_db(transaction=True)
def test_tc14_expired_hold_released_immediately_without_worker(concert, customer, customer2):
    t0 = datetime(2026, 12, 31, 10, 0, 0, tzinfo=timezone.utc)
    with clock.freeze_clock(t0):
        h1, created1 = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="exp1")
        assert created1

    # Exactly 8:00 later — worker NOT run!
    with clock.freeze_clock(t0 + timedelta(minutes=8)):
        h2, created2 = create_hold(user=customer2, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="exp2")
        assert created2 and h2.id != h1.id
    h1.refresh_from_db()
    assert h1.status == Hold.Status.EXPIRED


@pytest.mark.django_db(transaction=True)
def test_tc15_idempotency_key_returns_same_hold(concert, customer):
    h1, c1 = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="same-key-123")
    h2, c2 = create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="same-key-123")
    assert c1 is True
    assert c2 is False
    assert h1.id == h2.id


@pytest.mark.django_db(transaction=True)
def test_tc16_triple_parallel_webhook_paid_once_and_single_ticket_per_seat():
    org = User.objects.create_user(email="org-tc16@demo.local", password="pw", role=User.Role.ORGANIZER)
    cust = User.objects.create_user(email="c1@tc16.local", password="pw", role=User.Role.CUSTOMER)
    event = build_appendix_a_event(org, slug="tc16-ev", seed_b=False)
    hold, _ = create_hold(user=cust, event=event, seat_refs=["C-1", "C-2"], idempotency_key="h16")
    booking, _ = create_booking_from_hold(cust, hold.id)

    raw = build_webhook_payload("evt_tc16", "payment.succeeded", booking.payment_ref, booking.payable_bdt)
    ts_str = str(int(clock.now().timestamp()))
    sig = sign_webhook(raw, ts_str)
    barrier = threading.Barrier(3)

    def send():
        barrier.wait()
        return process_payment_webhook(raw_body=raw, timestamp_header=ts_str, signature_header=sig)

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        results = list(ex.map(lambda _: _fresh_conn_run(send), range(3)))

    assert all(code == 200 for code, _ in results)
    booking.refresh_from_db()
    assert booking.status == Booking.Status.PAID

    # Run ticket issuance job 3 times in parallel (simulating duplicate worker delivery)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(lambda _: _fresh_conn_run(issue_tickets_for_booking, booking.id), range(3)))

    assert Ticket.objects.filter(booking=booking).count() == 2
