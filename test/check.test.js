'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { run } = require('../src/check')
const BIN = path.join(__dirname, '../bin/hono5-check.js')

function project (files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hono5-check-'))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), typeof c === 'string' ? c : JSON.stringify(c, null, 2))
  }
  return dir
}
const hono = (v) => ({ 'node_modules/hono/package.json': { name: 'hono', version: v } })
const plugin = (pj, js, name = 'plug') => ({ [`node_modules/${name}/package.json`]: { name, version: '1.0.0', main: 'index.js', ...pj }, [`node_modules/${name}/index.js`]: js })
const got = (dir) => run(dir).findings.map((x) => `${x.file}:${x.line}:${x.level}:${x.rule}`)
const root = { 'package.json': { dependencies: { plug: '^1.0.0' } } }

test('open peer range and a removed entry in the main file', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' } }, "import { getConnInfo } from 'hono/bun'") })
  assert.deepStrictEqual(got(dir), ['package.json:3:error:dependency-breaks'])
})

test('the same entry in an optional subpath is only a warning', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' }, exports: { '.': './index.js', './bun': './bun.js' } }, "import './core.js'"), 'node_modules/plug/core.js': '', 'node_modules/plug/bun.js': "import { serveStatic } from 'hono/bun'" })
  assert.deepStrictEqual(got(dir), ['package.json:3:warning:dependency-may-break'])
})

test('a removed entry reached through relative imports is an error', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' }, exports: { import: './index.js', types: './x.d.ts' } }, "export * from './lib'"), 'node_modules/plug/lib/index.js': "import { serveStatic } from 'hono/bun'" })
  assert.deepStrictEqual(got(dir), ['package.json:3:error:dependency-breaks'])
})

test('peer range that excludes v5: warning on v4, error on v5, with or without real breakage', () => {
  const p = (js) => ({ ...root, ...plugin({ peerDependencies: { hono: '^4.0.0' } }, js) })
  const clean = project({ ...p("import 'hono'"), ...hono('4.13.0') })
  assert.match(run(clean).findings[0].message, /uses nothing that v5 removed.*"overrides"/)
  assert.deepStrictEqual(got(project({ ...p("import 'hono'"), ...hono('5.0.3') })), ['package.json:3:error:peer-excludes-v5'])
  assert.match(run(project({ ...p("import { checkOptionalParameter } from 'hono/utils/url'"), ...hono('4.13.0') })).findings[0].message, /would not load anyway/)
})

test('a package with its own hono@4 dependency is fine, and so is one that supports both', () => {
  const dir = project({ ...root, ...hono('5.0.3'), ...plugin({ dependencies: { hono: '^4.0.0' } }, "import 'hono/bun'"), ...plugin({ peerDependencies: { hono: '^4 || ^5.0.0-0' } }, "import 'hono'", 'ok') })
  assert.deepStrictEqual(got(dir), [])
})

test('tsconfig and Node version files', () => {
  const dir = project({ 'package.json': {}, 'tsconfig.json': '{\n  // "moduleResolution": "node"\n  "compilerOptions": {\n    "moduleResolution": "Node"\n  }\n}', '.nvmrc': 'v20\n' })
  assert.deepStrictEqual(got(dir), ['.nvmrc:1:error:node-version', 'tsconfig.json:4:error:module-resolution'])
  for (const v of ['22', '22.12.0', 'lts/*', '24']) assert.deepStrictEqual(got(project({ '.nvmrc': v })), [])
  assert.deepStrictEqual(got(project({ '.nvmrc': '22.11.0' })), ['.nvmrc:1:error:node-version'])
})

test('CLI: formats, exit codes and --ignore', () => {
  const dir = project({ 'package.json': {}, 'src/a.ts': "import { serveStatic } from 'hono/bun'\n", 'src/b.ts': "import { setSignedCookie } from 'hono/cookie'\n" })
  const cli = (...a) => spawnSync(process.execPath, [BIN, '--root', dir, ...a], { encoding: 'utf8' })
  assert.strictEqual(cli().status, 1)
  assert.strictEqual(cli('--ignore', 'removed-entry').status, 0)
  assert.strictEqual(cli('--ignore=removed-entry', '--strict').status, 1)
  assert.match(cli('--format', 'github').stdout, /^::error file=src\/a\.ts,line=1,title=hono5-check removed-entry::/)
  assert.match(cli('--format', 'markdown').stdout, /\| error \| `src\/a\.ts:1` \|/)
  assert.strictEqual(JSON.parse(cli('--format', 'sarif').stdout).runs[0].results.length, 2)
  assert.strictEqual(JSON.parse(cli('src/b.ts', '--format', 'json').stdout).files, 1)
  for (const bad of [['--nope'], ['--format', 'xml'], ['--ignore'], ['nowhere']]) assert.strictEqual(cli(...bad).status, 2)
})
