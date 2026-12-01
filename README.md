# NØVA backend (FastAPI)

    pip install -r requirements.txt
    cp .env.example .env   # edit .env with your real local secrets; never commit it
    uvicorn app.main:app --reload

- Store: `/` · About: `/about` · Support: `/support` · Account: `/account` · Admin panel: hidden path set with `ADMIN_PATH`, see below · API docs: `/docs` (dev only)
- Assistant messages stay in chat; only support tickets submitted by the customer appear in Admin → Customer support.
- The assistant answers greetings, the published 30-day return-policy FAQ, active product-catalog questions, and the signed-in user's own account, order, and open-ticket details. Return requests and requests for a human support agent redirect to a prefilled support ticket. Personal account/order lookups are server-side and never sent to Gemini; ticket summaries use redacted text, skip Gemini for injection-like content, and validate model output. Browser-supplied chat history is not trusted.
- Set `GEMINI_API_KEY` in `.env` to enable Gemini for assistant replies and ticket summaries; without it, the assistant uses its built-in rule-based fallback. `ASSISTANT_MODEL` defaults to `gemini-3.5-flash-lite`. Restart the backend after changing either setting; they are loaded at startup.
- Test the Gemini connection from the project root with `venv/bin/python -m app.check_gemini`. This sends a short test prompt and never prints the API key.
- New checkout orders support cash on delivery only. Payment remains pending until an administrator records collection after delivery.
- Stripe webhook and refund handling remains available for existing card orders; it is not offered for new checkouts. If upgrading with existing card orders, retain their Stripe secrets in `.env`.
- Install dependencies with `venv/bin/pip install -r requirements.txt` after changing `requirements.txt`.
- First start creates the admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (or prints a random password once).
- Edit every AI prompt and canned guardrail message in `app/prompts.py`; rules in `app/guardrails.py`.
- Run behind HTTPS (Caddy/nginx). Use one worker, or move the rate limiter to Redis for several.

## Keeping the admin panel private
- Admin files live in `admin_static/`, never under the public `/static`, and no public page links to them.
- Set `ADMIN_PATH` to a long random value. In production the server refuses to start without it.
- The admin path is printed only in development; production logs never disclose it.
- Set `ADMIN_HOST` (e.g. admin.yourstore.com) and/or `ADMIN_ALLOWED_IPS`: anyone else gets a plain 404 for the panel and for `/api/admin/*`.
- Admin tokens are a separate audience from customer tokens, so customer sessions can't call admin APIs anyway.

## Product descriptions
Admins add/edit a description per product in the admin panel's Products tab. Customers see it by clicking the product name on the storefront. Older databases are upgraded automatically on start.

## Shoe catalogue
- Admin → Products → **+ Add shoe**: name, brand, category (men/women/kids/unisex), type, material, price, old price, badge, description.
- After creating, add **colours and sizes** (e.g. colour "Black", sizes `7-11`, stock 10). Stock is tracked per colour and size; customers pick both before adding to cart.
- Upload up to 8 **photos** per shoe (JPG/PNG/WebP, resized in the browser, verified by file contents on the server). A photo can be tied to one colour. Files are stored in `uploads/` (set `UPLOAD_DIR`; back it up).
- Orders store the exact colour and size; cancelling an order returns the stock.
