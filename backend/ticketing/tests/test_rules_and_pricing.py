"""TC-01..TC-04 and TC-08..TC-13 + D2 + Appendix C HMAC example."""

from datetime import datetime, timezone

import pytest

from ticketing import clock
from ticketing.gateway import sign_webhook
from ticketing.models import Seat
from ticketing.pricing import SeatInput, calculate_refund, price_booking
from ticketing.rules import RowSeat, validate_seat_selection
from ticketing.services import (
    HoldRuleError,
    _event_fee_config,
    _event_promotions,
    _event_refund_tiers,
    create_hold,
)


def _bst(y, m, d, H=0, M=0, S=0):
    return datetime(y, m, d, H, M, S, tzinfo=clock.DHAKA_TZ).astimezone(timezone.utc)


def _row_map(event, row_labels):
    out = {}
    for rl in row_labels:
        seats = list(Seat.objects.select_related("row").filter(event=event, row__label=rl).order_by("number"))
        out[rl] = [RowSeat(s.id, s.label, s.number, rl, event.id) for s in seats]
    return out


def _seat_inputs(event, labels):
    seats = list(Seat.objects.select_related("row", "section").filter(event=event, label__in=labels))
    by_label = {s.label: s for s in seats}
    return [
        SeatInput(
            seat_id=by_label[lbl].id,
            label=lbl,
            row_label=by_label[lbl].row.label,
            seat_number=by_label[lbl].number,
            section_code=by_label[lbl].section.code,
            price_poisha=by_label[lbl].section.price_poisha,
        )
        for lbl in labels
    ]


@pytest.mark.django_db
def test_tc01_hold_seven_seats_blocked(concert, customer):
    with clock.freeze_clock(_bst(2026, 12, 31, 12)):
        with pytest.raises(HoldRuleError) as exc:
            create_hold(
                user=customer,
                event=concert,
                seat_refs=[f"G-{i}" for i in range(1, 8)],
                idempotency_key="tc01",
            )
    rule_ids = [v.rule_id for v in exc.value.violations]
    assert "MAX_SEATS" in rule_ids


@pytest.mark.django_db
def test_tc02_lonely_seat_rule(concert):
    rows_map = _row_map(concert, ["C"])
    by_lbl = {s.label: s for s in rows_map["C"]}
    occ = {by_lbl[f"C-{i}"].seat_id for i in (1, 2, 3, 4)}

    _, v1 = validate_seat_selection([by_lbl["C-6"], by_lbl["C-7"]], rows_map, occ)
    assert any(v.rule_id == "LONELY_SEAT" and "C-5" in v.seats for v in v1)

    c2, v2 = validate_seat_selection([by_lbl["C-5"], by_lbl["C-6"]], rows_map, occ)
    assert not c2 and not v2


@pytest.mark.django_db
def test_tc03_multiple_lonely_seats_listed(concert):
    rows_map = _row_map(concert, ["D"])
    by_lbl = {s.label: s for s in rows_map["D"]}
    _, violations = validate_seat_selection(
        [by_lbl["D-2"], by_lbl["D-3"], by_lbl["D-5"]], rows_map, set()
    )
    lonely = [v for v in violations if v.rule_id == "LONELY_SEAT"]
    assert len(lonely) == 1
    assert set(lonely[0].seats) == {"D-1", "D-4"}


@pytest.mark.django_db
def test_tc04_already_lonely_seat_allowed(concert):
    rows_map = _row_map(concert, ["F"])
    by_lbl = {s.label: s for s in rows_map["F"]}
    occ = {by_lbl["F-1"].seat_id, by_lbl["F-3"].seat_id}
    c, v = validate_seat_selection([by_lbl["F-2"]], rows_map, occ)
    assert not c and not v


@pytest.mark.django_db
def test_d2_final_pair_split_allowed(concert):
    rows_map = _row_map(concert, ["A"])
    by_lbl = {s.label: s for s in rows_map["A"]}
    occ = {by_lbl[f"A-{i}"].seat_id for i in range(1, 9)}  # only A-9, A-10 left
    c_allow, v_allow = validate_seat_selection([by_lbl["A-9"]], rows_map, occ, allow_splitting_final_pair=True)
    assert not c_allow and not v_allow
    _, v_plain = validate_seat_selection([by_lbl["A-9"]], rows_map, occ, allow_splitting_final_pair=False)
    assert any(v.rule_id == "LONELY_SEAT" and "A-10" in v.seats for v in v_plain)


@pytest.mark.django_db
def test_tc08_and_tc12_pricing_and_net_split(concert):
    seats = _seat_inputs(concert, ["C-1", "C-2", "G-1", "G-2", "G-3"])
    b = price_booking(seats, _event_promotions(concert), "STAGE15", _bst(2026, 12, 31, 23, 59, 59), _event_fee_config(concert))
    assert b.early_bird_poisha == 99900
    assert b.subtotal_poisha == 732600
    assert b.coupon_discount_poisha == 60000
    assert b.group_discount_poisha == 58608
    assert b.discount_poisha == 60000
    assert b.service_fee_poisha == 15000
    assert b.vat_poisha == 34380
    assert b.payable_bdt == 7220

    nets = {s.label: s.net_poisha for s in b.seats}
    assert nets == {
        "C-1": 181783,
        "C-2": 181784,
        "G-1": 103011,
        "G-2": 103011,
        "G-3": 103011,
    }
    assert sum(nets.values()) == 672600


@pytest.mark.django_db
def test_tc09_after_early_bird_cutoff(concert):
    seats = _seat_inputs(concert, ["C-1", "C-2", "G-1", "G-2", "G-3"])
    b = price_booking(seats, _event_promotions(concert), "STAGE15", _bst(2027, 1, 1, 0, 0, 0), _event_fee_config(concert))
    assert b.early_bird_poisha == 0
    assert b.subtotal_poisha == 832500
    assert b.discount_poisha == 66600
    assert b.discount_code == "P2"
    assert b.service_fee_poisha == 15000
    assert b.vat_poisha == 39045
    assert b.payable_bdt == 8199


@pytest.mark.django_db
def test_tc10_vip_group_discount(concert):
    seats = _seat_inputs(concert, [f"A-{i}" for i in range(1, 7)])
    b = price_booking(seats, _event_promotions(concert), "STAGE15", _bst(2027, 1, 1, 0, 0, 0), _event_fee_config(concert))
    assert b.discount_poisha == 168000
    assert b.vat_poisha == 97350
    assert b.payable_bdt == 20444


@pytest.mark.django_db
def test_tc11_coupon_min_subtotal_not_met(concert):
    seats = _seat_inputs(concert, [f"H-{i}" for i in range(1, 5)])
    b = price_booking(seats, _event_promotions(concert), "STAGE15", _bst(2026, 12, 31, 23, 59, 59), _event_fee_config(concert))
    assert b.subtotal_poisha == 448800
    assert b.coupon_discount_poisha == 0
    assert b.coupon_rejected_reason is not None
    assert b.discount_poisha == 35904
    assert b.service_fee_poisha == 10322
    assert b.vat_poisha == 21161
    assert b.payable_bdt == 4444


@pytest.mark.django_db
def test_tc13_refund_tiers_exact_second(concert):
    seats = _seat_inputs(concert, ["C-1", "C-2", "G-1", "G-2", "G-3"])
    b = price_booking(seats, _event_promotions(concert), "STAGE15", _bst(2026, 12, 31, 23, 59, 59), _event_fee_config(concert))
    nets = {s.label: s.net_poisha for s in b.seats if s.label in ("C-1", "G-3")}
    tiers = _event_refund_tiers(concert)

    tot_72, _, _, each_72 = calculate_refund(nets, concert.starts_at, _bst(2027, 1, 12, 19, 0, 0), tiers)
    assert each_72 == {"C-1": 163605, "G-3": 92710}
    assert tot_72 == 256315

    tot_50, _, _, each_50 = calculate_refund(nets, concert.starts_at, _bst(2027, 1, 12, 19, 0, 1), tiers)
    assert each_50 == {"C-1": 90892, "G-3": 51506}
    assert tot_50 == 142398


def test_appendix_c_hmac_vectors():
    raw1 = b'{"event_id":"evt_1001","type":"payment.succeeded","payment_ref":"PAY-1001","amount":7220}'
    assert sign_webhook(raw1, 1798700000, secret="whsec_fullstack_test") == (
        "80b3d49b457bfe360e0575fcdb493bc3e406db312494266eddb9018c71d6d7d4"
    )
    raw2 = b'{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}'
    assert len(sign_webhook(raw2, 1798700300, secret="whsec_fullstack_test")) == 64
