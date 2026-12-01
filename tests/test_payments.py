import hashlib
import hmac
import json
import os
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch

import stripe
from fastapi import HTTPException
from pydantic import ValidationError

from app import db as db_module, main, payments


class PaymentFlowTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            PRAGMA foreign_keys=ON;
            CREATE TABLE users(id INTEGER PRIMARY KEY, email TEXT NOT NULL);
            CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT, price_cents INTEGER, active INTEGER);
            CREATE TABLE variants(
                id INTEGER PRIMARY KEY, product_id INTEGER, color_name TEXT, size TEXT, stock INTEGER
            );
            CREATE TABLE orders(
                id INTEGER PRIMARY KEY, user_id INTEGER, status TEXT, total_cents INTEGER, address TEXT,
                created REAL, updated REAL, payment_method TEXT DEFAULT 'legacy',
                payment_status TEXT DEFAULT 'unknown', stripe_checkout_session_id TEXT,
                stripe_payment_intent_id TEXT
            );
            CREATE TABLE order_items(
                id INTEGER PRIMARY KEY, order_id INTEGER, product_id INTEGER, variant_id INTEGER,
                name TEXT, color TEXT, size TEXT, qty INTEGER, unit_cents INTEGER
            );
            CREATE TABLE audit(id INTEGER PRIMARY KEY, ts REAL, actor_id INTEGER, action TEXT, detail TEXT, ip TEXT);
            CREATE TABLE stripe_events(id TEXT PRIMARY KEY, received REAL);
            INSERT INTO products VALUES(1, 'Runner', 5000, 1);
            INSERT INTO variants VALUES(12, 1, 'Black', '9', 4);
            INSERT INTO users VALUES(7, 'customer@example.com');
            """
        )
        self.db.commit()
        self.user = {"id": 7, "email": "customer@example.com"}
        self.request = main.Request(
            {
                "type": "http",
                "http_version": "1.1",
                "method": "POST",
                "scheme": "http",
                "path": "/api/orders",
                "raw_path": b"/api/orders",
                "query_string": b"",
                "headers": [],
                "client": ("127.0.0.1", 1234),
                "server": ("127.0.0.1", 8000),
            }
        )

    def tearDown(self):
        self.db.close()

    def order_body(self, method):
        return main.OrderIn(
            items=[{"variant_id": 12, "qty": 2}],
            address="123 Example Street, City",
            payment_method=method,
        )

    def test_cod_order_is_created_unpaid_and_reserves_stock(self):
        with patch.object(main.limiter, "allow", return_value=True):
            result = main.create_order(self.order_body("cod"), self.request, self.user, self.db)

        order = self.db.execute("SELECT * FROM orders WHERE id=?", (result["id"],)).fetchone()
        stock = self.db.execute("SELECT stock FROM variants WHERE id=12").fetchone()["stock"]
        self.assertEqual((result["status"], result["payment_status"]), ("processing", "pending"))
        self.assertEqual((order["payment_method"], order["total_cents"], stock), ("cod", 10000, 2))

    def test_card_order_is_rejected_without_reserving_stock(self):
        with self.assertRaises(ValidationError):
            self.order_body("card")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM orders").fetchone()[0], 0)
        stock = self.db.execute("SELECT stock FROM variants WHERE id=12").fetchone()["stock"]
        self.assertEqual(stock, 4)

    def create_pending_card_order(self):
        self.db.execute(
            "INSERT INTO orders(id,user_id,status,total_cents,address,created,updated,payment_method,payment_status,stripe_checkout_session_id) "
            "VALUES(1,7,'pending_payment',10000,'123 Example Street',1,1,'card','pending','cs_test_1')"
        )
        self.db.execute(
            "INSERT INTO order_items(order_id,product_id,variant_id,name,color,size,qty,unit_cents) "
            "VALUES(1,1,12,'Runner','Black','9',2,5000)"
        )
        self.db.execute("UPDATE variants SET stock=2 WHERE id=12")
        self.db.commit()

    def test_signed_payment_event_marks_order_paid_once(self):
        self.create_pending_card_order()
        event = {
            "id": "evt_test_paid",
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "id": "cs_test_1",
                    "metadata": {"order_id": "1", "user_id": "7"},
                    "payment_status": "paid",
                    "amount_total": 10000,
                    "currency": "usd",
                    "payment_intent": "pi_test_1",
                }
            },
        }

        main.process_stripe_event(self.db, event)
        main.process_stripe_event(self.db, event)

        order = self.db.execute("SELECT * FROM orders WHERE id=1").fetchone()
        self.assertEqual((order["status"], order["payment_status"], order["stripe_payment_intent_id"]), ("processing", "paid", "pi_test_1"))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM stripe_events").fetchone()[0], 1)

    def test_expired_checkout_cancels_order_and_restores_stock(self):
        self.create_pending_card_order()
        event = {
            "id": "evt_test_expired",
            "type": "checkout.session.expired",
            "data": {"object": {"id": "cs_test_1", "metadata": {"order_id": "1", "user_id": "7"}}},
        }

        main.process_stripe_event(self.db, event)

        order = self.db.execute("SELECT status,payment_status FROM orders WHERE id=1").fetchone()
        stock = self.db.execute("SELECT stock FROM variants WHERE id=12").fetchone()["stock"]
        self.assertEqual(tuple(order), ("cancelled", "expired"))
        self.assertEqual(stock, 4)

    def test_full_refund_webhook_updates_payment_status(self):
        self.create_pending_card_order()
        self.db.execute(
            "UPDATE orders SET status='refunded',payment_status='refund_pending',stripe_payment_intent_id='pi_test_1' WHERE id=1"
        )
        self.db.commit()
        event = {
            "id": "evt_test_refund",
            "type": "charge.refunded",
            "data": {"object": {"payment_intent": "pi_test_1", "amount": 10000, "amount_refunded": 10000}},
        }

        main.process_stripe_event(self.db, event)

        order = self.db.execute("SELECT status,payment_status FROM orders WHERE id=1").fetchone()
        self.assertEqual(tuple(order), ("refunded", "refunded"))

    def test_payment_event_rejects_amount_mismatch(self):
        self.create_pending_card_order()
        event = {
            "id": "evt_test_wrong_amount",
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "id": "cs_test_1",
                    "metadata": {"order_id": "1", "user_id": "7"},
                    "payment_status": "paid",
                    "amount_total": 1,
                    "currency": "usd",
                    "payment_intent": "pi_test_1",
                }
            },
        }

        with self.assertRaises(HTTPException) as error:
            main.process_stripe_event(self.db, event)

        self.assertEqual(error.exception.status_code, 400)
        self.assertEqual(self.db.execute("SELECT status FROM orders WHERE id=1").fetchone()["status"], "pending_payment")


class PaymentWebhookTests(unittest.TestCase):
    def test_webhook_verification_requires_valid_signature(self):
        payload = json.dumps({"id": "evt_test", "type": "ping"}).encode()
        timestamp = str(int(time.time()))
        secret = "whsec_test_placeholder"
        digest = hmac.new(secret.encode(), timestamp.encode() + b"." + payload, hashlib.sha256).hexdigest()

        with patch.dict(os.environ, {"STRIPE_WEBHOOK_SECRET": secret}):
            event = payments.parse_webhook(payload, f"t={timestamp},v1={digest}")
            self.assertEqual(event["id"], "evt_test")
            with self.assertRaises(stripe.SignatureVerificationError):
                payments.parse_webhook(payload, "t=1,v1=invalid")

    def test_existing_database_migrates_payment_columns(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "old.db")
            connection = sqlite3.connect(path)
            connection.execute(
                "CREATE TABLE orders(id INTEGER PRIMARY KEY,user_id INTEGER,status TEXT,total_cents INTEGER,address TEXT,created REAL,updated REAL)"
            )
            connection.commit()
            connection.close()

            with patch.object(db_module, "DB_PATH", path), patch.dict(
                os.environ, {"ADMIN_PASSWORD": "LocalTestPassword123"}
            ):
                db_module.init_db(lambda _password: "test-hash")

            migrated = sqlite3.connect(path)
            columns = {row[1] for row in migrated.execute("PRAGMA table_info(orders)")}
            migrated.close()

        self.assertTrue({
            "payment_method",
            "payment_status",
            "stripe_checkout_session_id",
            "stripe_payment_intent_id",
        }.issubset(columns))


if __name__ == "__main__":
    unittest.main()
