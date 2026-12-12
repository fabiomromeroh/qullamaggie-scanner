import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

test('viewport-fit and the translucent apple status bar are set', () => {
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/)
  assert.match(
    html,
    /name="apple-mobile-web-app-status-bar-style"\s+content="black-translucent"/,
  )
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

test('iOS standalone top-edge strip is fixed, painted, and scoped to installed WebKit', () => {
  assert.match(app, /className="qm-ios-edge-strip"/)
  assert.match(app, /aria-hidden="true"/)

  const hidden = ruleBody(css, '\\.qm-ios-edge-strip')
  assert.match(hidden, /display:\s*none/)

  const guardAt = css.indexOf('@supports (-webkit-touch-callout: none)')
  assert.ok(guardAt > css.indexOf('.qm-ios-edge-strip'), 'strip starts hidden outside the WebKit guard')
  const guarded = css.slice(guardAt, css.indexOf('.qm-safe-dialog'))
  assert.match(guarded, /@media \(display-mode:\s*standalone\),\s*\(display-mode:\s*fullscreen\)/)
  assert.equal(guarded.includes('.qm-ios-edge-strip'), true)

  const shown = ruleBody(guarded, '\\.qm-ios-edge-strip')
  assert.match(shown, /display:\s*block/)
  assert.match(shown, /position:\s*fixed/)
  assert.match(shown, /inset:\s*0 0 auto/)
  assert.match(shown, /height:\s*max\(env\(safe-area-inset-top,\s*0px\),\s*11px\)/)
  assert.match(shown, /background:\s*var\(--color-terminal-panel\)/)
  assert.match(shown, /-webkit-background-clip:\s*text/)
  assert.match(shown, /background-clip:\s*text/)
  assert.match(shown, /pointer-events:\s*none/)
  const zIndex = shown.match(/z-index:\s*(\d+)/)
  assert.ok(zIndex, 'strip needs a z-index so WebKit finds it above the in-flow nav')
  const z = Number(zIndex[1])
  assert.ok(z > 20, 'strip should sit above sticky table headers (z-20)')
  assert.ok(z < 40, 'strip should stay under sheets and dialogs (z-40 and up)')
})
