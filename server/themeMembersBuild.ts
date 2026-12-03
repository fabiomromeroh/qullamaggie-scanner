/**
 * Build the Theme / Sub-theme membership snapshot from the free Finviz screener.
 * Same polite queue, retries, and abort-on-block rules as the industry snapshot:
 * a block, challenge, or exhausted retry aborts before the destination file is replaced.
 */
import { finvizLiquidityTokens } from '../src/lib/groupPeriod.ts'
import { finvizFetchText, looksLikeFinvizChallenge } from './finvizHttp.ts'
import { collectGroupMembers, withRetries } from './groupMembers.ts'
import { balancedJson, FinvizScreenerBlocked, screenerPageFromHtml } from './groupMembersBuild.ts'
import {
  THEME_MAX_PAGES,
  THEME_MIN_AVG_VOL,
  THEME_MIN_PRICE,
  THEME_PAGE_SIZE,
  THEME_SOURCE_NOTE,
  buildThemeScreenerUrl,
  invertThemeMembers,
  isThemeSlug,
  validateThemeSnapshot,
  writeThemeSnapshotAtomic,
  type SubthemeEntry,
  type ThemeEntry,
  type ThemeSnapshot,
} from './themeMembers.ts'

export const THEME_CATALOG_URL = 'https://finviz.com/screener/stocks'

export interface ThemeCatalog {
  themes: { slug: string; name: string }[]
  subthemes: { slug: string; name: string; theme: string }[]
}

interface FilterOption {
  value?: unknown
  label?: unknown
  group?: unknown
  isEliteOnly?: unknown
}

function filterOptions(html: string, key: 'theme' | 'subtheme'): FilterOption[] | null {
  const marker = `{"key":"${key}"`
  const start = html.indexOf(marker)
  if (start < 0) return null
  const raw = balancedJson(html, start)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { options?: unknown }
    return Array.isArray(parsed.options) ? (parsed.options as FilterOption[]) : null
  } catch {
    return null
  }
}

/**
 * Theme and Sub-theme options from the screener page's filter definitions.
 * Skips "Any" and the Elite-only "Custom" entry. Returns null when the page
 * does not carry the definitions (block page, layout change).
 */
export function parseThemeCatalog(html: string): ThemeCatalog | null {
  const themeOptions = filterOptions(html, 'theme')
  const subOptions = filterOptions(html, 'subtheme')
  if (!themeOptions || !subOptions) return null
  const themes: ThemeCatalog['themes'] = []
  const seen = new Set<string>()
  for (const o of themeOptions) {
    if (typeof o.value !== 'string' || typeof o.label !== 'string') continue
    if (!o.value || o.value === 'modal' || o.isEliteOnly === true) continue
    if (!isThemeSlug(o.value) || seen.has(o.value)) continue
    seen.add(o.value)
    themes.push({ slug: o.value, name: o.label.trim() })
  }
  const subthemes: ThemeCatalog['subthemes'] = []
  const seenSub = new Set<string>()
  for (const o of subOptions) {
    if (typeof o.value !== 'string' || typeof o.label !== 'string' || typeof o.group !== 'string') continue
    if (!o.value || o.value === 'modal' || o.isEliteOnly === true) continue
    if (!isThemeSlug(o.value) || seenSub.has(o.value) || !seen.has(o.group)) continue
    seenSub.add(o.value)
    subthemes.push({ slug: o.value, name: o.label.replace(/\s+/g, ' ').trim(), theme: o.group })
  }
  if (themes.length === 0 || subthemes.length === 0) return null
  return { themes, subthemes }
}

async function fetchTextRetried(url: string): Promise<{ status: number; html: string }> {
  return withRetries(() => finvizFetchText(url), {
    attempts: 3,
    backoffMs: (failed) => 500 * 2 ** failed,
  })
}

export interface ThemeBuildProgress {
  done: number
  total: number
  kind: 'theme' | 'subtheme'
  slug: string
  added: number
}

type Job = { kind: 'theme' | 'subtheme'; slug: string; name: string; parent?: string }

export async function buildThemeSnapshot(opts?: {
  onProgress?: (progress: ThemeBuildProgress) => void
  now?: () => Date
}): Promise<ThemeSnapshot> {
  const tokens = finvizLiquidityTokens(THEME_MIN_PRICE, THEME_MIN_AVG_VOL)
  if (!tokens.mapped) throw new Error('theme size floor is not a Finviz bucket')

  const page = await fetchTextRetried(THEME_CATALOG_URL)
  if (page.status === 403 || page.status === 429 || page.status === 503) {
    throw new FinvizScreenerBlocked(`Finviz screener blocked (HTTP ${page.status})`)
  }
  if (page.status < 200 || page.status >= 300) throw new Error(`Finviz screener HTTP ${page.status}`)
  const catalog = parseThemeCatalog(page.html)
  if (!catalog) {
    if (looksLikeFinvizChallenge(page.html)) throw new FinvizScreenerBlocked('Finviz screener blocked (challenge page)')
    throw new Error('Finviz theme catalog parse failed')
  }

  const jobs: Job[] = [
    ...catalog.themes.map((t): Job => ({ kind: 'theme', slug: t.slug, name: t.name })),
    ...catalog.subthemes.map((t): Job => ({ kind: 'subtheme', slug: t.slug, name: t.name, parent: t.theme })),
  ]
  const themes: Record<string, ThemeEntry> = {}
  const subthemes: Record<string, SubthemeEntry> = {}
  let done = 0
  let next = 0
  let failure: unknown = null

  async function worker(): Promise<void> {
    while (failure == null) {
      const index = next++
      if (index >= jobs.length) return
      const job = jobs[index]!
      try {
        let reported: number | null = null
        const collected = await collectGroupMembers(
          async (offset) => {
            if (failure) throw new Error('aborted')
            const url = buildThemeScreenerUrl(job.kind, job.slug, offset, tokens.price, tokens.avgVol)
            try {
              const res = await fetchTextRetried(url)
              const parsed = screenerPageFromHtml(res.status, res.html)
              if (reported == null) reported = parsed.totalCount
              return parsed
            } catch (err) {
              const message = err instanceof Error ? err.message : 'page failed'
              throw new Error(`${job.kind}_${job.slug} r=${offset}: ${message}`)
            }
          },
          { maxPages: THEME_MAX_PAGES, pageSize: THEME_PAGE_SIZE },
        )
        if (collected.truncated) throw new Error(`${job.kind}_${job.slug}: more than ${THEME_MAX_PAGES} pages`)
        if (reported != null && reported > 0 && collected.tickers.length === 0) {
          throw new Error(`${job.kind}_${job.slug}: Finviz reported ${reported} matches but none parsed`)
        }
        const tickers = [...collected.tickers].sort()
        if (job.kind === 'theme') {
          themes[job.slug] = { name: job.name, tickers, count: tickers.length }
        } else {
          subthemes[job.slug] = { name: job.name, theme: job.parent!, tickers, count: tickers.length }
        }
        done += 1
        opts?.onProgress?.({ done, total: jobs.length, kind: job.kind, slug: job.slug, added: tickers.length })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'theme build failed'
        failure = new Error(message.includes(job.slug) ? message : `${job.slug}: ${message}`)
        return
      }
    }
  }

  await Promise.all([worker(), worker()])
  if (failure) throw failure instanceof Error ? failure : new Error('theme build failed')
  if (done !== jobs.length) throw new Error('theme build stopped early')

  const snapshot: ThemeSnapshot = {
    version: 1,
    source: 'finviz',
    sourceNote: THEME_SOURCE_NOTE,
    generatedAt: (opts?.now ?? (() => new Date()))().toISOString(),
    filters: { minPrice: THEME_MIN_PRICE, minAvgVolume: THEME_MIN_AVG_VOL },
    themes,
    subthemes,
    tickers: invertThemeMembers(themes, subthemes),
  }
  const check = validateThemeSnapshot(JSON.parse(JSON.stringify(snapshot)))
  if (!check.ok) throw new Error(check.error)
  return check.snapshot
}

export async function buildAndWriteThemeSnapshot(dest: string): Promise<ThemeSnapshot> {
  const snapshot = await buildThemeSnapshot({
    onProgress: (p) => {
      process.stdout.write(`${p.kind}s ${p.done}/${p.total} ${p.slug} +${p.added}\n`)
    },
  })
  writeThemeSnapshotAtomic(snapshot, dest)
  return snapshot
}
