# Assessment Answers (Q1–Q7)

All values below were printed by running the actual pricing, refund, rule, and webhook code in this repository:

```bash
cd backend
.venv/bin/python manage.py print_answers
```

---

## Q1. Payable of each Appendix B booking (B1–B6) and total

```text
B1: payable = 7,508 BDT | gross=7,000.00 eb=0.00 sub=7,000.00 disc=0.00 (None) fee=150.00 vat=357.50
B2: payable = 7,808 BDT | gross=9,000.00 eb=1,080.00 sub=7,920.00 disc=633.60 (P2) fee=150.00 vat=371.82
B3: payable = 3,623 BDT | gross=3,825.00 eb=459.00 sub=3,366.00 disc=0.00 (None) fee=84.15 vat=172.51
B4: payable = 4,117 BDT | gross=3,825.00 eb=0.00 sub=3,825.00 disc=0.00 (None) fee=95.63 vat=196.03
B5: payable = 7,910 BDT | gross=8,025.00 eb=0.00 sub=8,025.00 disc=642.00 (P2) fee=150.00 vat=376.65
B6: payable = 20,444 BDT | gross=21,000.00 eb=0.00 sub=21,000.00 disc=1,680.00 (P2) fee=150.00 vat=973.50
TOTAL = 51,410 BDT
```

| Booking | Time (UTC) | Time (Asia/Dhaka) | Payable (BDT) |
| --- | --- | --- | ---: |
| B1 | `2026-12-30T17:45:00Z` | `2026-12-30 23:45:00` | `7,508` |
| B2 | `2026-12-30T18:15:00Z` | `2026-12-31 00:15:00` | `7,808` |
| B3 | `2026-12-31T17:59:59Z` | `2026-12-31 23:59:59` | `3,623` |
| B4 | `2026-12-31T18:00:00Z` | `2027-01-01 00:00:00` | `4,117` |
| B5 | `2027-01-09T18:00:00Z` | `2027-01-10 00:00:00` | `7,910` |
| B6 | `2027-01-10T06:30:00Z` | `2027-01-10 12:30:00` | `20,444` |
| **Total** | | | **`51,410`** |

---

## Q2. Revenue per business day in Asia/Dhaka

```text
2026-12-30: 7,508 BDT
2026-12-31: 11,431 BDT
2027-01-01: 4,117 BDT
2027-01-10: 28,354 BDT
```

Bookings that land on the **wrong day** if grouped by UTC date instead of `Asia/Dhaka` (UTC+6):
- **B2** (`UTC 2026-12-30` → `Dhaka 2026-12-31`)
- **B4** (`UTC 2026-12-31` → `Dhaka 2027-01-01`)
- **B5** (`UTC 2027-01-09` → `Dhaka 2027-01-10`)

---

## Q3. Step-by-step working for B5

Booking B5 holds `D-5, D-6, D-7` (GOLD, `2,250.00 BDT` each) and `H-8` (SILVER, `1,275.00 BDT`) at `2027-01-09T18:00:00Z` (`10 Jan 2027 00:00:00 Asia/Dhaka`), coupon `STAGE15`.

1. **Gross:** `3 × 2,250.00 + 1,275.00 = 8,025.00 BDT` (`802,500` poisha).
2. **Early bird (P1):** `0.00 BDT` (booking is after `1 Jan 2027 00:00 Asia/Dhaka`).
3. **Subtotal:** `8,025.00 BDT` (`802,500` poisha).
4. **Coupon `STAGE15`:** **Rejected** — `STAGE15` is valid only strictly **before** `10 Jan 2027 00:00:00 Asia/Dhaka` (`2027-01-09T18:00:00Z`). B5 occurs at that exact instant, so the coupon has expired.
5. **Group discount (P2, 4+ seats = 8%):** `802,500 × 800 / 10,000 = 64,200` poisha (`642.00 BDT`).
6. **After discount:** `802,500 − 64,200 = 738,300` poisha (`7,383.00 BDT`).
7. **Service fee (2.5%):** raw = `738,300 × 250 / 10,000 = 18,457.50` → rounded half-up `18,458` poisha (`184.58 BDT`) → **clamped to maximum `15,000` poisha (`150.00 BDT`)**.
8. **VAT (5% of `after_discount + service_fee`):** `(738,300 + 15,000) × 500 / 10,000 = 753,300 × 0.05 = 37,665` poisha (`376.65 BDT`).
9. **Exact payable:** `753,300 + 37,665 = 790,965` poisha (`7,909.65 BDT`).
10. **Rounded half-up to whole BDT:** **`7,910 BDT`**.

---

## Q4. B2 cancels `C-3` and `C-4` at `2027-01-12T13:00:01Z`

Event starts `15 Jan 2027 19:00:00 Asia/Dhaka` (`2027-01-15T13:00:00Z`).
At `2027-01-12T13:00:01Z`, the event starts in **71 hours, 59 minutes, 59 seconds** — exactly 1 second past the 72-hour boundary, so the **50% tier (`>= 24h before`)** applies.

```text
Tier: 50% (>= 24h before) (rate=50%)
  C-3: net=1,821.60 -> refund=910.80
  C-4: net=1,821.60 -> refund=910.80
Total refund = 1,821.60 BDT
```

Service fee and VAT are not refunded.

---

## Q5. Occupancy per section after Q4

Sold seats remaining across B1–B6 after cancelling `C-3` and `C-4`:
- **VIP:** `A-1, A-2` (B1) + `A-3..A-8` (B6) = `8` of `20`
- **GOLD:** `C-1, C-2` (B2) + `D-5, D-6, D-7` (B5) = `5` of `48`
- **SILVER:** `G-1, G-2, G-3` (B3) + `G-4, G-5, G-6` (B4) + `H-8` (B5) = `7` of `90`

```text
VIP: 8/20 = 40.00%
GOLD: 5/48 = 10.42%
SILVER: 7/90 = 7.78%
```

---

## Q6. Minimum sold seats blocking single-seat buyers (Row C, 12 seats, plain rule)

**Answer:** **`4` seats.**

One valid arrangement: **`C-3, C-6, C-9, C-12`** (`..X..X..X..X`):
- Free pairs left are `(1, 2)`, `(4, 5)`, `(7, 8)`, and `(10, 11)`.
- Taking any single seat from any pair would strand its partner alone next to a wall or sold seat, so no further single-seat booking is legal.

**Why fewer than 4 is impossible:**
Under the plain lonely-seat rule, a single customer can still legally book inside any contiguous free segment of length `>= 3` (taking an end seat leaves `>= 2` adjacent free seats, and taking a middle seat of length `>= 5` leaves two segments of `>= 2`). A dead end for single buyers therefore requires **every** remaining free segment to have length **at most 2**. Selling `k` seats splits a row of 12 seats into at most `k + 1` contiguous free segments, so:

```text
k + 2(k + 1) >= 12
3k + 2 >= 12
3k >= 10
k >= 4   (since k is an integer)
```

With `k = 3`, the maximum total seats covered by 3 sold seats and 4 free segments of length 2 is only `3 + 8 = 11 < 12`, so at least one free segment must have length `>= 3` and another single seat can always be booked.

---

## Q7. Second Appendix C example signature

Payload (`X-Timestamp: 1798700300`, raw line with no trailing newline):
```text
{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}
```

Hex HMAC-SHA256 of `1798700300.{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}` with secret `whsec_fullstack_test`:
```text
122db64ebf4ce33508c07469890222bfa31bc97269f8592d17cc77e9f5589b88
```
