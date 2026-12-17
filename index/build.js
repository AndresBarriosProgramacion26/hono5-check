#!/usr/bin/env node
'use strict'
// Weekly index of the npm packages that depend on hono: what happens to each with Hono 5?
//
//   node index/build.js [--seed names.json] [--out data/index.json]
//
// The candidates are the packages of the previous index plus what npm search returns for hono.
// Only names, versions, ranges, weekly downloads and findings are stored. The npm search API
// also returns maintainer e-mails: they are dropped.
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { allows, scanPackage } = require('../src/check')

const REGISTRY = 'https://registry.npmjs.org'
const QUERIES = ['keywords:hono', 'hono', '@hono', 'hono middleware', 'hono adapter', 'hono openapi', 'hono plugin', 'hono validator', 'hono auth', 'hono server', 'hono cloudflare workers', 'hono bun', 'hono rpc', 'hono session', 'hono rate limit', 'hono logger']
const MAX_UNPACKED = 60e6
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }

let resume = 0 // npm answers 429 to everyone at once, so all the workers wait together
async function get (url, kind = 'json', tries = 8) {
  for (let i = 0; i < tries; i++) {
    while (resume > Date.now()) await sleep(resume - Date.now())
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'hono5-check-index' }, signal: AbortSignal.timeout(60000) })
      if (res.ok) return kind === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer())
      if (res.status === 404) return null
      if (res.status === 429) resume = Date.now() + 1000 * Math.min(120, Number(res.headers.get('retry-after')) || 10 * (i + 1))
      else await sleep(2000 * (i + 1))
    } catch { await sleep(2000 * (i + 1)) }
  }
  throw new Error('GET failed ' + url)
}

const mentionsHono = (p) => /hono/i.test([p.name, p.description, ...(p.keywords || [])].join(' '))

async function candidates (known) {
  const seen = new Map(known.map((name) => [name, null]))
  for (const q of QUERIES) {
    for (let from = 0; from < 2000; from += 250) {
      const d = await get(`${REGISTRY}/-/v1/search?text=${encodeURIComponent(q)}&size=250&from=${from}`)
      const objs = (d && d.objects) || []
      for (const o of objs) {
        if (o.package.name === 'hono' || !(seen.has(o.package.name) || mentionsHono(o.package))) continue
        seen.set(o.package.name, (o.downloads && o.downloads.weekly) || 0)
      }
      if (objs.length < 250) break
      await sleep(500)
    }
  }
  return seen
}

// How a package asks for hono. Same order as the CLI: its own dependency wins over a peer.
function declared (meta) {
  const of = (k) => meta[k] && meta[k].hono
  if (of('dependencies')) return { kind: 'dependency', range: of('dependencies') }
  if (of('optionalDependencies')) return { kind: 'optional dependency', range: of('optionalDependencies') }
  if (!of('peerDependencies')) return null
  const optional = meta.peerDependenciesMeta && meta.peerDependenciesMeta.hono && meta.peerDependenciesMeta.hono.optional
  return { kind: optional ? 'optional peer' : 'peer', range: of('peerDependencies') }
}

// own-copy         its own dependency stops at v4: npm gives it a private copy and nothing breaks
// clean            accepts v5 and no rule fires
// partial          accepts v5, but a subpath fails or something changes in silence
// breaks           accepts v5 and fails when it is loaded
// excluded         its peer range stops at v4, and no rule fires in its code
// excluded-partial, excluded-breaks: the same, and the code has the problem too
// unclear          a range we cannot read (workspace:, git…)
function verdict (decl, uses, target) {
  const ok = allows(decl.range, target)
  if (ok === null) return 'unclear'
  if (!ok && !/peer/.test(decl.kind)) return 'own-copy'
  const hit = uses.some((u) => u.level === 'error' && u.main) ? 'breaks' : uses.some((u) => u.level !== 'notice') ? 'partial' : null
  return ok ? hit || 'clean' : hit ? `excluded-${hit}` : 'excluded'
}

// One line per rule (and removed entry), the occurrence in the main file first.
function compact (findings) {
  const by = new Map()
  for (const { level, rule, entry, file, line, main } of findings) {
    const key = `${rule}:${entry || ''}`
    if (!by.has(key) || (main && !by.get(key).main)) by.set(key, { level, rule, entry, file, line, main: !!main })
  }
  return [...by.values()]
}

// Some tarballs carry folders without write or search permission.
const unlock = (dir) => { try { execFileSync('chmod', ['-R', 'u+rwX', dir], { stdio: 'ignore' }) } catch {} }

async function scanTarball (meta, work) {
  const tgz = await get(meta.dist.tarball, 'buffer')
  if (!tgz) return null
  const dir = fs.mkdtempSync(path.join(work, 'p-'))
  try {
    const file = path.join(dir, 'p.tgz')
    const out = path.join(dir, 'x')
    fs.mkdirSync(out)
    fs.writeFileSync(file, tgz)
    // Untrusted data: it is only unpacked and read as text, never run.
    execFileSync('tar', ['-xzf', file, '-C', out, '--strip-components=1', '--no-same-owner', '--no-same-permissions', '--delay-directory-restore'], { stdio: 'ignore' })
    unlock(out)
    return compact(scanPackage(out).findings)
  } finally { unlock(dir); fs.rmSync(dir, { recursive: true, force: true }) }
}

// Findings are reused while neither the package version nor the rules change.
const rulesHash = () => {
  const h = crypto.createHash('sha256')
  for (const f of ['../src/rules.js', '../src/lex.js', '../src/check.js', '../data/hono5.json', 'build.js']) h.update(fs.readFileSync(path.join(__dirname, f)))
  return h.digest('hex').slice(0, 16)
}

async function inspect (name, weekly, target, work, old) {
  const meta = await get(`${REGISTRY}/${name.replace('/', '%2F')}/latest`)
  if (!meta) return { skip: 'not found' }
  const decl = declared(meta)
  if (!decl) return { skip: 'no hono' }
  if (weekly === null) {
    const d = await get(`https://api.npmjs.org/downloads/point/last-week/${name}`).catch(() => null)
    weekly = d ? d.downloads : old ? old.weekly : 0
  }
  let uses = []
  if (verdict(decl, [], target) !== 'own-copy') {
    if (old && old.version === meta.version && old.uses) uses = old.uses
    else {
      if ((meta.dist.unpackedSize || 0) > MAX_UNPACKED) return { skip: 'too big' }
      uses = await scanTarball(meta, work)
      if (!uses) return { skip: 'no tarball' }
    }
  }
  const v = verdict(decl, uses, target)
  return { row: { name, version: meta.version, weekly, ...decl, verdict: v, uses: v === 'own-copy' ? undefined : uses, deprecated: meta.deprecated ? true : undefined } }
}

function summarize (rows) {
  const s = { packages: rows.length, byVerdict: {} }
  for (const r of rows) {
    const v = s.byVerdict[r.verdict] || (s.byVerdict[r.verdict] = { count: 0, weekly: 0 })
    v.count++
    v.weekly += r.weekly
  }
  return s
}

async function main (argv) {
  const opt = (n, d) => { const i = argv.indexOf(n); return i === -1 ? d : argv[i + 1] }
  const outFile = opt('--out', path.join(__dirname, '..', 'data', 'index.json'))
  const prev = readJSON(outFile, { packages: [] })
  const rules = rulesHash()
  const old = new Map(prev.packages.map((p) => [p.name, p]))
  const target = (await get(`${REGISTRY}/-/package/hono/dist-tags`)).latest
  if (!/^5\./.test(target)) throw new Error('hono latest is not v5: ' + target)
  const list = [...await candidates([...old.keys(), ...readJSON(opt('--seed', ''), [])])]
  console.error(`candidates: ${list.length}, hono latest ${target}`)
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hono5-index-'))
  const rows = []
  const skipped = {}
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const [name, weekly] = list[next++]
      const before = old.get(name)
      let r
      try { r = await inspect(name, weekly, target, work, prev.rules === rules ? before : before && { weekly: before.weekly }) } catch (e) {
        r = { skip: 'error' }
        console.error(name, e.message.slice(0, 120))
        if (before) rows.push(before) // a network error is not news: keep last week's row
      }
      if (r.skip) skipped[r.skip] = (skipped[r.skip] || 0) + 1
      else rows.push(r.row)
      if (next % 500 === 0) console.error(`${next}/${list.length}`)
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  fs.rmSync(work, { recursive: true, force: true })
  if ((skipped.error || 0) > list.length / 20) throw new Error(`too many errors: ${skipped.error}`)
  if (rows.length < prev.packages.length * 0.8) throw new Error(`only ${rows.length} packages, there were ${prev.packages.length}`)
  rows.sort((a, b) => b.weekly - a.weekly || (a.name < b.name ? -1 : 1))
  const out = { generated: new Date().toISOString(), target, rules, summary: summarize(rows), skipped, packages: rows }
  // One package per line: small file, readable diffs.
  const { packages, ...head } = out
  fs.writeFileSync(outFile, JSON.stringify(head).slice(0, -1) + ',"packages":[\n' + packages.map((p) => JSON.stringify(p)).join(',\n') + '\n]}\n')
  console.error(JSON.stringify(out.summary), JSON.stringify(skipped))
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1) })
module.exports = { mentionsHono, declared, verdict, compact, summarize }
