# Performance Analysis (200,000 Paid Bookings)

All plans below were measured on local **PostgreSQL 16.15** with **200,000 paid bookings** seeded into event `stadium-200k-bench` (`id=2`) using `python manage.py seed_big_data` (PostgreSQL `COPY`, loaded in `4.09s`).

Target: every report endpoint answers in **under 300 ms** with a constant number of SQL queries independent of row count.

---

## 1. Booking List Pagination — Page 5,000 (`OFFSET` vs Keyset Cursor)

### Before (`OFFSET 125000 LIMIT 25`)
```sql
EXPLAIN ANALYZE
SELECT id, payment_ref, status, payable_bdt
FROM ticketing_booking
WHERE event_id = 2
ORDER BY id DESC
OFFSET 125000 LIMIT 25;
```
```text
Limit  (cost=6810.28..6811.64 rows=25 width=35) (actual time=40.147..40.380 rows=25 loops=1)
  ->  Index Scan Backward using ticketing_booking_pkey on ticketing_booking  (cost=0.42..10896.53 rows=200006 width=35) (actual time=0.039..36.872 rows=125025 loops=1)
        Filter: (event_id = 2)
Planning Time: 4.175 ms
Execution Time: 40.907 ms
```

### After (Keyset cursor `id < 75000 LIMIT 25`)
```sql
EXPLAIN ANALYZE
SELECT id, payment_ref, status, payable_bdt
FROM ticketing_booking
WHERE event_id = 2 AND id < 75000
ORDER BY id DESC
LIMIT 25;
```
```text
Limit  (cost=0.42..1.85 rows=25 width=35) (actual time=0.313..0.318 rows=25 loops=1)
  ->  Index Scan Backward using ticketing_booking_pkey on ticketing_booking  (cost=0.42..4252.00 rows=74529 width=35) (actual time=0.313..0.316 rows=25 loops=1)
        Index Cond: (id < 75000)
        Filter: (event_id = 2)
Planning Time: 0.072 ms
Execution Time: 0.323 ms
```

**What changed:** Replaced `OFFSET` pagination with cursor pagination on `id` (`id < cursor ORDER BY id DESC LIMIT N`). Rows examined fell from **125,025** to **25**, and execution time dropped from **40.907 ms** to **0.323 ms** (**126× faster**). Latency now stays flat regardless of page depth.

---

## 2. Daily Revenue Report in `Asia/Dhaka` (Including Zero-Sale Days)

To avoid per-row timezone conversion in every query, `business_day` (`Asia/Dhaka` calendar date) is stored at write time and indexed via:
```sql
CREATE INDEX idx_booking_paid_ev_day
  ON ticketing_booking (event_id, business_day)
  INCLUDE (payable_poisha, refunded_poisha)
  WHERE status IN ('PAID', 'PARTIALLY_CANCELLED', 'CANCELLED');
```

### Before (naive `generate_series LEFT JOIN ticketing_booking` before grouping)
```sql
EXPLAIN ANALYZE
SELECT d::date AS day, COALESCE(SUM(b.payable_poisha), 0) AS rev, COUNT(b.id) AS cnt
FROM generate_series('2026-10-01'::date, '2026-12-25'::date, interval '1 day') AS d
LEFT JOIN ticketing_booking b
  ON b.event_id = 2
 AND b.business_day = d::date
 AND b.status IN ('PAID','PARTIALLY_CANCELLED','CANCELLED')
GROUP BY d::date
ORDER BY d::date;
```
```text
Sort  (cost=51057.11..51057.61 rows=200 width=44) (actual time=72.534..72.536 rows=86 loops=1)
  ->  HashAggregate  (cost=51046.47..51049.47 rows=200 width=44) (actual time=72.517..72.526 rows=86 loops=1)
        ->  Merge Right Join  (cost=60.26..43546.24 rows=1000030 width=20) (actual time=0.367..63.258 rows=166733 loops=1)
              ->  Index Scan using idx_booking_paid_ev_day on ticketing_booking b  (cost=0.42..22485.77 rows=200006 width=20) (actual time=0.010..38.399 rows=166671 loops=1)
                    Index Cond: (event_id = 2)
              ->  Sort  (cost=59.84..62.34 rows=1000 width=8) (actual time=0.356..3.932 rows=160068 loops=1)
Planning Time: 0.321 ms
Execution Time: 72.614 ms
```

### After (pre-aggregate CTE, then `LEFT JOIN` to `generate_series`)
```sql
EXPLAIN ANALYZE
WITH agg AS (
    SELECT business_day, SUM(payable_poisha)::bigint AS rev, COUNT(id)::bigint AS cnt
    FROM ticketing_booking
    WHERE event_id = 2
      AND business_day BETWEEN '2026-10-01'::date AND '2026-12-25'::date
      AND status IN ('PAID','PARTIALLY_CANCELLED','CANCELLED')
    GROUP BY business_day
)
SELECT d::date AS day, COALESCE(a.rev, 0) AS rev, COALESCE(a.cnt, 0) AS cnt
FROM generate_series('2026-10-01'::date, '2026-12-25'::date, interval '1 day') AS d
LEFT JOIN agg a ON a.business_day = d::date
ORDER BY d::date;
```
```text
Merge Left Join  (cost=8542.63..8561.97 rows=1000 width=20) (actual time=12.116..12.482 rows=86 loops=1)
  ->  Sort (Function Scan on generate_series d) (actual time=0.019..0.021 rows=86 loops=1)
  ->  Finalize GroupAggregate  (cost=8482.80..8490.31 rows=28 width=20) (actual time=12.096..12.455 rows=23 loops=1)
        ->  Gather Merge (Workers Planned: 2, Workers Launched: 2)
              ->  Partial HashAggregate
                    ->  Parallel Seq Scan on ticketing_booking (actual time=0.007..6.871 rows=55557 loops=3)
Planning Time: 0.111 ms
Execution Time: 12.498 ms
```

**What changed:** Grouping inside the `agg` CTE collapses 166,671 qualifying rows into 23 daily buckets **in parallel** before joining with the 86 calendar days from `generate_series`. Execution time dropped from **72.614 ms** to **12.498 ms** (**5.8× faster**, ~24× below the 300 ms limit).

---

## 3. Summary Table & Query Count Scaling

| Query / Endpoint | Before | After | Budget |
| --- | ---: | ---: | ---: |
| Daily revenue (200K rows, 86 days) | `72.614 ms` | **`12.498 ms`** | `< 300 ms` |
| Booking list page 5,000 | `40.907 ms` | **`0.323 ms`** | `< 300 ms` |
| SQL query count (10 rows vs 100 rows) | Constant | Constant (verified in `TC-22`) | Constant |

For multi-million-row growth, the next step would be a daily rollup table (`event_daily_sales`) maintained atomically on payment and cancellation writes.
