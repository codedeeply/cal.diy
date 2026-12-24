# SLE-348 security-update evidence

## Review state

This combined draft includes #79, #80, and the three previously cherry-picked
security commits from #45. Those PRs remain open. Nothing is merged, dismissed,
suppressed, or newly baseline-approved by this work.

Merging this PR is the user's approval of the existing 30-day secret-scan renewal
from #79, expiring **2027-01-23**. This work does not extend that date.

**Current update:** the user approved the three remaining package migrations.
Nodemailer 10.6.11, websocket-driver 0.8.3 (modern-only), and standalone tar
8.2.0 are now implemented in separate signed commits. The unchanged **local
dependency gate passes**. PR 81 remains draft; unresolved image findings and
Next's bundled tar are not approved or suppressed. Historical failed trials
and the former 28-finding inventory below are retained as evidence, not as
the current lockfile result.

## Initial kept major trials

Each kept major is an independent signed commit. All versions were verified in npm
before installation. Node 24.21.0 and Yarn 4.12.0 were used.

| Package | Version | Evidence | Coverage limitation |
| --- | --- | --- | --- |
| mongodb | 7.8.0 | Install and forced types pass; actual SAML Jackson and TypeORM load; BSON round-trip and client construction pass | No MongoDB server, queries, authentication, or SAML login tested; TypeORM's optional peer range still excludes 7 |
| toml | 5.0.1 | Install/types pass; actual remark-mdx-frontmatter loads and transforms TOML to MDX ESM | No complete docs build |
| @graphql-tools/utils | 12.0.2 | Install/types pass; codegen/schema modules load; mapped GraphQL schema executes; Salesforce GraphQL tests pass | Not every codegen loader exercised; 12.0.2 satisfies the updated executor's minimum, unlike 12.0.1 |
| parse5 | 8.1.1 | Install/types pass; jsdom parses/serializes entities; hast-util-from-html and hast-util-raw transform HTML; email/auth tests pass | Not all browser consumers exercised |
| tedious | 20.4.1 | Install/types pass; actual mssql loads; connection, request parameter, and pool construction pass | No SQL Server connection, query execution, or authentication tested |

SAML Jackson looks potentially removable: tracked references are the web manifest,
Next external-package configuration, inherited inventory, and tests. No application
source import was found. Removal is **not** implemented and needs separate user
approval and runtime verification.

## Initial dropped major trials (before user-approved migrations)

| Package | Trial | Evidence and reason |
| --- | --- | --- |
| tar | 8.0.2 | Install/types pass. Retained decompression test throws `TypeError: parser.on is not a function`. Other archive tests passing does not establish stream/synchronous compatibility. See analysis below. |
| domutils | 4.1.0 | Install/types pass, but actual css-select selection throws `TypeError: adapter.isTag is not a function`. This is real consumer code, not a version-only assertion. |
| nodemailer | 10.0.6 | Install, MIME composition, auth regression, and email/auth unit tests pass. Forced types fail at `packages/features/auth/lib/sendVerificationRequest.ts:11`, TS2345: TransportOptions lacks name/version/send. Restored base install and forced types pass. |
| websocket-driver | 0.8.3 | Modern text/binary/ping/close tests pass, but retained draft-75/76 compatibility tests fail: connections are closed rather than open. Legacy support was removed; tests were not weakened. Trial install also encountered a postinstall failure; no claim that the trial installed cleanly. |

The retained 7.x tar, domutils 3.x, Nodemailer 9.x, and websocket-driver 0.7.x are
restored. All retained security regression tests remain active.

## Tar consumers and migration decision

These are the actual lockfile consumers and declared ranges, before resolutions:

| Consumer | Declared tar range | Observed usage / compatibility concern |
| --- | --- | --- |
| cacache 15.3.0 | ^6.0.2 | No tar import or Parser usage found in shipped `lib`; dependency is still declared |
| cacache 16.1.3 / 18.0.4 | ^6.1.11 | Same: no tar import or Parser usage found in shipped `lib` |
| giget 1.2.5 | ^6.2.1 | Awaited file-based extract, with `onentry` path rewriting; no Parser `.on` |
| node-gyp 10.2.0 | ^6.2.1 | Download path passes `tar.extract({cwd,...})` into Node `pipeline`; tar 8 replaces this stream API with input-based extraction |
| node-gyp 8.x / latest selector, resolved 8.4.1 | ^6.1.2 | Same downloaded-header stream pattern; no direct Parser `.on` |
| sqlite3 5.1.7 | ^6.1.11 | `deps/extract.js` uses `tar.extract({sync:true,file,cwd})`; tar 8 replaces sync option with `extractSync` |
| trigger.dev 4.5.9 | ^7.5.13 | Awaited file-based archive creation; no Parser `.on` |

**The observed Parser `.on` failure is in our test, not a discovered consumer
call.** That does not make a forced tar-8 resolution safe: node-gyp's real
stream integration and SQLite's synchronous API separately need migration.
Those conclusions come from source and upstream migration documentation, not
executed native rebuilds. No complete native rebuild or deployment was tested.

Registry inspection found no tar-8-compatible release within node-gyp 8 or 10;
latest same-major releases are 8.4.1 and 10.3.1, still on tar 6. node-gyp 13.2.0
declares ^8.0.2, so those consumers need a major upgrade or patch. SQLite 5 has no
newer same-major release; even SQLite 6.0.1 declares tar ^7.5.10, so its extraction
helper needs a patch or a later upstream migration. Trigger.dev **4.9.7–4.9.10**
declare tar ^8.1.4: a same-major supported path exists, but was not installed or
tested. Latest giget 1 remains 1.2.5 on tar 6; all three cacache major lines retain
their old ranges. No direct Parser-event migration is required in those libraries
based on the shipped sources inspected.

### Same-major tar trial

Latest tar **7.5.24** was tried: installation, unchanged security tests, and
forced types pass. It removes **CVE-2026-140242**, but introduces four HIGH
findings whose affected ranges start at **7.5.22**:
**CVE-2026-140241, CVE-2026-140248, CVE-2026-140251, CVE-2026-140252**.
Thus it leaves the 17 other tar findings listed below and adds four: **21 HIGH**
instead of 18. All four require 8.0.0. It was reverted in a separate signed
commit rather than retaining a net security regression. Tar 7.5.21 is retained.
No tar 7.x release clears the gate.

Smallest recommended follow-up, **not implemented**: a reviewed tar-8 migration
with targeted patches for the two node-gyp stream paths and SQLite's extraction
helper; check giget's entry rewriting and Trigger's creation path with real
fixtures; port the retained decompression test to the supported tar-8
input/iterator API while preserving excessive-ratio rejection and single-failure
semantics. Native header download/extraction and SQLite rebuild fixtures are
required. A supported Trigger 4.9.7+ upgrade is an alternative to overriding its
declared tar range, but increases scope. Do not simply delete `.on` assertions
or force tar 8 across consumers.

## Historical 28 dependency-gate blockers (now cleared locally)

Pinned Trivy **0.74.0**, image digest
`ee940acbf1f58ebadb42d01434ce4609530bf1b52536afbd1eee66cd7123c5c9`,
scans only the lockfile with `fs --no-progress --scanners vuln --format json`.
The unchanged Foundation inherited-finding checker rejects these findings.
There are **28** unapproved findings: 18 tar, 2 Nodemailer, 8 websocket-driver.

| Package | Installed | Severity | Advisory | Fixed version |
| --- | --- | --- | --- | --- |
| tar | 7.5.21 | HIGH | CVE-2026-140118 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140119 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140229 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140230 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140231 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140234 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140235 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140236 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140238 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140239 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140240 | 8.0.2 |
| tar | 7.5.21 | HIGH | CVE-2026-140242 | 7.5.24 |
| tar | 7.5.21 | HIGH | CVE-2026-140244 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140245 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140246 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140247 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140249 | 8.0.0 |
| tar | 7.5.21 | HIGH | CVE-2026-140250 | 8.0.0 |
| nodemailer | 9.1.1 | HIGH | CVE-2026-90776 | 10.0.5 |
| nodemailer | 9.1.1 | HIGH | GHSA-v53p-9fqp-m79j | 10.0.6 |
| websocket-driver | 0.7.5 | CRITICAL | CVE-2026-140004 | 0.8.0 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-140000 | 0.8.2 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-140001 | 0.8.1 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-140002 | 0.8.1 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-140003 | 0.8.0 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-140005 | 0.8.0 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-144302 | 0.8.3 |
| websocket-driver | 0.7.5 | HIGH | CVE-2026-144303 | 0.8.3 |

## CodeQL source review

Initial Foundation run **51518491878**: quality and secrets pass; artifact
reaches the expected dependency-gate failure; CodeQL also fails on unapproved
`js/xss`. Its publication verdict additionally reports `js/request-forgery`.

All six reported source locations were byte-identical on `origin/main` before
the fix. Main was not separately scanned during this work.

| Finding / original location | Assessment | Action |
| --- | --- | --- |
| js/xss: `packages/embeds/embed-core/index.html:289,294,300` | Real: URL parameters interpolated into `document.write` HTML, including quoted attributes and JSON | Fixed independently using static buttons, dataset assignment, and JSON.stringify; real jsdom tests preserve values and reject injected elements |
| js/xss: `packages/embeds/embed-core/src/preview.ts:88` | Conditional trust-policy concern: script URL is checked for HTTP(S), but same registrable-domain matching permits subdomains, always allows localhost, and explicitly does not support multipart TLDs. Not established as an exploitable bypass for this deployment; not safely dismissed as a universal false positive | Left for user to decide whether to tighten to explicit trusted origins; no suppression |
| js/xss: `packages/lib/OgImages.tsx:219`, source `apps/web/app/api/social/og/image/route.tsx:74` | Appears false positive for XSS: JSX attribute feeds ImageResponse, whose response is PNG, not an HTML document. This assessment does not establish safety against server-side remote-image fetching | Left unchanged; image URL/SSRF policy needs separate review |
| js/request-forgery: `packages/app-store/basecamp3/api/projectMutation.ts:53–61` | Appears false positive for direct arbitrary-host SSRF: request origin is fixed `https://3.basecampapi.com`, while projectId occupies a path segment. Arbitrary strings still permit path manipulation; API redirect behavior not verified | Left unchanged; consider numeric projectId validation and redirect policy in a separately tested hardening change |

## Changed assertions: before → now

| Assertion | Before | Now and reason |
| --- | --- | --- |
| Next versions and Sharp pin | Next 16.3.8 / 15.5.24 and Sharp 0.35.4 | Exact 16.4.1 / 15.5.28 and 0.35.5; declarations and installed versions still checked |
| PNG output identification | Next internal detectContentType says WebP | Sharp decodes actual output and reports WebP; Next removed the internal export; resized width=2 still checked |
| AVIF output | Next 15 kept original AVIF bytes; Next 16 returned WebP at width=2 | Both patched branches return WebP; actual format and width=2 checked. AVIF decoding, resizing, and SVG rejection remain exercised |
| Axios exact version | Exact declarations/install/lock 1.20.0 | Exact 1.21.0; prototype-pollution and depth regressions unchanged |
| Trigger and brace pins | Trigger 4.5.4; exact brace versions 1.1.20/2.1.6/5.0.11 | Trigger 4.5.9; exact 1.1.21/2.1.7/5.0.12, plus new transitive 5.1.6; existing bounded expansion, source-order, minimatch, and compatibility assertions remain |
| Native image-helper pins | Exact Sharp 0.35.4, libvips 8.18.6, libheif 1.23.2 | Exact installed Sharp 0.35.5, libvips 8.18.7, libheif 1.23.5; all 19 decode, resize, orientation, SVG, HEVC/AVIF distinction, truncation, and invalid-input tests retained |

Brace 5.1.6 was checked against **all ten** npm brace-expansion advisories
returned by GitHub: semver range matching found none applicable. In particular
GHSA-q2hr-2g5m-vwhr affects >=4.0.0 <5.0.12, not 5.1.6. Other 5.x affected
ranges end earlier. Trivy reports no unapproved brace finding in the retained
graph. This does not claim every new transitive consumer was individually tested.

## Decisions needed

1. Approve the scoped tar migration described above; 7.5.24 is not a safe stopgap.
2. Approve a Nodemailer transport-typing migration and decide whether removal of
   legacy WebSocket drafts is acceptable before retrying those majors.
3. Decide whether broader domutils/css-select migration and removal of apparently
   unused SAML Jackson belong in follow-up work; neither is implemented.
4. Decide the remaining CodeQL trust/remote-resource policies. Nothing was
   dismissed or baseline-approved.

## Final local verification

`node --test scripts/*security-regression.test.mjs scripts/foundation-gates.test.mjs scripts/foundation-baseline.test.mjs`:
185 pass, zero failures, one explicitly named existing MathJax integration skip.
`yarn type-check:ci --force`: passes.
`TZ=UTC yarn test packages/emails packages/features/auth/lib/next-auth-options.test.ts packages/app-store/salesforce --maxWorkers=2`:
13 files, 135 tests pass.
Biome on changed supported JSON/MJS files and `git diff --check`: pass.
Final exact pinned Trivy scan succeeds; the unmodified dependency gate fails with
the 28 findings inventoried above. The gate's failure was not bypassed.

No full Docker build or E2E suite was run locally. Major DB drivers were tested
without live database servers. Unit tests do not establish those integrations.
Intermittent postinstall PLATFORM_PERMISSION export errors occurred during some
graph changes; unchanged install retries succeeded. They are not labeled
pre-existing without a clean-base reproduction.

## Foundation run 51524268773 and follow-up

| Required check | Result | Cause |
| --- | --- | --- |
| Foundation secrets | PASS | No secret-scan failure |
| Foundation CodeQL | PASS | SARIF has no js/xss or js/request-forgery findings; both source and publication verdicts pass |
| Foundation quality | FAIL | Three stale native image-library version assertions, unrelated to the 28 dependency findings; install, fixture checks, forced types, lint, and baseline fixtures pass |
| Foundation artifact | FAIL | Stops at the known dependency gate; build, maintenance execution, runtime checks, SBOM generation, and scans completed |
| Foundation eligibility | FAIL | Correctly propagates quality/artifact failures |

Quality's full unit run passed 4,238 tests, with three failures all in
`packages/lib/server/imageUtils.test.ts`; 47 tests were skipped and three were
todo. The real-database booking integration step did not run after that failure.
The stale assertions are corrected independently, without removing any behavior
test. The corrected image suite and relevant local unit suites pass.

CodeQL's earlier source-review concerns above describe the initial run, not
current findings: **neither js/xss nor js/request-forgery remains in PR 81's
completed SARIF**. No dismissal or suppression caused that result.

### Candidate runner has additional latent image blockers

Because the shell exits at the dependency gate, the runner-image and maintenance
publication gates were not evaluated by the job. Independently applying the
unchanged inherited-image predicate to its existing Trivy report identifies the
ten known Nodemailer/WebSocket findings plus these **six additional findings**:

| Runtime package | Version | Severity | Advisory |
| --- | --- | --- | --- |
| libssl3t64 | 3.5.10-1~deb13u1 | UNKNOWN | CVE-2026-120664 |
| openssl | 3.5.10-1~deb13u1 | UNKNOWN | CVE-2026-120664 |
| openssl-provider-legacy | 3.5.10-1~deb13u1 | UNKNOWN | CVE-2026-120664 |
| nanoid | 4.0.2 | HIGH | CVE-2026-67213 |
| nanoid | 4.0.2 | HIGH | CVE-2026-67214 |
| nanoid | 4.0.2 | HIGH | CVE-2026-73086 |

These are not part of the 28 lockfile findings. They must not be hidden by calling
the whole release blocked *only* by those 28. They are reported, not approved.

## Staging reachability: presence is not exploitability

User-supplied read-only evidence identifies the older live staging image as
`sha256:5a95a7464d7246e46256dd5ae2bf2e45c7ee1bdfa2b8ebdbcb73d04acdce9656`,
tag `caldiy-2026.10.1-rc.2-stg`. It is not PR 81 and has no revision label.
The following counts concern the 28 known lockfile findings only:

| Category | Findings | Evidence and limitation |
| --- | --- | --- |
| Standalone package absent from live image search | 18 tar findings | No tar, node-gyp, npm, or cacache package folders found. The search excluded unreadable directories and cannot detect bundled code; this is not proof that all tar code is absent |
| Present but feature proved disabled/unconfigured | 0 | Missing SMTP or Salesforce variables is insufficient evidence |
| Present; deployment exploitability unknown | 10 | Nodemailer 9.1.1 and websocket-driver 0.7.5, plus Faye, are installed; Salesforce database credentials and mail runtime/file configuration were not inspected |

**Confirmed exploitable in live staging: zero established, not zero risk.**
All 28 remain unproven for actual exploitation: the two mail sinks are
source-reachable on sending attempts, eight WebSocket findings need integration
and protocol-path evidence, and the eighteen tar findings lack a complete
bundled-code inventory/version determination.

Without EMAIL_SERVER, EMAIL_SERVER_HOST, or RESEND_API_KEY, current
`packages/lib/serverConfig.ts:50–54` chooses **sendmail**, using
`/usr/sbin/sendmail`; it does not disable mail. The sendmail transport computes
the message envelope/address parsing before spawning that binary. Thus a
missing mail server or even a missing binary does not prove the address-parser
vulnerabilities unreachable. Booking emails and verification emails call
Nodemailer; end-to-end attacker-input constraints were not proven sufficient
to trigger or prevent either finding. No large malicious inputs were run.

Current `start-standalone.sh` does not explicitly source settings files; it
executes Next's server. Next/runtime environment-file loading and the older
image's exact startup implementation were not verified, so environment names
alone are not treated as complete configuration.

### PR 81 candidate image evidence

The completed artifact job's runner SBOM and Trivy report contain Nodemailer
9.1.1 and websocket-driver 0.7.5, with all ten corresponding findings. Trivy
does not inventory standalone npm tar 7.5.21 in the runner; the maintenance
image does contain tar 7.5.21 and all eighteen findings.

However, **Syft also identifies version-UNKNOWN npm tar at
`/calcom/node_modules/next/dist/compiled/tar/package.json` in the runner**.
This is distinct from Debian's `tar` executable. The bundled package omits a
version, and Trivy does not attach the lockfile tar advisories to it. Local
Next source references that bundle from `dist/lib/download-swc.js`; no public
archive-processing route was found, but its complete runtime reachability and
upstream tar version were not established. Therefore PR 81 must not be described
as completely tar-free, nor may all eighteen tar findings be declared irrelevant
to staging solely from Trivy's absence of a versioned package.

### Recommendation and rough scope, requiring user approval

| Package | Recommendation | Rough upgrade scope |
| --- | --- | --- |
| tar | Larger, supported migration; no exception recommended on incomplete reachability evidence | 1–3 engineering days: root resolution/lockfile, two node-gyp version patches or major upgrades, SQLite extraction helper, retained tar security tests, native rebuild fixtures; also identify Next's bundled tar |
| nodemailer | Upgrade and migrate transport typing, rather than approve an exception; sendmail fallback leaves parser paths relevant | 2–4 hours for two manifests, transport narrowing/types, MIME/auth/email regressions and scan; select a currently patched 10.x, not blindly the earlier trial minimum |
| websocket-driver | Upgrade with explicit user approval to retire draft-75/76; preserve modern-Faye integration and oversized-frame protections | 4–8 hours for resolution/lockfile, explicit legacy-rejection tests, Faye/Salesforce client coverage; confirm actual staging integration use |

No time-limited exception is added or requested by this branch. If the user
chooses one despite unknown reachability, it requires their separate explicit
approval, scope, owner, and expiry.

## User-approved mail, WebSocket, and tar migrations

| Package | Signed commit | Implementation and evidence |
| --- | --- | --- |
| Nodemailer | de5ee58059 | Both consumers use 10.6.11. The invalid generic/base TransportOptions casts are removed; createTransport infers the actual configured transport. Both consumers compose real MIME/envelopes through buffer-only stream transports; email-provider loading, auth/email unit tests, install and forced types pass. No real mail sent. |
| websocket-driver | 8e78daa1ff | Pin 0.8.3; explicitly reject retired draft-75/76 handshakes. Existing modern handshake/text/binary/ping/close/extension-size tests are unchanged. New actual Faye client/server loopback text/binary connection test passes, as do Salesforce units, install and types. |
| Standalone tar and build consumers | ac6f642cf5 | Pin tar 8.2.0; root and transitive node-gyp 13.2.0; SQLite helper patched to extractSync; Trigger CLI/SDK upgraded within major 4 to 4.9.10. No new direct dependency, application-consumer major, or feature removal beyond explicitly approved legacy drafts. |

Tar consumer proofs use the actual installed code: patched SQLite extraction
and a native in-memory SQLite query; node-gyp header installation from a local
archive and a checksum-verified loopback HTTP stream; actual Trigger
createContextArchive with ignored files excluded. These do not exercise a full
native compilation or live Trigger deployment. Trigger's newer c12 uses giget
3 rather than the removed tar-consuming giget 1 chain; old make-fetch-happen /
cacache chains disappear with node-gyp 13.

All security tests pass locally, as do the full CI-shaped unit command, forced
types and Biome. A fresh pinned Trivy scan and the unchanged dependency gate
pass. Foundation CI on the pushed head will continue through the image gate;
latest run conclusions are recorded on PR 81 without a documentation-only
repush that would trigger another full run.

### Every changed WebSocket assertion

These changes apply to both retired drafts 75 and 76:

| Assertion | Before | Now |
| --- | --- | --- |
| Root resolution | 0.7.5 | Exact 0.8.3 |
| Lock inventory | One websocket-driver at 0.7.5 | One at 0.8.3 |
| Actual Faye dependency path | Installed 0.7.5 | Installed 0.8.3 |
| driver.start return | Not checked | Exactly false |
| State after handshake | open | closed |
| Version claim | hixie-75 / hixie-76 | Removed; rejected handshakes must not claim a supported legacy session |
| Draft-76 eight-byte handshake body | Fed to open the old protocol | No body is needed; handshake is already rejected |
| Text-frame delivery | One "ok" message | Zero messages, state remains closed |
| Oversized header, after first chunk | Remained open until enough length bytes arrived | Already closed; subsequent bytes cannot reopen it |
| Oversized header, final state/messages | closed and no message | Unchanged |

Every previous modern-protocol assertion remains, plus actual Faye loopback
connection coverage. This is an authorized protocol retirement, not a claim
that compatibility with the retired protocols was preserved.

### Tar and adjacent assertion migration

The same gzip creation, selected listing, async extraction, true synchronous
extraction, long-path selection, and decompression fixture remain. Sync tests
now call listSync/extractSync explicitly: tar 8 removed the sync option.
The decompression test uses supported list({input}) rather than Parser events;
it still requires the default fatal TAR_ABORT / max-decompression-ratio
rejection and one terminal failure. An entry header may be observed before
decompression fails. Writing again to an aborted event-emitter Parser is not
a supported tar-8 operation and is replaced by the terminal promise check.

The brace-5 behavioral and source-order regressions now use the retained
API Extractor -> minimatch 10.2.4 -> brace-expansion 5.0.12 path, because
Trigger 4.9.10 no longer depends on minimatch. This does not downgrade the
installed graph: that API Extractor path already existed. Every bounded
expansion/minimatch compatibility check remains; the new Trigger version and
absence of its old direct minimatch dependency are asserted.

## Read-only finding: Next's bundled tar is deliberately unchanged

### Loader paths and production distinction

All local references below are in installed **Next 16.4.1**, under
`node_modules/next/dist/`:

| File and lines | Role |
| --- | --- |
| lib/download-swc.js:26,77–83,131 | Imports next/dist/compiled/tar and extracts a cached/downloaded SWC archive with tar.x({file,cwd,strip:1}) |
| lib/download-swc.js:90–123,144–172 | Builds versioned @next/swc package URLs from the configured registry, downloads to cache, then extracts native or WASM bindings |
| build/swc/index.js:277–305,311–345 | Download fallback only after missing native/WASM bindings; normally loads already installed bindings first |
| build/swc/install-bindings.js:27 | Explicit bindings-install step calls loadBindings |
| build/next-config-ts/transpile-config.js:110 | TypeScript configuration transpilation can call loadBindings |
| server/config.js:1392–1395 | Lightning CSS binding load explicitly excludes PHASE_PRODUCTION_SERVER |
| server/config.js:1243–1256; build/utils.js:1210,1225 | Generated standalone server sets serialized standalone config and isDev:false; config loading returns that serialized config before TS transpilation or Lightning CSS loading |
| server/dev/hot-reloader-turbopack.js:20; server/lib/router-utils/setup-dev-bundler.js:23–24 | Development bundler/SWC paths |

The extraction path is a development/build/binding-download fallback, not an
identified public archive-upload route. The normal standalone production path
does not need to download SWC. This is source-level evidence, not a proof that
every possible custom production import can never call loadBindings.

Archive bytes come from the configured package registry or existing SWC cache,
not from a demonstrated application request. lib/helpers/get-registry.js:14–32
selects the package-manager registry (default npm HTTPS). An attacker controlling
that registry, package supply chain, or writable cache could influence archive
bytes. No unauthenticated HTTP-request-to-archive path was found; actual attacker
control in staging is **unknown**, not asserted absent. No hostile archives were
sent to staging.

### Version, advisories, and scan visibility

Upstream Next's published source pins its bundle input to **tar 7.5.11**
in packages/next/package.json; taskfile.js ncc_tar compiles it into the
versionless next/dist/compiled/tar package. All **18 historical tar advisory
IDs** in the table above apply to 7.5.11 according to GitHub advisory ranges
(commas normalized before npm-semver evaluation). Whether each vulnerable
operation is reached by the SWC file-extraction subset is not established.

The dependency gate sees the standalone yarn.lock package, now tar 8.2.0,
and does not inventory Next's compiled copy. Syft identifies that copy at
`/calcom/node_modules/next/dist/compiled/tar/package.json` with version UNKNOWN;
Trivy's existing image report does not attach those tar CVEs to it.
**That is a version/coverage visibility gap, not a tar security pass.**
Debian's tar executable is a separate package and must not be confused with it.

### Upstream status, inspected read-only

Next v16.5.3 (latest stable within major 16) and canary 16.6.0-canary.34 still
pin tar 7.5.11, with no tar override found in the stable root manifest.
A same-major Next update therefore does not supply the requested tar-8 fix.
The previous upstream bump is [merged PR 91233](https://github.com/vercel/next.js/pull/91233)
(7.5.7 -> 7.5.11, merged 2026-03-12).
Read-only open-title/security searches found no matching tar-8 security fix;
[open PR 87834](https://github.com/vercel/next.js/pull/87834) concerns
cross-platform tar paths, not this security upgrade. Search results are not
proof that no differently titled/private report exists. Nothing was posted
upstream, and the Next bundle was not patched, rebundled, or overridden.

## Historical six image findings: current scoped status

Debian's security tracker still lists CVE-2026-120664 as open/postponed for
trixie, with trixie-security at 3.5.10-1~deb13u1. No fixed Debian pin exists
in that release; the three historical OpenSSL UNKNOWN findings affect
libssl3t64, openssl, and openssl-provider-legacy, independently of nanoid.
They remain unfixed; a later scan severity change is not remediation.

The user subsequently approved promoting the isolated nanoid trial. The scoped
root resolution `"nanoid@^4.0.2": "5.1.16"` moves the ToDesktop
client-core -> client-util path off 4.0.2. The three historical HIGH findings
on that major-4 path (CVE-2026-67213, CVE-2026-67214, CVE-2026-73086) are
addressed by 5.1.16; the lockfile no longer contains nanoid 4.0.2.
Direct application nanoid 3.3.11 consumers are unchanged and retain their
three HIGH findings with those advisory IDs. Fixing ToDesktop does not resolve
the major-3 findings or either bundled/OS OpenSSL exposure. No new exception,
baseline approval, or gate change was added.
