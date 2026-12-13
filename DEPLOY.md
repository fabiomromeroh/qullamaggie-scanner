# Deploy to Render (free web service)

## 1. Push to GitHub

1. Create a new GitHub repository (public or private).
2. From this project root:

```bash
git init   # if needed
git add .
git commit -m "Prepare Render deploy"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

Do **not** commit `.env` (it is gitignored). Secrets stay on Render.

## 2. Create the Render web service

1. Go to [Render Dashboard](https://dashboard.render.com/) → **New** → **Web Service**.
2. Connect the GitHub repo.
3. Render will pick up `render.yaml`, or set manually:
   - **Runtime:** Node
   - **Plan:** Free
   - **Build command:** `npm install && npm run build && npm run build:server`
   - **Start command:** `npm start`
4. Add environment variable:
   - `FINNHUB_API_KEY` = your Finnhub free-tier key ([finnhub.io](https://finnhub.io/))
5. Deploy.

## 3. What the server does

- Listens on `process.env.PORT` (Render sets this) or `5173`, host **`0.0.0.0`**.
- Serves the Vite `dist/` SPA.
- Proxies live market data at `/api/market/*` (health, snapshot, dashboard, scan, **bars / news / profile / quote** for the ticker detail panel and watchlist).
- Serves leading industry groups at `GET /api/groups` (Finviz **groups** page, 12-minute memory cache). If Finviz fails and a previous payload exists, that payload is returned with `stale: true`. With no cache, the response falls back to the internal scan ranking (`source: "fallback"`).
- Group **membership** comes from the committed file `server/data/finviz-group-members.json`, not from `finviz.com/screener.ashx` at request time. Render's IPs get HTTP 403 from that screener. The build does not try to get around the block. The intended refresh is a weekly Actions job (Mondays **06:00 UTC**): `npm run build:groups`, commit `server/data/finviz-group-members.json` when Finviz is reachable, and **exit 0** on HTTP 403 so a blocked runner leaves the file unchanged. That workflow file cannot ship until a token with the `workflow` scope pushes it, so it is not on this branch. Until then, run `npm run build:groups` weekly on a home or other machine that can reach Finviz, commit `server/data/finviz-group-members.json`, and push before deploy. Render's build command cannot regenerate it.
- `GET /api/groups/leaders?period=3m&slugs=a,b` ranks snapshot members with Yahoo / Finnhub / Stooq bars. One call computes at most about 8 seconds or 40 uncached symbols, then returns `pending: true` for groups that are not finished. The UI polls those. A slug missing from the file returns an error string and no invented rows.
- `GET /api/groups/:slug/stocks?period=3m` scores the top 20 snapshot members (by computed period performance) with the scan's Stage-2 pipeline and caches the `TradingIdea[]` for 12 minutes. Names below the 200-day SMA are included and flagged. Names with no data are listed in `failed`. A missing snapshot, unknown slug, or a group with no performance data returns HTTP 502 `{ "error": "..." }`.
- `GROUP_WARMUP` defaults on: after the scan cache exists, two background workers price members of the top 25 industries so the first page is faster. Set `GROUP_WARMUP=0` to disable. It does not block the scan. On the free tier a cold (or freshly woken) instance still pays the leaders budget until that warm-up finishes.
- `FINVIZ_SCREENER_LIVE` defaults off. Leave it unset on Render so the process never calls `finviz.com/screener.ashx`. `1` tries the live screener first and falls back to the snapshot.
- Ignores scan caches from before schema 17 (`SCAN_CACHE_SCHEMA` in `server/scanCache.ts`). Schema 17 drops scans from before the 5-session tight box and from before tight days counted only a range under 0.6× the prior 20-session ADR. Schema 16 drops session prints (the gap and extended-session volume) from ideas. Schema 15 stored `leadingThemesMeta` when Stage 1 used the top 12 themes. Schema 14 drops time-of-day RVOL (`rvolTod`, `rvolSource`) and keeps RVOL on the last completed session. Schema 13 stored those session prints on ideas above both SMAs. Schema 12 scores every Stage-1 name with at least 200 daily bars and keeps names below the 200-day or 50-day SMA. `stage15Count` is how many scored ideas are above both averages. Ideas no longer store grades, setup stage, setup type, surfer flags, or range-base detail. Catalyst lookups run only for names above both averages. Schema 11 stored `scanFreshness`. Schema 10 stored effective RVOL (`rvol20`, `rvolDaily10`, `rvolTod`, `rvolSource`). Schema 5 had added `extensionAdr50`. Catalyst fields are still merged at response time and are not in the scan file. Older files are discarded and startup runs a fresh scan.

## 4. Local production smoke test

```bash
npm install
npm run build
npm run build:server
# Refresh membership where finviz.com/screener.ashx answers, then commit the JSON.
# Intended Actions job: Mondays 06:00 UTC, npm run build:groups, commit the JSON
# when Finviz is reachable, exit 0 on 403. That workflow file cannot ship until
# a token with the workflow scope pushes it. Until then, run it here:
# npm run build:groups
GROUP_WARMUP=0 PORT=4173 npm start
# curl http://127.0.0.1:4173/api/market/health
# curl -sS http://127.0.0.1:4173/api/groups
# Leaders may return pending on a cold cache; repeat the same URL until pending is gone:
# curl -sS "http://127.0.0.1:4173/api/groups/leaders?period=3m&slugs=oilgasrefiningmarketing"
# The stocks route calls market-data providers and can take a while:
# curl -sS "http://127.0.0.1:4173/api/groups/oilgasrefiningmarketing/stocks?period=3m"
```

Never put the API key in the client bundle; keep it as `FINNHUB_API_KEY` on the server only.

## Watchlist sync (phone + desktop)

Pinned tickers live in each browser's localStorage. To share them across devices
and keep them through Render restarts, the server proxies `/api/watchlist` to a
small Cloudflare Worker that stores one JSON value in Workers KV
(`cloudflare/watchlist-worker/`).

Set these two environment variables on the Render service (values are never committed):

- `WATCHLIST_SYNC_URL`: the Worker endpoint, `https://<worker>.<subdomain>.workers.dev/watchlist`
- `WATCHLIST_SYNC_TOKEN`: the Bearer token, also stored as the Worker's `SYNC_TOKEN` secret

Without them `GET /api/watchlist` answers `{ "configured": false, "tickers": [] }` and the
app behaves exactly as before. Sync rules (see `src/lib/watchlistSync.ts`): the first sync
on a device merges its local list with the server's (nothing is lost); after that the
server copy wins, and every pin/unpin/add/remove/clear/undo is pushed.

The same Worker and KV namespace also keep the last groups and themes scan so a
Render cold start can show those results immediately. The server derives
`/scan-snapshot` from `WATCHLIST_SYNC_URL` by replacing the trailing `/watchlist`
path. No extra environment variables. KV keys are `scan-snapshot:groups` and
`scan-snapshot:themes`. `PUT` stores the raw scan JSON (up to 10 MB; larger bodies
are 413). `GET` returns that JSON, or 404 when none is stored. `/watchlist` is
unchanged. After a restart the server serves the stored payload with its original
`asOf` and still runs a fresh scan.

The same route stores the breadth snapshot at `scan-snapshot:breadth`
(`GET`/`PUT /scan-snapshot?source=breadth`, same Bearer token and 10 MB cap).
After a breadth run the server uploads the runtime cache JSON (not compressed).
On boot it restores that copy when it is newer than the temp file and the
committed snapshot, then computes only today and any missing day. The restore
times out after 8 seconds. Without the two watchlist variables this is skipped.
