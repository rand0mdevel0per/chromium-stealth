const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
if (!globalThis.crypto) globalThis.crypto = require('node:crypto').webcrypto

async function loadWorker() {
  return import(pathToFileURL(path.resolve(__dirname, '../acceptance/cf-worker/src/worker.mjs')).href)
}

test('CF Worker rejects missing and Cloudflare dummy Turnstile keys', async () => {
  const { default: worker } = await loadWorker()
  const req = new Request('https://qa.example.workers.dev/')
  assert.equal((await worker.fetch(req, {})).status, 503)
  assert.equal((await worker.fetch(req, {
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  })).status, 503)
})

test('CF Worker verifies Siteverify outcome, hostname, action, and browser headers', async () => {
  const { default: worker } = await loadWorker()
  const env = { TURNSTILE_SITE_KEY: '0x4AAAAAArealSiteKey', TURNSTILE_SECRET_KEY: '0x4AAAAAArealSecretKey' }

  const pageRes = await worker.fetch(new Request('https://qa.example.workers.dev/'), env)
  assert.equal(pageRes.status, 200)
  const html = await pageRes.text()
  assert.match(html, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/)
  assert.match(html, /data-sitekey="0x4AAAAAArealSiteKey"/)
  const cookie = pageRes.headers.get('set-cookie').split(';')[0]
  assert.match(cookie, /^schauto_session=/)

  const originalFetch = global.fetch
  let capturedForm
  global.fetch = async (url, init) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    capturedForm = new URLSearchParams(init.body)
    return new Response(JSON.stringify({
      success: true,
      hostname: 'qa.example.workers.dev',
      action: 'schauto-acceptance',
      challenge_ts: '2026-12-05T06:00:00Z',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const verifyReq = new Request('https://qa.example.workers.dev/api/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Origin: 'https://qa.example.workers.dev',
        Referer: 'https://qa.example.workers.dev/',
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        'Sec-CH-UA': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
        'Sec-CH-UA-Platform': '"Windows"',
        'Sec-CH-UA-Full-Version-List': '"Chromium";v="158.0.8127.88"',
        Cookie: cookie,
      },
      body: JSON.stringify({ token: 'real-token-fixture', payload: 'hello' }),
    })

    const res = await worker.fetch(verifyReq, env)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(capturedForm.get('secret'), '0x4AAAAAArealSecretKey')
    assert.equal(capturedForm.get('response'), 'real-token-fixture')
    assert.equal(data.normalMode, true)
    assert.equal(data.serverVerification.success, true)
    assert.equal(data.requestHeadersVerified, true)
    assert.equal(data.businessSuccess, true)

    // Missing Sec-Fetch / HeadlessChrome UA must fail header verification even if Siteverify returned true.
    const badReq = new Request('https://qa.example.workers.dev/api/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 HeadlessChrome/158.0.0.0',
        Origin: 'https://qa.example.workers.dev',
      },
      body: JSON.stringify({ token: 'real-token-fixture', payload: 'hello' }),
    })
    const badRes = await worker.fetch(badReq, env)
    assert.equal(badRes.status, 403)
    const badData = await badRes.json()
    assert.equal(badData.requestHeadersVerified, false)
    assert.equal(badData.businessSuccess, false)
  } finally {
    global.fetch = originalFetch
  }
})
