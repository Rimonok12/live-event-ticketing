"""TC-21 (WebSocket seq delta catch-up) and TC-22 (constant SQL query count on reports)."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from ticketing.models import Booking
from ticketing.services import create_hold, get_seat_map_snapshot


@pytest.mark.django_db
def test_tc21_seq_delta_catchup_after_missed_messages(concert, customer):
    snap0 = get_seat_map_snapshot(concert, user=customer)
    seq0 = snap0["seq"]
    assert snap0["mode"] == "snapshot"

    # Simulate 2 seat changes while client was offline
    create_hold(user=customer, event=concert, seat_refs=["C-1", "C-2"], idempotency_key="ws-1")
    create_hold(user=customer, event=concert, seat_refs=["D-1", "D-2"], idempotency_key="ws-2")

    concert.refresh_from_db()
    delta = get_seat_map_snapshot(concert, user=customer, since_seq=seq0)
    assert delta["mode"] == "delta"
    assert len(delta["changes"]) == 2
    assert delta["changes"][0]["seat_labels"] == ["C-1", "C-2"]
    assert delta["changes"][1]["seat_labels"] == ["D-1", "D-2"]
    assert delta["seq"] == seq0 + 2


@pytest.mark.django_db
def test_tc22_report_constant_query_count(concert, organizer, customer):
    # Create 25 bookings so limit=10 vs limit=100 both have data
    for i in range(15):
        Booking.objects.create(
            event=concert,
            user=customer,
            payment_ref=f"PAY-Q-{i}",
            status=Booking.Status.PAID,
            gross_poisha=100000,
            subtotal_poisha=100000,
            service_fee_poisha=4000,
            vat_poisha=5200,
            payable_bdt=1092,
            payable_poisha=109200,
            priced_at=concert.starts_at,
            paid_at=concert.starts_at,
            business_day=concert.starts_at.date(),
            created_at=concert.starts_at,
        )

    client = APIClient()
    client.force_authenticate(user=organizer)

    with CaptureQueriesContext(connection) as ctx10:
        r10 = client.get(f"/api/organizer/events/{concert.id}/reports/bookings?limit=10")
    assert r10.status_code == 200 and len(r10.data["bookings"]) == 10

    with CaptureQueriesContext(connection) as ctx100:
        r100 = client.get(f"/api/organizer/events/{concert.id}/reports/bookings?limit=100")
    assert r100.status_code == 200 and len(r100.data["bookings"]) == 15

    # Exact same number of SQL queries regardless of row count!
    assert len(ctx10) == len(ctx100)
