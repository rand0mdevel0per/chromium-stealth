#!/usr/bin/env node
import { installBrowser, InstallOptions } from './browser-install'

async function main() {
  const args = process.argv.slice(2)
  if (args[0] !== 'install') {
    console.log('Usage: schauto install [--cache-dir PATH] [--archive PATH --manifest PATH] [--base-url URL]')
    if (args.length && !['--help', '-h'].includes(args[0])) process.exitCode = 1
    return
  }
  const options: InstallOptions = {}
  const keys: Record<string, keyof InstallOptions> = { '--cache-dir': 'cacheDir', '--archive': 'archivePath', '--manifest': 'manifestPath', '--base-url': 'baseUrl' }
  for (let i = 1; i < args.length; i += 2) {
    const key = keys[args[i]]
    if (!key || !args[i + 1]) throw new Error(`Unknown or incomplete option: ${args[i]}`)
    ;(options as Record<string, unknown>)[key] = args[i + 1]
  }
  const result = await installBrowser(options)
  console.log(`Browser installed: ${result.executablePath}`)
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
