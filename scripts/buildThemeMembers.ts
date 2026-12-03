/**
 * Refresh server/data/finviz-theme-members.json from the free Finviz screener.
 * Walks every Theme (`f=theme_<slug>`) and Sub-theme (`f=subtheme_<slug>`) with the
 * same size floor as the industry snapshot (price > $1, average volume > 50K),
 * through the shared polite queue (2 in flight, ~400ms between starts).
 * Run where finviz.com/screener/stocks answers. Does not overwrite the file unless
 * every page succeeds. Exits non-zero on a block, challenge, or parse failure and
 * never works around one.
 */
import { buildAndWriteThemeSnapshot } from '../server/themeMembersBuild.ts'
import { themeSnapshotPath } from '../server/themeMembers.ts'

async function main(): Promise<void> {
  const dest = themeSnapshotPath()
  process.stdout.write(`theme snapshot -> ${dest}\n`)
  const snapshot = await buildAndWriteThemeSnapshot(dest)
  process.stdout.write(
    `wrote themes=${Object.keys(snapshot.themes).length} subthemes=${Object.keys(snapshot.subthemes).length} uniqueTickers=${Object.keys(snapshot.tickers).length} generatedAt=${snapshot.generatedAt}\n`,
  )
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'theme build failed'
  process.stderr.write(`${message}\n`)
  process.exit(1)
})
