"""Fast generator for 200,000 paid bookings used in Part F performance benchmarks."""

from __future__ import annotations

import io
import time
from datetime import date, datetime, timedelta, timezone

from django.core.management.base import BaseCommand
from django.db import connection

from ticketing.models import Booking, Event, Row, Seat, Section, User


class Command(BaseCommand):
    help = "Create 200,000 paid bookings in a dedicated large test event using PostgreSQL COPY."

    def add_arguments(self, parser) -> None:
        parser.add_argument("--count", type=int, default=200_000)
        parser.add_argument("--slug", type=str, default="stadium-200k-bench")
        parser.add_argument("--reset", action="store_true")

    def handle(self, *args, **options) -> None:
        count = int(options["count"])
        slug = str(options["slug"])
        t0 = time.perf_counter()

        organizer, _ = User.objects.get_or_create(
            email="organizer@demo.local",
            defaults={"full_name": "Event Organizer", "role": User.Role.ORGANIZER},
        )
        if not organizer.has_usable_password():
            organizer.set_password("demo1234")
            organizer.save(update_fields=["password"])

        if options["reset"]:
            Event.objects.filter(slug=slug).delete()

        event, created = Event.objects.get_or_create(
            slug=slug,
            defaults={
                "organizer": organizer,
                "title": "Stadium Load Test (200K Bookings)",
                "venue_name": "National Stadium",
                "starts_at": datetime(2027, 2, 1, 13, 0, tzinfo=timezone.utc),
                "timezone_name": "Asia/Dhaka",
            },
        )
        existing = Booking.objects.filter(event=event).count()
        if existing >= count:
            self.stdout.write(f"Event '{slug}' (id={event.id}) already has {existing:,} bookings.")
            return

        # Seed a small pool of reusable demo buyers for search tests
        buyer_emails = [f"bench{i:03d}@example.com" for i in range(1, 201)]
        existing_buyers = {u.email: u.id for u in User.objects.filter(email__in=buyer_emails)}
        missing = [
            User(email=e, full_name=f"Bench Buyer {i}", role=User.Role.CUSTOMER, password="!")
            for i, e in enumerate(buyer_emails, 1)
            if e not in existing_buyers
        ]
        if missing:
            User.objects.bulk_create(missing)
        buyer_ids = list(User.objects.filter(email__in=buyer_emails).values_list("id", flat=True))

        # Ensure sections exist (matching Appendix A pricing)
        sec_specs = [("VIP", "VIP", 350000, "#b45309", 0), ("GOLD", "Gold", 225000, "#0f766e", 1), ("SILVER", "Silver", 127500, "#475569", 2)]
        sections = []
        for code, name, price, color, order in sec_specs:
            sec, _ = Section.objects.get_or_create(
                event=event,
                code=code,
                defaults={"name": name, "price_poisha": price, "color_hex": color, "display_order": order},
            )
            sections.append(sec)

        row_obj, _ = Row.objects.get_or_create(event=event, label="R1", defaults={"section": sections[0], "display_order": 0})
        if not Seat.objects.filter(event=event).exists():
            Seat.objects.create(event=event, section=sections[0], row=row_obj, number=1, label="R1-1")

        # Stream rows into PostgreSQL via COPY for fast loading
        to_insert = count - existing
        start_day = date(2026, 12, 1)
        now_iso = datetime.now(timezone.utc).isoformat()
        buf = io.StringIO()
        num_buyers = len(buyer_ids)

        for i in range(existing + 1, existing + to_insert + 1):
            day_offset = i % 30
            if day_offset in (5, 17):
                day_offset = 6  # leave two empty days for chart verification
            bday = start_day + timedelta(days=day_offset)
            ts = f"{bday.isoformat()}T12:00:00+00:00"
            buyer_id = buyer_ids[i % num_buyers]
            payable_bdt = 2500 + (i % 5) * 1000
            payable_poisha = payable_bdt * 100
            gross = payable_poisha
            refunded = 50000 if (i % 20 == 0) else 0
            st = "PARTIALLY_CANCELLED" if refunded else "PAID"
            pay_ref = f"PAY-B-{event.id}-{i}"
            buf.write(
                f"{event.id}\t{buyer_id}\t{pay_ref}\t{st}\t\t{gross}\t0\t{gross}\t0\t\t"
                f"15000\t12000\t{payable_bdt}\t{payable_poisha}\t{refunded}\t"
                f"{ts}\t{ts}\t{bday.isoformat()}\t\t{ts}\t{now_iso}\n"
            )

        buf.seek(0)
        with connection.cursor() as cur:
            with cur.copy(
                """
                COPY ticketing_booking (
                    event_id, user_id, payment_ref, status, coupon_code,
                    gross_poisha, early_bird_poisha, subtotal_poisha, discount_poisha, discount_code,
                    service_fee_poisha, vat_poisha, payable_bdt, payable_poisha, refunded_poisha,
                    priced_at, paid_at, business_day, mismatch_reason, created_at, updated_at
                ) FROM STDIN
                """
            ) as copy:
                while chunk := buf.read(1_048_576):
                    copy.write(chunk)

        dt = time.perf_counter() - t0
        total = Booking.objects.filter(event=event).count()
        self.stdout.write(
            self.style.SUCCESS(f"Loaded {total:,} paid bookings into event '{slug}' (id={event.id}) in {dt:.2f}s.")
        )
