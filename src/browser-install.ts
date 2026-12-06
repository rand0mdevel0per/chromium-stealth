import { createHash } from 'crypto'
import { constants, createReadStream, createWriteStream } from 'fs'
import { access, chmod, copyFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat } from 'fs/promises'
import { homedir } from 'os'
import { dirname, isAbsolute, join, resolve, sep } from 'path'
import http from 'http'
import https from 'https'
import { pipeline } from 'stream/promises'
import { Transform } from 'stream'
import yauzl from 'yauzl'
import { ProxyAgent } from 'proxy-agent'
import { browserVersion } from './browser-version'

export interface BrowserArtifactManifest {
  schemaVersion: 1
  version: string
  sourceCommit: string
  patchSet: string
  platform: string
  arch: string
  executable: string
  executableSha256: string
  archive: string
  archiveSha256: string
  capabilities: string[]
  files: Record<string, string>
}
export interface InstallOptions {
  cacheDir?: string
  platform?: NodeJS.Platform
  arch?: string
  archivePath?: string
  manifestPath?: string
  baseUrl?: string
  timeoutMs?: number
}
export interface BrowserInstallation {
  executablePath: string
  manifest?: BrowserArtifactManifest
}

export function browserCacheDir(platform = process.platform): string {
  return process.env.SCHAUTO_CACHE_DIR ?? (platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'schauto')
    : join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'schauto'))
}
export function installDirectory(cacheDir = browserCacheDir(), platform = process.platform, arch = process.arch): string {
  return join(cacheDir, `${browserVersion.version}-${browserVersion.patchSet}-${platform}-${arch}`)
}
export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
function relativePath(path: string): boolean {
  return !!path && !isAbsolute(path) && !/[:\\\0]/.test(path) && path.split('/').every(p => p !== '..' && p !== '' && !/[. ]$/.test(p) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))
}
export function validateManifest(value: unknown, platform = process.platform, arch: string = process.arch): BrowserArtifactManifest {
  const m = value as BrowserArtifactManifest
  const target = browserVersion.platforms[`${platform}-${arch}`]
  if (!target) throw new Error(`Managed browsers do not support ${platform}-${arch}; provide executablePath`)
  if (!m || m.schemaVersion !== 1 || m.version !== browserVersion.version || m.sourceCommit !== browserVersion.sourceCommit || m.patchSet !== browserVersion.patchSet || m.platform !== platform || m.arch !== arch) throw new Error('Browser manifest does not match the pinned build/platform')
  if (m.executable !== target.executable || m.archive !== target.archive || !relativePath(m.executable) || !/^[a-f0-9]{64}$/.test(m.archiveSha256) || !/^[a-f0-9]{64}$/.test(m.executableSha256) || !Array.isArray(m.capabilities) || m.capabilities.some(x => typeof x !== 'string')) throw new Error('Invalid browser manifest')
  if (!m.files || typeof m.files !== 'object' || m.files[m.executable] !== m.executableSha256 || Object.entries(m.files).some(([name, hash]) => !relativePath(name) || !/^[a-f0-9]{64}$/.test(hash))) throw new Error('Invalid runtime file checksums')
  if (platform === 'win32' && !m.files['chrome.dll']) throw new Error('Windows manifest must include chrome.dll')
  return m
}
async function installed(directory: string, platform = process.platform, arch: string = process.arch): Promise<BrowserInstallation | undefined> {
  let text: string
  try { text = await readFile(join(directory, 'schauto-browser.json'), 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
  const manifest = validateManifest(JSON.parse(text), platform, arch)
  const executablePath = join(directory, manifest.executable)
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (await sha256(join(directory, name)) !== expected) throw new Error(`Browser runtime checksum mismatch: ${name}`)
  }
  await access(executablePath, platform === 'win32' ? constants.F_OK : constants.X_OK)
  return { executablePath, manifest }
}

export async function resolveExecutable(executablePath?: string): Promise<BrowserInstallation> {
  const explicit = executablePath ?? process.env.SCHAUTO_EXECUTABLE_PATH
  if (explicit !== undefined) {
    const path = resolve(explicit)
    if (!(await stat(path)).isFile()) throw new Error(`Browser executable is not a file: ${path}`)
    await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    // A sidecar is not sufficient provenance: validate the executable digest too.
    const local = await installed(dirname(path))
    return local?.executablePath === path ? local : { executablePath: path }
  }
  const managed = await installed(installDirectory())
  if (managed) return managed
  const names = process.platform === 'win32' ? ['chrome.exe'] : process.platform === 'darwin' ? ['Chromium.app/Contents/MacOS/Chromium', 'chrome'] : ['chrome']
  for (const name of names) {
    const path = resolve(__dirname, '../chromium-src/src/out/Release', name)
    try {
      await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
      const local = await installed(dirname(path))
      return local?.executablePath === path ? local : { executablePath: path }
    } catch (error) {
      if (!['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  throw new Error('No matching browser installed. Run "npx schauto install" or provide executablePath / SCHAUTO_EXECUTABLE_PATH.')
}

async function download(url: URL, destination: string, maxBytes: number, timeoutMs: number, redirects = 0): Promise<void> {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) throw new Error('Downloads require HTTPS (HTTP is only allowed on loopback for tests)')
  if (redirects > 5) throw new Error('Too many download redirects')
  const agent = new ProxyAgent()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await new Promise<http.IncomingMessage>((accept, reject) => {
      const req = (url.protocol === 'https:' ? https : http).get(url, { agent, signal: controller.signal, headers: { 'User-Agent': 'browser-installer' } }, accept)
      req.on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
      const next = new URL(response.headers.location, url)
      response.destroy()
      if (url.protocol === 'https:' && next.protocol !== 'https:') throw new Error('Refusing insecure download redirect')
      return await download(next, destination, maxBytes, timeoutMs, redirects + 1)
    }
    if (response.statusCode !== 200) { response.destroy(); throw new Error(`Browser download failed: HTTP ${response.statusCode}`) }
    let bytes = 0
    const limiter = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length
      done(bytes > maxBytes ? new Error('Download exceeds size limit') : null, chunk)
    } })
    await pipeline(response, limiter, createWriteStream(destination, { flags: 'wx' }), { signal: controller.signal })
  } finally { clearTimeout(timer); agent.destroy() }
}


async function extractZip(archive: string, destination: string, platform: NodeJS.Platform): Promise<void> {
  const root = await realpath(destination)
  const zip = await new Promise<yauzl.ZipFile>((accept, reject) => {
    yauzl.open(archive, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, file) => {
      if (error || !file) reject(error ?? new Error('Unable to open ZIP archive'))
      else accept(file)
    })
  })
  let totalBytes = 0, totalEntries = 0
  const seen = new Set<string>()
  try {
    await new Promise<void>((accept, reject) => {
      let failed = false
      const abort = (error: Error) => {
        if (failed) return
        failed = true
        zip.close()
        reject(error)
      }
      zip.on('error', abort)
      zip.on('end', () => { if (!failed) accept() })
      zip.on('entry', entry => {
        if (failed) return
        void (async () => {
          const isDir = entry.fileName.endsWith('/')
          const name = entry.fileName.replace(/\/$/, '')
          const canonical = platform === 'win32' ? name.toLowerCase() : name
          if (seen.has(canonical)) throw new Error('Duplicate ZIP entry')
          seen.add(canonical)
          const unixType = (entry.externalFileAttributes >>> 16) & 0o170000
          const unixMode = (entry.externalFileAttributes >>> 16) & 0o777
          totalEntries++
          totalBytes += entry.uncompressedSize
          if (!relativePath(name) || !resolve(root, name).startsWith(`${root}${sep}`) || (unixType && unixType !== 0o100000 && unixType !== 0o040000)) {
            throw new Error('Unsafe ZIP entry')
          }
          if (totalBytes > 4 * 1024 ** 3 || totalEntries > 100000) throw new Error('Browser extraction exceeds limits')
          const target = resolve(root, name)
          if (isDir || unixType === 0o040000) {
            await mkdir(target, { recursive: true })
          } else {
            const parent = dirname(target)
            await mkdir(parent, { recursive: true })
            const canonicalParent = await realpath(parent)
            if (canonicalParent !== root && !canonicalParent.startsWith(`${root}${sep}`)) throw new Error('Unsafe ZIP entry')
            const readStream = await new Promise<NodeJS.ReadableStream>((res, rej) => {
              zip.openReadStream(entry, (err, stream) => (err || !stream ? rej(err ?? new Error('Unable to read ZIP entry')) : res(stream)))
            })
            let written = 0
            const limiter = new Transform({
              transform(chunk, _encoding, done) {
                written += chunk.length
                done(written > entry.uncompressedSize ? new Error('ZIP entry exceeded declared size') : null, chunk)
              },
            })
            const mode = platform === 'win32' ? 0o666 : (unixMode || 0o644)
            await pipeline(readStream, limiter, createWriteStream(target, { flags: 'wx', mode }))
            if (platform !== 'win32' && unixMode) await chmod(target, unixMode)
          }
          if (!failed) zip.readEntry()
        })().catch(abort)
      })
      zip.readEntry()
    })
  } finally {
    zip.close()
  }
}

export async function installBrowser(opts: InstallOptions = {}): Promise<BrowserInstallation> {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const target = browserVersion.platforms[`${platform}-${arch}`]
  if (!target) throw new Error(`Unsupported managed platform: ${platform}-${arch}`)
  if (!!opts.archivePath !== !!opts.manifestPath) throw new Error('Local installation requires both archivePath and manifestPath')
  const cache = resolve(opts.cacheDir ?? browserCacheDir(platform))
  const destination = installDirectory(cache, platform, arch as NodeJS.Architecture)
  await mkdir(cache, { recursive: true })
  const existing = await installed(destination, platform, arch)
  if (existing) return existing
  const timeout = opts.timeoutMs ?? 600000
  const lockPath = `${destination}.lock`
  const deadline = Date.now() + timeout
  let lock
  while (!lock) {
    try { lock = await open(lockPath, 'wx') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const result = await installed(destination, platform, arch)
      if (result) return result
      if (Date.now() >= deadline) throw new Error(`Browser installation lock timeout: ${lockPath}`)
      await new Promise(r => setTimeout(r, 100))
    }
  }
  let staging: string | undefined
  try {
    const existing = await installed(destination, platform, arch)
    if (existing) return existing
    staging = await mkdtemp(join(cache, '.install-'))
    const archive = join(staging, 'download.zip')
    const manifestPath = join(staging, 'manifest.json')
    if (opts.archivePath && opts.manifestPath) {
      if ((await stat(opts.manifestPath)).size > 1024 * 1024 || (await stat(opts.archivePath)).size > 2 * 1024 ** 3) throw new Error('Local browser input exceeds size limit')
      await copyFile(opts.manifestPath, manifestPath)
      await copyFile(opts.archivePath, archive)
    } else {
      const pkg = JSON.parse(await readFile(resolve(__dirname, '../package.json'), 'utf8'))
      const base = opts.baseUrl ?? `https://github.com/rand0mdevel0per/schauto/releases/download/v${pkg.version}/`
      const baseUrl = new URL(base.endsWith('/') ? base : `${base}/`)
      await download(new URL(`${target.archive}.json`, baseUrl), manifestPath, 1024 * 1024, timeout)
      await download(new URL(target.archive, baseUrl), archive, 2 * 1024 ** 3, timeout)
    }
    if ((await stat(manifestPath)).size > 1024 * 1024) throw new Error('Manifest exceeds size limit')
    const manifest = validateManifest(JSON.parse(await readFile(manifestPath, 'utf8')), platform, arch)
    if (await sha256(archive) !== manifest.archiveSha256) throw new Error('Browser archive checksum mismatch')
    const unpacked = join(staging, 'unpacked')
    await mkdir(unpacked)
    await extractZip(archive, unpacked, platform)
    const executable = join(unpacked, manifest.executable)
    for (const [name, expected] of Object.entries(manifest.files)) {
      if (await sha256(join(unpacked, name)) !== expected) throw new Error(`Extracted runtime checksum mismatch: ${name}`)
    }
    if (platform !== 'win32') await chmod(executable, 0o755)
    await copyFile(manifestPath, join(unpacked, 'schauto-browser.json'))
    // Never overwrite an existing, possibly user-modified installation.
    try { await stat(destination); throw new Error(`Installation directory already exists: ${destination}`) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    await rename(unpacked, destination)
    return { executablePath: join(destination, manifest.executable), manifest }
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
    await lock.close(); await rm(lockPath, { force: true })
  }
}
