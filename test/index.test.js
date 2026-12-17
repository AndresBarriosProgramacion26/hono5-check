'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { mentionsHono, declared, verdict, compact, summarize } = require('../index/build')
const { changes } = require('../index/events')
const { sections, compare } = require('../index/guide-watch')

test('candidates from search must mention hono', () => {
  assert.ok(mentionsHono({ name: '@hono/otel' }))
  assert.ok(mentionsHono({ name: 'x', keywords: ['Hono'] }))
  assert.ok(!mentionsHono({ name: 'express', description: 'web framework' }))
})

test('declared: a dependency wins over a peer, optional peers are told apart', () => {
  assert.deepStrictEqual(declared({ dependencies: { hono: '^4' }, peerDependencies: { hono: '*' } }), { kind: 'dependency', range: '^4' })
  assert.deepStrictEqual(declared({ peerDependencies: { hono: '>=4' }, peerDependenciesMeta: { hono: { optional: true } } }), { kind: 'optional peer', range: '>=4' })
  assert.strictEqual(declared({ devDependencies: { hono: '^4' } }), null)
})

test('verdict', () => {
  const v = (kind, range, ...uses) => verdict({ kind, range }, uses, '5.0.3')
  const main = { level: 'error', main: true }
  const sub = { level: 'error', main: false }
  const note = { level: 'notice', main: true }
  assert.strictEqual(v('dependency', '^4.1.0', main), 'own-copy')
  assert.strictEqual(v('peer', '>=4', note), 'clean')
  assert.strictEqual(v('peer', '>=4', sub), 'partial')
  assert.strictEqual(v('peer', '>=4', sub, main), 'breaks')
  assert.strictEqual(v('peer', '^4.0.0'), 'excluded')
  assert.strictEqual(v('optional peer', '^4.0.0', { level: 'warning', main: true }), 'excluded-partial')
  assert.strictEqual(v('peer', '^4.0.0', main), 'excluded-breaks')
  assert.strictEqual(v('peer', 'workspace:*'), 'unclear')
})

test('compact keeps one finding per rule and entry, the main one first', () => {
  const f = (line, main, entry) => ({ level: 'error', rule: 'removed-entry', entry, file: 'a.js', line, main, message: 'long' })
  assert.deepStrictEqual(compact([f(1, false, 'bun'), f(2, true, 'bun'), f(3, false, 'deno')]).map((x) => [x.entry, x.line, x.message]), [['bun', 2, undefined], ['deno', 3, undefined]])
})

test('events: verdict changes only, not new rows nor changes in our rules', () => {
  const p = (name, verdict, version = '1.0.0') => ({ name, verdict, version })
  const idx = (rules, ...packages) => ({ generated: 'T', target: '5.0.3', rules, packages })
  const got = (a, b) => changes(a, b).map((x) => `${x.name}:${x.from}>${x.to}`)
  assert.deepStrictEqual(got(idx('r', p('a', 'excluded'), p('b', 'clean')), idx('r', p('a', 'clean', '2.0.0'), p('b', 'clean'), p('c', 'clean'))), ['a:excluded>clean'])
  assert.deepStrictEqual(got(idx('r', p('a', 'partial')), idx('s', p('a', 'clean'))), [])
  assert.deepStrictEqual(got(null, idx('r', p('a', 'clean'))), [])
})

test('guide: only the v5 section counts', () => {
  const md = '# M\n\n## v4.13.x to v5.0.0\n\nintro\n\n### A\n\ntext\n\n## v3 to v4\n\n### B\n'
  const s = sections(md)
  assert.deepStrictEqual(Object.keys(s), ['(intro)', 'A'])
  assert.deepStrictEqual(compare(s, sections(md.replace('### B', '### C'))), { added: [], removed: [], edited: [] })
  assert.deepStrictEqual(compare(s, sections(md.replace('text', 'other') + '')), { added: [], removed: [], edited: ['A'] })
  assert.strictEqual(sections('# nothing'), null)
})

test('data/index.json has the expected shape and no e-mails', () => {
  const idx = require('../data/index.json')
  const known = new Set(['clean', 'partial', 'breaks', 'excluded', 'excluded-partial', 'excluded-breaks', 'own-copy', 'unclear'])
  assert.ok(idx.packages.length > 900, String(idx.packages.length))
  for (const r of idx.packages) {
    assert.ok(known.has(r.verdict), r.name)
    assert.ok(Number.isInteger(r.weekly), r.name)
  }
  assert.strictEqual(new Set(idx.packages.map((r) => r.name)).size, idx.packages.length)
  assert.deepStrictEqual(idx.summary, summarize(idx.packages))
  assert.doesNotMatch(JSON.stringify(idx), /[\w.]+@[\w-]+\.(com|net|org|io)\b/)
})
