"""Seed Appendix A venue, promotions, refund rules, demo accounts, and Appendix B bookings."""

from __future__ import annotations

from datetime import datetime, timezone

from django.core.management.base import BaseCommand
from django.db import transaction

from ticketing import clock
from ticketing.models import (
    Booking,
    BookingSeat,
    Event,
    Payment,
    Promotion,
    RefundRule,
    Row,
    Seat,
    Section,
    Ticket,
    User,
)
from ticketing.pricing import SeatInput, price_booking
from ticketing.services import _event_fee_config, _event_promotions

APPENDIX_A_SECTIONS = [
    ("VIP", "VIP", 350000, "#b45309", 0, [("A", 10), ("B", 10)]),
    ("GOLD", "Gold", 225000, "#0f766e", 1, [("C", 12), ("D", 12), ("E", 12), ("F", 12)]),
    ("SILVER", "Silver", 127500, "#475569", 2, [("G", 15), ("H", 15), ("J", 15), ("K", 15), ("L", 15), ("M", 15)]),
]

APPENDIX_B_BOOKINGS = [
    ("B1", "2026-12-30T17:45:00Z", ["A-1", "A-2"], None),
    ("B2", "2026-12-30T18:15:00Z", ["C-1", "C-2", "C-3", "C-4"], "STAGE15"),
    ("B3", "2026-12-31T17:59:59Z", ["G-1", "G-2", "G-3"], "STAGE15"),
    ("B4", "2026-12-31T18:00:00Z", ["G-4", "G-5", "G-6"], "STAGE15"),
    ("B5", "2027-01-09T18:00:00Z", ["D-5", "D-6", "D-7", "H-8"], "STAGE15"),
    ("B6", "2027-01-10T06:30:00Z", [f"A-{i}" for i in range(3, 9)], None),
]


def _parse_utc(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc)


def build_appendix_a_event(organizer: User, slug: str = "dhaka-winter-concert", seed_b: bool = True) -> Event:
    event, created = Event.objects.get_or_create(
        slug=slug,
        defaults={
            "organizer": organizer,
            "title": "Dhaka Winter Concert",
            "venue_name": "Bangladesh-China Friendship Center",
            "starts_at": _parse_utc("2027-01-15T13:00:00Z"),  # 15 Jan 2027 19:00 Asia/Dhaka
            "timezone_name": "Asia/Dhaka",
            "max_seats_per_booking": 6,
            "hold_duration_seconds": 480,
            "allow_splitting_final_pair": True,
            "service_fee_bps": 250,
            "service_fee_min_poisha": 4000,
            "service_fee_max_poisha": 15000,
            "vat_bps": 500,
        },
    )
    if created or not event.sections.exists():
        row_order = 0
        for code, name, price_poisha, color_hex, disp_order, rows_spec in APPENDIX_A_SECTIONS:
            section, _ = Section.objects.get_or_create(
                event=event,
                code=code,
                defaults={
                    "name": name,
                    "price_poisha": price_poisha,
                    "color_hex": color_hex,
                    "display_order": disp_order,
                },
            )
            for row_label, seat_count in rows_spec:
                row, _ = Row.objects.get_or_create(
                    event=event,
                    label=row_label,
                    defaults={"section": section, "display_order": row_order},
                )
                row_order += 1
                existing_nums = set(Seat.objects.filter(row=row).values_list("number", flat=True))
                to_create = [
                    Seat(event=event, section=section, row=row, number=n, label=f"{row_label}-{n}")
                    for n in range(1, seat_count + 1)
                    if n not in existing_nums
                ]
                if to_create:
                    Seat.objects.bulk_create(to_create)

        Promotion.objects.get_or_create(
            event=event,
            code="P1",
            defaults={
                "name": "Early Bird (12% off Gold & Silver)",
                "promo_type": Promotion.PromoType.EARLY_BIRD,
                "rate_bps": 1200,
                "valid_until": _parse_utc("2026-12-31T18:00:00Z"),  # 1 Jan 2027 00:00 BST
                "section_codes": ["GOLD", "SILVER"],
            },
        )
        Promotion.objects.get_or_create(
            event=event,
            code="P2",
            defaults={
                "name": "Group Discount (8% off 4+ seats)",
                "promo_type": Promotion.PromoType.GROUP,
                "rate_bps": 800,
                "min_seats": 4,
            },
        )
        Promotion.objects.get_or_create(
            event=event,
            code="P3",
            defaults={
                "name": "Coupon STAGE15 (15% off, cap 600 BDT)",
                "promo_type": Promotion.PromoType.COUPON,
                "rate_bps": 1500,
                "valid_until": _parse_utc("2027-01-09T18:00:00Z"),  # 10 Jan 2027 00:00 BST
                "min_subtotal_poisha": 500000,
                "max_discount_poisha": 60000,
                "coupon_code": "STAGE15",
            },
        )
        for hours, rate in [(72, 9000), (24, 5000), (0, 0)]:
            RefundRule.objects.get_or_create(
                event=event,
                min_hours_before=hours,
                defaults={"rate_bps": rate},
            )

    if seed_b:
        buyer, _ = User.objects.get_or_create(
            email="seed-buyer@demo.local",
            defaults={"full_name": "Seed Buyer", "role": User.Role.CUSTOMER},
        )
        if not buyer.has_usable_password():
            buyer.set_password("demo1234")
            buyer.save(update_fields=["password"])

        promos = _event_promotions(event)
        fee_cfg = _event_fee_config(event)
        seat_map = {
            s.label: s
            for s in Seat.objects.select_related("row", "section").filter(event=event)
        }
        for ref_tag, ts_str, labels, coupon in APPENDIX_B_BOOKINGS:
            payment_ref = f"PAY-SEED-{ref_tag}"
            if Booking.objects.filter(payment_ref=payment_ref).exists():
                continue
            ts = _parse_utc(ts_str)
            seats = [seat_map[lbl] for lbl in labels]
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
                promotions=promos,
                coupon=coupon,
                at=ts,
                fee_config=fee_cfg,
            )
            booking = Booking.objects.create(
                event=event,
                user=buyer,
                payment_ref=payment_ref,
                status=Booking.Status.PAID,
                coupon_code=coupon or "",
                gross_poisha=breakdown.gross_poisha,
                early_bird_poisha=breakdown.early_bird_poisha,
                subtotal_poisha=breakdown.subtotal_poisha,
                discount_poisha=breakdown.discount_poisha,
                discount_code=breakdown.discount_code or "",
                service_fee_poisha=breakdown.service_fee_poisha,
                vat_poisha=breakdown.vat_poisha,
                payable_bdt=breakdown.payable_bdt,
                payable_poisha=breakdown.payable_poisha,
                priced_at=ts,
                paid_at=ts,
                business_day=clock.to_dhaka(ts).date(),
                created_at=ts,
            )
            for sb in breakdown.seats:
                s = seat_map[sb.label]
                bs = BookingSeat.objects.create(
                    booking=booking,
                    seat=s,
                    section=s.section,
                    seat_label=sb.label,
                    gross_poisha=sb.gross_poisha,
                    early_bird_poisha=sb.early_bird_poisha,
                    discount_share_poisha=sb.discount_share_poisha,
                    net_poisha=sb.net_poisha,
                    status=BookingSeat.Status.SOLD,
                )
                Ticket.objects.create(
                    booking=booking,
                    booking_seat=bs,
                    ticket_code=f"TKT-{ref_tag}-{sb.label}",
                    issued_at=ts,
                )
            Payment.objects.create(
                booking=booking,
                payment_ref=payment_ref,
                expected_amount_bdt=breakdown.payable_bdt,
                received_amount_bdt=breakdown.payable_bdt,
                status=Payment.Status.SUCCEEDED,
                created_at=ts,
            )
    return event


class Command(BaseCommand):
    help = "Seed Appendix A venue, promotions, Appendix B bookings, and demo customer/organizer users."

    @transaction.atomic
    def handle(self, *args, **options) -> None:
        organizer, o_created = User.objects.get_or_create(
            email="organizer@demo.local",
            defaults={"full_name": "Event Organizer", "role": User.Role.ORGANIZER},
        )
        if o_created or not organizer.has_usable_password():
            organizer.set_password("demo1234")
            organizer.save(update_fields=["password"])

        customer, c_created = User.objects.get_or_create(
            email="customer@demo.local",
            defaults={"full_name": "Demo Customer", "role": User.Role.CUSTOMER},
        )
        if c_created or not customer.has_usable_password():
            customer.set_password("demo1234")
            customer.save(update_fields=["password"])

        # Second customer for testing RBAC (TC-20)
        customer2, c2_created = User.objects.get_or_create(
            email="customer2@demo.local",
            defaults={"full_name": "Second Customer", "role": User.Role.CUSTOMER},
        )
        if c2_created or not customer2.has_usable_password():
            customer2.set_password("demo1234")
            customer2.save(update_fields=["password"])

        event = build_appendix_a_event(organizer, slug="dhaka-winter-concert", seed_b=True)
        self.stdout.write(
            self.style.SUCCESS(
                f"Seeded '{event.title}' (id={event.id}) with {event.seats.count()} seats, "
                f"{event.bookings.count()} bookings. Demo users: customer@demo.local / demo1234 "
                f"and organizer@demo.local / demo1234."
            )
        )
