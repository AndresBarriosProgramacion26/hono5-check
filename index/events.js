#!/usr/bin/env node
'use strict'
// Verdict changes between two index runs, newest first, in data/events.json (for the RSS).
// Usage: node index/events.js <old index.json> <new index.json> [--out data/events.json]
const fs = require('fs')
const path = require('path')

// A package seen for the first time is not news: npm search changes from week to week.
// Neither is a verdict that moved because our rules did, with the same version and the same hono.
function changes (oldIdx, newIdx) {
  const before = new Map(((oldIdx && oldIdx.packages) || []).map((p) => [p.name, p]))
  const sameRules = oldIdx && oldIdx.rules === newIdx.rules
  const out = []
  for (const p of newIdx.packages) {
    const o = before.get(p.name)
    if (!o || o.verdict === p.verdict) continue
    if (!sameRules && o.version === p.version && oldIdx.target === newIdx.target) continue
    out.push({ date: newIdx.generated, name: p.name, from: o.verdict, to: p.verdict, version: p.version, prevVersion: o.version })
  }
  return out
}

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }

if (require.main === module) {
  const [oldF, newF] = process.argv.slice(2)
  const i = process.argv.indexOf('--out')
  const out = i > 0 ? process.argv[i + 1] : path.join(__dirname, '..', 'data', 'events.json')
  const items = changes(readJSON(oldF, null), JSON.parse(fs.readFileSync(newF, 'utf8')))
  fs.writeFileSync(out, JSON.stringify([...items, ...readJSON(out, [])].slice(0, 300), null, 1) + '\n')
  console.log(`${items.length} change(s)`)
}
module.exports = { changes }
