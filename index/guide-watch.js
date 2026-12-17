#!/usr/bin/env node
'use strict'
// Weekly watcher of the v5 section of Hono's migration guide. Prints one JSON line.
// Usage: node index/guide-watch.js [--save] [--body issue.md]
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const SOURCE = 'https://raw.githubusercontent.com/honojs/hono/main/docs/MIGRATION.md'
const SAVED = path.join(__dirname, '..', 'data', 'guide.json')

// From the "## v4… to v5…" heading to the next "## ", hashed per "### " heading.
function sections (md) {
  const m = /^## v4\S* to v5.*$/m.exec(md)
  if (!m) return null
  const rest = md.slice(m.index + m[0].length)
  const next = rest.search(/^## /m)
  const out = {}
  for (const part of (next === -1 ? rest : rest.slice(0, next)).split(/^### /m)) {
    const [title, ...body] = part.split('\n')
    const text = body.join(' ').replace(/\s+/g, ' ').trim()
    if (title.trim() || text) out[title.trim() || '(intro)'] = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)
  }
  return out
}

function compare (saved, now) {
  const before = saved || {}
  return {
    added: Object.keys(now).filter((k) => !(k in before)),
    removed: Object.keys(before).filter((k) => !(k in now)),
    edited: Object.keys(now).filter((k) => k in before && before[k] !== now[k])
  }
}

function issueBody (r) {
  const l = ['The v5 section of the Hono migration guide changed.', '', `Source: ${SOURCE}`, '']
  for (const k of ['added', 'removed', 'edited']) if (r[k].length) l.push(`**${k[0].toUpperCase() + k.slice(1)}:**`, '', ...r[k].map((x) => `- ${x}`), '')
  l.push('To close: update the rules in `src/rules.js` if needed, then run `node index/guide-watch.js --save`.')
  return l.join('\n') + '\n'
}

async function main (argv) {
  let now
  try {
    const res = await fetch(SOURCE, { signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    now = sections(await res.text())
    if (!now) throw new Error('v5 section not found')
  } catch (e) { console.log(JSON.stringify({ changed: false, error: e.message })); return }
  const saved = (() => { try { return JSON.parse(fs.readFileSync(SAVED, 'utf8')).sections } catch { return null } })()
  const r = compare(saved, now)
  const changed = r.added.length + r.removed.length + r.edited.length > 0
  const id = crypto.createHash('sha256').update(JSON.stringify(now)).digest('hex').slice(0, 12)
  if (argv.includes('--save')) fs.writeFileSync(SAVED, JSON.stringify({ source: SOURCE, checked: new Date().toISOString().slice(0, 10), sections: now }, null, 1) + '\n')
  const i = argv.indexOf('--body')
  if (i >= 0 && changed) fs.writeFileSync(argv[i + 1], issueBody(r))
  console.log(JSON.stringify({ changed, id, ...r }))
}

if (require.main === module) main(process.argv.slice(2))
module.exports = { sections, compare, issueBody }
