import { CDPClient } from './cdp-client'
import { Mouse } from './mouse'
import { ImageHelper } from './image'

export class Page {
  readonly mouse: Mouse
  readonly image: ImageHelper

  constructor(private cdp: CDPClient, private sessionId: string, private assertHealthy: () => void = () => {}, options: { touch?: boolean } = {}) {
    this.mouse = new Mouse(cdp, sessionId, Boolean(options.touch))
    this.image = new ImageHelper(cdp, sessionId)
  }

  private async send(method: string, params: object = {}) {
    this.assertHealthy()
    try { return await this.cdp.send(method, params, this.sessionId) }
    catch (error) { this.assertHealthy(); throw error }
  }

  async goto(url: string, timeoutMs = 30000): Promise<void> {
    await this.send('Page.enable')
    const controller = new AbortController()
    const loaded = this.cdp.waitForEvent('Page.loadEventFired', this.sessionId, timeoutMs, controller.signal)
    void loaded.catch(() => {})
    try {
      const result = await this.send('Page.navigate', { url })
      if (result.errorText) throw new Error(`Navigation failed: ${result.errorText}`)
      if (result.loaderId) await loaded
      this.assertHealthy()
    } finally { controller.abort() }
  }

  async evaluate<T>(fn: string | Function, ...args: any[]): Promise<T> {
    const expr = typeof fn === 'function'
      ? `(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`
      : fn
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }

  async $(selector: string): Promise<string | null> {
    const { result } = await this.send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)}) ? true : false`,
      returnByValue: true,
    })
    return result.value ? selector : null
  }

  async screenshot(): Promise<Buffer> {
    await this.send('Page.bringToFront')
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    return Buffer.from(data, 'base64')
  }

  async close(): Promise<void> {
    await this.send('Page.close')
  }
}
