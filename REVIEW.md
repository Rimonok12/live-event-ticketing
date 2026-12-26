# Code Review — Appendix D

The review below lists **14 concrete correctness, concurrency, security, and performance bugs** in Appendix D, ordered from most severe to least severe. Style issues are excluded.

---

### 1. Missing authentication & caller-supplied `user_id` (Critical — Security)
- **Line:** `user = User.objects.get(id=request.data["user_id"])` (`create_hold`)
- **What goes wrong:** Any anonymous caller can pass `{"user_id": 1}` to impersonate another customer, lock up seats under someone else's account, or trigger rate/fraud actions against them.
- **Fix:** Require authentication (`@permission_classes([IsAuthenticated])`) and always derive the user from `request.user`. Never read `user_id` from request data.

### 2. SQL injection in `sales_report` (Critical — Security)
- **Line:** `cur.execute(f"SELECT id FROM booking WHERE event_id = {event_id} AND created_at::date = '{day}'")`
- **What goes wrong:** String interpolation passes raw user input straight into SQL. A request like `?date=' OR '1'='1` dumps bookings from every event, or a stacked query can exfiltrate/destroy data.
- **Fix:** Always use parameterized queries (`cur.execute("... WHERE event_id = %s AND business_day = %s", [event_id, day])`) or Django ORM filters after validating `day` with `date.fromisoformat`.

### 3. Double-sale race condition & missing transaction (Critical — Concurrency)
- **Lines:** `if Hold.objects.filter(...).exists(): ... Hold.objects.create(...)` (`create_hold`)
- **What goes wrong:** There is no `transaction.atomic()`, no row lock, and no database uniqueness constraint. Two concurrent requests for seat `C-1` both see `.exists() == False` and both create active holds — double-holding or double-selling the same seat.
- **Fix:** Wrap the hold inside `transaction.atomic()`, lock affected `Row` rows ordered by `id` (`select_for_update().order_by("id")`), and enforce PostgreSQL partial unique indexes on active holds and sold seats.

### 4. Partial holds committed on conflict & missing rule checks (High — Correctness)
- **Lines:** `for seat in seats: ... Hold.objects.create(...)` (`create_hold`)
- **What goes wrong:** If a request asks for `[C-1, C-2]` and `C-2` is taken, `C-1` is already committed and broadcast as `HELD` before returning `{"error": "Seat taken"}` with HTTP `200`! It also skips the 6-seat limit, same-event check, lonely-seat rule, and `Idempotency-Key`.
- **Fix:** Validate all seats and business rules atomically before creating any rows, return HTTP `409` listing every conflicting seat on conflict, and roll back completely if any seat fails.

### 5. Webhook signature verified against re-serialized JSON instead of raw bytes (Critical — Security)
- **Line:** `expected = hmac.new(SECRET, json.dumps(body).encode(), hashlib.sha256).hexdigest()` (`payment_webhook`)
- **What goes wrong:** `json.dumps(body)` reformats whitespace and key order differently from the sender's raw request body, causing valid webhooks to fail while allowing non-canonical payloads. Worse, it omits the `{timestamp}.` prefix entirely and does not validate `X-Timestamp`.
- **Fix:** Compute HMAC over `f"{timestamp}.".encode() + request.body` (the exact raw bytes) and verify `X-Timestamp` is within ±5 minutes of server time.

### 6. Non-constant-time signature comparison & replay window missing (High — Security)
- **Line:** `if expected == request.headers["X-Signature"]:` (`payment_webhook`)
- **What goes wrong:** `==` is vulnerable to timing side-channel attacks, and missing `X-Signature` raises an unhandled `KeyError` (500). With no timestamp window check, an attacker who intercepts a signed webhook can replay it indefinitely.
- **Fix:** Use `request.headers.get("X-Signature", "")`, compare with `hmac.compare_digest(expected, provided)`, reject stale timestamps (`> 300s`), and return HTTP `401`/`400` without mutating state.

### 7. Webhook silently returns `200 ok` on invalid signature and skips amount check (High — Security / Correctness)
- **Lines:** `if expected == ...: ... return HttpResponse("ok")` (`payment_webhook`)
- **What goes wrong:** Invalid signatures return `200 ok` instead of rejecting, hiding attacks and misconfigurations. Valid webhooks never check whether `body["amount"]` equals `booking.payable_bdt`, so a manipulated or misconfigured gateway paying `1 BDT` marks a `7,220 BDT` booking as `PAID`.
- **Fix:** Reject bad signatures with `401`/`400`. Compare `body["amount"] == booking.payable_bdt`; on mismatch mark `AMOUNT_MISMATCH` and surface an alert for the organizer.

### 8. Duplicate, out-of-order, and late webhooks corrupt booking state (High — Concurrency / Correctness)
- **Lines:** `booking.status = "PAID" if body["type"] == "payment.succeeded" else "FAILED"; booking.save()`
- **What goes wrong:** There is no lock, no `event_id` deduplication log, and no state machine. If a delayed `payment.failed` arrives after `payment.succeeded`, the booking silently flips back to `FAILED` while tickets were already emailed. If `payment.succeeded` arrives twice, tickets are emailed twice.
- **Fix:** Persist every webhook inside an append-only `WebhookEvent` table with unique `event_id`, lock the booking with `select_for_update()`, enforce allowed transitions (`PAID` cannot revert to `FAILED`), and issue tickets once via an idempotent job.

### 9. Wrong authorization & missing organizer check on `sales_report` (High — Security)
- **Line:** `def sales_report(request, event_id):`
- **What goes wrong:** Any signed-in customer (or anonymous visitor) can fetch any event's sales report and leak every buyer's email address and spending.
- **Fix:** Enforce authentication, verify `request.user.role == ORGANIZER` (else return `403`), and check that the event belongs to `request.user` (else return `404`).

### 10. Floating-point money math & hardcoded 5% tax ignoring rules (High — Correctness)
- **Lines:** `total = sum(float(s.section.price) for s in seats); return Response({"total": round(total * 1.05, 2)})`
- **What goes wrong:** Uses binary floats instead of integer poisha, hardcodes `1.05`, and completely omits early bird, group/coupon discounts, service fee clamping, per-seat net rounding, and whole-BDT payable rounding.
- **Fix:** Move all calculations into a pure integer-poisha engine driven by database promotion/fee records, rounding each percentage step half-up to a poisha and only the final payable to whole BDT.

### 11. Naive `datetime.now()` and UTC/local date mismatch (Medium — Correctness)
- **Lines:** `expires_at__gt=datetime.now()`, `AND created_at::date = '{day}'`
- **What goes wrong:** `datetime.now()` uses the server OS's local naive clock instead of timezone-aware UTC, breaking comparisons and making tests unable to control time. Casting `created_at::date` groups by PostgreSQL session timezone (typically UTC), putting bookings made between `00:00` and `05:59 BST` on the previous business day.
- **Fix:** Use a single injected UTC clock function (`clock.now()`) and store/filter `business_day` explicitly in `Asia/Dhaka`.

### 12. WebSocket broadcast & email sent inside uncommitted write path (Medium — Reliability)
- **Lines:** `broadcast_seat(event_id, seat.id, "HELD")`, `send_ticket_email(booking)`
- **What goes wrong:** Broadcasting inside the loop tells other clients a seat is held before the transaction commits (and even if the request later fails). Calling `send_ticket_email(booking)` synchronously inside the webhook handler slows responses, risks gateway timeouts/retries, and crashes the webhook if SMTP is temporarily down.
- **Fix:** Publish seat updates inside `transaction.on_commit(...)` and push ticket issuance / email sending to an idempotent Redis/RQ background worker.

### 13. Severe N+1 query storm in `sales_report` (High — Performance)
- **Lines:** `for booking in Booking.objects.filter(id__in=ids): rows.append({"customer": booking.user.email, "seats": [s.seat.label for s in booking.seats.all()], ...})`
- **What goes wrong:** On a busy day with 5,000 bookings, this runs `1 + 5,000 + 5,000 = 10,001` SQL queries, blowing well past the 300 ms budget and exhausting database connections.
- **Fix:** Use `select_related("user")`, `prefetch_related("booking_seats")`, or a single SQL aggregation/join query with pagination so query count stays constant regardless of row count.

### 14. Missing `event_id` validation when looking up seats (Medium — Correctness)
- **Line:** `seats = Seat.objects.filter(id__in=request.data["seats"])`
- **What goes wrong:** `event_id` is completely ignored in the query. A caller can POST to `/events/1/holds` with seat IDs belonging to event 2 (or mix seats from two different events in one booking).
- **Fix:** Filter seats with `event_id=event_id`, verify every requested ID exists, and reject cross-event selections atomically.
