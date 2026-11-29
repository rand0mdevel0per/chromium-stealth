import { spawn, ChildProcess, execFile } from 'child_process'
import { resolve, join } from 'path'
import { copyFile, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import { BrowserProxy, prepareProxy } from './proxy'
import { CDPClient } from './cdp-client'
import { resolveProxyGeo, GeoInfo } from './geo-resolver'
import { BrowserContext } from './context'
import { DeviceProfile, getDevice } from './devices'
import { GmsConfig } from './gms'
import { browserVersion } from './browser-version'
import { BrowserInstallation, resolveExecutable } from './browser-install'
import { IdentityOptions, readRuntimeIdentity, ResolvedIdentity, resolveDeviceProfile, RuntimeIdentity } from './runtime-identity'

export interface LaunchOptions extends IdentityOptions {
  proxy?: string
  executablePath?: string
  device?: string | DeviceProfile
  gms?: boolean | Partial<Omit<GmsConfig, 'device'>>
  timezone?: string
  language?: string
  platform?: string
  latitude?: number
  longitude?: number
  countryCode?: string
  timeoutMs?: number
  /** Explicitly disable only in trusted containers that cannot support Chromium sandboxing. */
  sandbox?: boolean
  fingerprintSeed?: number
  /** Caller-owned profile directories are never removed by schauto. */
  userDataDir?: string
  onWarning?: (message: string) => void
  adblock?: boolean
}

export function defaultDevice(platform: string = process.platform): string {
  if (platform === 'win32' || platform.startsWith('Win')) return 'Desktop Win'
  if (platform === 'darwin' || platform === 'MacIntel') return 'Desktop Mac'
  if (platform === 'linux' || platform === 'Linux x86_64') return 'Desktop Linux'
  throw new Error(`No default profile for ${platform}; provide device`)
}

export function waitForEndpoint(proc: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((accept, reject) => {
    let buffer = ''
    const finish = (error?: Error, endpoint?: string) => {
      clearTimeout(timer); proc.removeListener('error', onError); proc.removeListener('exit', onExit)
      proc.stderr?.removeListener('data', onData)
      error ? reject(error) : accept(endpoint!)
    }
    const onError = (error: Error) => finish(error)
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => finish(new Error(`Chromium exited before CDP was ready (${code ?? signal}). ${buffer.slice(-4000)}`))
    const onData = (chunk: Buffer) => {
      buffer = (buffer + chunk.toString()).slice(-65536)
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buffer)
      if (match) {
        try {
          const url = new URL(match[1])
          if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) finish(new Error('Chromium announced a non-loopback debugging endpoint'))
          else finish(undefined, match[1])
        } catch { finish(new Error('Chromium announced an invalid debugging endpoint')) }
      }
    }
    const timer = setTimeout(() => finish(new Error(`Chromium startup timed out. ${buffer.slice(-4000)}`)), timeoutMs)
    proc.once('error', onError); proc.once('exit', onExit); proc.stderr?.on('data', onData)
  })
}

async function stopProcess(proc: ChildProcess): Promise<void> {
  if (!proc.pid) return
  if (process.platform === 'win32') {
    if (proc.exitCode !== null || proc.signalCode !== null) return
    await new Promise<void>(done => execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => done()))
  } else {
    // Spawned into an owned process group; never use names or shared process selectors.
    try { process.kill(-proc.pid, 'SIGTERM') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    await new Promise<void>(done => {
      if (proc.exitCode !== null || proc.signalCode !== null) return done()
      const timer = setTimeout(() => { proc.removeListener('exit', exited); done() }, 1500)
      const exited = () => { clearTimeout(timer); done() }
      proc.once('exit', exited)
    })
    try { process.kill(-proc.pid, 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  }
}

export class Browser {
  private contexts = new Map<string, BrowserContext>()
  private sessionContexts = new Map<string, BrowserContext>()
  private closing?: Promise<void>
  private removeAttachment?: () => void
  private constructor(private proc: ChildProcess, private cdp: CDPClient, private geo: GeoInfo,
    private identity: ResolvedIdentity, private gms: GmsConfig | null,
    private installation: BrowserInstallation, readonly runtime: RuntimeIdentity,
    private seed: number, private timeoutMs: number, private ownedUserDataDir?: string, private proxyBridge?: BrowserProxy, private adblock = true, private ownedExtensionDir?: string) {}

  static async launch(opts: LaunchOptions = {}): Promise<Browser> {
    const installation = await resolveExecutable(opts.executablePath)
    const device = getDevice(opts.device ?? defaultDevice(opts.platform ?? process.platform))
    if (opts.platform && opts.platform !== device.platform) throw new Error('platform conflicts with device; provide a coherent custom DeviceProfile instead')
    const baseGeo = opts.proxy && (!opts.timezone || !opts.language)
      ? await resolveProxyGeo(opts.proxy)
      : { timezone: 'America/New_York', language: 'en-US', platform: device.platform, latitude: 40.7128, longitude: -74.0060, country_code: 'US' }
    const geo: GeoInfo = {
      timezone: opts.timezone ?? baseGeo.timezone, language: opts.language ?? baseGeo.language,
      platform: device.platform, latitude: opts.latitude ?? baseGeo.latitude,
      longitude: opts.longitude ?? baseGeo.longitude, country_code: opts.countryCode ?? baseGeo.country_code,
    }
    const seed = opts.fingerprintSeed ?? randomBytes(4).readUInt32LE()
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('fingerprintSeed must be an unsigned 32-bit integer')
    const timeoutMs = opts.timeoutMs ?? 15000
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs must be positive')
    const owned = opts.userDataDir ? undefined : await mkdtemp(join(tmpdir(), 'schauto-profile-'))
    const args = [
      '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=Translate,InterestFeedContentSuggestions,CalculateNativeWinOcclusion',
      `--user-data-dir=${opts.userDataDir ? resolve(opts.userDataDir) : owned}`,
      `--lang=${geo.language}`, `--accept-lang=${(opts.acceptLanguage ?? device.acceptLanguage ?? [...new Set([geo.language, geo.language.split('-')[0]])].join(',')).split(',').map(value => value.split(';')[0].trim()).join(',')}`,
      `--fingerprint-timezone=${geo.timezone}`, `--fingerprint-language=${geo.language}`,
      `--fingerprint-platform=${device.platform}`, `--fingerprint-seed=${seed}`,
      `--fingerprint-webgl-vendor=${device.webglVendor}`, `--fingerprint-webgl-renderer=${device.webglRenderer}`,
      `--fingerprint-webgl-unmasked-vendor=${device.webglUnmaskedVendor}`, `--fingerprint-webgl-unmasked-renderer=${device.webglUnmaskedRenderer}`,
      `--fingerprint-hardware-concurrency=${device.hardwareConcurrency}`,
    ]
    if (opts.sandbox === false) args.push('--no-sandbox', '--disable-setuid-sandbox')
    args.push('about:blank')
    let proc: ChildProcess | undefined, cdp: CDPClient | undefined, proxyBridge: BrowserProxy | undefined, ownedExtensionDir: string | undefined
    try {
      if (opts.adblock !== false) {
        ownedExtensionDir = await mkdtemp(join(tmpdir(), 'schauto-extension-'))
        for (const name of ['manifest.json', 'rules.json', 'background.js', 'content.js']) await copyFile(resolve(__dirname, '../extensions/adblock-plus', name), join(ownedExtensionDir, name))
        args.unshift(`--load-extension=${ownedExtensionDir}`)
      }
      if (opts.proxy) {
        proxyBridge = await prepareProxy(opts.proxy)
        args.unshift(`--proxy-server=${proxyBridge.server}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp')
      }
      proc = spawn(installation.executablePath, args, {
        stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
        env: { ...process.env, TZ: geo.timezone, LANG: `${geo.language.replace('-', '_')}.UTF-8` },
      })
      const endpoint = await waitForEndpoint(proc, timeoutMs)
      proc.stderr!.resume()
      // Prevent an asynchronous post-start process error from becoming uncaught.
      proc.on('error', () => cdp?.close())
      cdp = await CDPClient.connect(endpoint, timeoutMs)
      const runtime = await readRuntimeIdentity(cdp)
      if (installation.manifest && runtime.fullVersion !== browserVersion.version) throw new Error('Running managed browser differs from the pinned manifest version')
      const identity = resolveDeviceProfile(device, runtime, geo.language, opts)
      if (runtime.major !== browserVersion.version.split('.')[0]) identity.warnings.push(`Using external Chromium ${runtime.fullVersion}; current acceptance target is ${browserVersion.version}`)
      for (const message of identity.warnings) (opts.onWarning ?? (text => process.emitWarning(text, 'SchautoCompatibilityWarning')))(message)
      const gms = opts.gms && identity.device.android
        ? { ...(typeof opts.gms === 'object' ? opts.gms : {}), device: identity.device } : null
      const browser = new Browser(proc, cdp, geo, identity, gms, installation, runtime, seed, timeoutMs, owned, proxyBridge, opts.adblock !== false, ownedExtensionDir)
      browser.enableAttachments()
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
        filter: [{ type: 'page' }, { type: 'iframe' }, { type: 'worker' }, { type: 'shared_worker' }, { type: 'service_worker' }, { exclude: true }],
      })
      return browser
    } catch (error) {
      cdp?.close()
      if (proc) await stopProcess(proc)
      await proxyBridge?.close()
      if (ownedExtensionDir) await rm(ownedExtensionDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      if (owned) await rm(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      throw error
    }
  }

  private enableAttachments() {
    this.removeAttachment = this.cdp.on('Target.attachedToTarget', event => {
      const ctx = this.contexts.get(event.targetInfo.browserContextId) ?? this.sessionContexts.get(event.__sessionId)
      if (ctx && !event.targetInfo.url?.startsWith('chrome-extension://')) {
        this.sessionContexts.set(event.sessionId, ctx)
        void ctx.attachTarget(event.sessionId, event.targetInfo)
      } else {
        void this.cdp.send('Runtime.runIfWaitingForDebugger', {}, event.sessionId).catch(() => {})
      }
    })
    this.cdp.on('Target.detachedFromTarget', event => this.sessionContexts.delete(event.sessionId))
  }

  async newContext(): Promise<BrowserContext> {
    if (this.closing) throw new Error('Browser is closing')
    const { browserContextId } = await this.cdp.send('Target.createBrowserContext', { disposeOnDetach: true })
    const ctx = new BrowserContext(this.cdp, browserContextId, this.geo, this.identity.device, this.gms, {
      identity: this.identity, seed: this.seed, nativeCapabilities: this.installation.manifest?.capabilities,
      autoAttach: true, timeoutMs: this.timeoutMs, adblock: this.adblock,
      onClose: () => { this.contexts.delete(browserContextId); for (const [id, context] of this.sessionContexts) if (context === ctx) this.sessionContexts.delete(id) },
    })
    this.contexts.set(browserContextId, ctx)
    return ctx
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = (async () => {
      this.removeAttachment?.()
      await Promise.allSettled([...this.contexts.values()].map(ctx => ctx.close()))
      await this.cdp.send('Browser.close', {}, undefined, 2000).catch(() => {})
      this.cdp.close()
      await stopProcess(this.proc)
      await this.proxyBridge?.close()
      if (this.ownedExtensionDir) await rm(this.ownedExtensionDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      if (this.ownedUserDataDir) await rm(this.ownedUserDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })()
    return this.closing
  }
  get pid(): number | undefined { return this.proc.pid }
  get fingerprint(): ResolvedIdentity { return structuredClone(this.identity) }
}
