import { readFileSync } from 'fs'
import { resolve } from 'path'

export interface BrowserVersionConfig {
  schemaVersion: number
  version: string
  sourceRef: string
  sourceCommit: string
  patchSet: string
  platforms: Record<string, { archive: string; executable: string }>
}

// The same file is consumed by the Python builders, installer and device templates.
export const browserVersion: Readonly<BrowserVersionConfig> = Object.freeze(
  JSON.parse(readFileSync(resolve(__dirname, '../chromium-version.json'), 'utf8')),
)
export const CHROMIUM_VERSION = browserVersion.version
export const CHROMIUM_MAJOR = CHROMIUM_VERSION.split('.')[0]
