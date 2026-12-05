// Drives the normal-mode Cloudflare Worker Turnstile acceptance page end-to-end.
// Never bypasses Turnstile or mocks backend responses; relies solely on the Worker's /api/verify response.
const sleep = ms => new Promise(r => setTimeout(r, ms))

module.exports = {
  expectedAction: process.env.SCHAUTO_ACCEPTANCE_ACTION || 'schauto-acceptance',
  launchOptions: {
    device: process.env.SCHAUTO_ACCEPTANCE_DEVICE || 'Desktop Win',
    timezone: process.env.SCHAUTO_ACCEPTANCE_TIMEZONE || 'America/New_York',
    language: process.env.SCHAUTO_ACCEPTANCE_LANGUAGE || 'en-US',
    ...(process.env.SCHAUTO_ACCEPTANCE_PROXY ? { proxy: process.env.SCHAUTO_ACCEPTANCE_PROXY } : {}),
    ...(process.env.SCHAUTO_TEST_NO_SANDBOX === '1' ? { sandbox: false } : {}),
  },
  async run({ browser, origin }) {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      await page.goto(`${origin}/`, 30000)

      // Poll for Turnstile completion; if an interactive checkbox renders, click it once with real mouse input.
      let clickedWidget = false
      const deadline = Date.now() + 30000
      while (Date.now() < deadline) {
        const state = await page.evaluate(() => window.__turnstileState || { status: 'missing' })
        if (state.status === 'ready' && state.tokenReady) break
        if (state.status === 'error' || state.status === 'expired') {
          throw new Error(`Turnstile widget failed: ${state.errorCode || state.status}`)
        }
        if (!clickedWidget && Date.now() > deadline - 24000) {
          const box = await page.image.boundingBox('#turnstile-widget iframe')
          if (box && box.width > 40 && box.height > 20) {
            await page.mouse.click({ x: box.x + 28, y: box.y + box.height / 2 })
            clickedWidget = true
          }
        }
        await sleep(500)
      }

      const ready = await page.evaluate(() => window.__turnstileState)
      if (!ready || ready.status !== 'ready' || !ready.tokenReady) {
        throw new Error(`Turnstile did not reach ready state before timeout (${ready?.status || 'unknown'})`)
      }

      const submitBox = await page.image.boundingBox('#submit-btn')
      if (!submitBox) throw new Error('Submit button not found')
      await page.mouse.click({ x: submitBox.x + submitBox.width / 2, y: submitBox.y + submitBox.height / 2 })

      const verifyDeadline = Date.now() + 20000
      while (Date.now() < verifyDeadline) {
        const result = await page.evaluate(() => window.__acceptanceResult || null)
        if (result) return result
        await sleep(250)
      }
      throw new Error('Backend /api/verify response timed out')
    } finally {
      await context.close()
    }
  },
}
