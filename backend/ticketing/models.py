from __future__ import annotations

from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models
from django.db.models import Q


class UserManager(BaseUserManager):
    def create_user(
        self,
        email: str,
        password: str | None = None,
        role: str = "customer",
        full_name: str = "",
        **extra_fields,
    ):
        if not email:
            raise ValueError("Email is required")
        email = self.normalize_email(email).lower()
        user = self.model(email=email, role=role, full_name=full_name, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email: str, password: str | None = None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        return self.create_user(email, password, role="organizer", **extra_fields)


class User(AbstractBaseUser, PermissionsMixin):
    class Role(models.TextChoices):
        CUSTOMER = "customer", "Customer"
        ORGANIZER = "organizer", "Organizer"

    email = models.EmailField(unique=True, db_index=True)
    full_name = models.CharField(max_length=120, blank=True)
    role = models.CharField(max_length=20, choices=Role.choices, default=Role.CUSTOMER)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS: list[str] = []

    objects = UserManager()

    def __str__(self) -> str:
        return f"{self.email} ({self.role})"


class Event(models.Model):
    organizer = models.ForeignKey(User, on_delete=models.CASCADE, related_name="events")
    slug = models.SlugField(unique=True, max_length=120)
    title = models.CharField(max_length=160)
    venue_name = models.CharField(max_length=160)
    starts_at = models.DateTimeField()
    timezone_name = models.CharField(max_length=64, default="Asia/Dhaka")

    # Data-driven limits & fee rules (no hardcoded values in engine or UI)
    max_seats_per_booking = models.PositiveSmallIntegerField(default=6)
    hold_duration_seconds = models.PositiveIntegerField(default=480)  # 8 minutes
    allow_splitting_final_pair = models.BooleanField(default=True)  # D2
    service_fee_bps = models.PositiveIntegerField(default=250)  # 2.5%
    service_fee_min_poisha = models.PositiveIntegerField(default=4000)  # 40 BDT
    service_fee_max_poisha = models.PositiveIntegerField(default=15000)  # 150 BDT
    vat_bps = models.PositiveIntegerField(default=500)  # 5%

    # Monotonic version counter for WebSocket gap detection & catch-up (D6)
    seat_version = models.BigIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        return self.title


class Section(models.Model):
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="sections")
    code = models.CharField(max_length=32)  # e.g., VIP, GOLD, SILVER (DB-driven)
    name = models.CharField(max_length=80)
    price_poisha = models.PositiveIntegerField()  # 1 BDT = 100 poisha
    color_hex = models.CharField(max_length=7, default="#334155")
    display_order = models.PositiveSmallIntegerField(default=0)

    class Meta:
        unique_together = [("event", "code")]
        ordering = ["display_order", "id"]

    def __str__(self) -> str:
        return f"{self.event.slug}:{self.code}"


class Row(models.Model):
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="rows")
    section = models.ForeignKey(Section, on_delete=models.CASCADE, related_name="rows")
    label = models.CharField(max_length=16)  # e.g., A, B, C...
    display_order = models.PositiveSmallIntegerField(default=0)

    class Meta:
        unique_together = [("event", "label")]
        ordering = ["display_order", "label"]

    def __str__(self) -> str:
        return f"{self.event.slug}:{self.label}"


class Seat(models.Model):
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="seats")
    section = models.ForeignKey(Section, on_delete=models.CASCADE, related_name="seats")
    row = models.ForeignKey(Row, on_delete=models.CASCADE, related_name="seats")
    number = models.PositiveSmallIntegerField()
    label = models.CharField(max_length=24)  # e.g., C-7

    class Meta:
        unique_together = [("event", "label"), ("row", "number")]
        ordering = ["row__display_order", "number"]
        indexes = [
            models.Index(fields=["event", "section"]),
        ]

    def __str__(self) -> str:
        return self.label


class Promotion(models.Model):
    class PromoType(models.TextChoices):
        EARLY_BIRD = "EARLY_BIRD", "Early Bird"
        GROUP = "GROUP", "Group Discount"
        COUPON = "COUPON", "Coupon"

    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="promotions")
    code = models.CharField(max_length=32)
    name = models.CharField(max_length=120)
    promo_type = models.CharField(max_length=20, choices=PromoType.choices)
    rate_bps = models.PositiveIntegerField()  # 12% = 1200
    valid_until = models.DateTimeField(null=True, blank=True)
    section_codes = models.JSONField(default=list, blank=True)
    min_seats = models.PositiveSmallIntegerField(default=0)
    min_subtotal_poisha = models.PositiveIntegerField(default=0)
    max_discount_poisha = models.PositiveIntegerField(null=True, blank=True)
    coupon_code = models.CharField(max_length=40, null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        unique_together = [("event", "code")]

    def __str__(self) -> str:
        return f"{self.code} ({self.promo_type})"


class RefundRule(models.Model):
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="refund_rules")
    min_hours_before = models.PositiveIntegerField()
    rate_bps = models.PositiveIntegerField()

    class Meta:
        ordering = ["-min_hours_before"]
        unique_together = [("event", "min_hours_before")]


class Hold(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "ACTIVE", "Active"
        CONVERTED = "CONVERTED", "Converted to Booking"
        EXPIRED = "EXPIRED", "Expired"
        RELEASED = "RELEASED", "Released"

    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="holds")
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="holds")
    idempotency_key = models.CharField(max_length=120)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    coupon_code = models.CharField(max_length=40, blank=True)
    price_snapshot = models.JSONField(default=dict)
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "event", "idempotency_key"],
                name="uniq_hold_idempotency_per_user_event",
            ),
        ]
        indexes = [
            models.Index(fields=["event", "status", "expires_at"]),
        ]


class HoldSeat(models.Model):
    hold = models.ForeignKey(Hold, on_delete=models.CASCADE, related_name="hold_seats")
    seat = models.ForeignKey(Seat, on_delete=models.CASCADE, related_name="hold_seats")
    is_active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["seat"],
                condition=Q(is_active=True),
                name="uniq_active_hold_per_seat",
            ),
        ]


class Booking(models.Model):
    class Status(models.TextChoices):
        PENDING_PAYMENT = "PENDING_PAYMENT", "Pending Payment"
        PAID = "PAID", "Paid"
        PARTIALLY_CANCELLED = "PARTIALLY_CANCELLED", "Partially Cancelled"
        CANCELLED = "CANCELLED", "Cancelled"
        PAYMENT_FAILED = "PAYMENT_FAILED", "Payment Failed"
        EXPIRED = "EXPIRED", "Expired"
        NEEDS_REFUND = "NEEDS_REFUND", "Needs Refund"
        AMOUNT_MISMATCH = "AMOUNT_MISMATCH", "Amount Mismatch"

    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="bookings")
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="bookings")
    hold = models.OneToOneField(Hold, on_delete=models.SET_NULL, null=True, blank=True, related_name="booking")
    payment_ref = models.CharField(max_length=64, unique=True, db_index=True)
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.PENDING_PAYMENT)
    coupon_code = models.CharField(max_length=40, blank=True)

    gross_poisha = models.BigIntegerField()
    early_bird_poisha = models.BigIntegerField(default=0)
    subtotal_poisha = models.BigIntegerField()
    discount_poisha = models.BigIntegerField(default=0)
    discount_code = models.CharField(max_length=32, blank=True)
    service_fee_poisha = models.BigIntegerField()
    vat_poisha = models.BigIntegerField()
    payable_bdt = models.BigIntegerField()
    payable_poisha = models.BigIntegerField()
    refunded_poisha = models.BigIntegerField(default=0)

    # Immutable timestamp fixed when hold was created (used for pricing & business day)
    priced_at = models.DateTimeField()
    paid_at = models.DateTimeField(null=True, blank=True)
    # Business day in event timezone (Asia/Dhaka) stored for fast reporting index
    business_day = models.DateField(db_index=True)
    mismatch_reason = models.TextField(blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [
            models.Index(
                fields=["event", "business_day", "id"],
                condition=Q(status__in=["PAID", "PARTIALLY_CANCELLED", "CANCELLED"]),
                name="idx_booking_paid_ev_day",
            ),
            models.Index(fields=["event", "status", "-created_at", "-id"], name="idx_booking_ev_st_cr"),
            models.Index(fields=["user", "-created_at"], name="idx_booking_user_cr"),
        ]

    def __str__(self) -> str:
        return f"{self.payment_ref} ({self.status})"


class BookingSeat(models.Model):
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        SOLD = "SOLD", "Sold"
        CANCELLED = "CANCELLED", "Cancelled"
        RELEASED = "RELEASED", "Released"

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="booking_seats")
    seat = models.ForeignKey(Seat, on_delete=models.CASCADE, related_name="booking_seats")
    section = models.ForeignKey(Section, on_delete=models.CASCADE, related_name="booking_seats")
    seat_label = models.CharField(max_length=24)
    gross_poisha = models.BigIntegerField()
    early_bird_poisha = models.BigIntegerField(default=0)
    discount_share_poisha = models.BigIntegerField(default=0)
    net_poisha = models.BigIntegerField()
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    refund_poisha = models.BigIntegerField(default=0)

    class Meta:
        unique_together = [("booking", "seat")]
        constraints = [
            models.UniqueConstraint(
                fields=["seat"],
                condition=Q(status="SOLD"),
                name="uniq_sold_seat",
            ),
        ]
        indexes = [
            models.Index(fields=["section", "status"], name="idx_bseat_sec_status"),
        ]


class Payment(models.Model):
    class Status(models.TextChoices):
        INITIATED = "INITIATED", "Initiated"
        SUCCEEDED = "SUCCEEDED", "Succeeded"
        FAILED = "FAILED", "Failed"
        LATE_REFUND_PENDING = "LATE_REFUND_PENDING", "Late Payment - Refund Pending"
        AMOUNT_MISMATCH = "AMOUNT_MISMATCH", "Amount Mismatch"

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="payments")
    payment_ref = models.CharField(max_length=64, unique=True, db_index=True)
    expected_amount_bdt = models.BigIntegerField()
    received_amount_bdt = models.BigIntegerField(null=True, blank=True)
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.INITIATED)
    notes = models.TextField(blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField(auto_now=True)


class WebhookEvent(models.Model):
    """Append-only audit log of every received payment webhook (nothing is deleted)."""

    event_id = models.CharField(max_length=120, db_index=True)
    event_type = models.CharField(max_length=64)
    payment_ref = models.CharField(max_length=64, blank=True, db_index=True)
    amount_bdt = models.BigIntegerField(null=True, blank=True)
    timestamp_header = models.CharField(max_length=32)
    signature_header = models.CharField(max_length=128)
    signature_valid = models.BooleanField(default=False)
    timestamp_valid = models.BooleanField(default=False)
    raw_body = models.TextField()
    outcome = models.CharField(max_length=64)
    received_at = models.DateTimeField()

    class Meta:
        indexes = [
            models.Index(fields=["event_id", "outcome"]),
        ]


class Ticket(models.Model):
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="tickets")
    booking_seat = models.OneToOneField(BookingSeat, on_delete=models.CASCADE, related_name="ticket")
    ticket_code = models.CharField(max_length=64, unique=True)
    issued_at = models.DateTimeField()

    class Meta:
        indexes = [models.Index(fields=["booking"])]


class SeatChangeLog(models.Model):
    """Append-only seat change events so reconnecting WebSockets catch up by seq (D6)."""

    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="seat_changes")
    seq = models.BigIntegerField()
    seat_ids = models.JSONField(default=list)
    seat_labels = models.JSONField(default=list)
    new_state = models.CharField(max_length=16)  # AVAILABLE | HELD | SOLD
    created_at = models.DateTimeField()

    class Meta:
        unique_together = [("event", "seq")]
        indexes = [models.Index(fields=["event", "seq"])]


class RefundRecord(models.Model):
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="refund_records")
    booking_seat = models.ForeignKey(BookingSeat, on_delete=models.CASCADE, null=True, blank=True)
    reason = models.CharField(max_length=64)  # CUSTOMER_CANCEL | LATE_PAYMENT | AMOUNT_MISMATCH
    amount_poisha = models.BigIntegerField()
    tier_label = models.CharField(max_length=64, blank=True)
    created_at = models.DateTimeField()
