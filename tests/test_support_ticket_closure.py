import sqlite3
import unittest

from fastapi import HTTPException

from app import main


class CustomerTicketClosureTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            CREATE TABLE tickets (
                id INTEGER PRIMARY KEY,
                user_id INTEGER,
                order_id INTEGER,
                subject TEXT,
                status TEXT,
                created REAL,
                updated REAL
            );
            CREATE TABLE ticket_messages (
                id INTEGER PRIMARY KEY,
                ticket_id INTEGER,
                author_role TEXT,
                body TEXT,
                created REAL
            );
            INSERT INTO tickets VALUES
                (1, 7, NULL, 'Open ticket', 'open', 1, 1),
                (2, 7, NULL, 'Answered ticket', 'answered', 2, 2),
                (3, 7, NULL, 'Closed ticket', 'closed', 3, 3),
                (4, 8, NULL, 'Other user ticket', 'open', 4, 4);
            INSERT INTO ticket_messages VALUES
                (1, 3, 'customer', 'Retained for staff history', 3);
            """
        )
        self.user = {"id": 7}

    def tearDown(self):
        self.db.close()

    def test_customer_ticket_list_excludes_closed_and_other_users(self):
        tickets = main.my_tickets(self.user, self.db)

        self.assertEqual({ticket["id"] for ticket in tickets}, {1, 2})

    def test_customer_cannot_open_or_reply_to_closed_ticket(self):
        with self.assertRaises(HTTPException) as detail_error:
            main.my_ticket(3, self.user, self.db)
        self.assertEqual(detail_error.exception.status_code, 404)

        with self.assertRaises(HTTPException) as reply_error:
            main.my_reply(3, main.ReplyIn(body="Follow-up"), self.user, self.db)
        self.assertEqual(reply_error.exception.status_code, 404)

    def test_closed_ticket_messages_remain_stored_for_staff_history(self):
        ticket = self.db.execute("SELECT * FROM tickets WHERE id=3").fetchone()

        self.assertEqual(main.ticket_detail(self.db, ticket)["messages"][0]["body"], "Retained for staff history")


if __name__ == "__main__":
    unittest.main()
