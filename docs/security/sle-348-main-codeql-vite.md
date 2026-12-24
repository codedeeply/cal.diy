# SLE-348: full-main CodeQL follow-up and Vite

Base: `eaa67195d9a66a31682251503608deff07ef469c` (PR 81 merge).
Work is isolated in `fix/sle-348-main-codeql-vite`.
No gate, inventory, exception, publish hash, or deployment changes.

## Why the PR passed and main failed

| Run | Revision | Analysis | Results | Source gate |
| --- | --- | --- | --- | --- |
| 36296830666, previous main | a33c81317e | Full; CodeQL CLI 2.27.1 | 113 | Pass |
| 51551736086, final PR 81 | 67d4ebc664 | Diff-informed; CLI 2.27.7 | 49 | Pass |
| 51606232011, merged main | eaa67195d9 | Full; CLI 2.27.7 | 115 | Fail |

This is confirmed by downloaded logs, not inferred from the event name:

- PR log: `Computing PR diff ranges...`, `Persisted 88 diff range(s) across
  29 file(s)`, and `database run-queries` with
  `--extension-packs=codeql-action/pr-diff-range`.
- Merged and previous main logs: `Not performing diff-informed analysis because
  we are not analyzing a pull request` and `No precomputed diff ranges found`.
- The same pinned action resolves different CLI bundles over time. Comparing the
  old and new full reports is not a controlled comparison of query versions.
- Running the unchanged, consumable inherited predicate with a fresh inventory
  per report finds zero unapproved source findings in the previous-main and PR
  reports, and the four below in merged main. Reusing one predicate across
  reports would consume inventory entries and produce an invalid comparison.

The source gate throws on its **first** unapproved finding; the reported
polynomial-redos error does not mean it is the only blocker. The publication
verdict separately says `BLOCKED (js/request-forgery)`, with HIGH=69/CRITICAL=1.
Inherited source acceptance is not a clean publication verdict.

## Every unapproved source finding in merged-main SARIF

All locations below refer to the unmodified merge revision.
SARIF levels are warning; security scores supply HIGH/CRITICAL classification.

| Rule / severity | Sink | Data flow | Assessment / action |
| --- | --- | --- | --- |
| js/polynomial-redos, HIGH 7.5 | packages/lib/getValidRhfFieldName.ts:4 | getBookingFields.ts:34 input -> field definitions at :63 -> getFieldIdentifier.ts:3–4 -> getValidRhfFieldName -> trailing `/-+$/` | Real quadratic retry on long internal dash runs. Replace with reverse scan; preserve UTF-16 replacement and system-name behavior. Long-run and equivalence regressions added. |
| js/xss, HIGH 7.8 | packages/lib/OgImages.tsx:219 | OG route.tsx:74 meetingImage query -> :69 schema -> :82 profile.image -> Meeting:181 -> attendees:188 -> avatars:193–198 -> img src:219 | Appears false positive for HTML XSS: this JSX is consumed by ImageResponse and returned as image/png at route.tsx:79–95, not served as HTML. No suppression or cosmetic sanitizer. Remote-image fetching is a separate real policy concern; needs user decision. |
| js/request-forgery, CRITICAL 9.1 | packages/app-store/basecamp3/api/projectMutation.ts:53–61 | req.body at :26 -> z.string projectId -> parsed.data at :33 -> interpolated URL at :54 -> fetch | Origin is fixed HTTPS 3.basecampapi.com; arbitrary input cannot directly replace it. Path/query manipulation and default-follow redirects remain concerns. No unproven general SSRF bypass claim. See decision below. |
| js/remote-property-injection, HIGH 7.5 | packages/embeds/embed-core/src/lib/utils.ts:46 | embed.ts:1512–1513 URLSearchParams entries -> duplicate-key dictionary; second path embedStore.ts:46 location query -> :55 comparison -> utils.ts:62 -> dictionary assignment | Real hostile-key behavior: hasOwnProperty can be replaced and __proto__ invokes inherited behavior. Use null-prototype dictionary and own descriptor lookup; retain duplicate values, including special keys, as data. Tests cover these cases. |

These four findings are **absent from the previous-main SARIF**, so they are
newly reported findings, not previously approved instances. However, `git diff
a33c81317e eaa67195d9 --` for all four sink files and the OG route is empty:
**PR 81 introduced none of their source code**. The prior report used an older
CLI/query bundle. Absence from that report is not proof the old code was safe;
this evidence does not isolate which query/model change caused each new flow.
The PR report also has none of these four findings, under its diff scope.

## Decisions deliberately not implemented

Existing `packages/lib/ssrfProtection.ts` provides sync/async URL validators.
It permits private HTTP targets for self-hosted deployments, accepts image data
URLs, fails open on DNS lookup failure, and does not pin the resolved address to
fetch or validate redirect hops. Applying it to a fixed Basecamp URL would not
solve path manipulation or redirect policy, and is not a substitute for a fix.

Recommended Basecamp follow-up: constrain account/project IDs to their intended
decimal identifier grammar and reject redirects (or validate each hop against
an explicit Basecamp allowlist). The current schema accepts arbitrary strings
and fetch follows redirects. Tightening those is an observable behavior change;
under the user's instruction, it is reported for approval, not silently made.
No network exploit or live Basecamp request was performed.

For OG images, recommend a separately approved remote-image policy using the
existing protection infrastructure, including redirect handling and production
configuration, rather than changing JSX merely to evade the XSS query.
Until decided, the full source gate can remain blocked by these two findings.

## Five critical Dependabot Vite alerts

Open alerts 810–814 all concern GHSA-p4f5-76q4-ffq7, affected >=4.0.0 <6.4.6.
All five requested manifests declare 6.4.2; **6.4.6 is a same-major patch**.
The second implementation commit updates only those five manifests and lockfile.
Actual resolution from each workspace's createRequire is checked as 6.4.6.

Requested package builds, not publication/prepack/deployment:

| Workspace | Local build |
| --- | --- |
| @calcom/embed-core | build succeeds |
| @calcom/embed-snippet | build succeeds |
| @calcom/embed-react | Vite bundle succeeds; stock build stops because offline npx cannot download undeclared shx. Equivalent copyFileSync of Cal.es.js to Cal.es.mjs plus the original declaration command both succeed; no new dependency added. |
| @calcom/platform-libraries | build succeeds |
| @calcom/atoms | build-npm succeeds; no publish command run |

Full validation and branch-dispatch results are reported in the draft PR rather
than asserting a full-analysis success from a diff-informed PR check.
No CodeRabbit review is requested unless all required checks pass.

## Approved follow-up 1: Basecamp

Official sources checked before editing:
https://github.com/basecamp/basecamp-sdk/blob/main/openapi.json declares the
account ID as `^[0-9]+$` and projectId as integer/int64; GetProject returns
200 JSON. https://github.com/basecamp/bc3-api/blob/master/sections/projects.md
documents `/projects/1.json` directly, and
https://github.com/basecamp/bc3-api#making-a-request uses canonical HTTPS
account-prefixed URLs without `curl -L`. Its redirect guidance specifically
concerns file downloads, not these JSON/project or OAuth endpoints.
No live authenticated requests were made.

Project input is now decimal-only and rejected before keys/credentials/token
refresh or fetch. Account/resource path IDs are checked too. `projects.ts`
no longer trusts persisted account.href; it builds the canonical API URL from
the validated account ID. All authenticated Basecamp requests, including sibling
callback, refresh and CalendarService operations, use redirect:error and reject
3xx responses. No file-download integration is present or changed.
Tests cover valid input, traversal, encoded slash, query/fragment, wrong type,
trailing newline, stored identifiers and redirect failure without mutation.

## Approved follow-up 2: OG image boundary

Caller/fetch inventory (tracked source):

- `constructMeetingImage` has one production caller, app/_utils.tsx's
  generateMeetingMetadata. Its callers are the `[user]` profile page
  (profile.image) and `[user]/[type]` event page (eventData.profile.image).
  Names/usernames only supply text; this renderer does not fetch user avatars
  from those usernames. `meetingImage` also remains a public query parameter.
- `constructAppImage` is called by generateAppMetadata, from the app-store
  `[slug]` page's app metadata logo. `logoUrl` is also a public query parameter.
  The logo feeds both the icon and blur backgrounds.
- Meeting/App are rendered by this OG route. Before the fix, Next ImageResponse
  (Satori) fetched their remote img/CSS URLs implicitly, including redirects.
  Generic images have no user-selected image. Fonts, page backgrounds and the
  Cal logo use fixed paths on configured WEBAPP_URL, not query image inputs.
  ScreenshotImageProps is only a type, not an additional fetching component.
- Real sources include same-origin `/api/avatar/{uuid}.png`, relative app-store
  SVGs, `/user/avatar.png` rewrites, saved external avatar URLs, and
  eu.ui-avatars.com placeholders from getPlaceholderAvatar. Avatar-not-found
  redirects and public CDN redirects must keep working.

The route now parses both image inputs and prefetches them through loadOgImage,
using existing isBlockedHostname/isPrivateIP helpers independently of the
self-hosted bypass. Only HTTP(S), no embedded credentials; all resolved DNS
addresses must be public, with resolution failures rejected. Every redirect
hop is manually rechecked (five redirects maximum), including relative hops.
The exact configured loopback origin is allowed only in NODE_ENV=development
and only for requests initially targeting that origin; public redirects cannot
enter it. Public same-origin, relative, signed-query, external/CDN and SVG URLs
remain supported. No known tracked production caller requires a forbidden
scheme, credential-bearing URL or private destination.

Image fetching is moved out of ImageResponse: validated bytes are decoded with
the already-installed Sharp and supplied as PNG data, including the app's blur
background. This prevents secondary SVG references from becoming renderer
network requests. Failures render without the user image, not an HTTP error.
Fixed font/background/logo paths remain operator-controlled assets.
The route changes Edge -> Node.js to use DNS and existing native Sharp;
no new dependency is added. Meeting/app asset versions change to invalidate
existing cached outputs; layout styles are unchanged.

Sources that now fall back: arbitrary private/loopback/link-local/metadata URLs
(including production origins that resolve privately), credential URLs, data/
file/other schemes, unresolved hosts, unsafe/overlong redirect chains, unreadable
or nonimage responses, responses over 10 MiB, and images rejected by Sharp.
Only the explicit development-origin exception above permits loopback.
No identified legitimate tracked source depends on those rejected forms.
This does not certify arbitrary operator-provided private-host configurations.

DNS rebinding limit: DNS is checked fail-closed for every hop, but fetch resolves
again for the connection. An attacker changing DNS between checks can still
reach a different address; egress controls remain necessary for complete
protection. The check is not described as address-pinned DNS protection.
Tests cover URL forms, address classes, DNS failure/mixed answers, redirect
revalidation, public/relative/dev images, real SVG-to-PNG decode, and route-level
no-image fallback.

## Approved follow-up 3: dictionary design

An allowlist is incompatible with arbitrary prefill/custom routing fields.
Actual callers use the result as a public record: embed.ts reads query entries
for extra parameters (1210) and exports query parsing (1513); routing serializes
it as JSON in utils.ts; embedStore compares indexed values. Returning a Map
directly would break that API.

A Map is a natural internal accumulator for unknown duplicate keys and avoids
mixing query data with object methods. The boundary still returns the same
null-prototype record, using explicit own data descriptors rather than setters.
This preserves arbitrary keys, duplicate arrays, empty strings, insertion
semantics, own enumerable/writable properties and JSON/Object.entries consumers.
It uses Map (ES2015) and defineProperty, not a newer fromEntries runtime API;
the package targets ES2015. Regression tests verify those contracts and hostile
keys. This is not an allowlist or removal of public prefill functionality.

## Approved connection-pinning follow-up

Confirmed before editing: the OG route declares runtime="nodejs", not Edge.
Built-in http/https request lookup callbacks are available; no new dependency
is needed. This supersedes the earlier check-to-connect DNS limitation.

Each image hop resolves the hostname once, validates every returned address,
and passes only that validated set to the connection's lookup callback. Literal
IP addresses are checked directly. Happy Eyeballs may select among the validated
IPv4/IPv6 addresses, but cannot run a second resolver or use unvalidated answers.
The original URL hostname remains the request hostname, Host header, TLS SNI
and certificate identity. IP literals use native IP certificate verification,
without an IP-valued SNI. rejectUnauthorized and native checkServerIdentity
remain enabled. agent:false creates a one-use agent per hop: no pooled socket
or cached TLS session can bypass the hop's check.

The low-level transport never follows redirects; the existing policy resolves,
validates and pins each new hop. The five-redirect limit, five-second per-request
abort and 10 MiB response limit remain. Invalid/failed requests still fall back
without the user image. Existing public, same-origin, relative, CDN and configured
development images remain supported. DNS failures remain fail-closed.

Failing-first evidence: the previous transport made a second DNS lookup after
a public validation response; the regression failed with “expected ... once,
but got 2 times”. The pinned transport tests show a later private DNS answer
is never consulted by connection lookup. Tests also cover public IPv6 and
IPv4-mapped IPv6, mixed/private answer sets, redirect-to-private, per-hop
connection isolation, response/redirect bounds and preserved TLS options.
An actual loopback HTTPS handshake, using a runtime-generated disposable test
certificate, proves correct original-hostname SNI/Host and successful identity
verification; a different original hostname is rejected by native TLS with
ERR_TLS_CERT_ALTNAME_INVALID. No private test key is committed or uploaded.

Residual limits: this is application-level destination pinning, not a guarantee
against operator routing/NAT changes, a compromised public destination, or
public services acting as proxies. The explicit development loopback exception
remains intentional and does not apply to public-to-local redirect chains.

## Basecamp project-list authorization review: leave code unchanged

The official GetProject endpoint returns the project only when the credential's
principal can access it; the project's numeric ID is not itself authorization.
Our handler requires a session, selects a credential for that session user,
validates the decimal project ID, uses the fixed Basecamp origin and rejects
redirects. Basecamp remains the authoritative permission check on that request.

Matching the input against projects.json first would not add an independent
authorization boundary: the list is filtered by the same credential and can
be stale by the time of GetProject. It is paginated (official README describes
geared pages of 15/30/50/100). The existing sibling projects handler retrieves
one page for its UI. Using that page as an allowlist would reject legitimate
later-page projects; safely traversing every Link page adds potentially
unbounded requests and latency for large accounts, still followed by the same
authoritative GetProject check. Therefore it is neither a small independent
authorization improvement nor a safe one-page check. No membership-list
round trip or Basecamp code change is made in this follow-up.

Sources: https://github.com/basecamp/bc3-api/blob/master/sections/projects.md
(Get a project: “granted they have access to it”) and
https://github.com/basecamp/bc3-api#pagination. Existing decimal/path/redirect
regressions remain the validation evidence, not a claim that numeric IDs grant
access to any project.

## Supported finding dispositions: none applied

The current Foundation gate has **no per-finding expiring CodeQL exception**.
It reads raw SARIF and does not consult GitHub alert dismissal state or accept
SARIF suppression metadata as an approval. A GitHub dismissal would be recorded
on that code-scanning alert in GitHub, with a reason/comment but no automatic
expiry; it would not make this raw-SARIF gate pass.

The narrowest existing source-inheritance identity is the tuple
`[rule ID, file URI, primaryLocationLineHash]`, consumed once per finding in
`.github/sle-119/inherited-baseline.json`. It has no expiry and is hash-pinned in
scripts/foundation-baseline.mjs. Adding an entry requires a separately reviewed
baseline/hash policy change, explicitly outside this task. It would not clear
the separate publication evaluator's >=9.0 CRITICAL block anyway:
scripts/foundation-publication.mjs accepts no residual-critical waiver.

Therefore there is no supported narrow dismissal/exception with a recording
location and expiry that can green both gates under the present limits.
No alert, baseline, gate, suppression or policy state is changed. Any surviving
finding is reported with its exact location, input flow, controls, tests and
residual risk for the user's decision, not automatically dispositioned.

## Independent robustness review: item 2 STOP condition

A legitimate tracked source needs SVG: zoomvideo/_metadata.ts:11 declares
logo="icon.svg"; the app-store `[slug]` page passes app metadata's logo through
generateAppMetadata -> constructAppImage -> this route's logoUrl -> loadOgImage.
Other app-store icons use the same path. The existing tiny-SVG regression
explicitly verifies supported SVG app logos. Refusing all user-selected SVG
URLs would break that legitimate path, so item 2 is stopped as instructed.
No resource-exhaustion SVG was rendered and no 4.2 GiB/166-second reproduction
was attempted.

No decoder change is claimed for this item: the missing explicit pixel/page/
decode-time limits remain unresolved, including raster limits pending the
item's decision. ImageResponse receives the PNG output rather than those
original remote bytes; the original bytes are passed to Sharp in loadOgImage.
The separate avatar route also calls the existing SVG-to-PNG imageUtils helper
for stored SVG avatars, outside this item's changed path. A broader bounded
decoder design or a trusted/pre-rendered SVG asset path needs user approval
before proceeding. CI success must not be treated as resolving this known risk.

## Independent robustness review: completed items and proof

| Item | Implementation | Local failing-first proof / compatibility |
| --- | --- | --- |
| 1 | One settlement guard; reject 204/205 and invalid HTTP statuses before Response construction; catch callback construction errors; close/error/abort/upgrade outcomes reject into no-image fallback | Synthetic event tests fail on the previous code and pass now, with tiny bodies and a 100 ms watchdog. No remote status can throw out of the guarded end callback or leave upgrade sockets open. Existing native loopback TLS tests still pass. |
| 2 | STOPPED, not fixed; legitimate SVG app logos identified above | Only the existing tiny SVG compatibility test was run. No exhaustion payload. Explicit decoder pixel/frame/time limits remain open for user decision. |
| 3 | Allow only ipaddr unicast IPv4 and native global-unicast IPv6 in 2000::/3; reject translation/transition, site-local, multicast/broadcast and legacy compatible forms; retain mapped public IPv4 | New range tests failed first. ipaddr normalizes dotted compatible syntax to mapped, so original syntax is checked before allowing mapped IPv4. Public IPv4/IPv6/mapped and existing self-hosted webhook exceptions pass. |
| 4 | One five-second network budget across DNS, every redirect and body; pass the same abort signal into native request, and ignore late DNS results | Stalled-DNS, slow-redirect and stalled-body tests fail first and pass with fake time. No real sleeps or network are used. This is a network deadline, not a claim to bound native decode work in stopped item 2. |
| 5 | Both Basecamp credential lookups include basecamp3_other_calendar; defensive wrong-type rejection in both handlers, refresh helper and calendar constructor | Mocked wrong-app lookup/refresh tests fail first and pass now. No unrelated credential is selected, refreshed or sent. The callback creates a credential with config.type; remaining sibling updates use the supplied credential ID rather than another user-only lookup. |
| 6 | Project input must convert to a safe integer before any request; current numeric token shape retained | 2^53, 2^53+1 and larger decimal strings fail first; now rejected before keys/HTTP/update. MAX_SAFE_INTEGER persists exactly. No schema change. |

Other SSRF helper callers inspected: webhook create/edit/test, logo route,
Zod wrappers, and the API v2 team validator through platform-libraries. Existing
self-hosted URL policy still bypasses private-IP restrictions before reaching
the tightened IP helper; private HTTP webhooks and a ULA CalDAV-shaped URL are
covered by compatibility tests. The CalDAV integration has no direct import
of this helper. No live webhook/CalDAV server was contacted; integration
reachability is not claimed from these unit tests.

The earlier statement that userId-only Basecamp selection was sufficient is
superseded by item 5: user ownership alone did not select the correct app type.
No gate/baseline/hash, alert, dependency, schema or deployment state is changed.

## Item 2 resolved under the subsequent trusted-asset decision

This supersedes the earlier STOP, not the historical evidence for stopping.
SVG permission is now attached to an exact canonical identifier from the
checked-in appStoreMetadata logo entries, never to a parsed hostname or an
arbitrary app-store-looking URL. Only exact `/app-store/...` and its legacy
`/api/app-store/...` alias select a known local logo. Query/fragment strings,
traversal, percent encoding and absolute/other-host URLs do not match that map.
No request Host header is consulted. Selected bytes are read only from the
fixed local public/app-store tree, with symlink and 1 MiB file checks. Missing
bundled files return no image; there is no network fallback for trusted SVG.

Standalone availability is supported by existing build rules, without a new
copy step or dependency: copy-app-store-static.js copies package static assets
to apps/web/public/app-store; Dockerfile runs it before Next build and copies
the complete public directory into the runner (lines 59, 79, 116).
Next's generated standalone server changes cwd to its apps/web directory
(installed next/dist/build/utils.js:1199–1202), matching the fixed local root.
Tests simulate that standalone directory and read the real Zoom icon.svg.
They also prove a missing file does not cause a network request. No deployed
environment was contacted.

Remote content must have PNG, JPEG or WebP magic bytes before entering Sharp,
and Sharp's reported format must match that sniffed format. SVG MIME types
are refused independently. Thus plain/disguised SVG, XML declarations,
whitespace, comments, BOM, UTF-16 and gzip SVG never enter a remote SVG decoder;
unknown formats (including GIF/AVIF/TIFF) also fall back. A .svg URL that is
not an exact known local identifier is rejected without network loading.

Every selected local/remote image goes through the same decoder:
limitInputPixels=4,194,304, maximum width/height=4096, exactly one page/frame,
metadata checked before pixel output, and PNG output only. Trusted SVG is the
only extra input format. Native libvips processing has a one-second cooperative
timeout; a two-second JS deadline ends waiting and destroys the pipeline.
**This is not a hard native-work kill**: native work can outlive the wait.
The tight pixel/dimension/frame/input-byte limits therefore remain the primary
resource bounds. No claim of a strict RSS cap or preemptive native termination
is made.

The route still hands only bounded PNG data to Meeting/App/VisualBlur, not the
remote bytes or URL; ImageResponse cannot refetch those original bytes.
Operator-configured font/background/Cal-logo assets are separate fixed inputs.
The separate stored-avatar conversion path noted above is not changed.
Meeting/app cache versions are advanced to v3 for the changed policy.

Failing-first tests cover the old remote SVG acceptance, unbounded wait and
oversized raster behavior. Passing tests cover real local SVG, missing local
asset, remote and same-origin lookalike SVG URLs, canonical-path tricks,
SVG MIME, whitespace/BOM/XML/UTF-16/gzip disguise, a bounded ~17 MB raw
oversized PNG fixture, actual two-frame WebP, and normal PNG/JPEG/WebP.
Timeout tests use stalled mocks and fake time, not expensive native payloads.
No resource-exhaustion SVG was rendered.
