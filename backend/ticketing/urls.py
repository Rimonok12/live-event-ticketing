from django.urls import path

from . import views

urlpatterns = [
    path("health", views.health),
    path("auth/me", views.auth_me),
    path("auth/login", views.auth_login),
    path("auth/register", views.auth_register),
    path("auth/logout", views.auth_logout),
    path("events", views.list_events),
    path("events/<int:event_id>/seats", views.event_seats),
    path("pricing/quote", views.quote_price),
    path("holds", views.hold_create),
    path("holds/<int:hold_id>", views.hold_detail),
    path("checkout", views.checkout_create),
    path("bookings", views.my_bookings),
    path("bookings/<int:booking_id>", views.booking_detail),
    path("bookings/<int:booking_id>/cancel", views.booking_cancel),
    path("gateway/<str:payment_ref>", views.gateway_payment_info),
    path("gateway/<str:payment_ref>/simulate", views.gateway_simulate),
    path("webhooks/payment", views.payment_webhook_view),
    path("organizer/events", views.organizer_events),
    path("organizer/events/<int:event_id>/reports/summary", views.report_summary),
    path("organizer/events/<int:event_id>/reports/bookings", views.report_bookings),
    path("organizer/events/<int:event_id>/reports/webhooks", views.report_webhooks),
]
