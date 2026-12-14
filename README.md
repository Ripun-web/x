# RB WhatsApp Manager — 90X Ultimate Edition

**Powered by RB Developments** · Node.js 22 · Express 5 · Baileys · SQLite

Initialized from the uploaded RB WhatsApp Connector source and upgraded into a single-service Railway application. Express serves the dashboard and API from the same origin. No separate frontend host, PHP runtime, AI provider, or paid messaging API is required.

## Included in this release

- Baileys QR pairing, pairing-code request, reconnect handling and persistent multi-file auth.
- Text, image, video, audio, document and location sending.
- OTP send/verify with expiry, cooldown and per-number hourly limits.
- SQLite contacts, message history, settings, activity, API and connection logs.
- Responsive dark dashboard, login, connection view, messaging, contacts, OTP, history and API explorer.
- HttpOnly signed session cookie, login rate limit, CSRF on mutations, Helmet headers and API throttling.
- Dockerfile and Railway health-check configuration.

## Run locally

Requires Node.js 22 and a writable data directory.

```bash
npm install
cp .env.example .env
npm start
```

Open http://localhost:3000. Local development PIN: **784180**. In production, the first boot generates a private random PIN and prints it once in the service logs; save it or set DASHBOARD_PIN yourself.

## Railway deployment

1. Deploy this repository as one Railway service using the included Dockerfile.
2. Add a Railway Volume and mount it at **/data**.
3. Deploy. Railway supplies `PORT`; the server binds to `0.0.0.0`.
4. In Railway Variables, optionally set a private `DASHBOARD_PIN` and long random `SESSION_SECRET`. If omitted, both are generated and persisted under `/data` on first boot; the initial PIN is printed in service logs. Save it securely.
5. Open the Railway-generated domain, log in, and pair WhatsApp.

The app stores SQLite at `/data/rb-whatsapp.sqlite` and Baileys credentials under `/data/auth`. Without a persistent volume, those files may be lost when the container is replaced.

## Security

- `.env`, `/data`, auth files and SQLite files are ignored by Git.
- Public endpoints are limited to health, status, version, uptime and system information.
- Messaging and connection-control endpoints require an authenticated dashboard session and CSRF token.
- The initial PIN is a convenience bootstrap value, not a production secret. Configure your own value in Railway Variables.
- Do not enable public unauthenticated message sending. This build does not expose it.

## API

See [API documentation](docs/index.html). The dashboard API explorer uses relative same-origin paths. Authenticated clients must first log in and preserve the HttpOnly cookie plus returned CSRF token.

## Implemented vs not yet implemented

Webhook delivery is not implemented; POST /api/webhooks returns HTTP 501 rather than pretending to save configuration. Contact import currently accepts JSON; the dashboard includes a basic CSV importer. Groups are read from the active Baileys session. OTP state is in memory and is cleared on process restart. Some advanced pages from the 90X specification (campaign scheduling, webhook delivery, rich chat sync, and API-token management) remain future work and are not represented as working features.

## WhatsApp notice

Baileys is an unofficial WhatsApp Web integration. Use only for legitimate, consent-based messaging. No software can guarantee that an account will never be restricted or banned.
