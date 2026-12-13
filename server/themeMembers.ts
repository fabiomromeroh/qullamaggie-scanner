/**
 * Finviz Theme / Sub-theme membership snapshot: types, validation, load, lookup.
 * Built weekly by `npm run build:themes` from a host that can reach finviz.com
 * (Render IPs get HTTP 403 from the screener). Request-time handlers only read it.
 * A ticker can carry several themes and sub-themes; nothing here is inferred.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

export const THEME_SNAPSHOT_VERSION = 1
export const THEME_PAGE_SIZE = 20
export const THEME_MAX_PAGES = 15

/** Same size floor as the industry membership snapshot (`sh_price_o1`, `sh_avgvol_o50`). */
export const THEME_MIN_PRICE = 1
export const THEME_MIN_AVG_VOL = 50_000

export const THEME_SOURCE_NOTE =
  'Theme and Sub-theme membership from the public Finviz screener (v=141) filtered with f=theme_<slug> or f=subtheme_<slug> plus sh_price_o1,sh_avgvol_o50 (size floor: price > $1, average volume > 50K). Catalog (slugs, labels, sub-theme parent) is read from the screener page filter definitions. A ticker can belong to several themes and sub-themes. Paginated with r=1,21,41… Built on a host that can reach finviz.com because Render IPs receive HTTP 403 from the screener. Tickers Finviz does not tag have no entry.'

export interface ThemeEntry {
  name: string
  tickers: string[]
  count: number
}

export interface SubthemeEntry extends ThemeEntry {
  /** Parent theme slug (Finviz `group`). */
  theme: string
}

export interface TickerThemes {
  themes: string[]
  subthemes: string[]
}

export interface ThemeSnapshot {
  version: 1
  source: 'finviz'
  sourceNote: string
  generatedAt: string
  filters: { minPrice: number; minAvgVolume: number }
  themes: Record<string, ThemeEntry>
  subthemes: Record<string, SubthemeEntry>
  tickers: Record<string, TickerThemes>
}

export type ThemeSnapshotLoad =
  | { ok: true; snapshot: ThemeSnapshot; mtimeMs?: number }
  | { ok: false; error: string }

export interface ThemeCatalogResponse {
  generatedAt: string
  themes: { slug: string; name: string; count: number }[]
  subthemes: { slug: string; name: string; theme: string; count: number }[]
}

export interface ThemeFields {
  themes: string[]
  subthemes: string[]
}

const SLUG_RE = /^[a-z0-9]+$/
const TICKER_RE = /^[A-Z0-9.-]+$/
const INVALID = 'Theme snapshot invalid; run npm run build:themes'

export function isThemeSlug(value: string): boolean {
  return SLUG_RE.test(value)
}

export function themeSnapshotPath(): string {
  return process.env.THEME_MEMBERS_PATH
    ? resolve(process.env.THEME_MEMBERS_PATH)
    : resolve(process.cwd(), 'server/data/finviz-theme-members.json')
}

export function buildThemeScreenerUrl(
  kind: 'theme' | 'subtheme',
  slug: string,
  offset: number,
  priceToken: string,
  avgVolToken: string,
): string {
  if (!isThemeSlug(slug)) throw new Error(`invalid ${kind} slug`)
  const url = new URL('https://finviz.com/screener/stocks')
  url.searchParams.set('v', '141')
  url.searchParams.set('f', `${kind}_${slug},${priceToken},${avgVolToken}`)
  url.searchParams.set('r', String(offset))
  return url.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tickerList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of value) {
    if (typeof t !== 'string' || !TICKER_RE.test(t) || seen.has(t)) return null
    seen.add(t)
    out.push(t)
  }
  return out
}

function slugList(value: unknown, known: Record<string, unknown>): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const out: string[] = []
  for (const s of value) {
    if (typeof s !== 'string' || !(s in known) || seen.has(s)) return null
    seen.add(s)
    out.push(s)
  }
  return out
}

/** Inverted ticker map from the two forward maps. Sorted so the file diffs cleanly. */
export function invertThemeMembers(
  themes: Record<string, { tickers: string[] }>,
  subthemes: Record<string, { tickers: string[] }>,
): Record<string, TickerThemes> {
  const out: Record<string, TickerThemes> = {}
  for (const slug of Object.keys(themes).sort()) {
    for (const t of themes[slug]!.tickers) (out[t] ??= { themes: [], subthemes: [] }).themes.push(slug)
  }
  for (const slug of Object.keys(subthemes).sort()) {
    for (const t of subthemes[slug]!.tickers) (out[t] ??= { themes: [], subthemes: [] }).subthemes.push(slug)
  }
  return out
}

export function validateThemeSnapshot(value: unknown): ThemeSnapshotLoad {
  const bad: ThemeSnapshotLoad = { ok: false, error: INVALID }
  if (!isRecord(value)) return bad
  if (value.version !== THEME_SNAPSHOT_VERSION || value.source !== 'finviz') return bad
  if (typeof value.generatedAt !== 'string' || !Number.isFinite(Date.parse(value.generatedAt))) return bad
  if (typeof value.sourceNote !== 'string' || !value.sourceNote.trim()) return bad
  if (!isRecord(value.filters)) return bad
  const { minPrice, minAvgVolume } = value.filters
  if (typeof minPrice !== 'number' || typeof minAvgVolume !== 'number') return bad
  if (!isRecord(value.themes) || !isRecord(value.subthemes) || !isRecord(value.tickers)) return bad

  const themes: Record<string, ThemeEntry> = {}
  for (const [slug, raw] of Object.entries(value.themes)) {
    if (!isThemeSlug(slug) || !isRecord(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return bad
    const tickers = tickerList(raw.tickers)
    if (!tickers || raw.count !== tickers.length) return bad
    themes[slug] = { name: raw.name.trim(), tickers, count: tickers.length }
  }
  const subthemes: Record<string, SubthemeEntry> = {}
  for (const [slug, raw] of Object.entries(value.subthemes)) {
    if (!isThemeSlug(slug) || !isRecord(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return bad
    if (typeof raw.theme !== 'string' || !(raw.theme in themes)) return bad
    const tickers = tickerList(raw.tickers)
    if (!tickers || raw.count !== tickers.length) return bad
    subthemes[slug] = { name: raw.name.trim(), theme: raw.theme, tickers, count: tickers.length }
  }
  const tickers: Record<string, TickerThemes> = {}
  for (const [sym, raw] of Object.entries(value.tickers)) {
    if (!TICKER_RE.test(sym) || !isRecord(raw)) return bad
    const t = slugList(raw.themes, themes)
    const s = slugList(raw.subthemes, subthemes)
    if (!t || !s) return bad
    tickers[sym] = { themes: t, subthemes: s }
  }
  // The inverted map must agree with the forward maps. Never trust a half-edited file.
  const expected = invertThemeMembers(themes, subthemes)
  const expectedKeys = Object.keys(expected)
  if (expectedKeys.length !== Object.keys(tickers).length) return bad
  for (const sym of expectedKeys) {
    const got = tickers[sym]
    const want = expected[sym]!
    if (!got || got.themes.join() !== want.themes.join() || got.subthemes.join() !== want.subthemes.join()) return bad
  }

  return {
    ok: true,
    snapshot: {
      version: 1,
      source: 'finviz',
      sourceNote: value.sourceNote.trim(),
      generatedAt: value.generatedAt,
      filters: { minPrice, minAvgVolume },
      themes,
      subthemes,
      tickers,
    },
  }
}

/** One theme / sub-theme / ticker per line so a refresh stays reviewable in diff. */
export function formatThemeSnapshot(snapshot: ThemeSnapshot): string {
  const block = (name: string, map: Record<string, unknown>, last: boolean): string[] => {
    const keys = Object.keys(map).sort()
    const lines = [`  ${JSON.stringify(name)}: {`]
    keys.forEach((k, i) => {
      lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(map[k])}${i === keys.length - 1 ? '' : ','}`)
    })
    lines.push(last ? '  }' : '  },')
    return lines
  }
  return [
    '{',
    `  "version": ${snapshot.version},`,
    `  "source": ${JSON.stringify(snapshot.source)},`,
    `  "sourceNote": ${JSON.stringify(snapshot.sourceNote)},`,
    `  "generatedAt": ${JSON.stringify(snapshot.generatedAt)},`,
    `  "filters": ${JSON.stringify(snapshot.filters)},`,
    ...block('themes', snapshot.themes, false),
    ...block('subthemes', snapshot.subthemes, false),
    ...block('tickers', snapshot.tickers, true),
    '}',
    '',
  ].join('\n')
}

/** Write via a temp file in the same directory. Rename only after the bytes are on disk. */
export function writeThemeSnapshotAtomic(snapshot: ThemeSnapshot, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = resolve(dirname(dest), `.${basename(dest)}.${process.pid}.tmp`)
  try {
    writeFileSync(tmp, formatThemeSnapshot(snapshot))
    renameSync(tmp, dest)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      /* temp already gone */
    }
    throw err
  }
}

const loadCache = new Map<string, { mtimeMs: number; snapshot: ThemeSnapshot }>()

export function clearThemeSnapshotCache(): void {
  loadCache.clear()
}

export function loadThemeSnapshot(path = themeSnapshotPath()): ThemeSnapshotLoad {
  if (!existsSync(path)) return { ok: false, error: 'Theme snapshot missing; run npm run build:themes' }
  let mtimeMs = 0
  try {
    mtimeMs = statSync(path).mtimeMs
  } catch {
    return { ok: false, error: 'Theme snapshot missing; run npm run build:themes' }
  }
  const cached = loadCache.get(path)
  if (cached && cached.mtimeMs === mtimeMs) return { ok: true, snapshot: cached.snapshot, mtimeMs }
  try {
    const validated = validateThemeSnapshot(JSON.parse(readFileSync(path, 'utf8')))
    if (!validated.ok) {
      loadCache.delete(path)
      return validated
    }
    loadCache.set(path, { mtimeMs, snapshot: validated.snapshot })
    return { ok: true, snapshot: validated.snapshot, mtimeMs }
  } catch {
    loadCache.delete(path)
    return { ok: false, error: INVALID }
  }
}

/** Theme / sub-theme slugs for one ticker. Empty arrays when Finviz does not tag it. */
export function themesForTicker(snapshot: ThemeSnapshot | null | undefined, symbol: string): ThemeFields {
  const hit = snapshot?.tickers[symbol.trim().toUpperCase()]
  return hit ? { themes: [...hit.themes], subthemes: [...hit.subthemes] } : { themes: [], subthemes: [] }
}

/**
 * Attach `themes` / `subthemes` slug arrays to rows keyed by `ticker` (or `symbol`).
 * Missing or invalid snapshot → rows come back unchanged, never with guessed tags.
 */
export function attachThemes<T extends { ticker?: string; symbol?: string }>(
  rows: readonly T[],
  snapshot: ThemeSnapshot | null | undefined = loadSnapshotOrNull(),
): Array<T & Partial<ThemeFields>> {
  if (!snapshot) return [...rows]
  return rows.map((row) => {
    const sym = row.ticker ?? row.symbol
    if (!sym) return row
    return { ...row, ...themesForTicker(snapshot, sym) }
  })
}

export function loadSnapshotOrNull(): ThemeSnapshot | null {
  const loaded = loadThemeSnapshot()
  return loaded.ok ? loaded.snapshot : null
}

export function themeCatalog(snapshot: ThemeSnapshot): ThemeCatalogResponse {
  return {
    generatedAt: snapshot.generatedAt,
    themes: Object.entries(snapshot.themes)
      .map(([slug, t]) => ({ slug, name: t.name, count: t.count }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    subthemes: Object.entries(snapshot.subthemes)
      .map(([slug, t]) => ({ slug, name: t.name, theme: t.theme, count: t.count }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}
