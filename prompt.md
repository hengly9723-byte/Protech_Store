Fix the intermittent Bakong KHQR payment verification failure in my Cloudflare Worker (`protech-store`).

### Problem
Cloudflare Observability logs show that when `/api/payments/khqr/check-status` calls `https://api-bakong.nbc.gov.kh/v1/check_transaction_by_md5` directly from the Cloudflare Worker, Bakong's upstream Amazon CloudFront firewall intermittently rejects the Worker's dynamic edge IPs with `HTTP 403 Forbidden` (geo-restriction).

### What I Need You to Build & Refactor
1. **Create a standalone Bakong Verification Relay server** (in a new folder `/bakong-relay` with its own `package.json`, `.env.example`, and `README.md` ready to deploy to a non-blocked server/VPS):
   - Expose `POST /api/bakong/check-md5` accepting `{ "md5": "<string>" }`.
   - Authenticate incoming requests using an `x-relay-secret` header validated against `process.env.RELAY_SECRET`.
   - Forward the `POST` request to `https://api-bakong.nbc.gov.kh/v1/check_transaction_by_md5` with `Authorization: Bearer ${process.env.BAKONG_TOKEN}`, `Content-Type: application/json`, `Accept: application/json`, and a clear `User-Agent`.
   - Return Bakong's exact HTTP status code and JSON body, with clean error handling if Bakong returns non-JSON HTML (e.g., `403` block page) or times out.

2. **Update the Cloudflare Worker (`/api/payments/khqr/check-status`)**:
   - Inspect my existing Bakong verification handler in the Worker.
   - If `env.BAKONG_RELAY_URL` is configured, send the `check_transaction_by_md5` request to `${env.BAKONG_RELAY_URL}/api/bakong/check-md5` with `{ md5 }` and header `x-relay-secret: env.BAKONG_RELAY_SECRET` instead of calling `api-bakong.nbc.gov.kh` directly. Keep direct Bakong fetch only as an optional fallback if `BAKONG_RELAY_URL` is unset.
   - Move/read `BAKONG_RELAY_URL`, `BAKONG_RELAY_SECRET`, and `BAKONG_TOKEN` from Cloudflare Worker `env` bindings instead of hardcoded fallback tokens.
   - Keep `md5` redacted in logs and log clear upstream status/error codes without crashing on non-JSON `403` HTML responses.

3. **Update `wrangler.jsonc` / `wrangler.toml` & Frontend Polling**:
   - Ensure `"observability": { "enabled": true }` is set in `wrangler.jsonc` / `wrangler.toml` so future deployments keep Worker Logs enabled.
   - Check the KHQR payment modal polling interval and adjust it to poll every 4–5 seconds with graceful retry on transient `5xx`/`403` errors until the QR expires.

First inspect the repository structure and existing `/api/payments/khqr/check-status` code, then implement all changes cleanly.