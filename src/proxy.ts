import http from 'http'
import https from 'https'
import { Socket } from 'net'
import { ProxyAgent } from 'proxy-agent'
import { SocksClient } from 'socks'

export interface BrowserProxy { server: string; close(): Promise<void> }

/** Chrome cannot authenticate SOCKS proxies natively. HTTPS payloads stay byte-for-byte CONNECT tunnels. */
export async function prepareProxy(value: string): Promise<BrowserProxy> {
  const url = new URL(value)
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol)) throw new Error('Proxy scheme must be http, https or socks5')
  if (url.pathname !== '' && url.pathname !== '/' || url.search || url.hash) throw new Error('Proxy URL must not contain a path, query or fragment')
  if (!url.username && !url.password) return { server: `${url.protocol === 'socks5h:' ? 'socks5:' : url.protocol}//${url.host}`, close: async () => {} }
  const user = decodeURIComponent(url.username), password = decodeURIComponent(url.password)
  const sockets = new Set<Socket>()
  const agent = new ProxyAgent({ getProxyForUrl: () => value.replace(/^socks5:/, 'socks5h:') })
  const track = (socket: Socket) => { if (!sockets.has(socket)) { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {}) } return socket }
  const tunnel = async (host: string, port: number): Promise<Socket> => {
    if (url.protocol.startsWith('socks')) {
      const proxySocket = track(new Socket())
      await new Promise<void>((accept, reject) => {
        const timer = setTimeout(() => proxySocket.destroy(new Error('Proxy connection timed out')), 15000)
        const finish = (error?: Error) => { clearTimeout(timer); proxySocket.removeListener('connect', connected); proxySocket.removeListener('error', failed); proxySocket.removeListener('close', closed); error ? reject(error) : accept() }
        const connected = () => finish()
        const failed = (error: Error) => finish(error)
        const closed = () => finish(new Error('Proxy connection closed'))
        proxySocket.once('connect', connected); proxySocket.once('error', failed); proxySocket.once('close', closed)
        proxySocket.connect(Number(url.port || 1080), url.hostname.replace(/^\[|\]$/g, ''))
      })
      return await new Promise<Socket>((accept, reject) => {
        const client = new SocksClient({ command: 'connect', proxy: { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 1080), type: 5, userId: user, password }, destination: { host, port }, timeout: 15000 })
        client.once('established', result => accept(track(result.socket)))
        client.once('error', reject)
        client.connect(proxySocket)
      })
    }
    return new Promise((accept, reject) => {
      const authority = `${host.includes(':') ? `[${host}]` : host}:${port}`
      const upstream = new URL(url); upstream.username = ''; upstream.password = ''
      const request = (url.protocol === 'https:' ? https : http).request(upstream, {
        method: 'CONNECT', path: authority,
        headers: { Host: authority, 'Proxy-Authorization': `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` },
      })
      request.once('socket', socket => track(socket))
      const timer = setTimeout(() => request.destroy(new Error('Proxy tunnel timed out')), 15000)
      request.once('error', error => { clearTimeout(timer); reject(error) })
      request.once('connect', (response, socket, head) => {
        clearTimeout(timer)
        if (response.statusCode !== 200) { socket.destroy(); reject(new Error(`Proxy CONNECT failed: HTTP ${response.statusCode}`)); return }
        if (head.length) socket.unshift(head)
        accept(track(socket))
      })
      request.end()
    })
  }
  const server = http.createServer((request, response) => {
    let target: URL
    try { target = new URL(request.url!); if (target.protocol !== 'http:') throw new Error('CONNECT required for TLS') }
    catch { response.writeHead(400); response.end(); return }
    const headers: Record<string, string | string[]> = {}
    const names = new Map<string, string>()
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const lower = request.rawHeaders[i].toLowerCase()
      if (['proxy-authorization', 'proxy-connection'].includes(lower)) continue
      const name = names.get(lower) ?? request.rawHeaders[i]
      names.set(lower, name)
      const previous = headers[name]
      headers[name] = previous === undefined ? request.rawHeaders[i + 1] : [...(Array.isArray(previous) ? previous : [previous]), request.rawHeaders[i + 1]]
    }
    const outgoing = http.request(target, { method: request.method, headers, agent }, remote => {
      response.writeHead(remote.statusCode ?? 502, remote.rawHeaders)
      remote.pipe(response)
      remote.on('error', () => response.destroy())
    })
    const timer = setTimeout(() => outgoing.destroy(new Error('Proxy request timeout')), 30000)
    outgoing.once('close', () => clearTimeout(timer))
    outgoing.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })
    request.on('aborted', () => outgoing.destroy())
    response.on('close', () => outgoing.destroy())
    request.pipe(outgoing)
  })
  server.on('connection', socket => track(socket))
  server.on('clientError', (_error, socket) => socket.destroy())
  server.on('connect', (request, client, head) => {
    let target: URL
    try { target = new URL(`http://${request.url}`); if (!target.port) throw new Error('Missing tunnel port') }
    catch { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return }
    void tunnel(target.hostname.replace(/^\[|\]$/g, ''), Number(target.port)).then(remote => {
      if (client.destroyed) { remote.destroy(); return }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) remote.write(head)
      client.pipe(remote); remote.pipe(client)
      client.once('close', () => remote.destroy()); remote.once('close', () => client.destroy())
    }).catch(() => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
  })
  await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); accept() }) })
  const address = server.address() as { port: number }
  let closing: Promise<void> | undefined
  return { server: `http://127.0.0.1:${address.port}`, close() {
    if (!closing) closing = new Promise(done => { for (const socket of sockets) socket.destroy(); agent.destroy(); server.close(() => done()) })
    return closing
  } }
}
