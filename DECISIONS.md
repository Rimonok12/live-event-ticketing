# Engineering Decisions and Checkpoints

This document answers checkpoints C1–C4 and documents design decisions D1–D7 for the Live Event Ticketing Platform.

---

## Checkpoints

### C1. Concurrent lonely-seat race on Row E
If you lock only the requested seats (`E-1, E-2` in transaction A and `E-4, E-5` in transaction B), the two lock sets do not overlap. Both transactions read Row E before either commits, both see `E-3` flanked by free neighbours (`E-2` and `E-4`), both pass the lonely-seat check, and both commit — leaving `E-3` stranded as a lonely seat. Instead, `create_hold` locks every `Row` row touched by the selection using `SELECT ... FROM ticketing_row WHERE id IN (...) ORDER BY id FOR UPDATE`. Because both transactions target Row E, PostgreSQL serializes them: the second transaction sees the committed hold on `E-1, E-2` and correctly blocks `E-4, E-5`.

### C2. Why floats are risky for money, and rounding TC-11 by hand
Binary floating-point numbers (IEEE-754) cannot represent many base-10 decimals exactly (for example, `0.1 + 0.2 = 0.30000000000000004`), so rounding at `.5` boundaries can drift down by a poisha and silently break accounting totals. Storing every value as integer poisha (`1 BDT = 100 poisha`) and using exact integer half-up division `(numerator * 2 + denominator) // (2 * denominator)` removes float drift completely.

Hand check for **TC-11** (`H-1, H-2, H-3, H-4`, SILVER at `1,275.00 BDT` = `127,500` poisha each, at `31 Dec 2026 23:59:59 BST`, coupon `STAGE15`):
- Gross: `4 × 127,500 = 510,000` poisha (`5,100.00 BDT`).
- Early bird (12% per seat): `127,500 × 1200 / 10000 = 15,300` poisha each → `61,200` total (`612.00 BDT`).
- Subtotal: `510,000 − 61,200 = 448,800` poisha (`4,488.00 BDT`). This is below the `5,000.00 BDT` minimum, so `STAGE15` is rejected.
- Group P2 (8%): `448,800 × 800 / 10000 = 35,904` poisha (`359.04 BDT`). After discount: `448,800 − 35,904 = 412,896` poisha (`4,128.96 BDT`).
- Service fee (2.5%): `412,896 × 250 / 10000 = 10,322.40` poisha → rounds half-up to **`10,322` poisha (`103.22 BDT`)**. (Within `[40.00, 150.00]`.)
- VAT base: `412,896 + 10,322 = 423,218` poisha. VAT (5%): `423,218 × 500 / 10000 = 21,160.90` poisha → rounds half-up to **`21,161` poisha (`211.61 BDT`)**.
- Exact payable: `423,218 + 21,161 = 444,379` poisha (`4,443.79 BDT`) → rounds half-up to whole BDT = **`4,444 BDT`**.

### C3. Server commits payment, then crashes before replying or queueing tickets
The gateway treats the missing HTTP response as a delivery failure and retries `POST /webhooks/payment` with growing delays, keeping the same `event_id` and signing again with a fresh `X-Timestamp`. Because the booking was already committed as `PAID`, the retry hits the append-only `WebhookEvent` uniqueness check on `event_id` (plus the booking status check), returns HTTP `200`, and does **not** double-charge or mutate the booking. The retry path also re-runs `enqueue_ticket_job(booking.id)` whenever a booking is `PAID` with missing tickets, and the ticket worker uses `get_or_create` with a unique constraint on `booking_seat_id`, so running it twice still produces exactly one ticket per seat. As a final safety net, a periodic sweep can enqueue ticket issuance for any `PAID` booking whose ticket count is below its sold seat count.

### C4. Why page 5,000 of a booking list is slow even with an index, and the fix
With `OFFSET 125000 LIMIT 25`, PostgreSQL still has to walk and discard all 125,025 preceding index entries before returning the 25 requested rows, so latency grows linearly with page depth. In `report_bookings` (`GET /api/organizer/events/<id>/reports/bookings`), I replaced offset pagination with keyset (cursor) pagination (`WHERE event_id = %s AND id < %s ORDER BY id DESC LIMIT 25`). The database jumps straight to the cursor in the primary-key B-tree and reads only 25 rows whether the caller is on page 1 or page 5,000. On 200,000 rows, this dropped query execution time from **40.907 ms** (`OFFSET 125000`) to **0.323 ms** (see `PERFORMANCE.md`).

---

## Decision Points

### D1. Guaranteeing no double sale in PostgreSQL
I used a **hybrid strategy**: ordered row locks (`SELECT ... FROM ticketing_row WHERE id IN (...) ORDER BY id FOR UPDATE`) inside `transaction.atomic()` **plus** two PostgreSQL partial unique indexes (`uniq_active_hold_per_seat` on `HoldSeat(seat) WHERE is_active = true` and `uniq_sold_seat` on `BookingSeat(seat) WHERE status = 'SOLD'`). Ordering the row lock IDs guarantees opposite-order requests like `[C-1, C-2, C-3]` and `[C-3, C-2, C-1]` never deadlock (`TC-07`). Locking whole rows solves the concurrent lonely-seat race (`C1` / `TC-06`). I rejected `SERIALIZABLE` isolation alone because under 50 concurrent requests on the same seats it triggers frequent `SerializationFailure` aborts that force heavy application retry loops and still require a clean conflict mapping for `409` responses.

### D2. Last two adjacent free seats and a single-seat buyer
I added a per-event boolean field `allow_splitting_final_pair` (default `True` in seeded data) and documented it in the rule engine. When a contiguous free segment has length **2** before the selection and the customer requests **1** seat from it, leaving 1 seat behind is allowed so the final pair is never permanently trapped unsold. All other newly created single free seats remain blocked, so **TC-02** (segment length 8), **TC-03** (segment length 12), and **TC-04** (already isolated seat) continue to pass exactly as specified. Making the toggle live on `Event` means an organizer can switch back to the strict rule without code changes.

### D3. Late payment arriving 1 minute after the hold expired
When a `payment.succeeded` webhook arrives after hold expiry, the handler locks the booking and affected `Row` records, then checks whether every seat in the booking is still free (neither sold nor actively held by someone else). If all seats are still free, it re-claims them, marks the booking `PAID`, issues tickets, and shows the customer a normal confirmed booking. If **any** seat was already held or sold to another buyer, the new owner keeps the seats, the late booking transitions to `NEEDS_REFUND` (never overwriting the other buyer), a `RefundRecord` is written for the full payable amount, and the customer sees a clear banner in **My Bookings** explaining that their payment was safely logged for a full refund.

### D4. Booking state machine and illegal transition enforcement
States: `PENDING_PAYMENT`, `PAYMENT_FAILED`, `EXPIRED`, `PAID`, `PARTIALLY_CANCELLED`, `CANCELLED`, `NEEDS_REFUND`, and `AMOUNT_MISMATCH`.
Allowed transitions live in `ALLOWED_BOOKING_TRANSITIONS` in `backend/ticketing/services.py`:
- `PENDING_PAYMENT` → `PAID`, `PAYMENT_FAILED`, `EXPIRED`, `NEEDS_REFUND`, `AMOUNT_MISMATCH`
- `PAYMENT_FAILED` → `PAID`, `EXPIRED`, `NEEDS_REFUND`, `AMOUNT_MISMATCH`
- `EXPIRED` → `PAID`, `NEEDS_REFUND`, `AMOUNT_MISMATCH`
- `PAID` → `PARTIALLY_CANCELLED`, `CANCELLED`
- `PARTIALLY_CANCELLED` → `PARTIALLY_CANCELLED`, `CANCELLED`
- `AMOUNT_MISMATCH` → `NEEDS_REFUND`
- `CANCELLED` and `NEEDS_REFUND` are terminal.

Every status update runs inside `transaction.atomic()` with `select_for_update(of=("self",))` and checks `can_transition(current, target)` before saving, so a late `payment.failed` after `payment.succeeded` (`TC-17`) is recorded in `WebhookEvent` and safely ignored without ever reverting a `PAID` booking.

### D5. Seat map UI design (mobile-first and accessible)
On a `360px` phone, trying to shrink 15-seat rows into one viewport produces untappable 18px squares. I put event context, live WebSocket status, and horizontally scrollable **section filter chips** (All / VIP / Gold / Silver with live prices and free counts from the DB) right at the top, followed by the compact legend and stage bar. Each section scrolls smoothly sideways while keeping crisp `36–40px` tap targets, row labels at both ends, and a sticky bottom action bar showing selected labels and live whole-BDT total. Seat state never relies on color alone: Available uses solid green border + number, Selected uses filled terracotta + checkmark, Held uses dashed amber border + diagonal hatch + lock icon, and Sold uses dotted border + `×` + strikethrough. One idea I tried and dropped was pinch-zooming a single giant SVG venue map — it made keyboard focus (`Tab` / arrow keys) unreliable and hid prices inside tiny labels on mobile. Screenshots live at `docs/screenshots/seatmap-desktop.png` and `docs/screenshots/seatmap-mobile.png`.

### D6. Detecting and recovering from 20 missed WebSocket messages
Every committed seat mutation increments a monotonic `Event.seat_version` integer and appends a row to `SeatChangeLog` with the same `seq`. Each browser tracks `seqRef.current`. Whenever a WebSocket frame arrives with `msg.seq > seqRef.current + 1` — or immediately after reconnect via `connection.ready` comparing the server's `seq` against the client's `since_seq` — the client sends `{ "type": "sync", "since_seq": lastSeq }` (and falls back to `GET /api/events/<id>/seats`). The server returns either a compact contiguous delta from `SeatChangeLog` or a full authoritative snapshot, bringing the seat map back into exact agreement without a page reload.

### D7. On-sale spike: 20,000 people open the seat map in one minute (write only)
The first bottleneck is **initial snapshot reads and WebSocket fan-out** hitting a single Django/Daphne process and PostgreSQL connection pool simultaneously. In order of impact, I would:
1. **Cache the public seat-map snapshot in Redis (or CDN/edge with 1s TTL + invalidation on commit)** and remove per-user state from the cached body so 20,000 initial page loads never touch PostgreSQL.
2. **Add PgBouncer** in transaction pooling mode in front of PostgreSQL and scale stateless Daphne/ASGI replicas horizontally behind a load balancer using Redis Pub/Sub (or a dedicated lightweight WS gateway in Go/Node).
3. **Coalesce seat-change broadcasts** (batch updates per event every ~150 ms) so one burst of holds sends 1 compact frame instead of 50 individual frames per client.
4. **Protect `POST /holds` with a virtual waiting room / rate-limited queue** and read replicas for organizer reports so heavy analytics never contend with checkout row locks.
