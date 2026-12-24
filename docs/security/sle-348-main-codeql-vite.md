# SLE-348: full-main CodeQL follow-up and Vite

Base: `eaa67195d9a66a31682251503608deff07ef469c` (PR 81 merge).
Work is isolated in `fix/sle-348-main-codeql-vite`.
The source-merge inventory gained two approved findings and its pinned hash was
updated to match; see "Remaining CodeQL findings and gates". No publication gate,
exception, publish hash or deployment changes.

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
| js/xss, HIGH 7.8 | packages/lib/OgImages.tsx:219 | OG route.tsx:74 meetingImage query -> :69 schema -> :82 profile.image -> Meeting:181 -> attendees:188 -> avatars:193–198 -> img src:219 | Appears false positive for HTML XSS: this JSX is consumed by ImageResponse and returned as image/png at route.tsx:79–95, not served as HTML. No suppression or cosmetic sanitizer. Remote-image fetching was a separate, real concern; see "OG preview images". |
| js/request-forgery, CRITICAL 9.1 | packages/app-store/basecamp3/api/projectMutation.ts:53–61 | req.body at :26 -> z.string projectId -> parsed.data at :33 -> interpolated URL at :54 -> fetch | Origin is fixed HTTPS 3.basecampapi.com; arbitrary input cannot directly replace it. Path/query manipulation and default-follow redirects remain concerns. No unproven general SSRF bypass claim. See "Basecamp". |
| js/remote-property-injection, HIGH 7.5 | packages/embeds/embed-core/src/lib/utils.ts:46 | embed.ts:1512–1513 URLSearchParams entries -> duplicate-key dictionary; second path embedStore.ts:46 location query -> :55 comparison -> utils.ts:62 -> dictionary assignment | Real hostile-key behavior: hasOwnProperty can be replaced and __proto__ invokes inherited behavior. Use null-prototype dictionary and own descriptor lookup; retain duplicate values, including special keys, as data. Tests cover these cases. |

These four findings are **absent from the previous-main SARIF**, so they are
newly reported findings, not previously approved instances. However, `git diff
a33c81317e eaa67195d9 --` for all four sink files and the OG route is empty:
**PR 81 introduced none of their source code**. The prior report used an older
CLI/query bundle. Absence from that report is not proof the old code was safe;
this evidence does not isolate which query/model change caused each new flow.
The PR report also has none of these four findings, under its diff scope.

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

## Basecamp

Sources: the [Basecamp OpenAPI file](https://github.com/basecamp/basecamp-sdk/blob/main/openapi.json)
declares account IDs as `^[0-9]+$` and project IDs as int64. The
[project docs](https://github.com/basecamp/bc3-api/blob/master/sections/projects.md)
use canonical HTTPS, account-prefixed URLs. No live requests were made.

- Project input must be decimal and a safe integer; it is rejected before keys,
  credentials, token refresh or fetch. No schema change.
- Account and resource path IDs are checked too. `projects.ts` builds the API
  URL from the validated account ID instead of trusting the stored `account.href`.
- Every authenticated Basecamp request uses `redirect: "error"`. A redirect or failed
  request becomes a 502 error without the address or token.
- Credential lookups select by user **and** the `basecamp3_other_calendar` type.
  Handlers, the refresh helper and the calendar constructor reject other types.

The project ID is deliberately not compared with the project list first. That
list is paginated and filtered by the same credential, so it adds no independent
authorization, and checking only one page would refuse valid projects. Basecamp
checks access when it answers GetProject.

## Embed query dictionary

Prefill and routing fields have arbitrary names, so an allowlist is not possible.
A `Map` collects duplicate keys internally; the public result is a null-prototype
record with own data properties. JSON, `Object.entries`, duplicate arrays, empty
strings and insertion order behave as before, and hostile keys are plain data.

## OG preview images

### Which images are loaded

`/api/social/og/image` takes two public image inputs: `meetingImage` (profile and
event pages) and `logoUrl` (app-store pages). Previously the renderer fetched
those URLs itself. The route now loads them through `loadOgImage` and gives the
renderer only a PNG data URL, so it cannot fetch the original address. Fonts,
backgrounds and the Cal logo remain fixed, operator-controlled URLs. The route
runs on Node.js instead of Edge because it needs DNS and Sharp.

| Input | Treatment |
| --- | --- |
| Exact app-store logo path from the checked-in metadata (`/app-store/...` or `/api/app-store/...`) | Read from local `public/`, never fetched |
| Default avatar: exactly `/avatar.svg`, or that path on the configured site or web app URL, also as a redirect from our avatar route | Read from local `public/avatar.svg`, never fetched |
| Any other URL | Fetched under the network rules below; PNG, JPEG or WebP only |

Matching compares the whole string. Queries, fragments, traversal, percent
encoding and other hosts do not match. Local files must not be symbolic links and
may be at most 1 MiB. A missing local file gives no image, not a network request.
`copy-app-store-static.js` and the Dockerfile already place these files in the
standalone image. Any failure renders the preview without that image.

### Drawing on Node.js

`next/og` draws with Sharp on Node.js and with a bundled engine on Edge. Sharp
rejects an SVG logo drawn at 0x0, which is what `next/og` makes of a size given
as a string. All sizes in `OgImages.tsx` are therefore numbers. The route finishes
drawing before it answers, so a failure is an uncached 500, not a broken download.
Two previews are drawn at once and 32 wait, per server process; further requests
get an uncached 503. Without this limit, 100 simultaneous app previews stopped the
server in a 2 GB Linux container. With it, 13 rounds of 200 did not; the server
levelled off at 1.9 GB, starting from 0.5 GB, so 2 GB leaves little room under
such load.
`route.render.test.ts` draws all three real templates with nothing in the drawing
path mocked.

`next/og` refuses to load images from `localhost`, `.local` names and private IP
literals, on Edge as well. Previews therefore need a site URL with an ordinary
hostname, as before this change.

### Caching

| Result | Cache-Control | Reason |
| --- | --- | --- |
| Everything requested is present, or no image was requested | One year, immutable | The URL carries the template version |
| Image refused: disallowed address, unsupported or malformed file, over a limit | `public, max-age=86400` | The same input is refused again, so repeating a download of up to 10 MiB is wasteful. The owner may still replace the file behind the same address, so not a year |
| Image or font unavailable: queue full, timeout, failed DNS lookup or connection, unsuccessful status, unreadable local file | `no-store` | The next request may succeed |

Only complete previews carry an ETag, because it names the template version and
not the picture. `next/og` does not report a failed load of the fixed background,
so that case cannot be told apart and keeps long caching, as before.

### Network rules

- HTTP(S) only, without embedded credentials.
- Each hop resolves its hostname once and every address must be global unicast.
  The connection may use only those validated addresses, so a later DNS answer
  cannot redirect it. Host header, SNI and certificate checks keep the hostname.
- Redirects are followed manually, at most five, and each hop is checked again.
- One DNS lookup runs at a time and 32 wait, per server process; further images are
  unavailable. A started lookup cannot be cancelled, so it keeps its slot until it
  ends. By default Node runs two at once for the whole server: measured on Linux,
  two stalled hostnames held up an unrelated lookup for ten seconds, one did not.
  While a lookup is stalled, other previews can miss their remote pictures. That
  lasts as long as such requests keep coming, not just for one lookup, because the
  next stalled hostname can take the slot. This route has no per-visitor rate limit.
- One five-second deadline covers DNS, redirects and body. The body limit is
  10 MiB. Invalid statuses and failed connections settle as "no image".
- Only `NODE_ENV=development` may load from the configured loopback origin, and
  only when the request starts there.

This is pinning inside the application. It does not cover operator routing or
NAT changes, or public hosts that act as proxies. Origins that resolve to a
private address in production get no image.

### Decoding rules

Remote bytes pass `sanitizeRaster` before any native decoder. It walks the file
with bounds checks, reads the dimensions itself and writes a new file holding
only pixel data. Malformed files are refused. SVG, gzip, GIF, AVIF and TIFF are
never decoded from a remote source, whatever their MIME type.

| Format | Kept | Dropped or refused |
| --- | --- | --- |
| PNG | IHDR, PLTE, tRNS, IDAT, IEND, with valid checksums | Drops all other ancillary chunks and trailing data; refuses unknown critical chunks |
| JPEG | Frame, tables, scans, JFIF and Adobe color markers | Drops ICC, EXIF, XMP, comments and trailing data such as gain maps; refuses more than 32 scans |
| WebP | VP8 or VP8L, plus ALPH | Drops ICC, EXIF and XMP; refuses animation |

Limits, none of which depends on a timeout:

- 4 megapixels and 4096 px per side for remote images.
- Losslessly coded WebP data, whether the picture or only its transparency, must
  be at most 512x512 px or at most 40 KiB. Such data can declare one group of code
  tables per 4x4 block, which costs far more memory than the pixels. A group takes
  at least 2.5 bytes, so both limits allow the same 16,384 groups. Ordinary
  cut-out photos over 512 px pass; one with a very detailed transparency mask,
  or a large lossless photo, gets no image.
- Two decodes at once and eight waiting, per server process. Further requests
  get no image immediately, and that answer is not cached.
- Output fits within 512x512 px. Photos are never enlarged.

Bundled SVGs may declare up to 4096x4096 px, but are drawn directly at 512 px.
Callers stop waiting after two seconds. Native work cannot be cancelled, so a
decode keeps its slot until it has really ended.

Dropping color profiles means that wide-gamut photos can look slightly less
saturated in the preview. The Webex logo is an `.ico` file, which the preview
does not support. Stored-avatar conversion in the avatar route is a separate path
and is unchanged.

### Measured peak memory

Peak resident memory of a disposable child process on macOS arm64 with Node
24.21.0. An idle decoder process is about 105 MB.

| File | Before | After |
| --- | --- | --- |
| 1x1 PNG, 0.93 MB, 130 compressed iTXt chunks | 2,542 MB | 104 MB |
| Same with zTXt | 2,542 MB | 106 MB |
| Lossless WebP, 0.30 MB, 65,536 code groups | 472 MB | 104 MB, refused |
| Lossless WebP, 512 px, 16,384 code groups, the largest accepted | not measured | 196 MB |
| Transparent WebP, 1440 px, 37 KB, 8,100 code groups | not measured | 161 MB |
| WebP with 9 MB of XMP | 170 MB | 122 MB |
| JPEG with 9 MB of ICC data | 149 MB | 122 MB |
| Ordinary 4-megapixel progressive JPEG | 155 MB | 140 MB |
| Interlaced 16-bit PNG, 4 megapixels | 146 MB | 202 MB |

JPEG and WebP metadata is not compressed, so it only cost memory in proportion to
the file. The last row rises because resizing an interlaced image needs it whole.

`boundedImage.memory.test.ts` repeats the hostile cases with smaller files in a
child process that kills itself at 900 MB and is killed after 20 seconds.
`bundledImage.test.ts` renders every logo named in the app-store metadata.

## Private-address policy for other callers

`isPrivateIP` now accepts only global unicast addresses: translation, transition,
site-local, multicast and IPv4-compatible forms are refused, and mapped public
IPv4 still works. Webhooks, the logo route and the API v2 team validator share
this helper. The self-hosted bypass runs before it, so private HTTP webhooks keep
working. This is covered by unit tests only; no live server was contacted.

## Remaining CodeQL findings and gates

Two `js/request-forgery` findings remain, each at the guarded request call itself:

| File | Fingerprint | Why it is accepted |
| --- | --- | --- |
| `packages/lib/server/pinnedHttp.ts` | `acc69f7448469ee1:1` | Loading a picture from a caller-supplied address is the feature. Only validated public addresses are reachable, on every redirect; see "Network rules" |
| `packages/app-store/basecamp3/lib/request.ts` | `ea685aaae6befeab:1` | The host is fixed, IDs must be decimal and redirects are refused; see "Basecamp" |

CodeQL does not recognize these checks, so no further code change would clear them
without removing the feature.

**Approval.** The user approved both on 2026-12-24 ("Yes, accept both and merge").
Exactly these two identities were added to `codeql.findings` in
`.github/sle-119/inherited-baseline.json`, and `baselineHash` in
`scripts/foundation-baseline.mjs` was updated to match. No other entry changed. The
file's own approval and evidence fields describe the original inventory, not these
two; the evidence here is the full analysis in run 51659044501.

**Remaining risk.** A stranger can make the server send a simple GET request to a
public site of their choice through the preview route. The request carries no
cookies or credentials, and the answer is only used if it is an acceptable image.

**Scope.** Each identity is accepted once. A second instance, or a finding with a
different fingerprint, is refused again. The approval has no expiry, because the
inventory has none, so it stays until someone removes it. Because the acceptance
follows only the flagged line, later changes to `ogImage.ts` or `ssrfProtection.ts`
must be reviewed by hand.

**Publication stays blocked.** The publication gate ignores this inventory and
accepts no exception for CRITICAL findings, so it still reports
`BLOCKED (js/request-forgery; js/request-forgery)`. No alert was dismissed, and
GitHub's own CodeQL check does not read the inventory.
