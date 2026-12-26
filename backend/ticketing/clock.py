"""Single server-clock abstraction.

Every time-sensitive rule (hold expiry, early bird cutoff, coupon validity,
webhook timestamp tolerance, refund tier, business day) reads from now().
Tests can override the clock cleanly via set_clock() / freeze_clock().
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

DHAKA_TZ = ZoneInfo("Asia/Dhaka")

_override_now: datetime | None = None


def now() -> datetime:
    """Return current UTC-aware server time (or the test override)."""
    if _override_now is not None:
        return _override_now
    return datetime.now(timezone.utc)


def to_dhaka(dt: datetime) -> datetime:
    """Convert any timezone-aware datetime to Asia/Dhaka."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(DHAKA_TZ)


def set_clock(dt: datetime | None) -> None:
    """Pin server clock to dt (UTC-normalized), or pass None to restore real clock."""
    global _override_now
    if dt is None:
        _override_now = None
        return
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    _override_now = dt.astimezone(timezone.utc)


@contextmanager
def freeze_clock(dt: datetime) -> Iterator[datetime]:
    """Context manager that pins server clock inside a block."""
    prev = _override_now
    set_clock(dt)
    try:
        yield now()
    finally:
        set_clock(prev)
