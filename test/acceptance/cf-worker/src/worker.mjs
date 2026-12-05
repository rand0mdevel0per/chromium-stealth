const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const DEFAULT_ACTION = 'schauto-acceptance'

// Cloudflare's documented dummy/test keys must never pass as normal-mode acceptance.
const DUMMY_KEY_PREFIXES = ['1x00000000000000000000', '2x00000000000000000000', '3x00000000000000000000']

export function isDummyTurnstileKey(value) {
  return typeof value === 'string' && DUMMY_KEY_PREFIXES.some(prefix => value.startsWith(prefix))
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  })
}

export function inspectVerifyHeaders(request, origin) {
  const h = request.headers
  const ua = h.get('user-agent') || ''
  const referer = h.get('referer') || ''
  const secChUa = h.get('sec-ch-ua') || ''
  const secChUaPlatform = h.get('sec-ch-ua-platform') || ''
  const secChUaFull = h.get('sec-ch-ua-full-version-list') || ''
  const cookie = h.get('cookie') || ''
  const isChromiumUa = /Chrome\/\d+\./.test(ua)

  const checks = {
    userAgentPresent: ua.length > 0 && !ua.includes('HeadlessChrome'),
    acceptLanguagePresent: (h.get('accept-language') || '').trim().length > 0,
    originMatches: h.get('origin') === origin,
    refererMatches: referer === `${origin}/` || referer.startsWith(`${origin}/?`),
    secFetchValid:
      h.get('sec-fetch-site') === 'same-origin' &&
      h.get('sec-fetch-mode') === 'cors' &&
      h.get('sec-fetch-dest') === 'empty',
    cookieRoundTrip: /(?:^|;\s*)schauto_session=[a-f0-9-]{8,}/.test(cookie),
    uaChConsistent: !isChromiumUa || (
      secChUa.length > 0 &&
      !secChUa.includes('HeadlessChrome') &&
      secChUaPlatform.length > 0 &&
      secChUaFull.length > 0 &&
      !secChUaFull.includes('HeadlessChrome')
    ),
  }

  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    observed: {
      hasSecChUa: secChUa.length > 0,
      hasSecChUaFullVersionList: secChUaFull.length > 0,
      hasSecChUaPlatform: secChUaPlatform.length > 0,
      secFetchSite: h.get('sec-fetch-site') || null,
      secFetchMode: h.get('sec-fetch-mode') || null,
      secFetchDest: h.get('sec-fetch-dest') || null,
    },
  }
}

function renderPage(siteKey, action) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>schauto Turnstile Normal-Mode Acceptance</title>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 640px; margin: 40px auto; padding: 0 16px; }
    .row { margin: 16px 0; }
    pre { background: #f4f4f4; padding: 12px; overflow: auto; }
  </style>
</head>
<body>
  <h1>Normal-Mode Turnstile Acceptance</h1>
  <form id="acceptance-form">
    <div class="row">
      <label for="payload">Business payload:</label>
      <input id="payload" name="payload" type="text" value="schauto-acceptance-check" required>
    </div>
    <div class="row">
      <div id="turnstile-widget"
           class="cf-turnstile"
           data-sitekey="${escapeHtml(siteKey)}"
           data-action="${escapeHtml(action)}"
           data-callback="onTurnstileSuccess"
           data-error-callback="onTurnstileError"
           data-expired-callback="onTurnstileExpired"></div>
    </div>
    <div class="row">
      <button id="submit-btn" type="submit" disabled>Submit verified request</button>
    </div>
  </form>
  <div id="status" data-state="waiting">Waiting for Turnstile...</div>
  <pre id="verify-result" hidden></pre>
  <script>
    window.__turnstileState = { status: 'waiting', tokenReady: false, errorCode: null };
    let currentToken = '';
    const statusEl = document.getElementById('status');
    const submitBtn = document.getElementById('submit-btn');
    const resultEl = document.getElementById('verify-result');

    window.onTurnstileSuccess = function(token) {
      currentToken = token;
      window.__turnstileState = { status: 'ready', tokenReady: Boolean(token), errorCode: null };
      statusEl.dataset.state = 'ready';
      statusEl.textContent = 'Turnstile token issued; ready to submit.';
      submitBtn.disabled = false;
    };
    window.onTurnstileError = function(code) {
      currentToken = '';
      window.__turnstileState = { status: 'error', tokenReady: false, errorCode: String(code || 'unknown') };
      statusEl.dataset.state = 'error';
      statusEl.textContent = 'Turnstile error: ' + String(code || 'unknown');
      submitBtn.disabled = true;
    };
    window.onTurnstileExpired = function() {
      currentToken = '';
      window.__turnstileState = { status: 'expired', tokenReady: false, errorCode: 'expired' };
      statusEl.dataset.state = 'expired';
      statusEl.textContent = 'Turnstile token expired.';
      submitBtn.disabled = true;
    };

    document.getElementById('acceptance-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      statusEl.dataset.state = 'submitting';
      statusEl.textContent = 'Verifying on backend...';
      try {
        const response = await fetch('/api/verify', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: currentToken,
            payload: document.getElementById('payload').value,
          }),
        });
        const data = await response.json();
        window.__acceptanceResult = data;
        resultEl.hidden = false;
        resultEl.textContent = JSON.stringify(data, null, 2);
        statusEl.dataset.state = data.businessSuccess ? 'passed' : 'failed';
        statusEl.textContent = data.businessSuccess ? 'Backend verification passed.' : 'Backend verification rejected.';
      } catch (err) {
        statusEl.dataset.state = 'failed';
        statusEl.textContent = 'Request failed: ' + err.message;
      }
    });
  </script>
</body>
</html>`
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const action = env?.TURNSTILE_ACTION || DEFAULT_ACTION
    const siteKey = env?.TURNSTILE_SITE_KEY || ''
    const secretKey = env?.TURNSTILE_SECRET_KEY || ''

    if (!siteKey || !secretKey) {
      return jsonResponse({
        error: 'TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be configured in Cloudflare Worker secrets/vars.',
      }, 503)
    }
    if (isDummyTurnstileKey(siteKey) || isDummyTurnstileKey(secretKey)) {
      return jsonResponse({
        error: 'Refusing Cloudflare dummy/test Turnstile keys. Use real normal-mode widget keys.',
      }, 503)
    }

    const chHeaders = {
      'Accept-CH': 'Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Model',
      'Critical-CH': 'Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Bitness',
      'Cache-Control': 'no-store',
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, action, normalMode: true }, 200, chHeaders)
    }

    if (request.method === 'GET' && url.pathname === '/') {
      const sessionId = crypto.randomUUID()
      const secure = url.protocol === 'https:' ? '; Secure' : ''
      return new Response(renderPage(siteKey, action), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': `schauto_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax${secure}`,
          ...chHeaders,
        },
      })
    }

    if (request.method === 'POST' && url.pathname === '/api/verify') {
      let body
      try {
        body = await request.json()
      } catch {
        return jsonResponse({ error: 'Invalid JSON body', normalMode: true, businessSuccess: false }, 400, chHeaders)
      }

      const token = typeof body?.token === 'string' ? body.token.trim() : ''
      const payload = typeof body?.payload === 'string' ? body.payload.trim() : ''
      if (!token) {
        return jsonResponse({ error: 'Missing Turnstile token', normalMode: true, businessSuccess: false }, 400, chHeaders)
      }

      const headerReport = inspectVerifyHeaders(request, url.origin)
      const form = new URLSearchParams({ secret: secretKey, response: token })
      const remoteIp = request.headers.get('cf-connecting-ip')
      if (remoteIp) form.set('remoteip', remoteIp)

      const verifyRes = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      })
      if (!verifyRes.ok) {
        return jsonResponse({
          normalMode: true,
          serverVerification: { success: false, hostname: null, action: null, errorCodes: [`http-${verifyRes.status}`] },
          requestHeadersVerified: headerReport.passed,
          headerChecks: headerReport.checks,
          businessSuccess: false,
        }, 502, chHeaders)
      }

      const outcome = await verifyRes.json()
      const siteverifyPassed =
        outcome?.success === true &&
        outcome?.hostname === url.hostname &&
        outcome?.action === action

      const businessSuccess = siteverifyPassed && headerReport.passed && payload.length > 0

      return jsonResponse({
        normalMode: true,
        serverVerification: {
          success: outcome?.success === true,
          hostname: outcome?.hostname ?? null,
          action: outcome?.action ?? null,
          challengeTs: outcome?.challenge_ts ?? null,
          errorCodes: Array.isArray(outcome?.['error-codes']) ? outcome['error-codes'] : [],
        },
        requestHeadersVerified: headerReport.passed,
        headerChecks: headerReport.checks,
        headerSummary: headerReport.observed,
        businessSuccess,
        receipt: businessSuccess ? { accepted: true, payloadLength: payload.length, checkedAt: new Date().toISOString() } : null,
      }, businessSuccess ? 200 : 403, chHeaders)
    }

    return jsonResponse({ error: 'Not found' }, 404, chHeaders)
  },
}
