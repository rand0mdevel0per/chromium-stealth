import { CDPClient } from './cdp-client'
import { DeviceProfile } from './devices'

export interface BrandVersion { brand: string; version: string }
export interface UserAgentMetadata {
  brands: BrandVersion[]
  fullVersionList: BrandVersion[]
  fullVersion?: string
  platform: string
  platformVersion: string
  architecture: string
  model: string
  mobile: boolean
  bitness: string
  wow64: boolean
  formFactors?: string[]
}
export interface RuntimeIdentity {
  product: string
  fullVersion: string
  major: string
  protocolVersion: string
  nativeMetadata?: Partial<UserAgentMetadata>
}
export interface IdentityOptions {
  userAgent?: string
  userAgentMetadata?: Partial<UserAgentMetadata> | null
  acceptLanguage?: string
  versionPolicy?: 'auto' | 'strict' | 'manual'
}
export interface ResolvedIdentity {
  device: DeviceProfile
  metadata?: UserAgentMetadata
  acceptLanguage: string
  languages: string[]
  warnings: string[]
}

export function parseRuntimeIdentity(value: { product: string; protocolVersion: string }): RuntimeIdentity {
  const match = /^(?:Chrome|HeadlessChrome|Chromium)\/(\d+\.\d+\.\d+\.\d+)$/.exec(value.product)
  if (!match) throw new Error(`Cannot determine Chromium version from ${JSON.stringify(value.product)}`)
  return { product: value.product, protocolVersion: value.protocolVersion, fullVersion: match[1], major: match[1].split('.')[0] }
}

export async function readRuntimeIdentity(cdp: CDPClient): Promise<RuntimeIdentity> {
  const identity = parseRuntimeIdentity(await cdp.send('Browser.getVersion'))
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression: `navigator.userAgentData?.getHighEntropyValues(['fullVersionList','platformVersion','architecture','bitness','model','wow64'])`,
      awaitPromise: true, returnByValue: true,
    }, sessionId)
    if (exceptionDetails) throw new Error('Cannot inspect native UA Client Hints')
    identity.nativeMetadata = result.value
  } finally { await cdp.send('Target.closeTarget', { targetId }) }
  return identity
}

function platformMetadata(d: DeviceProfile): Omit<UserAgentMetadata, 'brands' | 'fullVersionList'> {
  const common = { mobile: d.mobile, model: '', bitness: '64', wow64: false, formFactors: [d.mobile ? 'Mobile' : 'Desktop'] }
  if (d.android) return { ...common, platform: 'Android', platformVersion: d.android.androidVersion, architecture: 'arm', model: d.android.deviceModel }
  if (d.platform.startsWith('Win')) return { ...common, platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86' }
  if (d.platform === 'MacIntel') return { ...common, platform: 'macOS', platformVersion: '14.5.0', architecture: 'arm' }
  if (d.platform === 'iPhone' || d.platform === 'iPad') return { ...common, platform: 'iOS', platformVersion: '17.5.0', architecture: 'arm' }
  if (d.platform.startsWith('Linux')) return { ...common, platform: 'Linux', platformVersion: '', architecture: /arm|aarch/.test(d.platform) ? 'arm' : 'x86' }
  if (d.userAgentMetadata?.platform) return { ...common, platform: d.userAgentMetadata.platform, platformVersion: '', architecture: '' }
  throw new Error(`Custom platform ${JSON.stringify(d.platform)} requires explicit userAgentMetadata`)
}

function brandLists(runtime: RuntimeIdentity, brand: string): Pick<UserAgentMetadata, 'brands' | 'fullVersionList'> {
  const grease = runtime.nativeMetadata?.brands?.find(b => /^Not.*Brand$/.test(b.brand))
  const major = Number(runtime.major)
  const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_']
  const fallback = { brand: `Not${chars[major % chars.length]}A${chars[(major + 1) % chars.length]}Brand`, version: ['8', '99', '24'][major % 3] }
  const g = grease ?? fallback
  const names = [g.brand, 'Chromium', ...(brand === 'Chromium' ? [] : [brand])]
  // Chromium's version-dependent permutation; never copy the native Headless brand.
  const orders = names.length === 3 ? [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] : [[0, 1], [1, 0]]
  const order = orders[major % orders.length]
  const shuffled = order.map((_, position) => order.indexOf(position))
  return {
    brands: shuffled.map(i => ({ brand: names[i], version: i === 0 ? g.version : runtime.major })),
    fullVersionList: shuffled.map(i => ({ brand: names[i], version: i === 0 ? `${g.version}.0.0.0` : runtime.fullVersion })),
  }
}

export function resolveDeviceProfile(template: DeviceProfile, runtime: RuntimeIdentity, language: string, opts: IdentityOptions = {}): ResolvedIdentity {
  const d = structuredClone(template)
  for (const [name, value] of Object.entries({ width: d.viewport?.width, height: d.viewport?.height, screenWidth: d.screen?.width, screenHeight: d.screen?.height, dpr: d.screen?.dpr, hardwareConcurrency: d.hardwareConcurrency })) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`Invalid device ${name}`)
  }
  if (!Number.isInteger(d.hardwareConcurrency) || !Number.isInteger(d.touchPoints) || d.touchPoints < 0 || d.touchPoints > 16 || (d.deviceMemory !== undefined && (!Number.isFinite(d.deviceMemory) || d.deviceMemory <= 0))) throw new Error('Invalid device hardware/touch values')
  const policy = opts.versionPolicy ?? d.versionPolicy ?? 'strict'
  const warnings: string[] = []
  const problem = (message: string) => {
    if (policy !== 'manual') throw new Error(`${message}. Correct the profile or explicitly use versionPolicy: 'manual'.`)
    warnings.push(message)
  }
  if (opts.userAgent !== undefined) d.userAgent = opts.userAgent
  if (!d.userAgent || /[\r\n\0]/.test(d.userAgent)) throw new Error('Invalid userAgent')
  if (policy === 'auto') {
    if (opts.userAgent === undefined && d.browserFamily !== 'safari') {
      if (!/Chrome\/\d+\.\d+\.\d+\.\d+/.test(d.userAgent)) throw new Error('Automatic profile requires a Chrome version token')
      d.userAgent = d.userAgent.replace(/Chrome\/\d+\.\d+\.\d+\.\d+/, `Chrome/${runtime.major}.0.0.0`)
    }
    d.brandVersion = runtime.major
    d.fullVersion = runtime.fullVersion
    if (d.android) d.android.chromeMajor = Number(runtime.major)
  }
  const uaVersion = /(?:Chrome|HeadlessChrome)\/(\d+)\.(\d+\.\d+\.\d+)/.exec(d.userAgent)
  if (uaVersion && (uaVersion[1] !== runtime.major || (uaVersion[2] !== '0.0.0' && `${uaVersion[1]}.${uaVersion[2]}` !== runtime.fullVersion))) problem('UA version differs from the running Chromium')
  if (d.browserFamily !== 'safari' && !uaVersion) problem('Chromium profile UA has no Chrome version token')
  if (d.brandVersion !== runtime.major || d.fullVersion !== runtime.fullVersion) problem('Profile version differs from the running Chromium')
  if (d.android && d.android.chromeMajor !== Number(runtime.major)) problem('Android chromeMajor differs from the running Chromium')
  const override = opts.userAgentMetadata === null || (opts.userAgentMetadata === undefined && d.userAgentMetadata === null)
    ? null : { ...(d.userAgentMetadata ?? {}), ...(opts.userAgentMetadata ?? {}) }
  let metadata: UserAgentMetadata | undefined
  if (override !== null) {
    const platformDefaults = platformMetadata({ ...d, userAgentMetadata: override })
    metadata = { ...platformDefaults, ...brandLists(runtime, d.brand), fullVersion: runtime.fullVersion, ...override }
    if (metadata.fullVersion !== runtime.fullVersion) problem('Legacy UA-CH fullVersion differs from the running Chromium')
    for (const b of metadata.brands) if (['Chromium', 'Google Chrome', 'HeadlessChrome'].includes(b.brand) && b.version !== runtime.major) problem('UA-CH major version differs from the running Chromium')
    for (const b of metadata.fullVersionList) if (['Chromium', 'Google Chrome', 'HeadlessChrome'].includes(b.brand) && b.version !== runtime.fullVersion) problem('UA-CH full version differs from the running Chromium')
    if (metadata.mobile !== d.mobile) problem('UA-CH mobile flag conflicts with the selected device')
    if (metadata.platform !== platformDefaults.platform) problem('UA-CH OS conflicts with navigator.platform')
  }
  const uaPlatform = /Android/.test(d.userAgent) ? 'Android' : /iPhone|iPad/.test(d.userAgent) ? 'iOS' : /Windows NT/.test(d.userAgent) ? 'Windows' : /Macintosh|Mac OS X/.test(d.userAgent) ? 'macOS' : /X11|Linux/.test(d.userAgent) ? 'Linux' : undefined
  const declaredPlatform = metadata?.platform ?? (['iPhone', 'iPad'].includes(d.platform) ? 'iOS' : undefined)
  if (uaPlatform && declaredPlatform && uaPlatform !== declaredPlatform) problem('UA operating system conflicts with the selected device/UA-CH')
  if (d.browserFamily === 'safari') warnings.push('Safari-on-Blink is experimental; this does not emulate the WebKit engine')
  const requestedLanguages = opts.acceptLanguage ?? d.acceptLanguage ?? [...new Set([language, language.split('-')[0]])].join(',')
  if (!requestedLanguages || /[\r\n\0]/.test(requestedLanguages)) throw new Error('Invalid acceptLanguage')
  const languages = requestedLanguages.split(',').map((item, index) => {
    const [tag, ...parameters] = item.trim().split(';')
    if (!tag.trim()) throw new Error('Empty language preference')
    if (parameters.length) {
      const quality = /^\s*q=(0(?:\.\d+)?|1(?:\.0+)?)\s*$/.exec(parameters.join(';'))
      if (!quality || Number(quality[1]) !== Math.max(10 - index, 1) / 10) throw new Error('acceptLanguage is an ordered preference list; custom q weights cannot be applied consistently to initial worker requests. Supply language tags without q weights.')
    }
    return tag.trim()
  })
  const acceptLanguage = languages.join(',')
  d.acceptLanguage = acceptLanguage
  return { device: d, metadata, acceptLanguage, languages, warnings }
}
