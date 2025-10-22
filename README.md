# FEC Clean Explorer (fresh start)

A minimal, optimized Node/Express backend that wraps core OpenFEC endpoints with:
- rate limiting + retries
- in-memory caching (TTL)
- defensive de-duplication
- consistent cycle param handling

## Quick start

```bash
cp .env.example .env
npm install
npm run dev
# visit http://localhost:${PORT:-3000}
```

## Design choices

- **Single FEC client** (`lib/fecClient.mjs`) centralizes rate limiting (Bottleneck), caching (LRU), and retries.
- **Dup removal** via `uniqBy()` at each aggregation point to avoid search/totals duplication across cycles or pages.
- **Cycle guard** ensures both `cycle` and `two_year_transaction_period` are sent where relevant to avoid 422s.
- **Pagination cap** (`PAGINATION_CAP`) avoids accidental unbounded crawling; tune via env.
- **Small surface area** of routes to begin: candidates search, candidate totals, by-state rollups, and aggregates.

## Core routes

- `GET /api/candidates/search?q=&office=P|S|H&cycle=2024`
- `GET /api/candidate/:id/profile`
- `GET /api/candidate/:id/totals?cycle=2024`
- `GET /api/candidate/:id/by-state?cycle=2024`
- `GET /api/aggregates/party-by-state?election_year=2024&office=P`

## Notes

- Provide your `FEC_API_KEY` in `.env`. DEMO_KEY works for light testing.
- This repo is backend-focused; the included `public/index.html` is a smoke-test page only.
- For production, consider external cache (Redis) and a persistent request log to monitor quotas.
