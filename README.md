# Qullamaggie Ideas Dashboard

Dark, desktop-first scanner + watchlist for a swing trader who follows **Kristjan Qullamaggie** / **Kyle (@kyletrades_)** breakout process:

1. Hunt **strong uptrending industry groups** first  
2. **Scan** a liquid US universe for leaders  
3. Maintain a **manual watchlist**  
4. Surface a **real catalyst** when one exists (an important headline inside 48 hours, or earnings reported in that window — never invented)

> **Default mode is live market data.** Demo seed rows load only when you explicitly set `VITE_MARKET_DATA_MODE=demo`. Live failures show an error UI — they never silently fall back to fake prices.

## How to run

```bash
cd /workspace/qullamaggie-dashboard
cp .env.example .env
# Edit .env and set FINNHUB_API_KEY (see below)
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`).

**Run a scan:** open the app (or click **Refresh**). Live mode runs Stage 1 (leading groups, liquid names) → deep score of every name with enough daily bars → client chips for the 200-day and 50-day SMAs. Pin a results row or type tickers in the Watchlist panel to keep names across refresh.

Production build:

```bash
npm run build
npm run preview   # preview also runs the /api/market proxy middleware
```

Optional: copy `dist/` into the Windows package at `/workspace/qullamaggie-dashboard-win/app/dist` after a successful build.

## Metric tooltips

Every calculated label in the dashboard (table headers and cells, filter chips, the detail panel, group strength, the watchlist, the header, and the chart) opens a definition from `src/lib/metricDefinitions.ts`.

Add one by extending `METRIC_DEFS` with a `label`, a one-line `short`, and a `how` (one to three sentences). Where a threshold already exists, interpolate that constant (`TIGHT_CONFIG`, `KYLE_SCORE_CONFIG`, and the other exported configs) instead of typing the number again. Then render `<MetricTip id="yourId">` or spread `metricTipAttrs('yourId')` on a control that is already focusable. Pass `extra` when a row has a live detail (distance versus its average, a headline, an earnings date) that should sit under the shared definition.

Hover opens the tip after a short delay. Tab focuses the trigger and shows it immediately. Escape hides it. A tap on a touch screen toggles it, and a tap elsewhere closes it. One tooltip is shared for the whole page, so a large ideas table does not mount a popover per cell. Column-resize drags do not open it.

## Finnhub API key

1. Sign up at [https://finnhub.io](https://finnhub.io) (free tier).  
2. Copy your API key into `.env` (gitignored):

```bash
VITE_MARKET_DATA_MODE=live
FINNHUB_API_KEY=your_key_here
```

The Vite server middleware (`server/marketProxy.ts`) reads `FINNHUB_API_KEY` or `VITE_FINNHUB_API_KEY` at runtime and calls Finnhub **server-side**, so the key is not required in the browser bundle. Prefer the non-`VITE_` name.

**Never commit or print the key.**

If the key is missing or Finnhub errors/rate-limits, the proxy falls through the cascade (below). News then uses Yahoo search; profile facts and the Wikipedia lookup are skipped (no company name to verify).

## How scanning works

**Server-side** scan (Stage 1 liquid universe → deep score of every name with at least 200 daily bars). The browser never walks thousands of symbols on page load — it only reads `GET /api/market/dashboard` (file cache).

### Stage 1 — top Finviz groups (default universe)

The default scan universe is **only** the members of the **top 12** Finviz industry groups for the selected period (default **1M**). `server/leadingGroupsUniverse.ts` loads the same groups page as `GET /api/groups`, ranks with `rankGroups` (`LEADING_GROUPS_PERIOD` **1m** unless the refresh request passes another period), takes `LEADING_GROUPS_COUNT` (12), and takes tickers from `server/data/finviz-group-members.json` for those 12 groups only. Changing the groups period selector (1D/1W/1M/3M/6M) re-ranks live Finviz groups, rebuilds that universe from the new top 12 (snapshot membership), and rescans (`POST /api/market/scan/refresh?period=1m`). **Refresh** does the same with the current selected period. `stage1Source` is `leading-groups-top12`.

`GET /api/market/dashboard` exposes `leadingGroupsMeta`: `groups` (slug, name, rank, snapshot member count, 3-month performance), `symbolCount` (symbols scanned after `SCAN_STAGE1_CAP`), `snapshotGeneratedAt`, and `period`. The stats line shows `topN · 1M` (the scan period) when that object is present.

`SCAN_STAGE1_CAP` (default 800) still applies.

If the groups payload is not Finviz, the snapshot is missing or invalid, or the universe has fewer than 20 symbols, Stage 1 falls back to the Yahoo screener below. `stage1Source` is then that Yahoo path (`yahoo-screener` or `yahoo-predefined-fallback`), and `leadingGroupsMeta` is null. A Yahoo list that is also too thin still uses the emergency `SCAN_UNIVERSE` (`emergency-fallback-universe`).

Idea `groupId` / `groupName` come from the membership snapshot. A ticker in more than one group uses the current top-12 group with the best rank on the selected period. The detail header shows that label as **Finviz · {group} · #{rank}/{total} · {period}** (for example `Finviz · Biotechnology · #52/144 · 1M`). The rank is the group's position in the Leading groups panel for the period selected there (`rankGroups` on 1D / 1W / 1M / 3M / 6M, same tie-breaks), matched by normalized id/slug/name, and it updates when the period changes. Lookup rows outside the scanned groups still get a rank when their group is in the live list; `Other`/unknown groups, or groups not loaded yet, show no rank. Finnhub industry on the company block is secondary (**Finnhub · {industry}**). Yahoo sector/industry and `WATCHLIST_GROUPS` are used only when the snapshot has no row for that ticker.

#### Reliability (measured 2026-10-05, live)

- Snapshot `server/data/finviz-group-members.json`: `generatedAt` **2026-10-05**, **144** groups, **1854** unique tickers, filters price &gt; $5 and average volume &gt; 750K.
- Universe is **only** members of the current top 12. Mega-cap names (NVDA, AMD, and similar) appear only when their Finviz industry is in that period's top 12. Ranking is the live Finviz groups page; membership is the snapshot.
- Default period is **1M**. Changing 1D/1W/1M/3M/6M rebuilds the universe for that window and rescans. The groups panel uses the same default when `qm-groups-period` is unset.
- Render: the Finviz screener returns **403**. The groups page answers. The intended refresh is a weekly GitHub Actions job on Mondays at **06:00 UTC**: run `npm run build:groups`, commit `server/data/finviz-group-members.json` when Finviz is reachable, and **exit 0** on HTTP 403. That workflow file cannot ship until a token with the `workflow` scope pushes it. Until then, run `npm run build:groups` weekly from a host that can reach Finviz and commit `server/data/finviz-group-members.json`. Render cannot rebuild the snapshot.

### Stage 1 fallback — Yahoo EquityQuery screener

Unofficial Yahoo Finance screener POST (`/v1/finance/screener`) with cookie + crumb, paginated at ≤250 rows. Used only when the leading-groups universe cannot be built.

| Filter | Value | Notes |
|--------|-------|--------|
| Region | `us` | US listings |
| Quote type | `EQUITY` | **No ETFs / funds** |
| Price | `intradayprice > 5` | Min price **above $5** |
| Liquidity | `avgdailyvol3m ≥ 750_000` | Mid-band of 500k–1M avg share volume |
| Exchanges | NMS, NYQ, NGM, NCM | Nasdaq + NYSE |
| Cap | 800 names | `SCAN_STAGE1_CAP` (deep-scan budget) |

If the custom screener fails (crumb / 401 / empty), Stage 1 falls back to Yahoo **predefined** screens (most actives / gainers / losers / etc.), still equity-filtered.

Observed in a workspace smoke test (2026-09-18): custom EquityQuery returned crumb **429**, predefined fallback still produced **~608** liquid equities (≫ emergency ~100 list). On Render, crumb often works and EquityQuery pagination applies.

If that also fails, Stage 1 uses the tiny emergency `SCAN_UNIVERSE` (~100 names) and labels the dashboard **Emergency universe**.

### 200-day and 50-day SMA flags

The scan does not drop names for sitting under the 200-day or 50-day SMA. `computeIdeaMetrics` sets `aboveSma200` and `aboveSma50` from the same daily bars it already downloads (`price > sma`). Names with fewer than 200 daily bars are still dropped (not enough history for the 200-day average). `stage15Count` is how many scored ideas are above both averages. `stage15BelowSma200Count` and `stage15BelowSma50Count` count the scored ideas under each average. `shortlistCount` is the Stage-1 list sent to scoring. The header chips **> 200 SMA** and **> 50 SMA** stay on by default, so the table looks the same until one of them is turned off. Group view includes below-200 names and the Above 200 DMA chip hides them until it is turned off.

Only names above both averages get catalyst news lookups. RVOL is always the last completed session versus the prior 10. Everyone else keeps `catalystStatus: 'unchecked'`. Earnings stays one calendar batch for every scored name.

### Stage 2 — deep metrics on every Stage-1 name with enough bars

For each Stage-1 symbol (Yahoo-first cascade: Yahoo → Finnhub → Stooq):

1. Daily bars → Kyle / Qullamaggie proxies (`computeIdeaMetrics`)
2. Keep the row when the history is long enough, including `aboveSma200: false` and `aboveSma50: false`
3. Earnings overlay (Finnhub calendar → Nasdaq)
4. Industry labels from the Finviz membership snapshot (the current top-12 group when the ticker is in one). Yahoo sector/industry and static `WATCHLIST_GROUPS` remain the fallback when the snapshot has no row. Those labels feed idea `groupId` / `groupName` and the internal group fallback. The Group Strength panel itself uses live Finviz groups (`GET /api/groups`). The detail header shows the Finviz group; Finnhub industry on the company block is secondary.
5. QQQ regime from live bars

**ADR extension from the 50 SMA** (`extensionAdr50` on every idea, scan and group drill-down):

- Canonical: `(price - sma50) / (price * (adrPct / 100))`
- Equivalent: `pctAboveSma50 / adrPct` when `pctAboveSma50 = ((price - sma50) / price) * 100`
- `TradingIdea.pctAboveSma50` stays `(price / SMA50 − 1) × 100` (SMA50 in the denominator) and is not removed
- ADR% is the mean of `(high − low) / close × 100` over the prior 20 sessions, excluding the latest bar
- Positive = extended above the 50 SMA; negative = below; zero when price equals the 50 SMA
- Null (UI `—`) when `adrPct <= 0`, `price <= 0`, or `sma50` is missing/non-finite
- Rounded to 2 decimals on the idea

The ideas table has an **Ext50** column and the detail panel a chip **Ext. 50SMA: +2.3 ADR**. The daily chart does not repeat that readout.

**Max ADR extension from 50 SMA** filter (Numeric group, after Near highs ≤): presets Any | < 5 ADR | < 4 | < 3 | < 2 | < 1. Normal-scan default **< 5 ADR** (`DEFAULT_FILTERS.maxExtensionAdr50 = 5`). Group view default **< 4** (`GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50 = 4`, `GROUP_VIEW_MAX_EXTENSION_ADR50`). When threshold T is selected, ideas with `extensionAdr50 != null` AND `extensionAdr50 > T` are excluded. Unknown (`null`) values are kept. Equality at T passes. Negative extensions (below the 50 SMA) always pass.

**ADR%** filter (Numeric group, after Max ADR extension): presets Any | > 3 | > 4 | > 5 | > 6 (`MIN_ADR_PCT_PRESETS`). Default **> 3** on the normal scan and in group view (`DEFAULT_MIN_ADR_PCT = 3`, field `minAdrPct`). The label reads "> N" but the gate is **inclusive**: a row passes when `adrPct >= N`. ADR% is the mean of (high − low) / close × 100 over the prior 20 sessions, excluding the latest bar. A row without a finite ADR% is kept. Saved filters older than v4 take the default (> 3) once; from v4 an explicit Any is kept.

Results are written to `data/scan-cache.json` (gitignored). Default staleness **45 minutes** (`SCAN_CACHE_STALE_MS`).

Payloads are stamped with `SCAN_CACHE_SCHEMA` (`server/scanCache.ts`). Schema 17 discards scans from before the 5-session tight box (box versus prior ADR, ATR ratio, shrinking ranges, volume dry-up, and close in the top third) and from before tight days counted only a range under 0.6× the prior 20-session ADR. Schema 16 discards scans from before session prints (the gap and extended-session volume) were removed from ideas. Schema 15 had discarded scans from before `leadingThemesMeta` when Stage 1 used the top 12 themes. Schema 14 discards scans from before daily RVOL was limited to the last completed session (time-of-day RVOL, `rvolTod`, `rvolSource`, and `intradayRvolMeta` are gone). Schema 13 had discarded scans from before those session prints were stored on ideas above both SMAs. Schema 12 had discarded scans from before the Stage 1.5 removal: there is no Stage 1.5 quote prefilter, and ideas no longer store grades, setup stage, setup type, surfer flags, or range-base detail. `stage15Count` is the count of scored names above both the 200-day and 50-day SMAs. Schema 11 had discarded scans from before `scanFreshness` on the cache meta (see **Scan freshness**). Schema 10 had discarded scans from before effective RVOL (time-of-day when the scan computed it, otherwise the prior-10 daily ratio) and the stored `rvol20` / `rvolDaily10` / `rvolTod` / `rvolSource` fields. Schema 9 had discarded scans from before grades required a Range Breakout label and tight consolidation. Those grade fields are gone. Schema 8 had discarded scans from before `isA`, `rangeBaseScore`, and `rangeBaseDetail`. Schema 7 had discarded scans from before the leading-groups universe dropped the liquid list and defaulted to 1-month ranking. Schema 6 had discarded scans from before a Range Breakout gate change. That label is gone. Schema 5 had discarded scans from before `extensionAdr50` (ADR multiples from the 50-day SMA). Schema 4 had discarded scans from before the ADR-relative surfer detail and the tight-consolidation 50/200 SMA fields. Catalyst fields are not stored in this file; they are merged onto the HTTP response from a separate cache. Schema 3 had added the first strict surfer / tight fields. Schema 2 had discarded scans from before the 1D-change fix: Yahoo `chartPreviousClose` on a 1-year chart is the close before that range, not the prior session, so those files stored a wrong `dayPct`. The next start throws an older file out and runs a fresh scan.

### Scan freshness

`GET /api/market/dashboard` and `GET /api/market/scan/status` return a top-level `scanFreshness` object. The same object is stored on the scan cache meta. The dashboard keeps its existing `asOf`; `scanFreshness.asOf` is that same completion time.

| Field | Meaning |
|-------|---------|
| `asOf` | ISO time the scan finished |
| `barsAsOf` | `YYYY-MM-DD` America/New_York date of the newest daily bar used. It is the max last-bar timestamp across scored ideas, converted with `Intl` (`America/New_York`). A scan before the cash open shows the prior session, because that session is the latest completed daily bar |
| `universeSize` | Tickers in the stage-1 universe before the stage-1 cap. On the leading-groups path this is the unique member count of the top 12 Finviz groups for `groupsPeriod` |
| `scannedCount` | Tickers sent to deep scoring, including names below the 200-day or 50-day SMA |
| `passedCount` | Ideas returned (`scanHitCount`) |
| `groupsPeriod` | `1d`, `1w`, `1m`, `3m`, or `6m` when the top-12 universe was used. Null on the Yahoo or emergency path |
| `groupsFetchedAt` | ISO time the Finviz groups payload used for that universe was fetched. Null if unknown |
| `membershipSnapshotDate` | `generatedAt` of `server/data/finviz-group-members.json`. Null when that file is missing or invalid |

The stats line under the filters formats this as local time (short zone name from `Intl`) with ET in parentheses, then the bar date, the universe, and the membership date. Null pieces are omitted. Shape: `Scan 14:25 GMT+1 (09:25 ET) · bars Oct 15 · universe 254 (top-12 groups, 1M) · membership Oct 12`. Browsers whose ICU data has an abbreviation may show `IST` instead of `GMT+1`.

Scans run on boot (when the cache is missing or stale), when the dashboard cache is empty, on **Refresh**, when the groups period changes, and when the scan source changes. A source switch reuses a fresh per-source slot when one exists. During the cash session the server also precomputes both sources. See **Scan precompute**. The membership snapshot is refreshed manually with `npm run build:groups`. The top-12 universe itself is unchanged.

### Scan precompute

While the production server is awake it keeps **both** Stage-1 sources warm during the NYSE cash session, so switching Groups ↔ Themes can activate a slot that is already on disk instead of waiting for a cold Themes ranking (~40s).

The window is an NYSE trading day (weekends and full-day holidays in `src/lib/etTime.ts` are skipped) with the America/New_York clock from **09:30 through 16:15** inclusive. DST follows `etParts`. The two sources never run at the same time. Each pass scans the **active** source first (the one `triggerScan` last set, default Groups), pauses, then scans the other. Immediately before the Themes scan the server calls `getThemesPerformance` and waits for `flushThemeFetches`, capped at about 90 seconds, so theme ranks are refreshed too.

| Env | Default | Meaning |
|-----|---------|---------|
| `SCAN_PRECOMPUTE_ENABLED` | on | `0`, `false`, or `off` disables the loop. Also off when `NODE_ENV=test` |
| `SCAN_PRECOMPUTE_INTERVAL_MS` | `900000` (15 min) | Time between passes. Values below 60 seconds are raised to 60 seconds |
| `SCAN_PRECOMPUTE_PAUSE_MS` | `5000` | Pause between the two sources |
| `SCAN_SLOT_FRESH_MS` | `1200000` (20 min) | Max age of a slot that can be served without a new scan while the window is open |

`server/prod.ts` starts the loop after group warm-up. The Vite dev middleware does not. Timers are unref'd.

**Per-source slots.** `data/scan-cache.json` stays the active view that `GET /api/market/dashboard` serves (schema 17, shape unchanged). Each source also has a sibling file next to that path: `scan-cache.groups.json` and `scan-cache.themes.json`. `SCAN_CACHE_PATH` moves all three. A scan always writes its own slot. It writes the active file only when that result's source and period are still the ones the user wants, so a background Themes pass does not replace a Groups dashboard.

**Switching sources.** The source control calls `POST /api/market/scan/refresh?reuse=fresh`. When that source's slot matches the period, is not an emergency fallback, and is fresh, the server copies the slot into the active cache and returns `{ status: "served-cached" }` with HTTP 200. No scan runs. The client then loads `/dashboard` and the existing freshness label shows that slot's real `asOf`. **Refresh** and period changes omit `reuse` and always scan. Any other `reuse` value is ignored.

A slot is fresh when its age is within `SCAN_SLOT_FRESH_MS`, or when the precompute window is closed and `asOf` is at or after **16:05 ET** on the most recent NYSE session that has already reached that time. A post-close scan therefore stays servable overnight, across the weekend, and on a holiday, until the next open window. A scan from before 16:05 does not.

**Lock.** Background precompute uses the same scan mutex as a user scan, so the two cannot overlap. It does not set the user-visible `scanning` flag, `startedAt`, `finishedAt`, `lastError`, or `progress`. Status adds `backgroundScanning`, `lastBackgroundError`, and `lastBackgroundFinishedAt`. If a user scan is requested while a background pass holds the lock, the request waits (about 250ms polls, up to about 150 seconds) and then runs. A second user scan while a user scan is running still returns `already-scanning`.

`GET /api/market/scan/status` includes a `precompute` object: `enabled`, `intervalMs`, `windowOpen`, `lastTickAt`, `lastTickStatus`, `nextTickAt`, and `slots` (`asOf`, `period`, `ideas` for each source).

**Render free tier.** The instance spins down after about 15 minutes without an inbound request. Timers do not fire while it is asleep. On wake, the usual boot scan runs when the active cache is missing or older than 45 minutes. About 20 seconds later, if the window is open and no scan is running, a boot pass fills only the slots that are not already fresh (it waits up to about 3 minutes for a boot scan to finish).

### API

| Endpoint | Role |
|----------|------|
| `GET /api/market/dashboard` | Cached dashboard JSON, including top-level `asOf` and `scanFreshness`. This is the active slot |
| `GET /api/market/scan/status` | Scanning flag, cache age, Stage-1 counts, `scanFreshness`, and `precompute` |
| `POST /api/market/scan/refresh` | Kick a scan (lock; 202 if started). `reuse=fresh` activates a fresh slot and returns 200 `served-cached` |
| `GET /api/market/health` | Key presence + cascade (no secrets) |
| `GET /api/market/snapshot?symbol=` | On-demand single-symbol cascade |
| `GET /api/market/bars/:symbol` | Last ~260 daily OHLCV bars for the detail chart (max 500; 15 min cache) |
| `GET /api/market/news/:symbol` | Latest headlines (Finnhub company-news, Yahoo search fallback; 10 min cache) |
| `GET /api/market/profile/:symbol` | Company facts (Finnhub profile2) + verified Wikipedia extract (24h cache) |
| `GET /api/groups` | Leading industry groups (Finviz live, or internal fallback) |
| `GET /api/groups/leaders?period=&slugs=` | Top snapshot members for up to 12 group slugs, ranked by computed performance (lazy; may return `pending`) |
| `GET /api/groups/:slug/stocks?period=` | That group's top 20 snapshot members by the selected period, scored with the same Stage-2 pipeline as the scan |

On server boot: load cache; if missing/stale, start a background scan. UI **Refresh** triggers `POST /api/market/scan/refresh` then reloads the cache.

### Group strength — Finviz leading groups

The panel (**Leading groups · Finviz live**) reads `GET /api/groups`. The server fetches the [Finviz industry performance](https://finviz.com/groups?g=industry&v=210&o=-perf13w&st=d1) page with a normal desktop Chrome User-Agent and parses the embedded `FinvizInitGroupsPerformance([...])` JSON. Columns are Finviz's own figures: **# / Group / Leaders / 1D / 1W / 1M / 3M / 6M** (1W is Finviz `perfW`, 3M is 13-week, 6M is 26-week; 1Y and YTD stay on the row tooltip). Every performance column, including 1W, sorts on click. Missing numbers stay `—`. Nothing is estimated.

| Situation | Response |
|-----------|----------|
| Cache younger than **12 minutes** | `source: "finviz"`, `stale: false` |
| Cache older than that | One shared refetch. Concurrent requests wait on the same fetch |
| Refetch fails and a previous payload exists | That payload with `stale: true` |
| Finviz blocked (403 / 429 / 503 or a challenge page), unparseable, or no cache yet | `source: "fallback"` — the existing internal ranking (`buildDynamicGroups` on current scan ideas) |

`fetchedAt` is when Finviz was fetched, or when the fallback ranking was computed. The UI polls about every 5 minutes and keeps the last good payload if a request fails. It shows **Finviz**, an amber **Fallback: internal ranking**, and/or an amber **stale** badge, plus local `updated HH:MM`.

**Period.** A segmented control in the header (`1D | 1W | 1M | 3M | 6M`, default **1M** when `qm-groups-period` is unset) is stored in `localStorage` key `qm-groups-period`. The selected period:

- re-ranks the table client-side (that period's performance descending; ties break toward the next-longer period, then the other Finviz performance fields; missing numbers sort last)
- highlights that period's column (1D / 1W / 1M / 3M / 6M)
- chooses which performance window ranks leaders and the group drill-down
- rebuilds the Stage-1 scan universe to members of the new top 12 (snapshot membership) and rescans, then the default filter bar still applies (including min DolVol $30M)
- resets the column sort to that period, descending

| Period | Finviz `o=` |
|--------|-------------|
| 1D | `-change` |
| 1W | `-perf1w` |
| 1M | `-perf4w` |
| 3M | `-perf13w` |
| 6M | `-perf26w` |

**Sortable headers.** Click **#**, **Group**, **Leaders**, **1D**, **1M**, **3M**, or **6M** to sort. Click again to flip direction. The active header shows a chevron. Dragging a column resize handle does not sort (the handle stops the click, and a drag larger than a few pixels is ignored). **Leaders** sorts by the in-scan count; groups whose count is still loading, failed, or unknown sort last in both directions. Column widths stay in `qm-groups-col-widths`. The mobile strip shows the selected period first.

**Leader definition.** A leader is one of the top 20 names in that group's membership snapshot (price &gt; $5 and average volume &gt; 750K at the time the snapshot was built) whose **computed** selected-period performance is **&gt; 0** and that **also appears in the current scan cache**. Scan membership is the cached full scan (Stage 1 names with enough bars). It is not a fresh check that the name is above the 200-day SMA. The cell is `N/D` (for example `3/18`), where `D` is how many of those top 20 have a real performance number. The tooltip lists up to five tickers, best selected-period performance first, and marks which are in the scan. One or two of those tickers also sit in small type on the group-name line. While the list is loading or the server still has members to price, the cell is `…`. On error it is `—` and the tooltip carries the error. If the scan cache is not ready, the cell shows the top ticker(s) without a count and the tooltip says the count is unknown. Groups outside the fetch window show `·` rather than spinning. The client requests leaders only for the first 25 groups in the current sort, plus the selected group, in batches of at most 12, and again when the period changes. A `pending: true` entry is retried with backoff (3s, then 6s, then 12s, up to 12 attempts).

`GET /api/groups/leaders?period=3m&slugs=a,b` validates `period` (`1d|1w|1m|3m|6m`) and each slug (`[a-z0-9]+`, max 12). Each entry is `{ slug, period, fetchedAt, stale, error?, pending?, leaders, top5, inScanCount, parsedCount, memberCount?, membership? }`. A leader row is `{ ticker, company, perf, price, changePct, relVolume, avgVolume, inScan }`. `perf` is the computed selected-period percent (`null` when there are not enough bars). `membership` is `{ source: "snapshot", generatedAt, stale }` when the snapshot was used. See **Membership snapshot** below.

**Group drill-down.** Clicking a Finviz group name (desktop row or mobile card) loads `GET /api/groups/:slug/stocks?period=`. The server ranks that group's snapshot members by the selected period, keeps the top 20 that have a performance number, then runs `scoreTickers` — the Stage-2 function the full scan uses (`fetchSymbolSnapshot` → `computeIdeaMetrics` → earnings). Tickers already in the scan cache are reused. Names below the 200-day SMA are **kept and flagged** (`aboveSma200: false`, characteristic `Below 200MA`, trend badge `<200`). Client filters are the **Scanner filters** section below. **Above 200 DMA** starts on, so below-200 members count as hidden until that chip is turned off or **Show all (incl. below 200 DMA)** is pressed. The table order is the selected period's `finvizPerf` descending (nulls last, ticker ascending on a tie). Above-200 names are not floated; below-200 names that pass the filters stay in that order and keep the flag. The `N shown` count, the empty state, and TradingView copy use the rows on screen. The normal scan (no group selected) sorts earnings-avoid last, then kyleScore, then above the 50-day SMA, then RVOL. Names with no bars go in `failed: [{ ticker, reason }]` and the table shows `N of D tickers had no data`. The response is `{ slug, label, period, order, source: "snapshot", fetchedAt, stale, ideas, failed, finvizPerf, perfByTicker, parsedCount, membership }`. `source` may still be `"finviz"` when `FINVIZ_SCREENER_LIVE=1` and that fetch succeeds. `finvizPerf` and `perfByTicker` both carry the computed period percent on the snapshot path. If the snapshot is missing, the slug is absent, or every member lacks performance data, the route returns **502** `{ error }` and the table shows that message with **Retry**. No rows are invented. Changing the period reloads the selected group. **Reset** (header, next to the period control, and in the results banner) clears the selection and puts the existing dashboard scan back in the table. It does not start a new scan. The external Finviz icon still opens `screener.ashx?v=111&f=ind_<slug>&o=<period order>` in the browser. Resizable columns still apply. TradingView copy uses the rows on screen. The row tooltip shows the computed period percent; the 1M / 3M columns stay the scanner's figures from the scored bars (the ideas table has no column-sort state, so group view order is the performance order). The banner reads `Group: X · top 20 by <period> perf · membership snapshot <date>`, with an amber **stale** tag when the snapshot is older than 14 days. The internal fallback panel still filters by `groupId` and still uses its own leader count (members within 10% of the 52-week high).

**Finviz request budget.** The groups page (`finviz.com/groups`) is still fetched at request time: concurrency **2**, at least **400 ms** between request starts, **10 s** timeout, desktop Chrome User-Agent, redirects followed. No proxy, cookie, or browser automation. That payload is cached **12 minutes**. A failed refetch keeps the last good groups payload and marks it `stale`. A challenge or consent page, or HTTP 403 / 429 / 503, falls back to the internal ranking when nothing is cached. With `FINVIZ_SCREENER_LIVE` unset, leaders and drill-down make **no** request to `finviz.com/screener.ashx`. Scored group payloads are cached **12 minutes** per `(slug, period, snapshot time)`.

### Membership snapshot

Render's IPs receive **HTTP 403** from `finviz.com/screener.ashx`. The groups page still answers from Render and stays the source of industry performance (1D / 1W / 1M / 3M / 6M columns). Membership is a file built where the screener answers, then read at request time. The build does not use a proxy, a cookie, or a browser, and it does not require Finviz Elite.

**Intended weekly Actions job.** A workflow at `.github/workflows/refresh-finviz-groups.yml` should run every Monday at **06:00 UTC** (GitHub may start a schedule a few minutes late). It checks out the default branch, runs `npm run build:groups`, and when Finviz is reachable and `server/data/finviz-group-members.json` changed, commits **only** that JSON and pushes it to the default branch (fast-forward, no `--force`). An unchanged file skips the commit. On HTTP **403** the job prints a notice, **exits 0**, and leaves the snapshot unchanged. The same exit 0 applies when the runner is otherwise blocked (429, 503, a Cloudflare challenge, or it cannot connect). A green run can still mean the file was not refreshed.

**The workflow file cannot ship yet.** A token without the `workflow` scope cannot add or update `.github/workflows/`. The token for this branch is in that state, so the YAML is not in the tree. The Monday schedule does not run until a token with the `workflow` scope pushes that file onto the default branch.

**Fallback.** Until that file lands, about weekly, on a home machine or any other host where `finviz.com/screener.ashx` answers:

```bash
npm run build:groups
```

That runs `scripts/buildGroupMembers.ts` (esbuild, then node). It reads industry slugs and names from the live groups page, then for each slug walks `screener.ashx?v=141` with `f=ind_<slug>,sh_price_o5,sh_avgvol_o750`, pages `r=1`, `r=21`, `r=41`, … until a page has fewer than 20 rows, and stops after 15 pages. The same polite queue as the groups fetch is used (concurrency 2, ≥400 ms gap, desktop Chrome User-Agent, 10 s timeout). A failed page is retried at most twice. A 403, 429, 503, or challenge page aborts the run. The destination `server/data/finviz-group-members.json` is replaced only after every group succeeds (temp file, then rename). An empty Finviz screen (`result_count` 0 and no table) is stored as zero tickers.

Commit `server/data/finviz-group-members.json` and push it to the default branch. Render's build command does not run this script.

The file shape is `{ version: 1, source: "finviz", sourceNote, generatedAt, filters: { minPrice: 5, minAvgVolume: 750000 }, groups: { [slug]: { name, tickers, companies?, count } } }`. Commit the JSON with the app. After a token with the `workflow` scope has pushed the workflow file, that job can commit the same JSON when its runner can reach Finviz. Render cannot rebuild it.

### Theme and sub-theme snapshot

Finviz's free **Theme** (40) and **Sub-theme** (268) screener filters are committed as `server/data/finviz-theme-members.json` (catalogs with parent theme, theme→tickers, sub-theme→tickers, and an inverted ticker→themes map). Build it with `npm run build:themes` from a host Finviz does not block (Render gets 403). It walks every `theme_*` and `subtheme_*` filter with a $1 / 50K-volume floor, about 400 requests and 3 minutes, and aborts without writing on a 403/429/challenge page. The server attaches `themes` / `subthemes` to Scanner and Market Pulse rows and serves `GET /api/pulse/themes/catalog` and `GET /api/pulse/themes/ticker/:symbol`. Tickers can belong to several themes. The Theme and Sub-theme filters mean "has this theme"; names Finviz does not tag are excluded while a filter is on. Refresh weekly right after `npm run build:groups` and commit both JSON files.

**When to refresh.** About weekly, with the fallback above until the Actions file is on the default branch. Industry membership drifts slowly. The header and the group banner show `Membership: snapshot YYYY-MM-DD`. Older than **14 days** adds an amber **stale** tag. Leaders still compute from a stale file; the tag is the reminder. A slug that Finviz adds after the snapshot returns `not in membership snapshot; run npm run build:groups` on that entry (leaders) or as the stocks error. A missing or invalid file returns `Membership snapshot missing` / `Membership snapshot invalid` the same way. Nothing is filled in with a guess.

**Period math.** For each snapshot member the server loads one daily-bar snapshot (`fetchSymbolSnapshot`: Yahoo chart, then Finnhub, then Stooq). That one fetch fills every period, so changing 1D / 1W / 1M / 3M / 6M does not fetch again. The quote cache lives about **15 minutes** (a failed symbol about **60 seconds**) and in-flight loads share one call.

Lookback is completed daily bars **before** the session that produced `price`:

| Period | Return |
|--------|--------|
| 1D | `price / prevClose − 1`, with `prevClose` from `resolvePrevClose` (the prior session close; Yahoo `chartPreviousClose` on a 1-year chart is about a year ago and is not used) |
| 1W | price vs the close **5** sessions back |
| 1M | **21** sessions |
| 3M | **63** sessions |
| 6M | **126** sessions |

Finviz's own columns are Perf Week, Perf Month (about 4 weeks), Perf Quart (13 weeks) and Perf Half (26 weeks), roughly 5 / 20 / 65 / 130 sessions. A few percentage points of difference versus Finviz is expected. Too few bars returns `null` (shown as `—`). Relative volume, when present, is the price-session share volume divided by the mean of the 20 completed bars before it and is **not** scaled up for the portion of the session still ahead, so an intraday print sits below Finviz's relative volume. Average volume is the mean of up to 63 daily bars. The scan cache's idea perf fields are a different window and are not copied; bars already in the market-data cache are reused.

Members are ordered by that percent descending, nulls last, ticker ascending on a tie. The leader pool is the top 20.

**Request-time cost.** One leaders call prices cached symbols immediately and starts at most **40** uncached symbols or about **8 seconds**, with **4** workers and a **50 ms** gap. Groups that still have unpriced members come back `{ pending: true }` with an empty leader list so the UI keeps showing `…` and polls. Drill-down of a single group prices every member of that group, then scores the top 20. After the scan cache exists, a background warm-up (at most **2** workers, **200 ms** gap) prices members of the top **25** industries by the current Finviz 3-month figure. It never blocks the scan. `GROUP_WARMUP=0` turns it off. The default is on.

On Render's free tier a cold instance has an empty quote cache and the dyno may be asleep. The first leaders paint can take several poll rounds (each round up to about 8 seconds, plus Yahoo latency) before the visible groups finish. Warm-up shortens the next load of the top 25 while the process stays up. A sleeping free instance pays the cold cost again.

**Env**

| Variable | Default | Effect |
|----------|---------|--------|
| `GROUP_WARMUP` | on | `0` disables the background member warm-up |
| `FINVIZ_SCREENER_LIVE` | off | `1` tries `finviz.com/screener.ashx` first for leaders and drill-down, then uses the snapshot if that fetch fails. Leave unset in production |
| `GROUP_MEMBERS_PATH` | `server/data/finviz-group-members.json` | Override the snapshot path |

**Limitations of the snapshot path**

- Performance is computed here. It can differ from Finviz's 4-week / 13-week / 26-week figures by a few points, and 1W is 5 sessions.
- A cold leaders request for many groups is bounded per call and finishes across polls. It is not a single instant answer.
- "In the scan" is membership in the cached full scan. That cache includes names below the 200-day and 50-day SMAs. It is not a fresh 200-SMA check of every snapshot ticker outside that cache.
- Names Finviz adds to an industry show up after the next `npm run build:groups`. Until then that slug errors.
- The 15-page cap is 300 names. A group that still had a full page at the cap is stored with `truncated: true`.
- Provider failures stay as `null` performance or, on drill-down when nobody in the group has a number, as an error. No figure is estimated.

### Rate limits / free tier

| Lever | Default | Notes |
|-------|---------|--------|
| Stage 1 | Yahoo screener | Avoids Finnhub 60/min for universe pass |
| SMA flags | Daily bars inside scoring | `aboveSma200` / `aboveSma50` on every scored idea. No quote prefilter |
| Stage 2 concurrency | 6 | `SCAN_STAGE2_CONCURRENCY` |
| Stage 2 gap | 25 ms | `SCAN_STAGE2_GAP_MS`. Skipped when the snapshot is already cached |
| Snapshot cache TTL | 10 min | `MARKET_CACHE_TTL_MS` |
| Scan cache stale | 45 min | `SCAN_CACHE_STALE_MS` |
| Cascade | Yahoo-first on bulk scan | Finnhub still used when helpful |
| Finviz groups cache | 12 min | `finviz.com/groups` only, unless `FINVIZ_SCREENER_LIVE=1` |
| Finviz concurrency | 2 | Groups fetch (and the snapshot build): 400 ms minimum gap, 10 s timeout |
| Member quote cache | 15 min | One daily-bar snapshot covers every leader period. Failures expire in 60 s |
| Leaders budget | 8 s or 40 symbols | Uncached names per leaders call; unfinished groups return `pending` |
| Group warm-up | top 25, 2 workers | After the scan cache exists and the scan lock is free. `GROUP_WARMUP=0` disables it |
| Scan precompute | 15 min, both sources, sequential | Cash session only (09:30–16:15 ET). `SCAN_PRECOMPUTE_ENABLED=0` disables it |
| Leaders batch | 12 slugs | Client asks only for the visible window (about 25) plus the selected group, and polls pending slugs |

### Limitations

- Finnhub free tier is **60 calls/min**. News, profile, and quote/candle share that budget with the scan.
- Yahoo search news and Wikipedia REST were not verified from Render IPs; they may 403 / 429 there. The UI then shows empty or error states.
- Wikipedia matching is conservative: a disambiguation or a page whose title/extract does not share the company core name yields **no description**.
- Yahoo screener / chart endpoints are **unofficial** and may break or rate-limit (crumb 429).
- Stage-1 liquidity uses **share volume**, not dollar volume (Yahoo screener field `avgdailyvol3m`).
- Stage-1 is capped (~800). Deep scoring runs on that list. Only names above both the 200-day and 50-day SMAs get catalyst lookups. RVOL is the last completed session versus the prior 10.
- Near-high / momentum narrowing is intentionally light in Stage 1. The 200-day and 50-day chips (default on) hide names under those averages after scoring.
- Finviz HTML for the groups page can change or block the request. A block is shown as fallback or an error. Leader counts are computed from the membership snapshot, not estimated.
- The screener parser (snapshot build, and the optional live path) maps columns by header text. A missing expected header fails the parse. The build walks every page until a short page or 15 pages. Request-time leaders do not call the screener unless `FINVIZ_SCREENER_LIVE=1`.
- "In the scan" is membership in the cached full scan. That cache includes names below the 200-day and 50-day SMAs. It is not a fresh 200-SMA check of every snapshot ticker outside that cache.
- Group drill-down prices every snapshot member of that one group, then scores the top 20. Names already in the scan cache skip the scorer. Provider keys are optional; Yahoo is tried first. A cold group can take a while.
- The membership file goes stale as industries change. The intended Monday **06:00 UTC** Actions job (`npm run build:groups`, commit the JSON when Finviz is reachable, exit 0 on 403) is not in the repo: a token with the `workflow` scope has to push `.github/workflows/` first. Until then, run `npm run build:groups` weekly on a host that can reach Finviz and commit `server/data/finviz-group-members.json`. See **Membership snapshot**.
- The 1W column is Finviz's week performance (`perfW`, about 5 sessions); leaders for 1W use 5 completed sessions.

## Ticker detail panel

Clicking a result row (or a watchlist row) opens a **split detail sheet** immediately: a daily candlestick chart on the left and the existing detail content on the right (metrics, news, company profile). There is no second expand step and no dimmed backdrop. The results table stays in the page underneath, so another row click switches the ticker. The chart and the panel update together. While the new bars load, the previous chart stays up with a small “Loading SYMBOL…” label. A slower response for an earlier ticker is ignored.

### Chart

The chart is TradingView Lightweight Charts (lazy-loaded chunk): daily candles, a volume histogram, and SMA 10 / 20 / 50 / 200 chips (10 / 20 / 50 / 200 on by default). Each visible price SMA prints its current value on the right price axis (`lastValueVisible`, coloured with that series; `priceLineVisible` stays off). Vol SMA 20 stays on the volume scale without that label. The crosshair legend shows OHLCV. The header shows ticker, name, and last price / day change from the selected idea. The mini sparkline in the panel is a visual only. These controls are client-only (no schema bump).

**Volume SMA 20.** The **Vol SMA 20** chip (on by default) draws the 20-session average of share volume on the volume scale, solid `#38bdf8`. A missing or negative volume counts as 0 so the window stays on the same bars. Price SMA 20 stays `#59c2ff` on the price scale.

**Colours and toggles.** Each SMA chip, including Vol SMA 20, has a colour input (`aria-label` such as "SMA 10 colour") and an on/off toggle. **Save as default** writes localStorage key `qm.chartSmaPrefs.v2` as `{ colors, enabled }` for `10`, `20`, `50`, `200`, and `vol20`. Changing a colour or a toggle in the session does not write storage until that button. A bad colour or a non-boolean enabled entry keeps that key's default. If v2 is absent and `qm.chartSmaColors.v1` is present, those colours are copied, `enabled` stays at the code defaults (all on, including SMA 10), and v2 is written. An older unversioned `qm.chartSmaColors` value is used the same way when v1 is also absent. A present v2 key wins, including corrupt JSON, which loads the defaults and does not throw. **Reset** writes the code defaults back (`#c792ea`, `#59c2ff`, `#ffcc66`, `#e6edf3`, `#38bdf8`, every line on).

**Measure.** **Measure** is off by default. The first click stores point A and the second stores point B. Each click uses that bar's close, not the cursor's Y price. The badge shows `(B − A) / A × 100` and the dollar change `B − A`, with the two dates. Between the clicks the badge previews the crosshair bar's close. **Clear** drops the points and leaves Measure on. Clicking Measure while it is on clears the points and turns it off. Esc turns Measure off and clears the points without closing the sheet (a colour input still keeps Esc for its own popup). The OHLC readout still follows the crosshair. A start close at or below 0 has no percent.

**Right margin.** The last candle sits 10 bars (`CHART_RIGHT_OFFSET_BARS`, `timeScale.rightOffset`) left of the price axis. The offset is set when the chart is created and again immediately before and after `fitContent`. In Lightweight Charts v5 that fit includes `rightOffset` in the fitted range when `rightOffsetPixels` is unset, so the gap is empty bars rather than the last print pinned to the axis.

**Desktop (1024px and up).** The sheet is fixed to the right. It defaults to about 70% of the viewport and always leaves the leading-groups column plus a 240px strip of the results table clickable. Drag the sheet’s left edge to change that width, and drag the divider between the chart and the panel to change the split. Preferred floors are 560px for the chart and 380px for the panel; on a viewport that cannot fit both plus the strip, the panes scale down (absolute floors 200px / 160px) instead of covering the table. **Maximize chart** expands the same side-by-side split over the whole viewport and toggles back. Maximize is not remembered. Widths are stored in `qm-split-sheet-width` and `qm-split-panel-width`.

**Keyboard.** While the sheet is open, ArrowUp / ArrowDown move through the rows currently shown in the results table and wrap at the ends. Those keys are ignored when focus is in an input, textarea, select, or contentEditable. Esc and the X close the chart and the panel together and move focus back to the selected row when that row is on screen. While Measure is on, Esc turns Measure off and clears its points instead of closing the sheet; the next Esc closes. Esc still closes from the search box (search does not handle Esc). It does not close when focus is on a native `<select>`, a datalist input, or a date / time / color input, so that control can dismiss its own popup.

**Narrow screens (under 1024px).** One full-viewport sheet scrolls as a single column: header (ticker, name, close), chart at about 52vh (minimum 280px, pinch-zoom and touch pan on the chart), then metrics, news, and profile. Tap targets are at least 40px. The sheet pads for the safe area, and the page behind it does not scroll.

Bars come from `GET /api/market/bars/:symbol`, which reuses `fetchSymbolSnapshot` (Yahoo chart → Finnhub → Stooq). About a year of daily bars is typical (~260); the handler returns at most the last 500, sorted ascending, with null/NaN rows dropped. Cache **15 minutes** per symbol, with in-flight de-dup. A failed load shows the error and **Retry**. Nothing is invented.

**Limitations.** Arrow keys follow the results table, not the watchlist order. The watchlist column sits under the desktop sheet until you close it, narrow it, or leave Maximize. On a short desktop the 560 / 380 floors cannot be met without covering the results strip, so both panes are narrower than that. The divider and the left edge are pointer drags (same handles as the main layout) and are not shown under 1024px.

**Latest news** (`GET /api/market/news/:symbol`): Finnhub `/company-news` for the last 7 days when `FINNHUB_API_KEY` is set. On missing key, HTTP 401 / 403 / 429, other errors, or zero items, the server falls back to Yahoo Finance search (`/v1/finance/search?newsCount=10&quotesCount=0`) with a normal desktop User-Agent. Only `http(s)` URLs are kept; items are deduped by URL/headline, newest first, capped at 10. Cache **10 minutes**, in-flight de-dup, stale-on-error. The panel shows up to 8 headlines (new tab, `rel="noopener noreferrer"`), an honest empty state (**No recent news found**), or **News unavailable**.

**Company description** (`GET /api/market/profile/:symbol`): facts from Finnhub `/stock/profile2` (name, industry, exchange, market cap in USD, website). Finnhub has no prose extract, and Yahoo `quoteSummary` is not used (it needs a crumb/cookie session). A short description is taken from the public Wikipedia REST summary **only when the page is verified**: OpenSearch by the Finnhub company name, skip disambiguation pages, and require the normalized core name (Inc / Corp / Ltd / Holdings / Group / Co / PLC / Class stripped) to match the title or extract. Otherwise the description is omitted. Trimmed to 2–3 sentences (≤ ~420 characters). Cache **24 hours**; negative results **1 hour**.

All three routes validate `:symbol` with `/^[A-Z0-9.\-^]{1,12}$/` after upper-casing and return **400** `{ error: "Invalid symbol" }` otherwise. Timeouts are 8 seconds. Nothing is invented: empty and error states are shown as-is.

| Cache | TTL | Notes |
|-------|-----|--------|
| Bars | 15 min | Wraps `fetchSymbolSnapshot` |
| News | 10 min | Stale payload kept if a refresh fails |
| Profile | 24 h / 1 h negative | Wikipedia miss is not guessed |

## Sort

**Default view (normal scan):** **> 200 SMA** and **> 50 SMA** on. Sort order: earnings `avoid` last, then kyleScore, then above the 50-day SMA, then RVOL descending. Group view order is unchanged (selected-period performance descending, nulls last, ticker ascending).

**QQQ regime:** header still shows **QQQ 10>20** and ST direction. When ST is **Downtrend**, the header shows a soft warn. That warn does not change the sort.

## Scanner filters

One shared predicate (`passesFilters` in `src/lib/ideaFilters.ts`) applies every control in the normal scan and in group view. The only group-view difference inside the predicate is that `groupId` is not applied again, because that id already selected the group payload.

The request was clarified to ONE filter labeled **> 200 SMA** (`ABOVE_200_DMA_LABEL`, `requireAbove200`, default **on**). It means price above the 200-day SMA (`idea.aboveSma200`, not recomputed in the browser). The scan scores names below the 200-day and 50-day SMAs and keeps them in the payload. The chip sits in the **SMA** group with the other SMA toggles, starts checked, and uses the same on/off chip colors as the other filter chips. Turning it off lets below-200 names through this predicate. It does not add a second 200-day control and it is not three filters.

Filter bar order (the same chips in the normal scan and in group view; only the baseline defaults differ). Each group has a small muted label:

1. **Search** — ticker prefix or exact, name, group.
2. **Group** — selected industry (`groupId`), with a clear control when one is set.
3. **Numeric** — Min RVOL, Min DolVol, Near highs ≤, Max ADR extension from 50 SMA, ADR%.
4. **SMA** — > 10 SMA, > 20 SMA, > 50 SMA, > 200 SMA (`requireSma10` / `requireSma20` / `requireSma50` / `requireAbove200`). "> 50 SMA" is the old Require 50 SMA control; the field name is still `requireSma50`.
5. **Tight consolidation** — its own chip. The Tight badge sits in the Tight column next to the day counts.
6. **Earnings** — Clear, Alert, Avoid. Clear and Alert start on. Avoid starts off.
7. **Grade** — Any, A or better, A+ or better, A++. Default Any.
8. **Other** — Has catalyst. When catalyst coverage is known the bar shows `Catalyst: checked X of Y candidates`. With Has catalyst on, pending and unchecked ideas are excluded and the bar adds `N ideas not yet checked`.

`passesFilters` does not read retired keys: `stages`, `setupTypes`, `requireSurfer10` / `20` / `50`, `showAllSetups`, `requireA`, `requireAPlus`, `requireAPlusPlus`, or `aPlusOnly`.

**Near highs ≤** (same select in the normal scan and in group view; one control, field `maxPctFromHigh`): presets **Any | 5% | 8% | 10% | 15% | 20%**. Select only. Default **Any** (`null`) applies no distance filter. Distance is `abs(min(0, pctFrom52wHigh))`, so a print above the 52-week high counts as 0. A selected preset T hides ideas whose distance is greater than T. The previous free-number input on this same field defaulted to 100, which hid nothing; `migrateStoredFilters` maps 100 and any value ≥ 100 to Any, keeps 5, 8, 10, 15, and 20, and snaps every other finite number to the nearest preset (the lower preset when two are equally close).

**Min DolVol** (`minAvgDollarVol`): the FiltersBar control is millions of dollars. It compares `avgDollarVol`, the mean of close × volume over the prior **20** sessions, excluding the latest bar (`BAR_WINDOWS.dolVolSessions`). Normal scan default is **$30M** (`DEFAULT_MIN_AVG_DOLLAR_VOL` = 30_000_000). Group view default is **$30M** (the same `DEFAULT_MIN_AVG_DOLLAR_VOL`). `passesFilters` hides a row when that average is a finite number below the floor. A missing average is kept. `migrateStoredFilters` fills a missing or non-numeric value with $30M and clamps a negative number to 0. A blank input is stored as 0.

**Normal scan baseline** (`DEFAULT_FILTERS`): > 200 SMA on, > 50 SMA on, > 10/20 SMA off, Tight consolidation off, min RVOL 0, Min DolVol **$30M**, Near highs ≤ **Any** (no filter), max ADR extension from 50 SMA **< 5 ADR**, earnings Clear and Alert (Avoid off), grade Any, Has catalyst off, search empty. With those two SMA chips on, names under either average stay in the payload and stay out of the table.

**Group-view baseline** (`GROUP_VIEW_DEFAULT_FILTERS`): the same values except > 50 SMA, > 10/20 SMA, and Tight consolidation are off. Min DolVol is **$30M** (`DEFAULT_MIN_AVG_DOLLAR_VOL`). > 200 SMA stays on. Near highs ≤ stays **Any**. Max ADR extension from 50 SMA is **< 4** (`GROUP_VIEW_MAX_EXTENSION_ADR50` = 4). ADR% is **> 3** (inclusive). While a group is selected the filter bar shows and edits this state. The normal scan filters are left alone, so they come back when the group is cleared. Changing the group, or pressing **Reset** on the filter bar, returns the group-view state to that baseline. Filter-bar **Reset** also restores the normal scan filters to `DEFAULT_FILTERS` and keeps the selected group. The group-panel **Reset** (next to the period control, and in the results banner) clears the group and brings those scan filters back. It does not start a new scan.

Every control applies as soon as it is pressed, including when the value equals a baseline. Turning Above 50 SMA back on hides or shows rows immediately. PR #5's rule (ignore a group filter that still equals the scanner default) is gone, which is why those controls used to look dead in group view.

The banner `Showing N of M group stocks (filters hiding K)` counts every row the active group filters remove, including Above 200 DMA. A group whose members include below-200 names and an earnings Avoid therefore opens as, for example, `Showing 17 of 20 group stocks (filters hiding 3)`. **Show all (incl. below 200 DMA)** turns Above 200 DMA off and sets every other group filter to its most permissive value (no SMA requirement, min RVOL 0, min dollar volume $0, Near highs ≤ Any, max ADR extension from 50 SMA Any, min ADR% Any, all earnings statuses, catalyst off, search cleared) so the full member list is shown. The Above 200 DMA chip toggles that gate by itself. Rows that are shown below the 200-day SMA keep the `<200` trend badge and the `Below 200MA` characteristic. TradingView copy and the shown count use the rows on screen. Order stays the selected period's performance descending, nulls last, ticker ascending on a tie.

The scan scores names below the 200-day and 50-day SMAs and keeps them in the payload. The > 200 SMA and > 50 SMA chips (both default on) hide them; turn either chip off to show those names. Group view includes them. Names in the payload with `aboveSma200: false` are still subject to the other chips (Above 50 SMA is on by default). Normal-scan filters are stored in localStorage under `qm.scanFilters.v7` (`FILTERS_STORAGE_VERSION` 7) as the filter fields plus `filtersVersion`. Group-view filters stay in memory. A `qm.scanFilters.v6` blob is promoted to v7 once, and so are `qm.scanFilters.v5`, `qm.scanFilters.v4`, `qm.scanFilters.v3`, `qm.scanFilters.v2`, and `qm.scanFilters.v1`. A blob older than v7 whose `earningsStatuses` lists every status (the previous default) is rewritten to Clear and Alert. Any other saved earnings set is kept, and a v7 blob that opts into Avoid stays opted in. `requireA`, `requireAPlus`, `requireAPlusPlus`, `aPlusOnly`, `stages`, `setupTypes`, `requireSurfer10` / `20` / `50`, and `showAllSetups` are dropped and cannot hide rows. A blob older than v4 gets `minAdrPct = 3`. A v4, v5, v6, or v7 blob keeps an explicit Min ADR% value, including Any. A missing or corrupt value loads the normal-scan defaults and does not throw. If a stored filter object has no `requireAbove200`, it is read as on (`migrateStoredFilters`) and does not throw. `hasCatalyst` migrates as a boolean and does not throw. A missing `maxExtensionAdr50` migrates to the normal-scan default of 5. Explicit `null` stays Any. A non-numeric value falls back to 5. A missing `maxPctFromHigh`, a stored 100, or any value ≥ 100 is read as `null` (Any). Exact near-highs presets 5, 8, 10, 15, and 20 are kept; other finite numbers snap to the nearest preset.

## Search

**Search across the scanned pool.** Matching is ticker prefix or exact, plus name and group name, keeping the haystack of ticker, name, group name, and characteristic tags. `passesFilters` still treats search as an AND gate. The table pipeline (`selectVisibleIdeas` in `src/lib/ideaFilters.ts`, used by `useDashboard` and group view) is different: when the search box (trimmed) is non-empty, every scanned idea that matches search is shown, even if it fails other filters. Those rows carry `searchOverride` and a muted **outside filters** tag. A one-line note reads: "Search shows matches from the whole scanned pool, ignoring filters".

**Server ticker lookup.** When the search text looks like a ticker (1–6 characters, letters/digits/`.`/`-`) and that exact symbol is not in the scanned pool, the client waits 500 ms and calls `GET /api/market/idea/:symbol` (10-minute client cache, abort stale requests). Demo mode skips the lookup. The server validates `^[A-Z][A-Z0-9.\-]{0,9}$` after uppercase, scores that one symbol with `scoreTickers([symbol])` (below-SMA names are kept), caches 10 minutes per symbol (in-flight de-dup via `createSymbolCache`), and returns `{ idea, outsideScan: true, asOf }` or `404 { error: "No market data for SYM" }` (provider detail is logged server-side; misses are negative-cached 10 minutes). Catalyst merge runs when the in-memory cache already has a result. Group id/name come from the Finviz membership snapshot when the ticker is a member (otherwise Other). The leading-groups universe, scan caps, and scan cache are unchanged. The row is tagged **outside scanned groups** and bypasses the filter bar the same way other search matches do. The bar shows `Looking up MRNA…` / `MRNA not found` while that request is in flight or misses.

## Watchlist (manual)

The Watchlist panel holds **only** tickers you add or pin. Scans never insert names.

- **Storage:** `qm.userWatchlist.v2` in browser localStorage. Insertion order is stored (oldest first). The panel **displays newest first**. Cap **200**; adding past the cap is refused with an inline message. Corrupt JSON or a wrong shape loads as an empty list and never throws.
- **Add:** type or paste in the panel (Enter or **Add**). Separators: commas, spaces, semicolons, newlines. A leading `$` is stripped; symbols are uppercased. Pattern: 1–5 letters, optional class suffix (`BRK.B` / `BRK-B` / `PBR-A`). Duplicates against the current list are skipped. Feedback looks like `Added 3, skipped 2 duplicates, rejected: FOO$ (invalid)`.
- **Pin:** the ideas table star and the detail-panel pin write the same list (same module/hook). Unpin or the row **x** removes that ticker.
- **Clear all:** inline confirm (`Clear all N? Yes / No`, no `window.confirm`). Disabled when empty. After a clear, **Cleared N tickers — Undo** restores the previous list until the next add/remove/pin or 15 seconds.
- **Not in the current scan:** the row still shows. If the ticker is in `data.ideas`, the panel uses that scan row (price, 1D %, kyleScore, RVOL, ADR%). Otherwise it lazily calls `GET /api/market/quote/:symbol` (price, prevClose, dayPct, asOf, source; symbol validated with `parseMarketSymbol`; cache ~60s; at most 3 in flight). Scan-only metrics render as `-`. States: `Loading...`, `Unavailable` + Retry, `No data` (invalid/delisted) with remove. Fetch never blocks the panel; display order does not wait on quotes.
- **Migration:** `qullamaggie.userWatchlist.v1` is read once when v2 is missing. Tickers you had explicitly pinned or added (`pinned` or `source === 'manual'`) are kept; scan-populated **auto-added** unpinned rows are dropped. The result is written to v2 and the v1 key is removed.
- **Limitations:** localStorage is per-browser / per-device and is not synced. Clearing site data clears the list.

Catalyst text is a real headline (or a dated earnings-calendar line). It is never invented. The scan file leaves `catalyst` null; the HTTP response fills it.

## Market data cascade (no silent demo)

For each scan symbol the server tries, in order:

1. **Finnhub REST** (official free tier) — `/quote` (+ `/stock/candle` when the plan allows). If candles are blocked on free tier, Finnhub quote is kept and daily bars are filled from Yahoo (`finnhub+yahoo`).  
2. **Yahoo Finance chart** (full) — **unofficial** public endpoints; no key; **may break** without notice; not an official API  
3. **Stooq** daily CSV — optional third public source  

If **all** providers fail for **all** symbols:

- The app does **not** load `DEMO_DASHBOARD`
- UI shows **“Could not load live data”** with Retry
- Zero fake tickers/prices

Partial symbol failures are skipped; surviving live rows still render.

### Demo mode (explicit only)

```bash
VITE_MARKET_DATA_MODE=demo
```

Use only for local UI work. Default when unset: **`live`**.

## Stack

- Vite + React + TypeScript  
- Tailwind CSS v4 (`@tailwindcss/vite`)  
- Recharts (sparklines)  
- TradingView Lightweight Charts (`lightweight-charts`, Apache-2.0) for the split-view daily candle chart  
- Lucide icons  
- Vite middleware proxy for Finnhub / Yahoo / Stooq (`/api/market/*`)

## Project layout

| Path | Role |
|------|------|
| `src/data/watchlist.ts` | `SCAN_UNIVERSE` + industry groups + scan batch defaults |
| `src/data/demoData.ts` | Seed data — demo mode only |
| `src/adapters/marketData.ts` | Live scan / demo adapters (no live→demo fallback) |
| `src/lib/metrics.ts` | RVOL, ADR%, SMAs, kyleScore |
| `src/lib/tightConsolidation.ts` | Tight consolidation (`TIGHT_CONFIG`) |
| `src/lib/userWatchlistStore.ts` | Manual watchlist localStorage (`qm.userWatchlist.v2`) |
| `server/yahooScreener.ts` | Stage-1 Yahoo EquityQuery client (crumb + pagination). Fallback when leading groups cannot be built |
| `server/leadingGroupsUniverse.ts` | Default Stage-1 universe: members of the top-12 Finviz groups for the selected period |
| `server/scanEngine.ts` | Stage-1 → deep score + cache writer |
| `server/scanCache.ts` | `data/scan-cache.json` load/save + scan lock |
| `server/marketProxy.ts` | Cascade + TTL cache + Vite middleware (`/api/market/*` including bars/news/profile/quote) |
| `server/marketQuote.ts` | Quote payload (price, prevClose, dayPct) + 60s cache |
| `server/marketBars.ts` | Bars payload shaping (last 500, sort, drop NaN) + 15 min cache |
| `server/tickerNews.ts` | Finnhub company-news + Yahoo search fallback, 10 min cache |
| `server/tickerProfile.ts` | Finnhub profile2 facts + verified Wikipedia summary, 24h cache |
| `src/lib/chartData.ts` | Pure `toCandles` / `toVolume` / `smaSeries` / `volumeSmaSeries` / `measurePctChange` |
| `src/lib/chartSmaColors.ts` | SMA colour and enabled prefs (`qm.chartSmaPrefs.v2`; migrates `qm.chartSmaColors.v1`) |
| `src/lib/splitLayout.ts` | Split-sheet width clamp, row keyboard index, Esc / typing guards |
| `src/components/DailyChartPanel.tsx` | Lazy-loaded candlestick + volume + SMA chart, volume SMA, measure, colour pickers |
| `src/components/SplitDetailSheet.tsx` | Row-click split sheet: chart beside detail, maximize, Esc / X |
| `server/finvizGroups.ts` | Finviz leading-groups fetch, 12-minute cache, `/api/groups` routes |
| `server/finvizParse.ts` | Pure `FinvizInitGroupsPerformance` parser |
| `server/finvizHttp.ts` | Shared Finviz fetch queue (concurrency 2, 400 ms gap, 10 s) |
| `server/finvizScreener.ts` | Optional live screener fetch (`FINVIZ_SCREENER_LIVE=1` only) |
| `server/finvizScreenerParse.ts` | Header-driven screener HTML parser |
| `server/groupMembers.ts` | Snapshot load, validation, staleness, page collection |
| `server/groupPerformance.ts` | Period returns from provider bars, quote cache, leaders time budget |
| `server/groupLeaders.ts` | `GET /api/groups/leaders` from the snapshot |
| `server/groupStocks.ts` | Group drill-down: snapshot top 20 + `scoreTickers`, 12-minute cache |
| `server/groupWarmup.ts` | Background warm-up of the top 25 groups |
| `server/data/finviz-group-members.json` | Committed membership snapshot. Refresh with weekly `npm run build:groups` until a `workflow`-scoped token can push the Monday 06:00 UTC Actions job |
| `scripts/buildGroupMembers.ts` | Builds that file from a host that can reach Finviz |
| `server/fixtures/finviz-screener-performance-sample.html` | Trimmed real screener table used by parser tests |
| `src/lib/groupPeriod.ts` | Period → Finviz order, slug checks, leader-count definition |
| `src/hooks/useGroups.ts` | Client poll of `/api/groups` (keeps last good payload) |
| `src/hooks/useGroupLeaders.ts` | Lazy `/api/groups/leaders` for the visible groups |
| `src/hooks/useDashboard.ts` | Load + filters + kyleScore sort |
| `src/components/WatchlistPanel.tsx` | Manual watchlist UI |
| `src/components/*` | Header, table, filters, drawer |

## How to extend / tune the scan

1. **Liquidity / price** — Stage 1 is the members of the top 12 Finviz groups for the selected period (default **1M**, `LEADING_GROUPS_PERIOD`). `SCAN_STAGE1_CAP` (default 800) caps the list. The Yahoo fallback still uses env `SCAN_MIN_AVG_VOL` (default 750000) and `SCAN_MIN_PRICE` (default 5). The client Min DolVol filter defaults to $30M on a normal scan and in group view. It does not change the server universe.
2. **SMA chips** — the server no longer prefilters the 200-day or 50-day SMA. `STAGE2_CONCURRENCY` and `STAGE2_GAP_MS` are unchanged. Catalyst lookups run only for names above both averages. RVOL is the last completed session versus the prior 10 for every scored name.
3. **Staleness** — `SCAN_CACHE_STALE_MS` (default 45m).
4. **Emergency list** — edit `SCAN_UNIVERSE` in `src/data/watchlist.ts` only as a last-resort fallback.
5. **Catalysts** — categories, weights, the 48h window, and the Finnhub budget live in `src/lib/catalyst.ts` and `server/catalystService.ts` (`CATALYST_FETCH`). They are not part of the scan file.

## Metrics

| Term | Meaning |
|------|---------|
| **RVOL** | Volume of the last completed session divided by the average of the 10 sessions before it. A daily number, not an intraday print. Shown as `0.87x`. `rvol20` is the same session versus the prior 20 and is not what filters use |
| **ADR%** | 20-day average of (high−low)/close × 100 |
| **% from 52w high** | Distance below ~252-day high |
| **1M / 3M / 6M perf** | Close vs ~21 / ~63 / ~126 trading days ago |
| **Group 1D / 1W / 1M / 3M / 6M** | Finviz industry performance (3M = 13-week, 6M = 26-week). The panel ranks by the selected period. 1W has its own sortable column (Finviz `perfW`). Fallback: average of scan members' returns in that internal group |
| **Leaders `N/D`** | Of the top 20 snapshot members with a computed selected-period performance (price &gt; $5 and avg volume &gt; 750K when the snapshot was built), how many are &gt; 0 and also sit in the current scan cache |
| **earningsDate / daysToEarnings / earningsStatus** | Next earnings from Finnhub calendar (Nasdaq fallback); `avoid` = same/next trading day; `alert` ≈ 2 trading days; `clear` otherwise. Earnings `avoid` sorts last. It does not change kyleScore |
| **DolVol / Avg $ volume** | 20-session average of close × volume, excluding the latest bar. Normal-scan and group-view filter default $30M |
| **SMA200 / SMA50 / SMA20 / SMA10** | Simple moving averages of daily closes |
| **aboveSma200** | **Above 200 DMA** filter (ONE filter, default on). Price above the daily 200-SMA. The scan keeps names below it; the chip hides them |
| **aboveSma50** | Filter **> 50 SMA** (`requireSma50`) defaults **ON** on the normal scan and off in group view |
| **priorRunPct / tightDays / baseLengthDays** | Kyle-style consolidation proxies. The Tight column prints `tightDays/baseLengthDays`. |
| **kyleScore** | Heuristic score for sorting — **not** Kyle’s official Rating. Below the 200-day SMA it is `below200Score` (1). Otherwise it starts at 3, adds points for the loose SMA flags, near the high, RVOL, prior run, and ADR%, and clamps to 3–5. It does not read a grade. |
| **tightConsolidation** | Strict contraction flag (see below). The **Tight** badge sits in the Tight column. Requires price above the 50-day and 200-day SMAs. |
| **hasCatalyst / catalyst** | True when an important headline (or a past earnings date) falls inside the rolling 48h window. `catalyst` is the display headline. See Catalyst classification. |

## RVOL

`idea.rvol` is the volume of the last completed session divided by the average of the 10 sessions before it. It is a daily number, not an intraday print. Before 16:00 ET on a trading day, Yahoo's last daily bar can be today's partial bar. That bar is left out until the cash close, so RVOL stays on the previous completed session. After the close, on weekends, and on full-market holidays, the last bar is that completed session. `rvolDaily10` stores the same ratio. `rvol20` is the last completed session divided by the prior 20 and is not what filters use.

Min RVOL (`passesFilters`), kyleScore (`rvolHigh` / `rvolMid`), catalyst candidates (`CATALYST_FETCH.rvolMin` and the candidate sort), and the ideas-table RVOL sort all read `idea.rvol`. The figure is frozen at scan time. It is not a live quote.

Yahoo's free 5-minute bars do not support a time-of-day RVOL. Session sums do not match `regularMarketVolume` or the daily bar, and prior sessions miss the opening and closing auctions. That pass, `rvolTod`, `rvolSource`, and `intradayRvolMeta` are removed. RVOL does not add a chart request of its own: it uses the daily bars the scan already fetched.

## Kyle Breakout Database field mapping (@kyletrades_)

All Kyle-style fields are **computed from live daily bars** in `src/lib/metrics.ts`. This dashboard does **not** read Notion rows for scoring.

| Kyle / Characteristics column (approx.) | Our field | Proxy definition |
|------------------------------------------|-----------|------------------|
| Inc% / prior run into base | `priorRunPct` | % from the lowest low in the ~63 sessions **before** a recent ~15-day base window into that base’s high |
| Tight / consolidation days | `tightDays` | Count of the last 15 sessions whose range is under 0.6× the average range of the 20 sessions before that window. A close near SMA10 or SMA20 does not count |
| Over Days / base length | `baseLengthDays` | Trailing streak of below-average-range days (up to ~40) |
| Above / below 200MA | `aboveSma200` | **Above 200 DMA** (ONE filter, default on). The scan keeps below-200 names. Off shows them. Group view includes them and flags them |
| DolVol | `dollarVolume` | 20-day avg close × volume |
| ADR% | `adrPct` | Same as above |
| Rating (stars) | `kyleScore` | Heuristic 3–5; **not** Kyle’s official Rating |
| Market 10&gt;20 / ST | `marketRegime` | From live **QQQ** bars |

## Tight consolidation

`src/lib/tightConsolidation.ts` flags a 5-session box near the highs. `ok` requires every criterion. An NR7 or inside day inside the window is a tag only and does not decide the flag. SMA10 and SMA20 are not part of this rule. Fewer than 200 bars, a zero ADR, or a non-positive price fails closed with finite zeros.

1. **5-day box.** `(highest high − lowest low) / lowest low × 100` over `recentWindow` ≤ `boxAdrMultipleMax` × ADR%. ADR% is the average of `(high−low)/close×100` over the `adrSessions` immediately before the window.
2. **ATR ratio.** Average true range of the window divided by the average true range of the `atrSessions` before it ≤ `atrRatioMax`. True range is `max(high−low, |high−prior close|, |low−prior close|)`. The first bar of each ATR window uses the previous bar's close.
3. **Shrinking ranges.** Average range% of the last `shrinkRecent` sessions is strictly under the average range% of the first `shrinkFirst`. Equal ranges fail.
4. **Volume dry-up.** Average volume of the window divided by the average volume of the `volumeBaselineSessions` immediately before it ≤ `volumeRatioMax`, and the lowest-volume session of the last `volumeLowLookback` sessions falls inside the window. A tie with an earlier day still passes. The baseline does not include the window.
5. **Close in the box.** `(last close − box low) / (box high − box low)` ≥ `closePosMin`. A flat box (high equals low) passes.
6. **Location.** Price within `nearHighMaxPct` of the 52-week high (`pctFrom52wHigh >= -10`, same convention as metrics) and strictly above the 50-day and 200-day SMAs.

`closeSpreadPct` is still stored: `(max close − min close) / min close × 100` over the window. It is not a tight-pass rule. The setup grade uses it (at or under 3%).

| Constant | Value | Notes |
|----------|-------|-------|
| `recentWindow` | 5 | Sessions in the box |
| `adrSessions` | 20 | ADR% immediately before the window |
| `boxAdrMultipleMax` | 1.5 | Box percent versus that ADR |
| `atrSessions` | 20 | ATR immediately before the window |
| `atrRatioMax` | 0.7 | Window ATR / prior ATR |
| `shrinkRecent` | 2 | Latest sessions in the shrink check |
| `shrinkFirst` | 3 | Opening sessions in the shrink check |
| `volumeBaselineSessions` | 50 | Volume average immediately before the window |
| `volumeRatioMax` | 0.8 | Window volume versus that baseline |
| `volumeLowLookback` | 10 | Driest of these must sit in the window |
| `closePosMin` | 0.667 | Last close in the top third of the box |
| `nearHighMaxPct` | 10 | `pctFrom52wHigh >= -10` |
| `highLookback` | 252 | Same 52-week window as metrics |
| `sma50Period` | 50 | Price must be above this average |
| `sma200Period` | 200 | Price must be above this average |
| `nr7Sessions` | 7 | Tag only: smallest high−low of this many sessions |

The **Tight** badge sits in the Tight column next to `tightDays/baseLengthDays`. Filter chip **Tight consolidation** (`requireTight`, default off) is its own group. The detail panel lists the 5-day box, ATR ratio, shrinking ranges, volume ratio, volume dry-up, close in the box, close spread, days, near the 52-week high, above SMA50, and above the 200-day SMA. An NR7 or inside day shows a small chip. The tooltip falls back when an older payload is missing the new fields.

**Limitations.** The 5-session window is short; one wide bar blows the box. The 52-week high is the high of the last 252 daily bars, not a split-adjusted vendor field. Requiring 200 bars means a newly listed name cannot pass.

## Catalyst classification

An idea **has a catalyst** when at least one **important** news item was published within the last **48 hours** (`CATALYST_WINDOW_HOURS`, 2 × 24h rolling, measured from fetch time, using the publication datetime, not the calendar day). Important means the **headline** classifies into a volume-moving category and the score is at least `CATALYST_MIN_SCORE` (3.0). The issuer has to be the **subject** of that headline. Precision wins over recall: a loose ticker tag or a name buried later in the headline does not count.

Score = heaviest matching category weight + `CATALYST_EXTRA_CATEGORY_BONUS` (0.25) per extra distinct category, capped at `CATALYST_EXTRA_CATEGORY_CAP` (0.75), plus analyst bonuses. A lone analyst item weighs 2, so it qualifies only with a big-firm name (`ANALYST_BIG_FIRM_BONUS` +1) or a price-target raise (`ANALYST_PT_BONUS` +1). `breaking` weighs 2 and does not qualify alone. `product_launch` and `insider_inst_buy` are 3.0 rather than the illustrative 2.5 so one clear launch or insider buy meets the floor.

Earnings **already reported** inside the same 48h window count as category Earnings (a real earnings-calendar date, source “earnings calendar”, no invented URL). That path does not change future-earnings `earningsStatus` / `classifyEarningsProximity`. A name can be `avoid` for an upcoming report and still have a catalyst from a different headline. Previews (“ahead of earnings”, “earnings preview”, “what to expect”) are noise.

The Has-catalyst filter counts **both** directions. It is about volume-moving news. The table badge and the detail panel show direction (positive, negative, or mixed) explicitly. Pending and unchecked ideas do not pass the filter. The bar states how many ideas are not yet checked.

| id | Label | Weight | Direction |
|----|-------|--------|-----------|
| `mna` | M&A | 5 | positive, strong (noise does not veto) |
| `fda_clinical` | FDA / clinical | 5 | positive, strong |
| `fda_reject` | FDA rejection | 5 | negative |
| `earnings` | Earnings | 4 | positive, or negative on a miss |
| `guidance` | Guidance | 4 | positive, or negative on a cut |
| `offering_dilution` | Offering / dilution | 4 | negative |
| `contract_deal` | Contract / partnership | 3.5 | positive |
| `index_inclusion` | Index inclusion | 3.5 | positive |
| `buyback_dividend` | Buyback / dividend | 3 | positive |
| `activist_squeeze` | Activist / squeeze | 3 | positive |
| `regulatory_win` | Regulatory win | 3 | positive |
| `spinoff` | Spin-off | 3 | positive |
| `downgrade` | Downgrade | 3 | negative |
| `lawsuit_probe` | Lawsuit / probe | 3 | negative |
| `product_launch` | Product launch | 3 | positive |
| `insider_inst_buy` | Insider / institutional buy | 3 | positive |
| `analyst` | Analyst | 2 | positive; needs a big firm or a price-target raise |
| `breaking` | Breaking | 2 | positive; does not qualify alone |

A category counts only when its pattern matches the **headline**. The summary may only confirm direction (an earnings miss or a guidance cut on a headline that already matched) or add the big-firm / price-target analyst bonus. It cannot add a category, and it cannot mark the item as noise. A 2026-10-02 Finnhub pass showed company-news returning wires about other companies, with `related` set to the queried symbol on every row, and summaries mentioning deals the headline never did. A same-day Yahoo pass tagged other companies' stories onto NVDA and AMD the same way.

**Category guards.** `downgrade` matches `downgrad(e|es|ed|ing)`, or `cut` / `cuts` / `cutting` of a rating or price target (including “cut to Sell / Hold / Underperform”), or `lower(s)` / `lowered` / `reduce(s|d)` of a rating or price target. It does not match “down”, a cost or production cut, or “lowered expenses”. `buyback_dividend` matches an announcement: announces, authorizes, or approves a share repurchase or buyback, a repurchase or buyback program, a special dividend, a dividend hike, raises or initiates a dividend, or a stock split. “Returned $X to shareholders” and a “buyback-to-dividend split” explainer do not match. “Live Updates of … Outlook” is not a guidance change.

An item counts only when the issuer is the **subject** of the headline (`headlineMentionsIssuer`, then `itemConcernsIssuer`):

- The ticker appears as `(TICKER)`, `$TICKER`, `NASDAQ:TICKER`, or `NYSE:TICKER`, or as a **standalone uppercase** word of 3 or more letters, at a word index below `SUBJECT_MAX_WORD_INDEX` (**5**, the first five whitespace-separated words). A 1–2 letter ticker has no standalone match.
- Or the company's **first significant name word** (4+ letters; legal suffixes and generic words such as Inc, Corp, Holdings, Technologies stripped) is in that same window. Later words in the name do not match on their own. A closed compound does not match a shorter word (`ExxonMobil` is not `Exxon`).
- A name or ticker immediately followed by a hyphen modifier (`-backed`, `-owned`, `-linked`, `-powered`, `-based`, `-led`, `-funded`, `-supported`, `-focused`, `-related`, `-style`, `-ready`, `-rival`) is not the subject. “Nvidia-Backed Nebius Acquires …” is not an NVDA catalyst. A possessive still counts: “AMD's World Labs Buyout” is AMD.
- Or the headline opens with a leading `Company (TICKER)` pattern: at most `SUBJECT_LEADING_NAME_WORDS` (**4**) capitalized words, then `(TICKER)`. An acquisition verb in that prefix does not count.
- The issuer is not only the **object** of another party's `acquires` / `buys` / `purchases` / `orders` / `deploys` / `adopts` (including those inflections). `<Issuer> acquires …`, `<Issuer> to be acquired`, and `<Issuer> agrees to be acquired by …` stay. `<Other> to acquire <Issuer>` stays when the issuer is still inside the first five words. `<Other> acquires <Issuer>` does not, even inside the window.
- Yahoo `relatedTickers` and Finnhub `related` **never admit a row on their own**, including a Finnhub list that is only the queried symbol and a multi-ticker list. If a list is present and **omits** the symbol, the row is dropped unless the subject match is in the first `SUBJECT_RELATED_OVERRIDE_WORDS` (**3**) words.

Checked on 2026-10-02 headlines: “Nvidia-Backed Nebius Acquires Inferize…” is not an NVDA catalyst (the name is only a hyphen modifier of Nebius). “AMD's World Labs Buyout” is an AMD catalyst. “La Rosa Holdings Acquires Next-Generation NVIDIA GPUs…” is not an NVDA catalyst (NVIDIA is the sixth word and the object of Acquires). “ExxonMobil Returned $9.4 Billion to Shareholders… Here's the Buyback-to-Dividend Split.” is not an NVDA buyback. “EMS Broadens Product Offering … with Acquisition of …” is not an AMD deal, and “Product Offering” is not a share offering. “HPE stock … $1.2 billion AMD Helios order” counts for HPE and not for AMD. “Paramount antitrust settlement approved, Warner Bros. merger cleared” **does** count for Warner Bros. Discovery as M&A: “Warner” is word index 4, and the line is a merger clearance rather than a comparison or an acquires-object.

When every Finnhub row fails that check, the ticker falls through to Yahoo search, same as an empty Finnhub body. Yahoo does not spend a Finnhub token.

**Noise** vetoes the item unless M&A or FDA / clinical also matches **in the headline**: listicles (“stocks to watch”, “top/best stocks”, “stocks to buy”), “why it is up/down today” recaps, “should you buy”, “is it a buy”, “is … a buy/stock”, “here's the/why/how/what”, “returned $… to shareholders”, “which … stock”, “vs.” / “vs” comparisons, “X or Y” (ticker or capitalized name), “better buy/stock”, “why did … jump/fall/…”, Zacks rank, trending-stock blurbs, “what you need to know”, “analyst says”, rating reiterations (reiterates, maintains, reaffirms, keeps/stays a rating), earnings previews, earnings-call transcripts, podcasts. “Soars/Surges N% as” is noise **unless** the same headline matches earnings or guidance, so “Accenture (ACN) Soars 15.8% as Q4 Earnings …” stays an earnings catalyst. Publisher “Motley Fool” is noise. A bare “Zacks” publisher is not.

**Research encoded in the weights** (keyword classifier, not a model of abnormal returns):

- Qullamaggie, “How to master a setup: Episodic Pivots” (qullamaggie.com): earnings and guidance, FDA / biotech, contracts and partnerships, regulatory / political news, sector-wide repricing.
- Qullamaggie / Kullamägi EP study guide (kristjankullamagi.com/setups/episodic-pivot/): earnings and guidance, regulatory decisions, FDA / clinical events, major contracts, partnerships.
- qullamaggie.net, “Catalysts that create explosive moves”: earnings surprise, new contracts or orders, rapid earnings or sales growth, guidance above consensus.
- NBER w13090, “The Earnings Announcement Premium and Trading Volume”: earnings announcements concentrate abnormal volume.
- PLOS ONE 2024, “How does news affect biopharma stock prices?” (about 503k releases): acquisition news had the most positive abnormal returns; product development, investment, regulation, earnings guidance, and analyst ratings were significant; failed or halted development was strongly negative.
- PMC9439234, “Reaction of sponsor stock prices to clinical trial outcomes”: Phase 2/3 and Phase 3 outcomes matter most, especially for small or early biotech.
- Review of Financial Studies 2011 / NBER w14971, “When are analyst recommendation changes influential?”: only about 10–12% of rating changes move the price visibly, more often from star analysts and away from consensus. Upgrades and price-target raises count at a lower weight; reiterations are excluded; a named large firm adds a small bonus.
- EventStudyTools comparative event-type page: M&A targets, then buybacks (about +3–4%), earnings surprises, dividend increases or splits (about +1–3%), analyst recommendations (about 1–3%).

**Rate limit and honesty.** Finnhub’s free tier is 60 calls/min shared with the scan, so catalyst Finnhub calls are capped at **25/min** with concurrency 2 (`CATALYST_FETCH`). Yahoo search does not spend a Finnhub token. A 429 respects Retry-After (capped at 60s) and that ticker falls through to Yahoo. Candidates are scored names above both the 200-day and 50-day SMAs that are also in tight consolidation, or have effective RVOL ≥ 1.5, or |day %| ≥ 4. The set is capped at 120, tight consolidation first, then higher RVOL. Names below either average stay `unchecked` and are not fetched. Group view enriches that group’s ideas (already the top 20) with the same cap. Per-ticker cache TTL is 20 minutes, including a checked miss. Failures use a 5-minute negative TTL and keep a previous success (stale-on-error). Enrichment runs in the background after a scan and on dashboard / group-stock reads. It does not block the response and it is not written into `data/scan-cache.json`.

A cold cache reports `hasCatalyst: false` and `catalystStatus: 'pending'` for candidates, `'unchecked'` for everyone else. The payload includes `catalystMeta: { checked, pending, failed, unchecked, candidates, asOf, windowHours, finnhubCalls, yahooCalls, maxFinnhubCallsPer60s }`. The client refetches the dashboard a few times with backoff while `pending > 0`. There is no separate catalyst polling route.

**Limitations.** Keywords miss paraphrases and can fire on a coincidental phrase. The subject window drops a real item when the company is named only after the first five words, including an analyst-led line such as “Wells Fargo bullish on BP, downgrades Exxon Mobil…”. A line that leads with the issuer (“Exxon Mobil downgraded, BP upgraded…”) still counts; “upgraded” in that same headline also matches Analyst, so the direction is mixed. A closed compound such as “ExxonMobil” does not match the word “Exxon”. Related-ticker lists never create a catalyst. The classifier does not read the article body. Yahoo and Finnhub headlines are whatever those feeds returned; an empty feed is an honest miss, not a fabricated catalyst. Unchecked names are hidden when the filter is on, and the bar says so. Big-firm detection is a name list, not a measure of analyst influence.

## License / disclaimer

Personal dashboard UI. Not affiliated with Kristjan Qullamaggie or Kyle. Not financial advice. Yahoo Finance and Stooq access is unofficial and unsupported.
