import os

import stripe


def expire_checkout_session(session_id: str):
    secret_key = os.getenv("STRIPE_SECRET_KEY", "").strip()
    if not secret_key:
        raise RuntimeError("Card payments are not configured.")
    return stripe.checkout.Session.expire(session_id, api_key=secret_key)


def refund_payment(payment_intent_id: str, order_id: int):
    secret_key = os.getenv("STRIPE_SECRET_KEY", "").strip()
    if not secret_key:
        raise RuntimeError("Stripe refunds are not configured.")
    return stripe.Refund.create(
        payment_intent=payment_intent_id,
        api_key=secret_key,
        idempotency_key=f"nova-order-{order_id}-refund",
    )


def parse_webhook(payload: bytes, signature: str | None):
    webhook_secret = os.getenv("STRIPE_WEBHOOK_SECRET", "").strip()
    if not webhook_secret:
        raise RuntimeError("Stripe webhooks are not configured.")
    return stripe.Webhook.construct_event(payload, signature, webhook_secret)
