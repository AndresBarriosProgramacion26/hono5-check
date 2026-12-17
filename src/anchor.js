'use strict'
// Links from the CLI to a package's row in the published index.
const SITE = 'https://jesusborobia3.github.io/hono5-check/'
// '@scope/name' and 'scope-name' must not collide, so the slash is kept.
const anchor = (name) => String(name).replace(/^@/, '').toLowerCase()
const indexUrl = (name) => SITE + '#' + anchor(name)
module.exports = { SITE, anchor, indexUrl }
