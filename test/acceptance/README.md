# Normal-mode acceptance (not run by public CI)

Use a site you control or have explicit permission to test. Keep the same real
sitekey, site policy, proxy egress, device configuration, session-reset rules and
normal user flow for baseline and candidate. Do not substitute test keys, dev-mode,
mocked Siteverify responses, forced success or external solving services.

Provide a **reviewed local scenario module**:

```js
module.exports = {
  expectedAction: 'your-actual-action',
  launchOptions: { device: 'Desktop Win', timezone: 'Etc/UTC', language: 'en-US' },
  async run({ browser, origin }) {
    // Drive your existing normal-mode QA flow using browser.newContext(), etc.
    // Obtain the real backend's Siteverify outcome and business outcome.
    // Verify the actual headers received by that backend in their request context.
    // Return, without any token/secret:
    // { normalMode: true, serverVerification: { success, hostname, action },
    //   businessSuccess, requestHeadersVerified }
    throw new Error('Implement the authorized application-specific scenario');
  },
};
```

Set `SCHAUTO_AUTHORIZED_TEST_ORIGIN`, `SCHAUTO_TEST_EXECUTABLE` and optionally
`SCHAUTO_ACCEPTANCE_PACKAGE` (the baseline package directory), then run:

```sh
node test/acceptance/run.cjs /absolute/path/scenario.cjs baseline test-results/baseline.json
node test/acceptance/run.cjs /absolute/path/scenario.cjs candidate test-results/candidate.json
```

The runner uses 3 bounded attempts (1–10 configurable with
`SCHAUTO_ACCEPTANCE_ATTEMPTS`), records failures without secrets, and never
silently retries indefinitely. An adapter's assertions must be backed by the
real server response/logs; this interface cannot attest to a dishonest adapter.
Missing environments or baselines mean **unverified**, not passed. Agree sample
size and acceptable variation based on the working baseline before release.

Only after reviewing baseline/candidate evidence for the exact committed code
should the publisher record `SCHAUTO_ACCEPTANCE_COMMIT` as a repository variable
and approve the protected `release` environment. Dirty-tree runs are diagnostic,
not release approval. Never set this variable to bypass a failed acceptance test.
