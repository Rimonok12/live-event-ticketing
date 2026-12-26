"""Compute and print Q1-Q7 from ANSWERS.md using the real pricing/refund/gateway code."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone

from django.core.management.base import BaseCommand

from ticketing import clock
from ticketing.gateway import sign_webhook
from ticketing.pricing import (
    FeeConfig,
    PromotionInput,
    RefundTier,
    SeatInput,
    apply_bps,
    calculate_refund,
    price_booking,
)
from ticketing.rules import RowSeat, validate_seat_selection


def _fmt(poisha: int) -> str:
    return f"{poisha / 100:,.2f}"


def _parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc)


def _min_single_seats_before_deadlock(row_len: int = 12) -> tuple[int, list[int]]:
    """Exact search for minimum sold seats in an empty row blocking all single-seat bookings."""
    row_items = [RowSeat(seat_id=n, label=f"C-{n}", number=n, row_label="C", event_id=1) for n in range(1, row_len + 1)]
    rows_map = {"C": row_items}
    best: tuple[int, list[int]] | None = None

    # A valid pattern under plain lonely-seat rule leaves no newly lonely seat at any step.
    # For single-seat arrivals, check if any configuration with NO free pair (no two adjacent free)
    # and NO isolated free seat... actually ANY isolated free seat CAN be booked (TC-04),
    # so "no single seat can be booked any more" means every free seat sits in a segment of length 2!
    # Wait: if a segment has length 2, booking 1 seat leaves the other lonely (BLOCKED under plain rule!).
    # So dead-end = every free segment has length EXACTLY 2!
    # Let's prove with DP / exact backtracking over segment lengths!
    def dfs(pos: int, sold: list[int]) -> None:
        nonlocal best
        if best is not None and len(sold) >= best[0]:
            return
        if pos == row_len + 1:
            # Verify no single seat can legally be booked under plain rule (allow_splitting_final_pair=False)
            occ = set(sold)
            for s in row_items:
                if s.seat_id in occ:
                    continue
                _, v = validate_seat_selection([s], rows_map, occ, allow_splitting_final_pair=False)
                if not v:
                    return
            best = (len(sold), list(sold))
            return
        # Option 1: place a free segment of length 2 starting at pos (if fits)
        if pos + 1 <= row_len:
            if pos + 2 <= row_len:
                # Must separate by at least 1 sold seat
                dfs(pos + 3, sold + [pos + 2])
            else:
                dfs(pos + 2, sold)
        # Option 2: place a sold seat at pos
        dfs(pos + 1, sold + [pos])

    dfs(1, [])
    assert best is not None
    return best


class Command(BaseCommand):
    help = "Print exact calculated answers for Q1-Q7 in ANSWERS.md."

    def handle(self, *args, **options) -> None:
        event_start = _parse("2027-01-15T13:00:00Z")
        promos = [
            PromotionInput("P1", "Early bird", "EARLY_BIRD", 1200, valid_until=_parse("2026-12-31T18:00:00Z"), section_codes=("GOLD", "SILVER")),
            PromotionInput("P2", "Group", "GROUP", 800, min_seats=4),
            PromotionInput("P3", "STAGE15", "COUPON", 1500, valid_until=_parse("2027-01-09T18:00:00Z"), min_subtotal_poisha=500000, max_discount_poisha=60000, coupon_code="STAGE15"),
        ]
        fee_cfg = FeeConfig(250, 4000, 15000, 500)

        def make_seat(lbl: str) -> SeatInput:
            r, n_str = lbl.split("-")
            n = int(n_str)
            if r in ("A", "B"):
                sec, price = "VIP", 350000
            elif r in ("C", "D", "E", "F"):
                sec, price = "GOLD", 225000
            else:
                sec, price = "SILVER", 127500
            return SeatInput(hash(lbl) & 0xFFFF, lbl, r, n, sec, price)

        bookings = [
            ("B1", "2026-12-30T17:45:00Z", ["A-1", "A-2"], None),
            ("B2", "2026-12-30T18:15:00Z", ["C-1", "C-2", "C-3", "C-4"], "STAGE15"),
            ("B3", "2026-12-31T17:59:59Z", ["G-1", "G-2", "G-3"], "STAGE15"),
            ("B4", "2026-12-31T18:00:00Z", ["G-4", "G-5", "G-6"], "STAGE15"),
            ("B5", "2027-01-09T18:00:00Z", ["D-5", "D-6", "D-7", "H-8"], "STAGE15"),
            ("B6", "2027-01-10T06:30:00Z", [f"A-{i}" for i in range(3, 9)], None),
        ]

        print("=== Q1: Payable per booking & total ===")
        total_bdt = 0
        results = {}
        rev_dhaka: dict[str, int] = defaultdict(int)
        utc_mismatch: list[str] = []
        for bid, ts_str, labels, coupon in bookings:
            ts = _parse(ts_str)
            b = price_booking([make_seat(lbl) for lbl in labels], promos, coupon, ts, fee_cfg)
            results[bid] = b
            total_bdt += b.payable_bdt
            d_day = clock.to_dhaka(ts).date().isoformat()
            u_day = ts.date().isoformat()
            rev_dhaka[d_day] += b.payable_bdt
            if d_day != u_day:
                utc_mismatch.append(f"{bid} (UTC {u_day} -> Dhaka {d_day})")
            print(f"{bid}: payable = {b.payable_bdt:,} BDT | gross={_fmt(b.gross_poisha)} eb={_fmt(b.early_bird_poisha)} sub={_fmt(b.subtotal_poisha)} disc={_fmt(b.discount_poisha)} ({b.discount_code}) fee={_fmt(b.service_fee_poisha)} vat={_fmt(b.vat_poisha)}")
        print(f"TOTAL = {total_bdt:,} BDT")

        print("\n=== Q2: Revenue per business day (Asia/Dhaka) ===")
        for day, amt in sorted(rev_dhaka.items()):
            print(f"{day}: {amt:,} BDT")
        print("Wrong day if grouped by UTC:", ", ".join(utc_mismatch))

        print("\n=== Q3: B5 step-by-step ===")
        b5 = results["B5"]
        print(f"Gross = {_fmt(b5.gross_poisha)} | Early bird = {_fmt(b5.early_bird_poisha)} | Subtotal = {_fmt(b5.subtotal_poisha)}")
        print(f"Coupon reason = {b5.coupon_rejected_reason}")
        print(f"Group P2 (8%) = {_fmt(b5.group_discount_poisha)} | After discount = {_fmt(b5.after_discount_poisha)}")
        print(f"Service fee (2.5% raw={_fmt(apply_bps(b5.after_discount_poisha, 250))}, clamped) = {_fmt(b5.service_fee_poisha)}")
        print(f"VAT (5% of after_disc + fee) = {_fmt(b5.vat_poisha)}")
        print(f"Exact payable = {_fmt(b5.payable_exact_poisha)} -> rounded half-up = {b5.payable_bdt:,} BDT")

        print("\n=== Q4: B2 cancels C-3 and C-4 at 2027-01-12T13:00:01Z ===")
        b2_nets = {s.label: s.net_poisha for s in results["B2"].seats if s.label in ("C-3", "C-4")}
        ref_tot, ref_rate, ref_tier, ref_each = calculate_refund(
            b2_nets, event_start, _parse("2027-01-12T13:00:01Z"), [RefundTier(72, 9000), RefundTier(24, 5000), RefundTier(0, 0)]
        )
        print(f"Tier: {ref_tier} (rate={ref_rate/100:.0f}%)")
        for lbl, amt in ref_each.items():
            print(f"  {lbl}: net={_fmt(b2_nets[lbl])} -> refund={_fmt(amt)}")
        print(f"Total refund = {_fmt(ref_tot)} BDT")

        print("\n=== Q5: Occupancy per section after Q4 ===")
        sold_after = {"VIP": 2 + 6, "GOLD": 4 - 2 + 3, "SILVER": 3 + 3 + 1}
        cap = {"VIP": 20, "GOLD": 48, "SILVER": 90}
        for sec in ("VIP", "GOLD", "SILVER"):
            print(f"  {sec}: {sold_after[sec]}/{cap[sec]} = {sold_after[sec]/cap[sec]*100:.2f}%")

        print("\n=== Q6: Minimum sold seats blocking all single seats (Row C, 12 seats, plain rule) ===")
        min_sold, layout = _min_single_seats_before_deadlock(12)
        visual = "".join("X" if i in layout else "." for i in range(1, 13))
        print(f"Min sold = {min_sold} | Sold seats = {[f'C-{i}' for i in layout]} | Pattern = {visual}")

        print("\n=== Q7: Appendix C second example signature ===")
        raw2 = b'{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}'
        sig2 = sign_webhook(raw2, 1798700300, secret="whsec_fullstack_test")
        print(f"X-Signature: {sig2}")
