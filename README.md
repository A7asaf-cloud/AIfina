# AIfina

A personal finance app in Hebrew (RTL): cash flow, monthly budget, transactions, statement import and investments, with an optional AI assistant.

**Demo:** https://a7asaf-cloud.github.io/AIfina/. This is the browser-only copy. It runs on sample data; sign-in and AI need the server.

## Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind 4 (`src/`)
- **Server:** Node and Express, PostgreSQL, JWT and Google sign-in, Gemini (`server.ts`, `server/`)
- **Mobile:** Capacitor projects for Android and iOS (`android/`, `ios/`)

## Run locally

Needs Node 22 and a PostgreSQL database.

```sh
npm ci
cp .env.example .env   # set DATABASE_URL; DATABASE_SSL=false for a local database
npm run dev            # http://127.0.0.1:3000
```

The server does not start without `DATABASE_URL`. In production it also needs `JWT_SECRET`, `SESSION_SECRET`, `APP_ORIGINS` and `COOKIE_SECURE=true`.

## Checks

```sh
npm run lint
npm test
npm run build
```

Every pull request runs these, plus an Android debug build. A push to `main` also republishes the demo page.

## Access rules

- Every AI route needs a personal sign-in. The shared demo account cannot use AI.
- Requests are limited to 300 per 15 minutes per address.
- Provider keys stay on the server and never go in `VITE_*` variables.

## More

[Deployment](DEPLOYMENT.md) · [Google sign-in](GOOGLE_LOGIN.md) · [Mobile release](MOBILE_RELEASE.md) · [Cash-flow model](V2.md)
