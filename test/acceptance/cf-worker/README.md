# Cloudflare Worker for Normal-Mode Turnstile Acceptance

Minimal Worker that serves a real normal-mode Cloudflare Turnstile widget and
validates both Siteverify (`success`, `hostname`, `action`) and browser request
headers/cookies on `POST /api/verify`. Dummy Cloudflare test keys (`1x0000...`,
`2x0000...`, `3x0000...`) are rejected with HTTP 503.

## Deploy

1. In Cloudflare Dashboard -> **Turnstile**, create a real **Managed** (or
   **Non-interactive**) widget bound to your Worker hostname (e.g.
   `schauto-turnstile-acceptance.<your-subdomain>.workers.dev`).
2. From this directory:

```sh
cd test/acceptance/cf-worker
npx wrangler deploy
npx wrangler secret put TURNSTILE_SITE_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
```

3. Verify the endpoint is live:

```sh
curl -fsS https://schauto-turnstile-acceptance.<your-subdomain>.workers.dev/health
```

## Run acceptance against baseline and candidate

```sh
# Optional: set SCHAUTO_ACCEPTANCE_DEVICE (default: Desktop Win),
# SCHAUTO_ACCEPTANCE_PROXY, SCHAUTO_ACCEPTANCE_TIMEZONE, SCHAUTO_ACCEPTANCE_LANGUAGE
export SCHAUTO_AUTHORIZED_TEST_ORIGIN="https://schauto-turnstile-acceptance.<your-subdomain>.workers.dev"

# Candidate run:
export SCHAUTO_TEST_EXECUTABLE="/path/to/patched/chrome"
node test/acceptance/run.cjs test/acceptance/cf-worker-scenario.cjs candidate test-results/turnstile-candidate.json

# Baseline run (using preserved baseline package & binary):
export SCHAUTO_ACCEPTANCE_PACKAGE="/path/to/baseline-package"
export SCHAUTO_TEST_EXECUTABLE="/path/to/baseline/chrome.exe"
node test/acceptance/run.cjs test/acceptance/cf-worker-scenario.cjs baseline test-results/turnstile-baseline.json
```
