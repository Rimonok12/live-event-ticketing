"""Pure seat-hold validation engine (max seats, single event, availability, lonely seat)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Mapping


@dataclass(frozen=True)
class RowSeat:
    seat_id: int
    label: str
    number: int
    row_label: str
    event_id: int


@dataclass(frozen=True)
class RuleViolation:
    rule_id: str
    seats: list[str]
    message: str

    def to_dict(self) -> dict:
        return {
            "rule_id": self.rule_id,
            "seats": self.seats,
            "message": self.message,
        }


def _contiguous_free_segments(numbers: list[int], occupied: set[int]) -> list[list[int]]:
    segments: list[list[int]] = []
    cur: list[int] = []
    for n in numbers:
        if n not in occupied:
            cur.append(n)
        else:
            if cur:
                segments.append(cur)
                cur = []
    if cur:
        segments.append(cur)
    return segments


def _lonely_seats_in_row(numbers: list[int], occupied: set[int]) -> set[int]:
    """Seats that are free and have both left & right neighbors taken or wall."""
    lonely: set[int] = set()
    for seg in _contiguous_free_segments(numbers, occupied):
        if len(seg) == 1:
            lonely.add(seg[0])
    return lonely


def _segment_of(segments: list[list[int]], number: int) -> list[int]:
    for seg in segments:
        if number in seg:
            return seg
    return []


def validate_seat_selection(
    selected: Iterable[RowSeat],
    rows_seats: Mapping[str, list[RowSeat]],
    occupied_seat_ids: set[int],
    max_seats: int = 6,
    allow_splitting_final_pair: bool = True,
) -> tuple[list[RuleViolation], list[RuleViolation]]:
    """Validate selected seats and return (conflict_violations, rule_violations).

    - conflict_violations (HTTP 409): seats already sold or held by an active hold.
    - rule_violations (HTTP 400/422): max seats, single event, lonely seat.
    All violations are collected and returned at once.

    Decision D2 (allow_splitting_final_pair=True):
      If a free seat was part of a contiguous free segment of length 2 BEFORE the
      selection (the last two adjacent seats in that gap), taking 1 of them is
      allowed so the final pair never becomes permanently unbookable for solo buyers.
      Segments of length >= 3 remain strictly guarded by the lonely-seat rule.
    """
    selected_list = list(selected)
    conflicts: list[RuleViolation] = []
    violations: list[RuleViolation] = []

    if not selected_list:
        violations.append(
            RuleViolation(
                rule_id="EMPTY_SELECTION",
                seats=[],
                message="Select at least one seat to hold.",
            )
        )
        return conflicts, violations

    event_ids = {s.event_id for s in selected_list}
    if len(event_ids) > 1:
        violations.append(
            RuleViolation(
                rule_id="SINGLE_EVENT",
                seats=[s.label for s in selected_list],
                message="All seats in a booking must belong to the same event.",
            )
        )

    if len(selected_list) > max_seats:
        violations.append(
            RuleViolation(
                rule_id="MAX_SEATS",
                seats=[s.label for s in selected_list],
                message=f"A booking can include at most {max_seats} seats.",
            )
        )

    taken = sorted(
        (s for s in selected_list if s.seat_id in occupied_seat_ids),
        key=lambda s: (s.row_label, s.number),
    )
    if taken:
        labels = [s.label for s in taken]
        conflicts.append(
            RuleViolation(
                rule_id="SEAT_TAKEN",
                seats=labels,
                message=f"These seats are already taken: {', '.join(labels)}.",
            )
        )

    selected_by_row: dict[str, set[int]] = {}
    for s in selected_list:
        selected_by_row.setdefault(s.row_label, set()).add(s.number)

    new_lonely_labels: list[str] = []
    for row_label in sorted(selected_by_row.keys()):
        row_items = sorted(rows_seats.get(row_label, []), key=lambda s: s.number)
        if not row_items:
            continue
        num_to_label = {s.number: s.label for s in row_items}
        numbers = [s.number for s in row_items]
        occ_before = {s.number for s in row_items if s.seat_id in occupied_seat_ids}
        occ_after = occ_before | selected_by_row[row_label]

        before_segs = _contiguous_free_segments(numbers, occ_before)
        already_lonely = _lonely_seats_in_row(numbers, occ_before)
        after_lonely = _lonely_seats_in_row(numbers, occ_after)

        for n in sorted(after_lonely - already_lonely):
            if allow_splitting_final_pair and len(_segment_of(before_segs, n)) == 2:
                continue
            new_lonely_labels.append(num_to_label[n])

    if new_lonely_labels:
        joined = ", ".join(new_lonely_labels)
        violations.append(
            RuleViolation(
                rule_id="LONELY_SEAT",
                seats=new_lonely_labels,
                message=f"This selection leaves a single empty seat: {joined}.",
            )
        )

    return conflicts, violations
