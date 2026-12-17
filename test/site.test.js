'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { build, html, rss, ORDER, LABEL, HELP } = require('../index/site')
const { anchor, indexUrl } = require('../src/anchor')
const { checkDeps } = require('../src/check')

const pkg = (name, verdict, extra = {}) => ({ name, version: '1.0.0', weekly: 10, kind: 'peer', range: '^4', verdict, uses: [], ...extra })
const idx = (...packages) => ({ generated: '2026-12-17T01:10:00.000Z', target: '5.0.3', packages })
const event = { date: '2026-12-23T06:30:00.000Z', name: '@a/b', from: 'excluded', to: 'clean', version: '2.0.0', prevVersion: '1.0.0' }

test('anchors are unique in the real index and every verdict has a label', () => {
  assert.notStrictEqual(anchor('@acme/x'), anchor('acme-x'))
  const all = require('../data/index.json').packages
  assert.strictEqual(new Set(all.map((p) => anchor(p.name))).size, all.length)
  for (const p of all) assert.ok(ORDER.includes(p.verdict) && LABEL[p.verdict] && HELP[p.verdict], p.verdict)
})

test('html: escaped, sorted by downloads, findings link to the published file', () => {
  const page = html(idx(
    pkg('small', 'clean', { range: '>=4"<i>' }),
    pkg('@a/b', 'partial', { weekly: 5000, uses: [{ level: 'error', rule: 'removed-entry', entry: 'bun', file: 'dist/a b.js', line: 3 }, { level: 'notice', rule: 'signed-cookie', file: 'x.js', line: 1 }] })
  ), [event])
  assert.ok(page.indexOf('data-name="@a/b"') < page.indexOf('data-name="small"'))
  assert.ok(!page.includes('<i>') && page.includes('&gt;=4&quot;&lt;i&gt;'))
  assert.match(page, /imports hono\/bun <small>\(<a href="https:\/\/unpkg\.com\/@a\/b@1\.0\.0\/dist\/a%20b\.js">dist\/a b\.js:3</)
  assert.ok(!page.includes('signed-cookie'))
  assert.match(page, /Recent changes/)
  assert.ok(!html(idx(pkg('a', 'clean')), []).includes('Recent changes'))
})

test('rss: one item per change, linked to its row', () => {
  const xml = rss([event], idx())
  assert.ok(xml.includes('<title>@a/b: Only the range excludes v5 → Nothing found (1.0.0 → 2.0.0)</title>'))
  assert.ok(xml.includes(`<link>${indexUrl('@a/b')}</link>`))
})

test('build: writes the site from the real data', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hono5-site-'))
  const r = build(path.join(__dirname, '..', 'data'), out)
  assert.ok(r.packages > 900)
  for (const f of ['index.html', 'feed.xml', 'index.json', 'events.json', '.nojekyll']) assert.ok(fs.existsSync(path.join(out, f)), f)
  const page = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.ok(page.includes('id="hono-openapi"'))
  assert.ok(!/>undefined|\[object|NaN/.test(page.replace(/<script>[\s\S]*<\/script>/, '')))
  fs.rmSync(out, { recursive: true })
})

test('CLI findings about a dependency link to its row', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hono5-link-'))
  const w = (f, o) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), JSON.stringify(o)) }
  w('package.json', { dependencies: { '@a/b': '1' } })
  w('node_modules/@a/b/package.json', { name: '@a/b', version: '1.0.0', peerDependencies: { hono: '^4' } })
  const [f] = checkDeps(root).findings
  assert.ok(f.message.endsWith(`Index: ${indexUrl('@a/b')}`), f.message)
  fs.rmSync(root, { recursive: true })
})
