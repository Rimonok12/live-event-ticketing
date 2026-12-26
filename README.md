# Live Event Ticketing Platform

Full-stack ticketing system built with **Django 5 / DRF / Channels / PostgreSQL 16 / Redis / RQ** and **Next.js 15 / React 19 / TypeScript (strict)**.

Features atomic seat holds (8-minute expiry, lonely-seat rule, ordered row locks + partial unique indexes, `Idempotency-Key`), pure integer-poisha pricing and tiered refunds, HMAC-SHA256 verified payment webhooks with a fake gateway simulator, live WebSocket seat updates with sequence-gap catch-up, session-based role access control, and fast organizer analytics benchmarked on **200,000 paid bookings**.

## Live Demo

- **Web App (Vercel):** https://live-event-ticketing-self.vercel.app
- **API & WebSockets (Render):** https://live-ticketing-api.onrender.com/api/health
- **CI (GitHub Actions):** https://github.com/Rimonok12/live-event-ticketing/actions
- **Demo Accounts:**
  - Customer: `customer@demo.local` / `demo1234`
  - Organizer: `organizer@demo.local` / `demo1234`

> The Render free-tier API sleeps after 15 minutes of inactivity, so the very first request may take 30–45 seconds to wake up.

---

## Quick Start (Docker Compose)

```bash
docker compose up --build
```

Services started:
- **Web (Next.js):** `http://localhost:3000`
- **API & WebSockets (Daphne):** `http://localhost:8000` (`GET /api/health`, `POST /webhooks/payment`)
- **Worker (RQ):** background ticket issuance & delayed webhook jobs
- **PostgreSQL 16:** `localhost:5432`
- **Redis 7:** `localhost:6379`

Seeded demo data runs automatically on API startup (`python manage.py seed_demo`).

> **Environment note:** Docker is not installed on the development machine used to build this repo, so full runtime verification used native Homebrew **PostgreSQL 16.15** and **Redis 8.10.2** alongside `backend/.venv` and `frontend`. The `docker-compose.yml` and Dockerfiles follow standard multi-stage patterns and match the exact service commands verified natively.

---

## Local Setup (Without Docker)

```bash
# 1. Database & Redis (macOS Homebrew example)
brew services start postgresql@16
brew services start redis
createdb ticketing

# 2. Backend
cd backend
uv venv --python 3.12 .venv
source .venv/bin/activate
uv pip install "Django>=5.1,<5.2" "djangorestframework>=3.15" "django-cors-headers>=4.4" \
  "channels>=4.1" "channels-redis>=4.2" "daphne>=4.1" "psycopg[binary]>=3.2" \
  "redis>=5.0" "rq>=1.16" "whitenoise>=6.7" "pytest>=8.3" "pytest-django>=4.9" "ruff>=0.6"

python manage.py migrate
python manage.py seed_demo
python manage.py seed_big_data        # optional: loads 200,000 paid bookings for organizer benchmark

# Terminal A — API + WebSocket server
daphne -b 127.0.0.1 -p 8000 config.asgi:application

# Terminal B — Background worker
python run_worker.py

# Terminal C — Frontend
cd ../frontend
npm install
npm run dev                          # http://localhost:3000
```

### One-command test & build runner

```bash
./run-tests.sh
```

Runs `ruff check`, full `pytest` suite against real PostgreSQL (including parallel thread tests `TC-05`, `TC-06`, `TC-07`, and `TC-16`), `tsc --noEmit`, and `next build`.

To print answers Q1–Q7 straight from the engine:

```bash
cd backend && .venv/bin/python manage.py print_answers
```

---

## Seeded Test Accounts

| Role | Email | Password |
| --- | --- | --- |
| Customer | `customer@demo.local` | `demo1234` |
| Customer 2 | `customer2@demo.local` | `demo1234` |
| Organizer | `organizer@demo.local` | `demo1234` |

Environment variable names live in [`.env.example`](.env.example) (names only, no secrets).

---

## Architecture

```mermaid
flowchart LR
    Browser["Next.js 15 Client (REST + WS)"] -->|HTTP Cookies + CSRF| API["Django 5 / DRF / Daphne ASGI"]
    Browser <-->|WebSocket seq catch-up| API
    API -->|Ordered row locks + unique indexes| PG[("PostgreSQL 16")]
    API -->|Channel layer + rate limit| Redis[("Redis 7")]
    API -->|Enqueue ticket jobs| Redis
    Worker["RQ Worker"] -->|Dequeue jobs| Redis
    Worker -->|Idempotent tickets| PG
    Gateway["Fake Payment Gateway"] -->|Signed HMAC-SHA256 webhook| API
```

---

## Database Schema, Constraints & Indexes

All venue sections, rows, seats, prices, booking limits, promotions, fee caps, and refund tiers live in PostgreSQL (`ticketing/models.py`). Zero section names, prices, or limits are hardcoded in engine or UI code.

Key tables and guarantees:
- **`Event` / `Section` / `Row` / `Seat`:** event configuration, pricing in integer poisha, monotonic `seat_version` sequence for WebSocket sync.
- **`Hold` / `HoldSeat`:**
  - `uniq_hold_idempotency_per_user_event` — unique `(user, event, idempotency_key)` for safe retries (`TC-15`).
  - `uniq_active_hold_per_seat` — partial unique index on `seat_id WHERE is_active = true`.
- **`Booking` / `BookingSeat`:**
  - `uniq_sold_seat` — partial unique index on `seat_id WHERE status = 'SOLD'`.
  - `idx_booking_paid_ev_day` — covering partial index `(event_id, business_day) INCLUDE (payable_poisha, refunded_poisha)` for fast `Asia/Dhaka` revenue queries.
  - `idx_booking_ev_st_cr`, `idx_booking_user_cr`, `idx_bseat_sec_status` — dashboard filtering and section occupancy.
- **`Payment` / `WebhookEvent` / `Ticket` / `RefundRecord`:**
  - `WebhookEvent` is append-only with unique `event_id` for replay and duplicate safety (`TC-16`, `TC-17`, `TC-19`).
  - `Ticket` enforces uniqueness on `booking_seat_id` so retried worker runs create exactly one ticket per seat.
- **`SeatChangeLog`:** monotonic `(event, seq)` log supporting WebSocket delta catch-up (`D6`).

---

## Authentication Choice

I chose **Django database-backed sessions** with `HttpOnly`, `SameSite=Lax` cookies and CSRF protection (`X-CSRFToken` from `csrftoken` cookie) instead of storing JWTs in `localStorage`.
- `HttpOnly` prevents JavaScript/XSS code from reading or exfiltrating session tokens.
- Server-side sessions revoke immediately on sign-out without needing a token blocklist.
- Django Channels (`AuthMiddlewareStack`) authenticates WebSocket handshakes using the exact same session cookie as REST.

---

## Screenshots (D5)

- Desktop seat map: [`docs/screenshots/seatmap-desktop.png`](docs/screenshots/seatmap-desktop.png)
- Mobile seat map (`360px`): [`docs/screenshots/seatmap-mobile.png`](docs/screenshots/seatmap-mobile.png)

---

## Required Documents

- [`DECISIONS.md`](DECISIONS.md) — checkpoints C1–C4 and decisions D1–D7
- [`ANSWERS.md`](ANSWERS.md) — Q1–Q7 computed directly from the engine
- [`PERFORMANCE.md`](PERFORMANCE.md) — `EXPLAIN ANALYZE` before/after on 200,000 paid bookings
- [`REVIEW.md`](REVIEW.md) — 14 concrete issues found in Appendix D

---

## Trade-offs, Unfinished Items & Time Spent

- **Trade-offs:**
  - Ordering locks at `Row` granularity guarantees zero deadlocks and prevents the concurrent lonely-seat race (`C1`), at the cost of lower write concurrency within the same physical row. For normal concert rows (10–20 seats), row transactions hold locks for only a few milliseconds.
  - Pre-aggregating `business_day` inside a CTE executes in `12.5 ms` on 200K rows (`PERFORMANCE.md`); at tens of millions of rows a materialized daily rollup table would be preferred.
- **Unfinished / Optional items:**
  - Waiting list bonus feature (not built; core parts A–G, CI workflow, and live demo prioritized).
  - Docker Compose runtime boot was not executed on this machine because Docker CLI is absent here; all tests and live browser checks ran on native PostgreSQL 16 + Redis 8 and Ubuntu CI.
- **Actual hours spent:** ~9 hours across schema/concurrency engine, pricing/refunds, webhooks/worker, Next.js UI/accessibility, 200K benchmark, testing, and documentation.
