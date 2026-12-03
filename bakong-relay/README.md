Help me prepare the local test setup for `bakong-relay` so I can test KHQR payment verification:
1. Check `Backend/.env` for `BAKONG_TOKEN` and `bakong-relay/.env.example` for required variables.
2. Create `bakong-relay/.env` (making sure `.env` is gitignored) with `PORT=8788`, `BAKONG_BASE_URL=https://api-bakong.nbc.gov.kh`, `BAKONG_TIMEOUT_MS=15000`, the `BAKONG_TOKEN` from `Backend/.env`, and a strong random `RELAY_SECRET`.
3. Install dependencies in `bakong-relay` (`npm install`) if needed, and check whether `cloudflared` is available on this machine.
4. Print the exact `RELAY_SECRET` value I need to enter into Cloudflare Worker secrets, plus the exact two commands to start the relay server and tunnel for testing. Do not push secrets to Git.