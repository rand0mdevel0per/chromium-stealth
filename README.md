# schauto

Chromium automation for **Linux x64 and Windows x64**, with configurable device
profiles, CDP emulation, optional native fingerprint patches and GMS web-surface
simulation. Host OS and simulated OS are independent: a Linux host can use a
Windows or Android profile, and callers can provide their own identity fields.

The managed engine is pinned to **158.0.8127.88**. `chromium-version.json` is the
source of truth for the exact source commit, patch set and platform archives.
The runtime reads `Browser.getVersion`; it does not advertise an old preset
version over a newer engine.

> Development status: stock-Chrome runtime tests, native builds and normal-mode
> application acceptance are separate gates. A successful TypeScript build or
> stock Chrome test does not certify native patches or Turnstile behavior. See
> [Verification](#verification) before claiming release readiness.

## Installation

```sh
npm install schauto
npx schauto install
```

The npm package **does not contain a Chromium binary**. The explicit installer
fetches the matching **schauto patched** archive and checksum manifest from the
same package-version GitHub release. There is no hidden postinstall/launch
browser download and no silent substitution of stock Chrome for a patched build.
A development checkout whose artifacts have not been released must instead use
an explicit executable or a locally built archive:

```sh
npx schauto install --archive /path/schauto-linux-x64.zip \
  --manifest /path/schauto-linux-x64.zip.json
```

Cache location: `$XDG_CACHE_HOME/schauto` (or `~/.cache/schauto`) on Linux,
`%LOCALAPPDATA%\schauto` on Windows. Override with `SCHAUTO_CACHE_DIR` or the
installer's `--cache-dir`. `--base-url` supports an explicitly selected HTTPS
artifact mirror; loopback HTTP is allowed for local installer testing only.
Archives, executable/engine files and other runtime files are checked before use.

Linux still needs the normal Chromium shared-library dependencies and working
sandbox support. Use a compatible distribution/build baseline, not only a matching
CPU architecture. `sandbox: false` is an explicit opt-out for trusted isolated
containers, not the default solution to missing OS setup.

## Usage

```ts
import { Browser } from 'schauto'

const browser = await Browser.launch({
  // Optional: a compatible external Chromium, or a local development build.
  // executablePath: '/path/to/chrome', // Windows: C:\\path\\chrome.exe
  device: 'Desktop Win', // independent of the host OS
  timezone: 'Asia/Tokyo',
  language: 'ja-JP',
})
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:3000/your-test-page')
  console.log(await page.evaluate(() => navigator.userAgent))
  const box = await page.image.boundingBox('#submit')
  if (box) await page.mouse.click({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
  const png = await page.image.screenshot() // full document
  // Save/use png in your test harness.
} finally {
  await browser.close()
}
```

Executable selection: `executablePath` → `SCHAUTO_EXECUTABLE_PATH` → verified
managed cache → existing platform-appropriate `chromium-src/src/out/Release`
local build. Explicit paths never silently fall back to another browser. External
versions are discovered at runtime and required CDP operations are checked;
M158 is the current acceptance target, not a claim that every historical build
has been tested. Caller-owned `userDataDir` directories are never deleted.

### Devices and custom identity

Preset names remain:

- `Desktop Win`, `Desktop Linux`, `Desktop Mac`
- `Pixel 7`, `Pixel 8 Pro`, `Samsung Galaxy S23`
- `iPhone 14 Pro`, `iPad Pro` (experimental Safari-on-Blink, **not WebKit**)

```ts
import { Browser, getDevice } from 'schauto'

const device = getDevice('Pixel 7') // independent deep copy
const browser = await Browser.launch({
  device,
  gms: true,
  timezone: 'Etc/UTC',
  language: 'en-US',
  userAgentMetadata: { platformVersion: '14.0.0', model: 'Pixel 7' },
})
```

Identity priority is explicit fields → chosen device → defaults. Device defaults
are host-based only when no identity is selected. Proxy country does **not**
choose an operating system. UA-CH OS names and architecture are separate from
legacy `navigator.platform` values; an Apple-silicon Mac can still use `MacIntel`.

Built-in Chromium profiles use reduced UAs (`Chrome/158.0.0.0`; Android 10/K in
the reduced Android UA), with the actual complete version and declared device
model/OS in high-entropy UA-CH. Brands and GREASE are constructed using the engine
version's format without blindly copying a host/Headless brand into the profile.

`userAgent` and `userAgentMetadata` are configurable. A custom `DeviceProfile`
can also specify these fields and `versionPolicy`:

- `auto`: built-in/template Chrome version fields follow the running engine.
  An explicitly supplied launch `userAgent` is validated, never rewritten.
- `strict`: preserve explicit fields and reject incompatible version claims.
- `manual`: explicitly retain a deliberately inconsistent compatibility fixture;
  diagnostics are emitted. This mode does **not** pass identity-consistency
  acceptance merely because launch succeeds.

Use `userAgentMetadata: null` to omit UA-CH overrides for a deliberate non-Chromium
UA family. Safari profiles preserve their Apple/Safari tokens and carry an
explicit Blink limitation warning. Version synchronization does not turn Blink
into WebKit or recreate a physical device's GPU, fonts, signed services or TLS
implementation by changing strings.

`acceptLanguage` is an ordered language preference list, not an arbitrary raw HTTP
header. Native-equivalent q annotations are normalized; custom q weights are rejected
rather than silently disagreeing between navigation and initial worker requests.

`browser.runtime` exposes the detected engine identity; `browser.fingerprint`
returns a copy of the resolved configuration and compatibility warnings.
`onWarning` can collect these diagnostics in a test harness.

### Proxies, location and GMS

HTTP(S) and SOCKS5 proxy URLs are supported. Authenticated proxies use an ephemeral
loopback bridge because Chromium cannot authenticate SOCKS proxies itself. HTTPS
CONNECT payloads remain opaque browser TLS streams, not Node-replayed HTTPS
requests. The bridge is closed with the browser; proxy credentials are not put on
the Chromium command line. Geo lookups use the configured proxy with deadlines.
Provide `timezone` and `language` to avoid external geo lookups in reproducible QA.

GMS web-surface simulation remains available for Android profiles:
`gms: true` or configuration with `gsfId`, `adId`, `playStoreVersion`, etc.
Generated IDs are stable across pages in a context. This does not implement Play
Integrity, SafetyNet, signed device credentials or real GMS attestation.

### Fingerprint and blocker layers

- CDP applies UA/UA-CH, viewport/touch, locale/timezone/location before user-page
  execution, with recursive page/worker/OOPIF initialization. Required failures
  are surfaced, not silently swallowed.
- JS fallbacks preserve configured navigator/screen/WebGL values, canvas
  serialization and audio behavior. Canvas serialization perturbs a copy instead
  of repeatedly damaging the application's canvas. WebGL2 retains its own native
  method for non-overridden parameters.
- The M158 native patch set wires **uint8 Canvas readback and frame WebGL identity**.
  Native capability claims are admitted only after raw-CDP behavioral verification
  of a built binary. Worker realms retain their JS fallback where native frame
  hooks do not cover them. Native Audio/ClientRects/font helper methods and legacy
  patch sketches are not evidence of installed hooks; audio currently keeps its
  existing JS fallback.
- A surface never loses its fallback just because a file/patch name exists, nor
  should both layers apply the same noise. Actual rendering and complete device
  equivalence require separate verification.
- The bundled MV3 content blocker uses declarative network rules. Isolated CDP
  contexts also receive equivalent network/cosmetic rules because unpacked
  extension incognito permission is not assumed. Allowed requests are not
  intercepted and reconstructed. Explicitly set `adblock: false` to disable it.
- Modern headless is retained. The legacy `--no-window` patch is not enabled;
  it previously interfered with screenshots.

## API

`Browser.launch()` retains proxy, executable, device, GMS, timezone, language,
platform, coordinates and country options. It also accepts:
`userAgent`, `userAgentMetadata`, `acceptLanguage`, `versionPolicy`, `timeoutMs`,
`sandbox`, `fingerprintSeed` (uint32), `userDataDir`, `adblock`, `onWarning`.
A conflicting `platform` and explicit device must be resolved into a coherent
custom profile rather than splitting native and JS identities.

- Browser: `newContext()`, `close()`, `pid`, `runtime`, `fingerprint`.
- Context: `newPage()`, `close()`.
- Page: `goto(url, timeoutMs?)`, `evaluate(fnOrString, ...args)`, `$(selector)`,
  `screenshot()` (viewport), `close()`, `mouse`, `image`.
- Image: `screenshot()` (full document), `screenshotRegion(x,y,width,height)`,
  `boundingBox(selector)` (viewport coordinates), `screenshotElement(selector)`.
- Mouse: `move({x,y}, steps?)`, `click({x,y})`, `scroll({x,y}, deltaY)`.
- Installer: `installBrowser(options)` or the `schauto install` CLI.

## Building the patched engine

Use Python **3.11+**, a supported Chromium Linux/Windows build host, `depot_tools`
on PATH, the required OS libraries/toolchain, and sufficient disk/RAM/time.
Windows requires a toolchain/SDK supported by the pinned Chromium revision.
On Linux install upstream build dependencies before running hooks.

Never reset an existing modified Chromium checkout to upgrade it. The default new
workspace is `chromium-158`, separate from the old `chromium-src` baseline.

```sh
python -I build/preflight.py chromium-158
python -I build/fetch-chromium.py --workspace chromium-158 --skip-hooks
# Linux: install Chromium's documented build dependencies here.
# Run gclient runhooks from the newly prepared workspace.
python -I build/apply-patches.py --chromium-src chromium-158/src --check
python -I build/apply-patches.py --chromium-src chromium-158/src
```

Copy `build/args.gn` to the checkout's `out/Release/args.gn`, run
`gn gen out/Release --fail-on-unused-args`, then `autoninja -C out/Release chrome`
from that checkout. Generate the actual dependency list using
`gn desc out/Release //chrome:chrome runtime_deps`.

`apply-patches.py` is the canonical driver; the shell file is just a wrapper.
It verifies exact M158 source hashes, checks every anchor before writing, records
patched hashes, and treats a verified reapplication as a no-op. Modified or
partially patched sources are rejected, not reset. `patches/*.patch` are legacy
sketches, **not** a second executable patch pipeline.

After compiling the framework, use `build/verify-native.cjs` on the binary,
then `build/package-browser.py` with the resulting verification JSON and GN
runtime dependency list. The packager refuses unverified binaries and guessed
file lists. Test the resulting archive after installation outside the build tree.
Do not substitute an official Chrome download for this gate.

The native workflow requires at least 120 GiB free before download. Configure
`SCHAUTO_LINUX_RUNNER` / `SCHAUTO_WINDOWS_RUNNER` as JSON runner-label arrays when
standard runners lack resources. `SCHAUTO_BUILD_JOBS` controls parallel compile jobs (default 4). GitHub-hosted jobs have a 6-hour ceiling even if
a longer timeout is configured; longer native builds need suitable infrastructure
and an appropriate self-hosted workflow time budget (`SCHAUTO_NATIVE_TIMEOUT_MINUTES`; default 360). No broad cache/reset or
automatic deletion of installed tools is used to fake sufficient capacity.

## Verification

From a source checkout:

```sh
npm ci --ignore-scripts
npm test
python -I -m unittest discover -s test/patches
# Set SCHAUTO_TEST_EXECUTABLE to the exact platform executable first:
npm run test:browser
npm pack --dry-run
```

Tests use loopback fixtures, including real request headers after `Accept-CH`,
first-document values, workers/OOPIFs/popups, input, screenshots, device/GMS
behavior, startup/transport failures, installer integrity and patcher failures.
Public CI covers Linux/Windows and Node 18/22/24. Absence of a test browser is not
silently counted as a successful browser test.

Release gates are separate:

1. Deterministic tests and clean npm-package installation.
2. Stock CfT runtime tests on both operating systems.
3. Built, patched, extracted archives on both systems with native verification.
4. Functional and normal-mode application/Turnstile non-regression against the
   working baseline on an **owned or authorized** site, including real backend
   Siteverify and subsequent business behavior. See
   [`test/acceptance/README.md`](test/acceptance/README.md).

Do not use dev-mode, test tokens or mocked success to replace gate 4. Site policy,
network reputation and service-side changes affect outcomes; universal or permanent
challenge passage cannot be guaranteed. Unavailable test environments are reported
as unverified, not passed.

Tagged releases require the protected `release` environment and a separately
recorded `SCHAUTO_ACCEPTANCE_COMMIT` matching the exact commit. Browser assets and
checksum manifests must exist before the npm job can publish. Do not mark a commit
accepted to bypass missing native or normal-mode evidence. Development changes do
not themselves authorize pushing, dispatching workflows or publishing packages.

## License

MIT for this framework. Chromium and bundled third-party components retain their
own licenses; browser distributions include Chromium's license and runtime assets.
