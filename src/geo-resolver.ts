import http from 'http'
import https from 'https'
import { ProxyAgent } from 'proxy-agent'

export interface GeoInfo {
  timezone: string
  language: string
  platform: string
  latitude: number
  longitude: number
  country_code: string
}

// Language mapping by country
const LANGUAGE_MAP: Record<string, string> = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU',
  DE: 'de-DE', FR: 'fr-FR', JP: 'ja-JP', CN: 'zh-CN',
  HK: 'zh-HK', TW: 'zh-TW', SG: 'en-SG', KR: 'ko-KR',
}

const FALLBACK: GeoInfo = {
  timezone: 'America/New_York', language: 'en-US', platform: '',
  latitude: 40.7128, longitude: -74.0060, country_code: 'US',
}

export async function tryProvider(url: string, agent: ProxyAgent, timeoutMs = 4000): Promise<any | null> {
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => req.destroy(new Error('Geo lookup timed out')), timeoutMs)
      const req = (new URL(url).protocol === 'https:' ? https : http).get(url, {
        agent, headers: { 'User-Agent': 'browser-geo-client' },
      }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => {
          text += chunk
          if (text.length > 1024 * 1024) req.destroy(new Error('Geo response too large'))
        })
        response.on('error', reject)
        response.on('end', () => {
          try { resolve(response.statusCode === 200 ? JSON.parse(text) : null) }
          catch { resolve(null) }
        })
      })
      req.on('error', reject)
      req.on('close', () => clearTimeout(timer))
    })
  } catch { return null }
}

export async function resolveProxyGeo(proxy: string): Promise<GeoInfo> {
  const agent = new ProxyAgent({ getProxyForUrl: () => proxy.replace(/^socks5:/, 'socks5h:') })

  try {
  // Try ip-api.com (free, no auth, JSON), then ipwho.is, then ipapi.co
  const a = await tryProvider('http://ip-api.com/json/?fields=status,country,countryCode,timezone,lat,lon,query', agent)
  if (a && a.status === 'success') {
    return {
      timezone: a.timezone || FALLBACK.timezone,
      language: LANGUAGE_MAP[a.countryCode] || 'en-US',
      platform: '',
      latitude: a.lat ?? FALLBACK.latitude,
      longitude: a.lon ?? FALLBACK.longitude,
      country_code: a.countryCode || 'US',
    }
  }

  const b = await tryProvider('https://ipwho.is/', agent)
  if (b && b.success !== false) {
    return {
      timezone: b.timezone?.id || FALLBACK.timezone,
      language: LANGUAGE_MAP[b.country_code] || 'en-US',
      platform: '',
      latitude: b.latitude ?? FALLBACK.latitude,
      longitude: b.longitude ?? FALLBACK.longitude,
      country_code: b.country_code || 'US',
    }
  }

  const c = await tryProvider('https://ipapi.co/json/', agent)
  if (c && !c.error) {
    return {
      timezone: c.timezone || FALLBACK.timezone,
      language: (c.languages || 'en-US').split(',')[0],
      platform: '',
      latitude: c.latitude ?? FALLBACK.latitude,
      longitude: c.longitude ?? FALLBACK.longitude,
      country_code: c.country_code || 'US',
    }
  }

  return { ...FALLBACK }
  } finally { agent.destroy() }
}
