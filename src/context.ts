import { CDPClient } from './cdp-client'
import { GeoInfo } from './geo-resolver'
import { Page } from './page'
import { DeviceProfile } from './devices'
import { GmsConfig, buildGmsPreScript, generateAdId, generateGsfId } from './gms'
import { ResolvedIdentity, resolveDeviceProfile, parseRuntimeIdentity } from './runtime-identity'
import { buildPreScript } from './preload'
import { blockedUrls, cosmeticBlocker } from './adblock'

interface TargetReady { sessionId: string; type: string }
interface TargetState {
  promise: Promise<TargetReady>
  resolve: (value: TargetReady) => void
  reject: (reason: Error) => void
  timer: NodeJS.Timeout
}
export interface ContextOptions {
  identity?: ResolvedIdentity
  seed?: number
  nativeCapabilities?: string[]
  autoAttach?: boolean
  adblock?: boolean
  onClose?: () => void
  timeoutMs?: number
}
export class BrowserContext {
  private targets = new Map<string, TargetState>()
  private failure?: Error
  private closed = false
  private identity?: ResolvedIdentity
  private gmsScript: string
  private timeoutMs: number

  constructor(private cdp: CDPClient, private contextId: string, private geo: GeoInfo,
    private device: DeviceProfile, gms: GmsConfig | null = null, private options: ContextOptions = {}) {
    this.identity = options.identity
    this.timeoutMs = options.timeoutMs ?? 15000
    this.gmsScript = gms ? buildGmsPreScript({ ...gms, gsfId: gms.gsfId ?? generateGsfId(), adId: gms.adId ?? generateAdId() }) : ''
  }

  private state(targetId: string): TargetState {
    let result = this.targets.get(targetId)
    if (!result) {
      let accept!: TargetState['resolve'], reject!: TargetState['reject']
      const promise = new Promise<TargetReady>((res, rej) => { accept = res; reject = rej })
      // Popups/workers have no immediate caller; keep rejection handled until health checks.
      void promise.catch(() => {})
      const timer = setTimeout(() => reject(new Error('Target initialization timed out')), this.timeoutMs)
      result = { promise, resolve: value => { clearTimeout(timer); accept(value) }, reject: error => { clearTimeout(timer); reject(error) }, timer }
      this.targets.set(targetId, result)
    }
    return result
  }

  assertHealthy() {
    if (this.closed) throw new Error('Browser context is closed')
    if (this.failure) throw this.failure
  }

  async attachTarget(sessionId: string, targetInfo: { targetId: string; type: string }) {
    const state = this.state(targetInfo.targetId)
    try {
      this.assertHealthy()
      if (!this.identity) this.identity = resolveDeviceProfile(this.device, parseRuntimeIdentity(await this.cdp.send('Browser.getVersion')), this.geo.language)
      await this.configureTarget(sessionId, targetInfo.type)
      await this.cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId)
      state.resolve({ sessionId, type: targetInfo.type })
    } catch (cause) {
      if (this.closed) { state.reject(new Error('Context closed during initialization')); return }
      const error = new Error(`Cannot initialize ${targetInfo.type} fingerprint: ${(cause as Error).message}`)
      this.failure = error
      state.reject(error)
      await this.cdp.send('Target.closeTarget', { targetId: targetInfo.targetId }).catch(() => {})
    }
  }

  private async configureTarget(sessionId: string, type: string) {
    const id = this.identity!
    const d = id.device
    const page = type === 'page' || type === 'iframe'
    const send = (method: string, params: object = {}) => this.cdp.send(method, params, sessionId)
    await send('Runtime.enable')
    if (this.options.adblock !== false) {
      await send('Network.enable')
      await send('Network.setBlockedURLs', { urls: blockedUrls })
    }
    await send(page ? 'Emulation.setUserAgentOverride' : 'Network.setUserAgentOverride', {
      userAgent: d.userAgent, acceptLanguage: id.languages.join(','), platform: d.platform,
      ...(id.metadata ? { userAgentMetadata: id.metadata } : {}),
    })
    // Auto-attachment is recursive: workers created by workers and nested OOPIFs count too.
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    if (page) {
      await send('Page.enable')
      if (type === 'page') {
        await send('Emulation.setDeviceMetricsOverride', {
          width: d.viewport.width, height: d.viewport.height, deviceScaleFactor: d.screen.dpr,
          mobile: d.mobile, screenWidth: d.screen.width, screenHeight: d.screen.height,
        })
        await send('Emulation.setTouchEmulationEnabled', { enabled: d.hasTouch, ...(d.hasTouch ? { maxTouchPoints: d.touchPoints } : {}) })
        if (d.hasTouch) await send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' })
      }
      await send('Emulation.setTimezoneOverride', { timezoneId: this.geo.timezone })
      try {
        await send('Emulation.setLocaleOverride', { locale: this.geo.language })
      } catch (error) {
        // Same-process popups share the isolate's locale controller. Accept only a
        // verified inherited value, not an arbitrary emulation failure.
        if (!(error as Error).message.includes('Another locale override is already in effect')) throw error
        const { result } = await send('Runtime.evaluate', { expression: 'Intl.DateTimeFormat().resolvedOptions().locale', returnByValue: true })
        if (Intl.getCanonicalLocales(result.value)[0] !== Intl.getCanonicalLocales(this.geo.language)[0]) throw error
      }
      await send('Emulation.setGeolocationOverride', { latitude: this.geo.latitude, longitude: this.geo.longitude, accuracy: 100 })
      const source = buildPreScript(d, id.languages, this.options.seed ?? 1, this.options.nativeCapabilities) + '\n' + this.gmsScript + (this.options.adblock !== false ? '\n' + cosmeticBlocker : '')
      await send('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true })
    } else {
      const result = await send('Runtime.evaluate', { expression: buildPreScript(d, id.languages, this.options.seed ?? 1, []) })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    }
  }

  async newPage(): Promise<Page> {
    this.assertHealthy()
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: this.contextId })
    if (!this.options.autoAttach) {
      const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true })
      await this.attachTarget(sessionId, { targetId, type: 'page' })
    }
    const { sessionId } = await this.state(targetId).promise
    this.assertHealthy()
    return new Page(this.cdp, sessionId, () => this.assertHealthy())
  }

  async close() {
    if (this.closed) return
    this.closed = true
    for (const state of this.targets.values()) state.reject(new Error('Browser context closed'))
    this.targets.clear()
    this.options.onClose?.()
    await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.contextId })
  }
}
