# NØVA

A footwear e-commerce backend and storefront built with **FastAPI** and **SQLite**. It includes a customer storefront, a hidden admin panel, per-colour and per-size stock tracking, support tickets, and an AI support assistant with strict guardrails.

---

## Table of contents

1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Project structure](#project-structure)
4. [Getting started](#getting-started)
5. [Configuration](#configuration)
6. [Pages and routes](#pages-and-routes)
7. [Admin panel](#admin-panel)
8. [Shoe catalogue](#shoe-catalogue)
9. [Orders and payments](#orders-and-payments)
10. [Support assistant](#support-assistant)
11. [Security](#security)
12. [Deployment on Render](#deployment-on-render)
13. [Data and backups](#data-and-backups)
14. [Troubleshooting](#troubleshooting)

---

## Features

- **Storefront:** product browsing, search, category filters (Men, Women, Kids), colour and size selection, cart and checkout.
- **Customer accounts:** signup, login, order history, order cancellation while an order is processing, and support tickets.
- **Inventory:** stock is tracked per colour and size. Cancelling an order returns stock.
- **Admin panel:** products, colours, sizes, stock, photos, orders, customers, support tickets and an audit log, served from a private path.
- **Support assistant:** answers store questions and shows the signed-in customer's own order and ticket details. Falls back to rule-based replies when no AI key is configured.
- **Security by default:** hashed passwords, account lockout, rate limiting, input guardrails, redaction of card data, separate admin and customer tokens.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3, FastAPI, Uvicorn |
| Database | SQLite (WAL mode) |
| Frontend | HTML, CSS and vanilla JavaScript served from `static/` |
| Authentication | JWT bearer tokens, with separate audiences for customers and admins |
| AI assistant | Google Gemini (optional), with a rule-based fallback |

## Project structure

```
nova-backend/
├── app/
│   ├── main.py            # routes, middleware, admin access rules
│   ├── db.py              # database schema, migrations, first-admin creation
│   ├── security.py        # password hashing, tokens, rate limiter
│   ├── assistant.py       # support assistant logic
│   ├── prompts.py         # AI prompts and canned guardrail messages
│   ├── guardrails.py      # input and output safety rules
│   └── check_gemini.py    # connection test for the AI provider
├── static/                # public storefront pages, scripts and styles
├── admin_static/          # private admin panel files (never served under /static)
├── requirements.txt
├── .env.example           # template for local configuration
└── README.md
```

## Getting started

### Prerequisites

- Python 3.10 or newer
- `pip` and `venv`

### Install and run

```bash
git clone https://github.com/Awais014/nova.git
cd nova

python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

cp .env.example .env        # then edit .env with your own local values
uvicorn app.main:app --reload
```

Open <http://127.0.0.1:8000/>.

> **Never commit `.env`.** It is listed in `.gitignore`. Only `.env.example` belongs in the repository.

### First admin account

On first start the app creates an admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. If `ADMIN_PASSWORD` is not set, a random password is printed **once** in the terminal. Save it immediately and change it after signing in.

In development the terminal also prints the admin panel path. Production logs never disclose it.

After changing `requirements.txt`, reinstall with:

```bash
venv/bin/pip install -r requirements.txt
```

## Configuration

All settings are environment variables, loaded at startup. **Restart the backend after changing any of them.**

| Variable | Required | Description |
|---|---|---|
| `ENV` | Production | Set to `production` to enable strict mode: docs disabled, secure headers, mandatory secrets. |
| `SECRET_KEY` | Production | 64 random hex characters used to sign tokens. |
| `ADMIN_EMAIL` | Recommended | Email for the first admin account. |
| `ADMIN_PASSWORD` | Recommended | Password for the first admin account. |
| `ADMIN_PATH` | Production | Long random path for the admin panel, e.g. `/staff-xxxxxxxx`. The server refuses to start in production without it. |
| `ADMIN_HOST` | Optional | Serve the admin panel only on this hostname (e.g. `admin.yourstore.com`). |
| `ADMIN_ALLOWED_IPS` | Optional | Comma-separated IP addresses allowed to reach the admin panel. |
| `ALLOWED_HOSTS` | Production | Comma-separated hostnames the app will answer to. |
| `DB_PATH` | Optional | SQLite file location. Default: `nova.db`. |
| `UPLOAD_DIR` | Optional | Product photo folder. Default: `uploads`. |
| `GEMINI_API_KEY` | Optional | Enables AI replies and ticket summaries. |
| `ASSISTANT_MODEL` | Optional | AI model name. Default: `gemini-3.5-flash-lite`. |

Generate secrets with:

```bash
python3 -c "import secrets; print(secrets.token_hex(32))"                       # SECRET_KEY
python3 -c "import secrets; print('/staff-' + secrets.token_urlsafe(16))"       # ADMIN_PATH
```

If you upgrade a database that already contains Stripe card orders, keep the Stripe secrets from your `.env` so webhooks and refunds continue to work.

## Pages and routes

| Route | Description |
|---|---|
| `/` | Storefront |
| `/about` | About page |
| `/support` | Help centre: FAQ and links to tickets and the assistant |
| `/account` | Customer account: orders, tickets and assistant |
| `/<ADMIN_PATH>` | Admin panel (hidden) |
| `/docs` | Interactive API documentation (**development only**) |

## Admin panel

The admin panel is private by design:

- Files live in `admin_static/`, never under the public `/static` path, and no public page links to them.
- Set `ADMIN_PATH` to a long random value. In production the server will not start without it.
- Set `ADMIN_HOST` and/or `ADMIN_ALLOWED_IPS` to restrict access. Anyone else receives a plain `404` for the panel and for `/api/admin/*`.
- Admin tokens use a separate audience from customer tokens, so a customer session can never call admin APIs.

## Shoe catalogue

1. Go to **Admin → Products → + Add shoe** and fill in name, brand, category (men, women, kids, unisex), type, material, price, old price, badge and description.
2. After creating the shoe, add colours and sizes, for example colour `Black`, sizes `7-11`, stock `10`. Stock is tracked per colour and size, and customers choose both before adding to cart.
3. Upload up to 8 photos per shoe (JPG, PNG or WebP). Photos are resized in the browser and verified by file contents on the server. A photo can be tied to one colour so customers see the matching picture.
4. Product descriptions are edited in the Products tab. Customers see them by clicking a product name on the storefront.

Older databases are upgraded automatically on start. Uploaded photos are stored in `UPLOAD_DIR`, so back that folder up.

## Orders and payments

- New checkout orders support **cash on delivery** only. Payment stays pending until an administrator records collection after delivery.
- Orders store the exact colour and size purchased.
- Customers can cancel an order while it is processing, and cancelling returns the stock.
- Stripe webhook and refund handling remain available for **existing** card orders. It is not offered for new checkouts.

## Support assistant

The assistant handles:

- greetings and the published 30-day return-policy FAQ,
- questions about active products in the catalogue,
- the signed-in customer's own account, order and open-ticket details.

Return requests and requests for a human agent are redirected to a prefilled support ticket. Assistant conversations are not stored as tickets; only tickets submitted by the customer appear under **Admin → Customer support**.

**Privacy and safety**

- Personal account and order lookups happen on the server and are never sent to Gemini.
- Ticket summaries use redacted text, skip Gemini when injection-like content is detected, and validate model output.
- Browser-supplied chat history is not trusted and is re-checked on every turn.
- Without `GEMINI_API_KEY` the assistant uses its built-in rule-based fallback.

**Customising behaviour:** edit prompts and canned guardrail messages in `app/prompts.py`, and safety rules in `app/guardrails.py`.

**Test the AI connection** from the project root:

```bash
venv/bin/python -m app.check_gemini
```

This sends a short test prompt and never prints the API key.

## Security

- Passwords are hashed with scrypt, and must be 10–128 characters with upper case, lower case and a number.
- Accounts lock for 15 minutes after 5 failed sign-ins.
- Requests are rate limited per IP address, with stricter limits on login, orders, tickets and assistant messages.
- Card numbers and CVV codes are blocked or redacted in tickets and assistant messages.
- Production mode disables the API docs and enables strict transport and security headers.
- The rate limiter is in memory, so run **one worker**, or move it to Redis before scaling out.
- Run behind HTTPS (Caddy, nginx, or a host such as Render that provides it).

## Deployment on Render

1. Push the repository to GitHub (private).
2. In Render, create a **Web Service** from the repository with:
   - **Build command:** `pip install -r requirements.txt`
   - **Start command:**
     ```
     uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1 --proxy-headers --forwarded-allow-ips='*'
     ```
     The proxy flags make per-IP rate limiting work behind Render's proxy.
3. Add environment variables: `ENV=production`, `SECRET_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_PATH`, `ALLOWED_HOSTS`, `DB_PATH=/var/data/nova.db`, `UPLOAD_DIR=/var/data/uploads`, and optionally `GEMINI_API_KEY`.
4. Attach a **persistent disk** mounted at `/var/data`. This requires a paid instance. On free instances the filesystem is erased on every restart, redeploy and spin-down, so the database and uploaded photos are lost.
5. Deploy, then open `https://<your-service>.onrender.com/` and sign in to the admin panel at your `ADMIN_PATH`.

## Data and backups

Everything lives in two places:

- the SQLite database (`DB_PATH`, default `nova.db`), plus the `-wal` and `-shm` files next to it while the app is running,
- the uploaded photos folder (`UPLOAD_DIR`).

Back up both together. To reset a local environment, stop the server and delete `nova.db`. A fresh database and admin account are created on the next start.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Server exits with a message about `ADMIN_PATH` | In production the variable is mandatory. Set it and restart. |
| `400 Invalid host header` | `ALLOWED_HOSTS` does not match the domain you are visiting. |
| Everyone receives "too many requests" | The start command is missing `--proxy-headers --forwarded-allow-ips='*'`. |
| Data or photos disappear after a restart | No persistent disk, or `DB_PATH` and `UPLOAD_DIR` are not under the disk's mount path. |
| Assistant gives only basic answers | `GEMINI_API_KEY` is missing or invalid. Run `venv/bin/python -m app.check_gemini`. |
| `Address already in use` | Start on another port: `uvicorn app.main:app --reload --port 8001`. |
