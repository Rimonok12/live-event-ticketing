"""Background jobs processed by RQ worker over Redis."""

from __future__ import annotations

from datetime import timedelta

import redis
from django.conf import settings
from rq import Queue


def get_queue() -> Queue:
    conn = redis.from_url(settings.REDIS_URL)
    return Queue(settings.RQ_QUEUE_NAME, connection=conn)


def job_issue_tickets(booking_id: int) -> int:
    from .services import issue_tickets_for_booking

    return issue_tickets_for_booking(booking_id)


def job_deliver_webhook(event_id: str, event_type: str, payment_ref: str, amount_bdt: int) -> list[dict]:
    from .gateway import deliver_with_retries

    return deliver_with_retries(
        event_id=event_id,
        event_type=event_type,
        payment_ref=payment_ref,
        amount_bdt=amount_bdt,
        target_url=None,
        max_attempts=5,
        base_delay_seconds=1.0,
    )


def enqueue_issue_tickets(booking_id: int) -> None:
    q = get_queue()
    q.enqueue(job_issue_tickets, booking_id, job_id=f"issue-tickets-{booking_id}", retry=None)


def enqueue_delayed_webhook(
    event_id: str,
    event_type: str,
    payment_ref: str,
    amount_bdt: int,
    delay_seconds: int = 540,
) -> None:
    q = get_queue()
    q.enqueue_in(
        timedelta(seconds=delay_seconds),
        job_deliver_webhook,
        event_id,
        event_type,
        payment_ref,
        amount_bdt,
    )
