import { readFileSync } from 'fs'
import { resolve } from 'path'

const root = resolve(__dirname, '../extensions/adblock-plus')
const rules: { condition: { urlFilter: string } }[] = JSON.parse(readFileSync(resolve(root, 'rules.json'), 'utf8'))
// Isolated CDP contexts do not reliably inherit unpacked-extension incognito access.
// Mirror the bundled rules without intercepting or rewriting allowed requests.
export const blockedUrls = rules.flatMap(rule => {
  const match = /^\|\|([a-z0-9.-]+)\^$/.exec(rule.condition.urlFilter)
  if (!match) throw new Error('Unsupported bundled blocker rule')
  return [`*://${match[1]}/*`, `*://*.${match[1]}/*`]
})
export const cosmeticBlocker = readFileSync(resolve(root, 'content.js'), 'utf8')
