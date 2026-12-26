"""Fake payment gateway (Appendix C).

Produces exact compact JSON webhooks signed with hex HMAC-SHA256 over
"{timestamp}.{raw_body}" using the shared secret, and supports retries
(up to 5x with growing delays) keeping the same event_id and re-signing
each retry with a fresh timestamp.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
import urllib.error
import urllib.request

from django.conf import settings

from . import clock
from .services import process_payment_webhook


def build_webhook_payload(event_id: str, event_type: str, payment_ref: str, amount_bdt: int) -> bytes:
    """Serialize compact single-line JSON without trailing newline (Appendix C)."""
    return json.dumps(
        {
            "event_id": event_id,
            "type": event_type,
            "payment_ref": payment_ref,
            "amount": int(amount_bdt),
        },
        separators=(",", ":"),
    ).encode("utf-8")


def sign_webhook(raw_body: bytes, timestamp: int | str, secret: str | None = None) -> str:
    sec = (secret or settings.PAYMENT_WEBHOOK_SECRET).encode("utf-8")
    msg = f"{timestamp}.".encode("utf-8") + raw_body
    return hmac.new(sec, msg, hashlib.sha256).hexdigest()


def deliver_webhook_once(
    *,
    event_id: str,
    event_type: str,
    payment_ref: str,
    amount_bdt: int,
    target_url: str | None = None,
    timestamp_override: int | None = None,
    direct_fallback: bool = True,
) -> tuple[int, dict]:
    """Send a signed webhook HTTP POST; falls back to in-process handler for self-hosted/test flows."""
    raw = build_webhook_payload(event_id, event_type, payment_ref, amount_bdt)
    ts = int(timestamp_override if timestamp_override is not None else clock.now().timestamp())
    sig = sign_webhook(raw, ts)

    if direct_fallback and not target_url:
        return process_payment_webhook(
            raw_body=raw,
            timestamp_header=str(ts),
            signature_header=sig,
        )

    url = target_url or settings.WEBHOOK_TARGET_URL
    req = urllib.request.Request(
        url,
        data=raw,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Timestamp": str(ts),
            "X-Signature": sig,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(body)
        except Exception:
            return exc.code, {"error": body[:200]}


def deliver_with_retries(
    *,
    event_id: str,
    event_type: str,
    payment_ref: str,
    amount_bdt: int,
    target_url: str | None = None,
    max_attempts: int = 5,
    base_delay_seconds: float = 0.0,
) -> list[dict]:
    """Retry up to 5 times with growing delays, re-signing each attempt with a new timestamp."""
    attempts: list[dict] = []
    for i in range(max_attempts):
        status, data = deliver_webhook_once(
            event_id=event_id,
            event_type=event_type,
            payment_ref=payment_ref,
            amount_bdt=amount_bdt,
            target_url=target_url,
            direct_fallback=target_url is None,
        )
        attempts.append({"attempt": i + 1, "status": status, "response": data})
        if 200 <= status < 300:
            break
        if base_delay_seconds > 0 and i < max_attempts - 1:
            time.sleep(base_delay_seconds * (2**i))
    return attempts


def new_event_id() -> str:
    return f"evt_{secrets.token_hex(6)}"
