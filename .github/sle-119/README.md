# SLE-119: deterministic CI bootstrap

Status: draft implementation, not a release authorization. The approved policy is
[SLE-116 v0.1](https://linear.app/sam-thacker-studios/issue/SLE-116/define-the-downstream-release-policy-and-solastrasierra-authority#comment-0cda4175-3db2-4585-925d-4451e3022127).
Track acceptance and evidence on SLE-119, milestone **Deterministic Release Pipeline**.

## Checks in this PR

| Check | Required evidence |
| --- | --- |
| Foundation quality | Pinned workflow syntax, negative gate fixtures, immutable Yarn install, forced type check, changed-file Biome lint, existing unit suite |
| Foundation secrets | Redacted Gitleaks scan of the complete tracked source tree |
| Foundation CodeQL | JavaScript/TypeScript security-extended SARIF and blocking severity evaluation |
| Foundation artifact | Isolated AMD64 build, disposable database, non-root/immutable-code assertions, image ID, CycloneDX SBOM, Trivy image, full Yarn lockfile and Dockerfile reports |
| Foundation eligibility | Every preceding job succeeded; failed, missing, cancelled and skipped jobs are not eligible |

CodeRabbit remains a separate mandatory PR review. These checks must be required
in repository protection before source merge; merely adding a workflow does not
enforce protection. PR checks evaluate GitHub's synthetic merge revision. Record
both PR head and checked merge SHA; rerun after either head or base changes.

The Node test files under `scripts/` run through `node --test`, not Vitest. Biome
checks supported changed files; this does not reformat unrelated upstream files.
The existing unit-suite configuration remains unchanged, including standard per-file
isolation. Disabling isolation contaminates shared mocks. No failing test is waived.

Embed asset copying uses Node's built-in recursive copy rather than downloading
undeclared `shx` through `npx` during the build. A regression fixture exercises the
actual manifest command, nested assets, preserved declarations, repeated copying
and failure on missing input. No package or lockfile change is required.

## Fail-closed boundary

Two verdicts are computed from the same validated reports (SLE-123):

- **Source merge** (enforced by these required checks) accepts only findings in
  `inherited-baseline.json`, the inventory Sierra approved in the
  [SLE-116 v0.1.1 addendum](https://linear.app/sam-thacker-studios/issue/SLE-116#comment-773bac72-ec5e-4f2a-bcc0-02d90e8ed1f7).
  It was generated from full scans of `main` `0c80ce1` and is pinned by SHA-256 in
  `scripts/foundation-baseline.mjs`. Secret identities are `(file, rule, hash of
  the flagged lines)` and CodeQL identities `(rule, file, CodeQL line hash)`,
  each counted, so a moved finding stays inherited while a replaced value, a new
  result or an extra instance blocks. Trivy identities are `(scope, package,
  advisory)`, counted across every installed version; an advisory absent from the
  inventory is inherited only on a package version already shipped at baseline. In-tree Gitleaks config, ignore files and inline allow markers
  are rejected so a PR cannot silence the scanner instead.
- **Publication** applies the SLE-116 D2 thresholds Sierra confirmed on
  2026-09-25 ("policy as written"): a CRITICAL image or dependency finding
  (fixable, or unfixable without an approval; none exist yet), a CodeQL score
  of 9.0 or more, and any Gitleaks finding outside the 167 approved
  non-credential dispositions block. HIGH and UNKNOWN Trivy findings and
  CodeQL scores of 7.0 to 8.9 are published as counted residual risk; MEDIUM
  and LOW findings neither block nor appear in the counts. Burn-down is
  SLE-126. Every CI run
  records `publication-verdict-<kind>.json` in its evidence artifact and prints
  `<kind> publication: PASS|BLOCKED (...)`. A green Foundation CI is **not**
  a release: only the publish workflow below pushes an image.

### Publish workflow

`foundation-publish.yml` runs only on manual dispatch from `main` with a
version such as `caldiy-2026.10.1-rc.1`. It re-evaluates the raw Gitleaks and
CodeQL reports from the successful Foundation CI push run for the same commit,
rebuilds and re-scans the image with the same pinned tools, and pushes to
`ghcr.io/codedeeply/cal.diy:<version>` only if all five publication verdicts
pass. Tags are write-once. The digest is signed keyless with cosign, the
CycloneDX SBOM is attached with `actions/attest-sbom`, and SLSA provenance is
recorded with `actions/attest-build-provenance`. A separate read-only job then
verifies tag, signature, SBOM and provenance from the registry. Release notes
(source SHA, digest, SBOM hash, residual counts) are the job summary and the
`foundation-release-*` artifact.

Each release also pushes `<version>-maintenance`, the migration image (`prisma
migrate deploy` plus app-store seed), signed and provenance-attested like the
runner and pushed before it. It is held to the publication threshold only,
since the baseline ratchet covers the runner; its residual counts appear in
the release notes. A release is complete only when its run's verify job
succeeded: a run that fails after a push can leave tags, signed or not, that
are never handed over for deployment. Retry under a new version. The image serves exactly one URL, fixed by the
version: `-stg` (for example `caldiy-2026.10.1-rc.2-stg`) builds for
`https://scheduling-stg.sierrathacker.me`; any other version builds for
`http://localhost:3000`. The version also fixes the browser Sentry tags:
`NEXT_PUBLIC_SENTRY_ENVIRONMENT` is `staging` for `-stg` and `production`
otherwise, `NEXT_PUBLIC_SENTRY_RELEASE` is the version, and the client DSN comes
from the `SENTRY_DSN_CLIENT_STAGING` or `SENTRY_DSN_CLIENT_PRODUCTION` Actions
variable, one Sentry project each (public identifiers; unset means browser
reporting is off). Every build sets `NEXT_PUBLIC_DISABLE_SIGNUP=true`;
the owner account is created once through `/auth/setup`.

`publish-policy` in Foundation quality pins
this workflow's trigger, grants, scanner images and a SHA-256 of its parsed
content (so any step change also edits the gate code), and rejects `${{ }}`
inside its `run` scripts; it is the only workflow
with `packages: write` and `id-token: write`.

Malformed reports and missing scan coverage fail both. Dockerfile configuration
findings are never inherited: HIGH, CRITICAL and UNKNOWN ones fail both verdicts.
Changing the inventory or its hash is a Sierra A2 policy decision. Today that is
enforced by review only, because checks run the PR's own gate code; SLE-127
tracks making it tamper-resistant. Lowering the inventory after a remediation
(ratchet down) is the only routine edit; regenerate it with
`node scripts/foundation-gates.mjs generate-baseline <reports...> <metadata> <source-tree>`.

### Sierra-approved exact-source non-credentials

Original approval: https://linear.app/sam-thacker-studios/issue/SLE-119#comment-25139d3e-d446-4eae-922b-207f3da8d002

Renewed for 30 days on 2026-12-24 after a re-scan found the same 167 findings and no others:
https://linear.app/sierra-thacker-studios/issue/SLE-349#comment-31aac4b1-29fa-4371-bcd2-bdee1b0c46aa

The 167-row `noncredential-dispositions.tsv` is a deterministic projection of the
published proposal SHA256 `b5688e00b1956bc0f32f37a2bcdd605e157dff41459c3c543cf0c65ae0fed190`.
One row binds rule, full location, source-file SHA256 and proof classification/key/revision.
Proofs: 162 current and two historical translation checksums, two UI labels and
one non-parseable literal mock key. Full proof metadata remains on the approved
Linear attachment; no credential values are included. `noncredential-approval.json`
binds its exact inventory hash to Sierra, SLE-349 and expiry **2027-01-23 00:00 UTC**.
The evaluator pins that approval's bytes; changing proof data, scope or expiry
requires a new explicit Sierra decision and reviewed policy update, not an LLM waiver.

The pinned scanner still scans the whole tracked archive without exclusions.
Its finding exit status 1 is captured so the evaluator can run; other failures,
missing/malformed evidence and inconsistent status/report pairs fail closed.
Matching uses bytes from that same scanned archive, rejects symlinked source,
and consumes each exact finding identity only once. Changed source invalidates
its proof; missing/changed approval, inventory or expired policy fails closed.
Counts distinguish `total`, `dispositioned` and `blocking`; raw redacted reports
are retained unchanged. The recorded 206-finding report yields 167 dispositions
and **39 blockers**, not a passing gate. New and unmatched findings always block.

Reproduce: `node --test scripts/foundation-secret-dispositions.test.mjs`.
For a real pinned-scanner report: `node scripts/foundation-gates.mjs gitleaks REPORT SCANNER_EXIT SCANNED_ROOT`.
This does not resolve independent CI trust, vulnerabilities, CodeQL, signing or
recovery. All existing draft/merge/production boundaries remain in force.

Negative fixtures prove report rejection, including deliberately unsafe image,
action, secret, vulnerability and CodeQL inputs. They do not substitute for real
scanner runs or a later controlled demonstration of repository merge blocking.

Workflow validation uses Sierra-approved `yaml` 2.9.1 as a CI-only development
dependency. It checks decoded keys and values, requires SHA-pinned external
actions and the literal `ubuntu-24.04` runner, and rejects privileged events,
secret access, continue-on-error, aliases, merge keys, duplicate keys, unsupported
YAML versions, parse warnings and malformed documents. Actionlint independently
checks workflow syntax. Report-only scan evaluation does not load the YAML parser.

The parser fix is reviewed in a dependent draft PR targeting the CI bootstrap
branch. The workflow includes that exact PR base so the dependent revision gets
real checks. Neither PR is merge eligible while required checks or reviews fail;
the additional branch trigger is not a gate exception or a publication trigger.

The build harness uses only synthetic credentials and an isolated disposable
database. It publishes no ports, image, tag, deployment, signature or release.
It refuses existing task resources and cleans up only resources it creates.
No production or real integration credentials are available to these jobs.

## Permission hardening and unresolved trusted enforcement

The follow-up validator requires exactly the five Foundation jobs, root
`contents: read`, and exactly `contents: read` plus `security-events: write`
for CodeQL. Other jobs inherit the root grant or explicitly set only
`contents: read`. All other permission mappings, scalar shorthands and invalid
scopes are rejected. This does not change the workflow's actual token grants.

Workflow, ordinary job and executable-step conditions are rejected. The only
allowed conditions are the existing literal `always()` on eligibility and the
pinned diagnostic artifact uploads. Those conditions are mandatory: failed
scans must retain evidence, and failed dependencies must still be evaluated.
No security threshold, scanner disposition or dependency changes here.

**This is defense in depth, not tamper-resistant merge enforcement.** A PR still
controls the workflow and validator. The regression suite deliberately records
that removing the validator invocation is not detected by its own local check.
CodeRabbit's trusted-enforcement finding therefore remains open:
https://github.com/codedeeply/cal.diy/pull/5#discussion_r4057260938

On 2026-09-20, repository readback showed a public personal repository and
Foundation required-check contexts bound to GitHub Actions app 15368. That binds
the producer app, not the workflow path or trusted source revision. Adding a
same-app `pull_request_target` check alone is not a demonstrated fix. PR content
must never be executed in a privileged trusted-policy job.

### Sierra decision required before deploying trusted enforcement

Proposed routes (neither is approved or deployed):

1. Keep the current owner and use a separately authenticated policy-check App,
   with credentials unavailable to PR jobs and policy hosted outside PR control.
   Define hosting, credential custody, exact least-privilege permissions, recovery
   and monthly maintenance cost before requesting installation authority.
2. If Sierra separately chooses organization ownership and an eligible plan,
   evaluate organization-required workflows pinned to protected policy source.
   Do not transfer the repository or change billing to obtain this capability.

The trusted evaluator must read exact-head/merge workflow and relevant policy
inputs as bounded data; execute only approved immutable policy; reject missing
or replaced validation, unauthorized permissions, new executable workflows,
and conditional gate skipping; bind the verdict to the exact candidate and
trusted policy revision; and require fresh evaluation after either changes.
An App route must bind the required check to that distinct App identity.
Missing, stale or unavailable trusted evidence must block, not waive, merge.
Bootstrap must use reviewed PRs and preserve all existing required checks.

Before closing the finding, demonstrate that a PR removing validation, editing
the validator or adding a same-name passing check still cannot merge. Do not
perform a merge attempt or enable a privileged event as an unapproved probe.
All current draft/security/signing/recovery restrictions remain in effect.

GitHub documentation reviewed for this design boundary:
- https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets
- https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-workflows-to-pass-before-merging
- https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target

## Remaining SLE-119 acceptance

This bootstrap is intentionally not the complete signed-release pipeline:

1. Obtain passing exact-revision checks and CodeRabbit; enforce repository rules
   without bypass actors, then demonstrate that deliberate failures block merge.
2. Verify Dependabot alerts/security updates and explicitly enabled fork version
   updates after the reviewed configuration lands. Dependabot only opens PRs;
   schema/auth/dependency authority still follows SLE-116. No auto-merge is configured.
3. Add a separately reviewed publication path only after candidate gates pass:
   immutable digest, provenance, SBOM binding, signing and independent verification.
4. Assemble release notes, changed-file inventory, source SHA, tested rollback
   target and fresh scans (<=24 hours). Bind all evidence to the exact artifact.
5. Retain the final evidence at least 180 days after support ends. The 90-day
   GitHub diagnostic artifacts here are not sufficient durable release evidence.

SLE-119 stays open until its complete acceptance is demonstrated. Source merge,
candidate publication and Sierra's production promotion are distinct decisions.
