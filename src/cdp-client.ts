import WebSocket from 'ws'

type Listener = (params: any) => void
interface Pending {
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  sessionId?: string
  method: string
}
export class CDPError extends Error {
  constructor(message: string, readonly method: string, readonly code?: number) {
    super(`${method}: ${message}`)
    this.name = 'CDPError'
  }
}

export class CDPClient {
  private id = 0
  private pending = new Map<number, Pending>()
  private listeners = new Map<string, Set<Listener>>()
  private disconnected?: Error

  constructor(private ws: WebSocket, private timeoutMs = 15000) {
    ws.on('message', data => {
      let msg: any
      try { msg = JSON.parse(data.toString()) }
      catch { this.fail(new Error('Invalid CDP JSON message')); ws.terminate(); return }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (!p) return
        clearTimeout(p.timer)
        this.pending.delete(msg.id)
        msg.error ? p.reject(new CDPError(msg.error.message, p.method, msg.error.code)) : p.resolve(msg.result)
      } else if (msg.method) {
        if (msg.method === 'Target.detachedFromTarget') {
          for (const [id, p] of this.pending) {
            if (p.sessionId === msg.params.sessionId) {
              clearTimeout(p.timer); this.pending.delete(id)
              p.reject(new Error('CDP target detached'))
            }
          }
        }
        const key = msg.sessionId ? `${msg.sessionId}:${msg.method}` : msg.method
        this.dispatch(key, msg.params)
        // Unscoped listeners observe nested events once, including their origin.
        if (msg.sessionId) this.dispatch(msg.method, { ...msg.params, __sessionId: msg.sessionId })
      }
    })
    ws.on('close', () => this.fail(new Error('CDP connection closed')))
    ws.on('error', error => this.fail(error))
  }

  private dispatch(key: string, params: any) {
    for (const fn of [...(this.listeners.get(key) ?? [])]) fn(params)
  }

  private fail(error: Error) {
    if (this.disconnected) return
    this.disconnected = error
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error) }
    this.pending.clear()
    this.dispatch('disconnect', error)
    this.listeners.clear()
  }

  send(method: string, params: object = {}, sessionId?: string, timeoutMs = this.timeoutMs): Promise<any> {
    if (this.disconnected || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(this.disconnected ?? new Error('CDP socket is not open'))
    }
    return new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new CDPError(`timed out after ${timeoutMs}ms`, method))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, sessionId, method })
      const fail = (error: Error) => {
        const pending = this.pending.get(id)
        if (!pending) return
        clearTimeout(timer); this.pending.delete(id); reject(new CDPError(error.message, method))
      }
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }), error => {
          if (error) fail(error)
        })
      } catch (error) { fail(error as Error) }
    })
  }

  on(event: string, fn: Listener, sessionId?: string): () => void {
    const key = sessionId ? `${sessionId}:${event}` : event
    if (!this.listeners.has(key)) this.listeners.set(key, new Set())
    this.listeners.get(key)!.add(fn)
    return () => {
      const set = this.listeners.get(key)
      set?.delete(fn)
      if (!set?.size) this.listeners.delete(key)
    }
  }

  waitForEvent(event: string, sessionId?: string, timeoutMs = this.timeoutMs, signal?: AbortSignal): Promise<any> {
    if (this.disconnected) return Promise.reject(this.disconnected)
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout
      const finish = (error?: Error, value?: any) => {
        clearTimeout(timer); off(); offDisconnect(); signal?.removeEventListener('abort', aborted)
        error ? reject(error) : resolve(value)
      }
      const off = this.on(event, value => finish(undefined, value), sessionId)
      const offDisconnect = this.on('disconnect', error => finish(error))
      const aborted = () => finish(new Error(`Cancelled waiting for ${event}`))
      timer = setTimeout(() => finish(new Error(`Timed out waiting for ${event}`)), timeoutMs)
      signal?.addEventListener('abort', aborted, { once: true })
      if (signal?.aborted) aborted()
    })
  }

  close() {
    this.fail(new Error('CDP client closed'))
    this.ws.close()
    const timer = setTimeout(() => this.ws.terminate(), 1000)
    timer.unref()
    this.ws.once('close', () => clearTimeout(timer))
  }

  static async connect(url: string, timeoutMs = 15000): Promise<CDPClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      const timer = setTimeout(() => fail(new Error('CDP connection timeout')), timeoutMs)
      const fail = (error: Error) => { clearTimeout(timer); ws.terminate(); reject(error) }
      ws.once('error', fail)
      ws.once('open', () => {
        clearTimeout(timer); ws.removeListener('error', fail)
        resolve(new CDPClient(ws, timeoutMs))
      })
    })
  }
}
