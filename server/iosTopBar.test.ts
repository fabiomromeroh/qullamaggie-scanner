import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const root = process.cwd()
const html = readFileSync(resolve(root, 'index.html'), 'utf8')
const css = readFileSync(resolve(root, 'src/index.css'), 'utf8')
const app = readFileSync(resolve(root, 'src/App.tsx'), 'utf8')

function ruleBody(source: string, selector: string): string {
  const match = source.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `missing ${selector} rule`)
  return match[1]!
}

function braceEnd(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return source.length - 1
}

function blockBodyAt(source: string, at: number): string {
  const open = source.indexOf('{', at)
  assert.ok(open >= at, 'missing block')
  return source.slice(open + 1, braceEnd(source, open))
}

/** z-index values on position:fixed rules, excluding the edge strip itself. */
function cssFixedOverlayZs(css: string): number[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const zs: number[] = []
  let i = 0
  while (i < cleaned.length) {
    const open = cleaned.indexOf('{', i)
    if (open < 0) break
    const selector = cleaned.slice(i, open)
    const close = braceEnd(cleaned, open)
    const body = cleaned.slice(open + 1, close)
    const nestedAt = body.indexOf('{')
    const decls = nestedAt === -1 ? body : body.slice(0, nestedAt)
    const isStrip = selector.includes('.qm-ios-edge-strip')
    if (!isStrip && /position\s*:\s*fixed/.test(decls)) {
      for (const match of decls.matchAll(/z-index\s*:\s*(\d+)/g)) {
        zs.push(Number(match[1]))
      }
    }
    if (nestedAt !== -1) zs.push(...cssFixedOverlayZs(body))
    i = close + 1
  }
  return zs
}

function walkSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walkSources(path, acc)
    else if (name.endsWith('.tsx') || name.endsWith('.css')) acc.push(path)
  }
  return acc
}

function classNameBlocks(source: string): string[] {
  const blocks: string[] = []
  const re = /className=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\}|\{'([^']*)'\}|\{"([^"]*)"\})/g
  for (const match of source.matchAll(re)) {
    blocks.push(match[1] || match[2] || match[3] || match[4] || match[5] || '')
  }
  return blocks
}

function styleBlocks(source: string): string[] {
  const blocks: string[] = []
  const marker = 'style={{'
  let from = 0
  while (from < source.length) {
    const at = source.indexOf(marker, from)
    if (at < 0) break
    const open = at + marker.length - 1
    const end = braceEnd(source, open)
    blocks.push(source.slice(open + 1, end))
    from = end + 1
  }
  return blocks
}

function zFromClassToken(token: string): number | null {
  const arbitrary = /^z-\[(\d+)\]$/.exec(token)
  if (arbitrary) return Number(arbitrary[1])
  const plain = /^z-(\d+)$/.exec(token)
  if (plain) return Number(plain[1])
  return null
}

/** Highest z-index on a fixed overlay in src (CSS rules and TSX class/style). */
function maxFixedOverlayZ(srcDir: string): { max: number; found: number[] } {
  const found: number[] = []
  for (const path of walkSources(srcDir)) {
    const text = readFileSync(path, 'utf8')
    if (path.endsWith('.css')) {
      found.push(...cssFixedOverlayZs(text))
      continue
    }
    for (const block of classNameBlocks(text)) {
      const tokens = block.split(/\s+/)
      if (!tokens.includes('fixed')) continue
      for (const token of tokens) {
        const z = zFromClassToken(token)
        if (z != null) found.push(z)
      }
    }
    for (const block of styleBlocks(text)) {
      if (!/position\s*:\s*['"]fixed['"]/.test(block)) continue
      const z = /zIndex\s*:\s*(\d+)/.exec(block)
      if (z) found.push(Number(z[1]))
    }
  }
  return { max: found.length ? Math.max(...found) : 0, found }
}

test('viewport-fit and the default apple status bar are set', () => {
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/)
  assert.match(html, /name="theme-color"\s+content="#0b1117"/)
  assert.match(
    html,
    /name="apple-mobile-web-app-status-bar-style"\s+content="default"/,
  )
  assert.doesNotMatch(html, /black-translucent/)
})

test('html paints the dark terminal background behind the status bar', () => {
  const htmlRule = ruleBody(css, 'html')
  assert.match(htmlRule, /background:\s*var\(--color-terminal-bg\)/)
  const bodyRule = ruleBody(css, 'body')
  assert.match(bodyRule, /background:\s*var\(--color-terminal-bg\)/)
})

test('top nav keeps a solid background and top, left, and right safe-area insets', () => {
  const navAt = css.indexOf('\n.qm-app-nav {')
  assert.ok(navAt > 0, '.qm-app-nav should be an unnested rule so it applies in landscape too')
  const rule = ruleBody(css.slice(navAt), '\\.qm-app-nav')
  assert.match(rule, /background:\s*var\(--color-terminal-panel\)/)
  assert.match(rule, /padding-top:\s*calc\(0\.125rem \+ env\(safe-area-inset-top,\s*0px\)\)/)
  assert.match(rule, /padding-left:\s*max\(0\.5rem,\s*env\(safe-area-inset-left,\s*0px\)\)/)
  assert.match(rule, /padding-right:\s*max\(0\.5rem,\s*env\(safe-area-inset-right,\s*0px\)\)/)
  assert.match(app, /className="qm-app-nav[^"]*bg-terminal-panel/)
})

test('iOS standalone top-edge strip is opaque, fixed, and scoped to installed WebKit', () => {
  assert.match(app, /className="qm-ios-edge-strip"/)
  assert.match(app, /aria-hidden="true"/)
  assert.doesNotMatch(css, /background-clip/)

  const hidden = ruleBody(css, '\\.qm-ios-edge-strip')
  assert.match(hidden, /display:\s*none/)

  const guardAt = css.indexOf('@supports (-webkit-touch-callout: none)')
  assert.ok(guardAt > css.indexOf('.qm-ios-edge-strip'), 'strip starts hidden outside the WebKit guard')
  const guarded = blockBodyAt(css, guardAt)
  assert.match(guarded, /@media \(display-mode:\s*standalone\),\s*\(display-mode:\s*fullscreen\)/)
  assert.equal(guarded.includes('.qm-ios-edge-strip'), true)
  assert.match(
    guarded,
    /:root\s*\{[^}]*--qm-ios-top-extra:\s*min\(40px,\s*env\(safe-area-inset-top,\s*0px\)\s*\*\s*100\)/,
  )

  const shown = ruleBody(guarded, '\\.qm-ios-edge-strip')
  assert.match(shown, /display:\s*block/)
  assert.match(shown, /position:\s*fixed/)
  assert.match(shown, /inset:\s*0 0 auto/)
  assert.match(shown, /height:\s*calc\(env\(safe-area-inset-top,\s*0px\) \+ var\(--qm-ios-top-extra\)\)/)
  assert.match(shown, /background:\s*var\(--color-terminal-panel\)/)
  assert.doesNotMatch(shown, /background-clip/)
  assert.match(shown, /pointer-events:\s*none/)
  const zIndex = shown.match(/z-index:\s*(\d+)/)
  assert.ok(zIndex, 'strip needs a z-index so WebKit finds it above the in-flow nav')
  const z = Number(zIndex[1])
  assert.ok(z > 80, 'strip should sit above the phone chart overlay (z-index 80)')
  const overlays = maxFixedOverlayZ(resolve(root, 'src'))
  assert.ok(
    overlays.max >= 80,
    `fixed-overlay scan should see the chart overlay; found ${overlays.found.join(', ') || 'none'}`,
  )
  assert.ok(
    z > overlays.max,
    `strip z-index ${z} should sit above every fixed overlay (max ${overlays.max}: ${overlays.found.join(', ')})`,
  )

  // JSX comments are `{/* ... */}`, so the closer is `*/}` not `*/`.
  const shell = app.match(
    /<div className="(flex min-h-dvh flex-col[^"]*)">\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<div className="qm-ios-edge-strip"/,
  )
  assert.ok(shell, 'edge strip stays the first child of the app shell')
  assert.doesNotMatch(
    shell[1]!,
    /\b(?:transform|isolate|filter|backdrop-blur|z-\d+|z-\[)/,
    'app shell must not create a stacking context that traps the strip under overlays',
  )
  assert.doesNotMatch(app, /createPortal\([\s\S]*qm-ios-edge-strip/)
})

test('installed WebKit adds top clearance only when the top inset is non-zero', () => {
  const guardAt = css.indexOf('@supports (-webkit-touch-callout: none)')
  const guarded = blockBodyAt(css, guardAt)
  const standaloneAt = guarded.indexOf('@media (display-mode: standalone), (display-mode: fullscreen)')
  assert.ok(standaloneAt >= 0)
  const standalone = blockBodyAt(guarded, standaloneAt)

  const nav = ruleBody(standalone, '\\.qm-app-nav')
  assert.match(
    nav,
    /padding-top:\s*calc\(0\.125rem \+ env\(safe-area-inset-top,\s*0px\) \+ var\(--qm-ios-top-extra\)\)/,
  )
  const header = ruleBody(standalone, '\\.qm-split-header')
  assert.match(
    header,
    /padding-top:\s*calc\(max\(0\.375rem,\s*env\(safe-area-inset-top,\s*0px\)\) \+ var\(--qm-ios-top-extra\)\)/,
  )
  const dialog = ruleBody(standalone, '\\.qm-safe-dialog')
  assert.match(
    dialog,
    /padding-top:\s*calc\(max\(0\.5rem,\s*env\(safe-area-inset-top,\s*0px\)\) \+ var\(--qm-ios-top-extra\)\)/,
  )
  const safeSheet = ruleBody(standalone, '\\.qm-safe-sheet')
  assert.match(
    safeSheet,
    /padding-top:\s*calc\(max\(0\.75rem,\s*env\(safe-area-inset-top,\s*0px\)\) \+ var\(--qm-ios-top-extra\)\)/,
  )
  const overlay = ruleBody(standalone, '\\.qm-chart-overlay')
  assert.match(
    overlay,
    /padding-top:\s*calc\(env\(safe-area-inset-top,\s*0px\) \+ var\(--qm-ios-top-extra\)\)/,
  )
  const close = ruleBody(standalone, '\\.qm-chart-overlay \\.qm-chart-close')
  assert.match(
    close,
    /top:\s*calc\(6px \+ env\(safe-area-inset-top,\s*0px\) \+ var\(--qm-ios-top-extra\)\)/,
  )

  const wideAt = standalone.indexOf('@media (min-width: 640px)')
  assert.ok(wideAt > 0, 'the 640px dialog shorthand must keep the extra')
  const wideDialog = ruleBody(blockBodyAt(standalone, wideAt), '\\.qm-safe-dialog')
  assert.match(
    wideDialog,
    /padding-top:\s*calc\(max\(1\.5rem,\s*env\(safe-area-inset-top,\s*0px\)\) \+ var\(--qm-ios-top-extra\)\)/,
  )
})

test('split sheet header keeps top safe-area padding and a solid background', () => {
  const headerAt = css.indexOf('\n.qm-split-header {')
  assert.ok(headerAt > 0, '.qm-split-header should be an unnested rule')
  const header = ruleBody(css.slice(headerAt), '\\.qm-split-header')
  assert.match(header, /padding-top:\s*max\(0\.375rem,\s*env\(safe-area-inset-top\)\)/)
  assert.match(header, /padding-left:\s*max\(0\.75rem,\s*env\(safe-area-inset-left\)\)/)
  assert.match(header, /padding-right:\s*max\(0\.75rem,\s*env\(safe-area-inset-right\)\)/)

  const sheet = readFileSync(resolve(root, 'src/components/SplitDetailSheet.tsx'), 'utf8')
  assert.match(sheet, /className="qm-split-header[^"]*\sbg-terminal-panel\s/)

  const dialog = ruleBody(css, '\\.qm-safe-dialog')
  assert.match(dialog, /padding-top:\s*max\(0\.5rem,\s*env\(safe-area-inset-top,\s*0px\)\)/)
  const safeSheet = ruleBody(css, '\\.qm-safe-sheet')
  assert.match(safeSheet, /padding-top:\s*max\(0\.75rem,\s*env\(safe-area-inset-top,\s*0px\)\)/)
  const navAt = css.indexOf('\n.qm-app-nav {')
  const nav = ruleBody(css.slice(navAt), '\\.qm-app-nav')
  assert.match(nav, /padding-top:\s*calc\(0\.125rem \+ env\(safe-area-inset-top,\s*0px\)\)/)
  const overlay = ruleBody(css, '\\.qm-chart-overlay')
  assert.match(overlay, /env\(safe-area-inset-top,\s*0px\)/)
})
