# Ryot mobile release plan

Prepare the Capacitor apps for Google Play and the Apple App Store. Keep one React plugin model for
web, Android and iOS, including third-party and Ryo-generated interfaces. Build and sign releases
locally on the Mac. Store submission stays manual.

## Where to start

Items **01–15** are implemented. Start with **16** to prepare local builds, then sign the apps
and rehearse store review on both platforms.

| Work | Items | Status | Remaining release work |
| --- | --- | --- | --- |
| [Deployment and billing](#deployment-and-billing) | 01–02 | Implemented | Resolve mobile payment rules |
| [Account deletion](#account-deletion) | 03–05 | Implemented | Rehearse deletion on both platforms |
| [Privacy and telemetry](#privacy-and-telemetry) | 06–08 | Implemented | Verify consent withdrawal and privacy disclosures |
| [Ryo](#ryo) | 09–10 | Implemented | Verify consent and reporting on signed builds |
| [Plugin permissions and fallbacks](#plugin-permissions-and-native-fallbacks) | 11–13 | Implemented | Verify fallbacks on signed builds. Keep iOS plugin capabilities disabled pending Apple approval |
| [Media and moderation](#media-and-moderation) | 14–15 | Implemented | Verify restrictions and reporting on signed builds |
| [Build checks and versioning](#local-builds-and-review) | 16 | Ready to start | Add local checks and release versioning |
| [Signed builds](#local-builds-and-review) | 17 | Pending 16 | Produce signed Android and iOS artifacts on the Mac |
| [Review rehearsal](#local-builds-and-review) | 18 | Pending signed builds and applicable [release decisions](#release-decisions) | Rehearse review on clean devices and record results |

Each numbered item can be implemented and verified separately. Check it off once its acceptance
tests pass. The [release decisions](#release-decisions) remain open even when the code is ready.

## Deployment and billing

- [x] **01. Make the server authoritative for deployment type.**

  Keep the deployment type internal to the [server configuration](kernel/backend/src/platform/config/definition.ts).
  Default to `self-hosted` when unset or empty. Accept `cloud` for the official service and reject other values at startup.
  Expose `deployment` through the [system configuration](kernel/backend/src/modules/system/routes.ts)
  and its shared contract. Use it on web and mobile. The onboarding choice only selects a URL.
  Hide the setting from the public configuration reference and set it on Cloud before enabling deletion.

  **Verify** the default on a self-hosted VPS, an invalid value, a manual connection to the Cloud
  URL, and switching servers. A Cloud deployment check must catch an omitted setting. Changing
  client state, the frontend URL or a Pro key must never grant Cloud privileges.

  **Release verification** remains pending on a self-hosted VPS and the official Cloud instance.
  Before enabling Cloud account deletion, confirm that `https://app.ryot.io/api/system/config`
  returns `"deployment": "cloud"`. A missing field or any other value blocks rollout.

- [x] **02. Support independent purchases on one website customer.**

  Update the [website schema](apps/website/app/drizzle/schema.server.ts), [billing services](apps/website/app/features/billing)
  and account page. Track the provider and applicable subscription or order reference on each purchase.
  Resolve checkout, webhook, renewal, cancellation, resumption, provisioning and Pro key validation
  against the relevant purchase. Replace assumptions about the newest purchase or first active
  subscription. Keep event deduplication and per-customer locking. Account for existing purchase records
  before enabling the new flow. Flag ambiguous matches instead of guessing.

  **Verify** a customer with monthly Cloud and lifetime self-hosted Pro can manage both. Exercise
  Paddle and Polar, duplicate and out-of-order events, and cancellation of each product independently.
  Extend the [Cloud purchase test](e2e/src/api/website/cloud-purchase.test.ts) and
  [Pro key tests](apps/website/tests/e2e/api/pro-key.test.ts).

## Account deletion

- [x] **03. Make the existing deletion operation usable by the website.**

  Move the existing admin deletion contract into [instance-contract](packages/instance-contract/src/account-admin.ts)
  and expose a minimal authenticated status lookup by operation ID. Reuse the
  [account lifecycle service](kernel/backend/src/modules/accounts/lifecycle/service.ts) and its job.
  An accepted request revokes access immediately. Data removal runs asynchronously without a recovery
  period. Preserve the information needed for retries until cleanup succeeds, then scrub personal
  metadata, linked identities and storage paths from completed operations, including earlier resets.

  **Verify** repeat requests and interrupted jobs converge on one deletion. Check session and token
  revocation, managed files, imports, generated backups and database cleanup. Only an authorized
  caller can read status. A queued job must never be reported as completed.

- [x] **04. Add self-service deletion and the account settings entry point.** Depends on 01 and 03.

  Add **Settings → Account → Delete account** on all platforms. Explain the scope, offer an export
  before confirmation, and require fresh authentication compatible with the user's sign-in method.
  On self-hosted instances, derive the target from the signed-in account. Reject demo, impersonated
  and stale sessions. Clear that account's local credentials, drafts, queued uploads and device state
  on acceptance. Keep self-service available without an administrator opt-out.

  On Cloud, route the user to the website flow in 05. Enforce the restriction in the backend on every
  self-service deletion path. Keep the authenticated admin operation available to the website. Ship
  the Cloud entry point together with the working website flow.

  **Verify** direct requests cannot bypass Cloud billing coordination or target another user. Deleting
  a self-hosted account leaves the instance, other accounts and its Pro key intact.

- [x] **05. Coordinate Cloud deletion on the website.** Depends on 01–03. Test together with 04.

  Provide a public `ryot.io/delete-account` page usable without the app. Direct self-hosted users to
  their own instance. For Cloud, authenticate the customer again and resolve the linked account from
  `customer.ryotUserId`, including after a subscription lapses. Check that an app-initiated request
  matches the authenticated website account. Never trust a user ID supplied by the browser.

  1. Display the affected Cloud account, cancellation consequences and any retained data. Obtain
     explicit confirmation. Record the request durably and block reactivation by old billing events.
  2. Revoke Cloud access promptly, cancel only the linked recurring Cloud subscription and start
     deletion through the [website admin client](apps/website/app/server/instance-admin.server.ts).
     Keep billing credentials and the admin token on the server.
  3. Save the operation ID and check completion. Resume incomplete steps after failures. Clear
     `customer.ryotUserId` only after confirmed deletion and only if it still points to that account.
  4. Preserve unrelated purchases and their required login. Remove unnecessary Cloud-only identity
     and support data. Document retention for billing records and backup expiry.

  **Verify** wrong-account sign-in, inactive subscriptions, provider failures, a restart between steps,
  late webhooks and a fresh Cloud purchase after deletion. The user must be able to finish without
  reopening the app. Check the flows against [Apple's guidance](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)
  and [Google's in-app and web requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en).

### Account deletion verification

Local validation passed with `bun run check` and root-level `bun turbo check` and `bun turbo test`
filtered to instance-contract, contract, kernel-messages, kernel-backend, kernel-client, website
and e2e. The following focused runs passed.

- **03** — `bun turbo test:integration --filter=@ryot-io/kernel-backend` passed all 1,840 tests.
  Pending status, immediate revocation, operation reuse and cleanup of prior resets are covered.
- **03–04** — `bun turbo --filter=@ryot-io/e2e test:e2e -- src/api/kernel/backups/lifecycle.test.ts`
  passed all three tests, including access isolation and authenticated deletion status.
- **04–05** — `bun turbo --filter=@ryot-io/e2e test:e2e -- src/api/website/cloud-purchase.test.ts`
  passed all five tests. Coverage includes account mismatch, expired plans, a provider outage,
  restart, late events, a separate Pro purchase and a new Cloud purchase.
- **05** — `bun turbo --filter=@ryot-io/website test:e2e -- tests/e2e/browser/account.test.ts tests/e2e/api/billing.test.ts tests/e2e/api/pro-key.test.ts`
  passed all 13 tests with isolated services.

Before release, verify item 01 on Cloud, rehearse on signed devices, and verify the operational
targets of 24 hours for live deletion and 30 days for disaster recovery backup expiry before
publishing those times. Confirm statutory billing retention periods. The completion email covers
live data. Refunds continue under the existing terms.

## Privacy and telemetry

- [x] **06. Add privacy information and consent controls.**

  Publish a privacy policy on the website and link it before sign-in and in Settings. Explain Cloud
  and self-hosted responsibilities, storage and retention, health and location data, uploads, external
  services, AI, voluntary reports and account deletion. Update the [website terms](apps/website/app/routes/terms.tsx)
  and [telemetry documentation](apps/docs/src/content/docs/self-hosting/telemetry.md) to match.

  Ask for optional usage analytics consent on web and mobile before collection. Show the recipient
  and a readable list of metrics. Allow withdrawal, discard pending contributions and ask again
  when the destination changes. `DISABLE_TELEMETRY=true` suppresses the prompt, collection and delivery.
  Keep country selection optional. Keep Ryo and plugin permissions independent.

  **Verify** no collection before consent, after refusal or withdrawal, or when disabled. Check
  multiple accounts, server changes and a custom Umami destination. All features work after refusal.

- [x] **07. Calculate application metrics on each instance.** Depends on 01 and 06.

  Replace [direct client tracking](kernel/client/src/modules/analytics/provider.tsx) with a limited
  set of authenticated usage signals. Count each consenting account locally across its devices.
  Report aggregate retention and usage without building individual user journeys.
  Document the activity definition, UTC reporting days and calendar months. Discard individual
  tracking state when no longer needed for the chosen reporting windows or when the account is deleted.

  | Metric | What the instance reports |
  | --- | --- |
  | Active users | Daily distinct accounts and each account's first activity in the month |
  | Active self-hosted installations | One contribution per active day and one on the first active day of the month |
  | Feature adoption | Counts of approved actions and distinct participating accounts |
  | Plugin popularity | Shipped plugin usage and grouped private plugin counts |
  | Imports and integrations | Counts for recognized sources and providers |
  | Retention | Eligible and returning counts for days 1, 7, 30 and 90, plus cross-platform usage |
  | Versions and platforms | Client and server releases, platform and deployment totals |
  | Country | Counts by voluntarily selected country, with no IP or GPS inference |

  Use the shipped catalog to constrain plugin dimensions. Exclude arbitrary plugin strings, raw
  routes, hostnames, referrers, account and persistent installation identifiers, tracked content,
  health records and conversations. Review small groups and sensitive categories before export.

  **Verify** an account active on iOS and web counts once in the daily total and once on each
  platform. Test month boundaries, consent changes and weighted cohort rates. Two separate Ryot
  accounts count separately. Summing daily active users does not give monthly active users.

- [x] **08. Deliver daily totals directly to Umami.** Depends on 07.

  Move recipient configuration to the backend and preserve custom Umami destinations. Use a separate
  Umami website for app statistics. Submit numeric properties with the reporting timestamp in one
  best-effort daily run. Log failures without sensitive payloads and discard failed submissions.
  Skip retries, a deduplication database, a website relay and a custom analytics dashboard.
  Restrict the [website tracker](apps/website/app/root.tsx) to public marketing pages.

  **Verify** with disposable Umami and PostgreSQL. Inspect **Events → Properties → Sum**, timezone
  boundaries, partial batch failure and the absence of automatic resends. Compute retention from
  summed returners divided by summed eligible users. A local Umami 3.5.1 test summed 3 and 1,000
  correctly but counted a repeated 23 as 46. Some data loss is acceptable. Revisit retries only if
  [Umami adds event idempotency](https://github.com/umami-software/umami/issues/4923).

### Privacy and telemetry verification

- **06** — Single-account totals are allowed after explicit consent. The choice is scoped to
  the account, server and Umami recipient. Docker uses the existing app website, separate from
  marketing. Custom installations use `UMAMI_HOST_URL` and `UMAMI_WEBSITE_ID`. See the
  [telemetry guide](apps/docs/src/content/docs/self-hosting/telemetry.md) and
  [privacy policy](apps/website/app/routes/privacy.tsx).
- **07** — Every active UTC day starts a cohort. For each interval, divide summed returners
  by summed eligible accounts. Unit tests cover multiple devices and accounts, monthly boundaries,
  exact return days, private plugins and unknown services.
- **08** — Disposable Umami 3.5.1 and PostgreSQL 18 accepted two `daily-activity` events at
  midnight UTC with a blank session country. The numeric property API behind Properties → Sum
  returned 1,003 for 3 and 1,000. Umami can return HTTP 200 for filtered traffic, so delivery
  also checks the collection receipt. Use the `daily-` event names to distinguish these totals
  from earlier app events.

`bun run check` passed. Root-level `bun turbo test` filtered to contract, kernel-messages,
kernel-client, kernel-backend, docs, website and e2e passed. The following runs also passed.

- `bun turbo test:integration --filter=@ryot-io/kernel-backend` passed all 1,841 tests.
  Coverage includes account isolation, refusal, withdrawal, recipient changes, disabled
  collection and no automatic resends after partial failure.
- `bun turbo --filter=@ryot-io/e2e test:e2e -- src/browser/usage.test.ts src/browser/auth.test.ts`
  passed both tests, including the sign-in link, custom recipient, refusal, opt-in and withdrawal.
- `bun turbo --filter=@ryot-io/website test:e2e -- tests/e2e/browser/account.test.ts`
  passed all three tests, including public access to the policy and deletion instructions.

Before publishing, confirm operational retention for Ryot analytics, Cloud recovery copies
and billing records. Verify the consent flow on signed devices and check production Umami
receipt handling after deployment. Local verification used disposable services and browser
viewports.

## Ryo

- [x] **09. Ask before sharing information with the configured AI service.**

  Use the [effective configuration](kernel/backend/src/modules/assistant/provider-configuration.ts)
  to show the destination, model and who configured it. Explain that messages, history and relevant
  tool results can be sent or forwarded. An API protocol cannot identify the operator. Keep the
  existing configuration fields. Apply the same consent flow to personal keys, instance defaults,
  local services and gateways on web and mobile.

  Bind consent to the account, destination, protocol, model and configuration source. Recheck it in
  the backend before transmission, including retries, summaries and resumed conversations. Pause on
  changes or revocation. Warn before sending old history to a new destination. Confirm screenshot
  sharing separately. Clear the saved key on destination changes unless a replacement is supplied.

  **Verify** that a queued turn cannot send data after a configuration change. Test model-only
  changes, removing an override, switching to a keyless endpoint, denied screenshots and revocation.
  See [Apple's privacy guidance](https://developer.apple.com/app-store/review/guidelines/#privacy).

- [x] **10. Add in-app reporting and moderation for Ryo.**

  Add **Report response** with a reason, optional explanation and optional editable excerpt.
  Preview exactly what will be submitted. Send only after confirmation, including for self-hosted
  users without a website login. Store reports in a dedicated website table and review them under
  the existing admin authentication. Rate-limit submissions, restrict access, and use reviewed cases
  to improve harmful-content safeguards.

  **Verify** a reason alone is enough for an anonymous report. Omit contact details, account and
  installation identifiers, conversation history, screenshots, keys and custom endpoint or model
  strings. Keep report bodies out of logs. Purge
  submitted content after 90 days and retain only aggregate statistics. Cover abuse handling and
  access control. See [Google Play's AI policy](https://support.google.com/googleplay/android-developer/answer/13985936?hl=en).

### Ryo verification

- **09** — Consent follows the account and effective AI configuration. A separate screenshot
  grant lasts for one conversation. Revocation interrupts affected work, preserves the transcript
  and requires an explicit resend. Changing the destination clears the saved key unless replaced.
  See [Ryo](apps/docs/src/content/docs/concepts/ryo.mdx).
- **10** — Reports go directly to ryot.io without credentials or a referrer. The website sees the
  device IP and may receive a browser origin. The report includes only the reason and optional
  text the person previews. The [moderation runbook](apps/website/README.md#ryo-reports) covers
  access, abuse limits, safeguard updates and the 90-day purge.

`bun run check` passed. Root-level `bun turbo check` and `bun turbo test` passed with filters for
contract, kernel-messages, kernel-backend, kernel-client, server, docs, website and e2e.

- `bun turbo test:integration --filter=@ryot-io/kernel-backend` passed all 1,843 tests.
- `bun turbo --filter=@ryot-io/e2e test:e2e -- src/browser/assistant.test.ts src/browser/plugin-draft-capture.test.ts src/browser/plugin-draft-preview.test.ts`
  passed all eight tests, including screenshot denial and reuse, report preview and withdrawal.
- `bun turbo --filter=@ryot-io/website test:e2e -- tests/e2e/api/reports.test.ts` passed the anonymous
  reporting, access control, rate limiting, review and expiration test.

Local browser tests used a disposable AI provider and intercepted the report request. Website tests
used isolated PostgreSQL. Before rollout, deploy the website endpoint, verify trusted proxy settings
and body logging exclusions, and rehearse consent, withdrawal and reporting on signed devices.

## Plugin permissions and native fallbacks

- [x] **11. Declare client capabilities and review new access.**

  Extend the [plugin manifest](packages/contract/src/modules/plugins/manifest.ts), client contract,
  SDK and [activation review](kernel/backend/src/modules/plugins/README.md#authority). Cover haptics,
  scheduled alerts, keeping the screen awake, Live Activities and file sharing. Apply the same rules
  to shipped, third-party and Ryo-generated plugins. Update shipped manifests, templates and author
  documentation together. Keep arbitrary React rendering and existing protocol version constants.

  **Verify** new installs show requested access and upgrades highlight newly requested capabilities.
  Include CLI, Ryo, restore, system activation and draft previews. None of these paths grants device
  access simply because the code was installed.

- [x] **12. Enforce permission and isolation in the host.** Depends on 11.

  Ask for sensitive access when needed and allow individual revocation in Settings. Scope device
  grants to the server, account, plugin installation and device. Enforce declarations, user approval,
  platform availability and OS permissions in the [page host](kernel/client/src/modules/pages/runtime/page-document-host.tsx)
  and capability handlers. Cover file export, haptics and Live Activities even where dispatch differs.
  End affected activities, alerts and awake requests on revocation.

  Deny privileged requests from shared Home and Analytics frames, mixed plugin dependencies and
  unapproved previews. The [composition model](kernel/backend/src/modules/pages/preparation/README.md)
  gives contributors a shared JavaScript environment. A claimed plugin ID cannot establish the caller.
  Keep authorized rendering, queries, actions and navigation working. Separately review what data
  each plugin can see before code runs, including shared frames, and require explicit consent for
  sharing data under [Apple 4.7.3](https://developer.apple.com/app-store/review/guidelines/#third-party-software).

  **Verify** a second contributor cannot borrow Fitness permissions. Test undeclared calls, revoked
  grants, account switching, stale frames, reinstall and denied OS permissions. A user grant alone
  cannot enable a capability awaiting Apple's permission.

- [x] **13. Keep plugins useful when the device denies access.** Depends on 12.

  Return consistent denied and unsupported outcomes through the SDK. First-party flows must remain
  usable. Third-party plugins can explain when a feature is unavailable. Handle missing haptics,
  default screen sleep, in-app timers, unavailable Live Activities and alternative export paths.

  **Verify** on Android and iOS with every optional capability disabled. From **Next workout** on
  Home, open the dedicated [workout editor](plugins/fitness/client/workout-editor), start a rest timer,
  background and reopen the app, resume and save. Verify persisted deadlines, no repeated prompts,
  and no stale notifications. Also exercise permitted features on physical devices, including the
  [iOS Live Activities checks](kernel/client/README.md#ios-live-activities).

## Media and moderation

- [x] **14. Separate adult visual content from explicit audio in Media.**

  Replace the overloaded [Media setting and classification](plugins/media/manifest/plugin.ts) with
  distinctions for restricted sexual content, explicit language and unknown metadata. Update provider
  mappings, imports and discovery queries. Use one policy for both store builds. Preserve web
  preferences and saved data. Keep domain rules in Media and pass platform restrictions generically.

  **Verify** an adult movie saved on web appears on mobile as **Restricted movie** with watch date,
  editable progress and rating, and a removal action. Suppress original title, artwork, descriptions,
  reviews, recommendations and outbound links. An explicit-language song or podcast can keep safe
  metadata and an explicit label, subject to age controls. Test search, library, direct links, Home,
  cached images, notifications, missing classifications and returning to web.

  Media marks titles with `sexualContent` (restricted) and `explicitLanguage` (label only); unknown
  classifications show. Native builds send the `x-ryot-content-restriction` header and the server
  restricts entities through each manifest's generic `restriction` declaration. Covered by the
  [restricted media test](e2e/src/browser/media-restricted.test.ts).

  **Release verification** remains pending on signed iOS and Android builds.

- [x] **15. Provide content reporting and blocking.**

  Map the surfaces where plugin content can be shared. Add filtering, reporting, blocking of abusive
  users where applicable, and a process for reviewing and acting on reports. Keep reports voluntary
  and show the recipient and submitted content. Review private installations separately from public
  content. Keep the plugin age decision below distinct from Media classification.

  **Verify** a report can be submitted from the affected surface, reviewed and resolved. Confirm
  blocked content stays hidden on subsequent visits. Check [Apple 4.7.1](https://developer.apple.com/app-store/review/guidelines/#third-party-software)
  and [Google Play's content policy](https://support.google.com/googleplay/android-developer/answer/9878810?hl=en).

  Users hide shared titles from themselves and report titles or administrator-installed plugins to the
  server administrator, who reviews them under **Instance Admin → Reports**. Hiding a reported title
  applies to everyone. Private plugins get hide and uninstall only. Accounts can't message, comment or
  share with each other, so there is no one to block. The surface map and store-policy notes are in
  the [content reports README](kernel/backend/src/modules/content-reports/README.md). Covered by the
  [content reports test](e2e/src/browser/content-reports.test.ts).

  **Release verification** remains pending on signed iOS and Android builds and on Cloud, where the
  Ryot team reviews reports.

## Deletion, support and moderation follow-up

- [x] **19. Recover interrupted Cloud deletion.** Reconcile unknown operations by original user ID,
  unlink only on confirmed completion and deliver the confirmation separately. Exercise recovery
  and rejected email delivery in [Cloud purchase tests](e2e/src/api/website/cloud-purchase.test.ts).
- [x] **20. Clear local data after remote deletion.** Check the signed proof after reconnecting.
  Preserve drafts on authentication or network failures and leave other accounts intact.
- [x] **21. Restrict saved media across surfaces.** Verify hidden titles, administrator reports,
  numeric ratings and preservation of written reviews in the [report](e2e/src/browser/content-reports.test.ts)
  and [media](e2e/src/browser/media-restricted.test.ts) browser tests.
- [x] **22. Expire resolved and dismissed content reports** after 90 days on Cloud and self-hosted
  servers. Preserve aggregate counts and keep the [privacy policy](apps/website/app/routes/privacy.tsx)
  aligned with retention.
- [x] **23. Separate support retention from billing.** Classify tickets by product, expire conversations
  90 days after closure and remove Cloud correspondence on deletion. See the [website runbook](apps/website/README.md).
- [ ] **24. Complete store disclosures and moderation procedures.** Confirm Google Play closed
  testing eligibility and health declarations, listing disclaimers, Cloud escalation contacts,
  response targets and plugin removal procedures. Verify the deployed Cloud setting under item 01.

## Local builds and review

- [ ] **16. Add local build checks and release versioning.**

  Add a local preflight under [client tooling](kernel/client/tooling). Check Xcode, iOS SDK, Java,
  the [configured Android SDK](kernel/client/android/variables.gradle), Gradle and signing prerequisites.
  Resolve the missing Android SDK on the build Mac. Require HTTPS for production native server
  connections. Set `RYOT_VERSION` to the exact release tag and derive the public app versions from it.
  Use increasing build numbers per platform. Match the Live Activities extension to its containing app.

  **Verify** a missing tool, bad release tag or inconsistent version gives an actionable failure.
  Test Cloud and self-hosted onboarding, stored insecure URLs and server compatibility checks.
  [Settings](kernel/client/src/modules/settings/about-versions.tsx) must still show client and server
  versions independently.

- [ ] **17. Produce signed artifacts on the Mac.** Depends on 16.

  Provide local Android and iOS commands that build the client, sync Capacitor, apply release
  settings and sign with credentials kept outside the repository. Document the commands and output
  locations in the [native build guide](kernel/client/README.md#native-builds). Leave upload and
  submission manual. No GitHub Actions workflow.

  **Verify** a signed Android App Bundle and an iOS archive with a distribution export when signing
  is available. Inspect signatures, public identifiers, icons, versions and extension packaging.
  Record any outstanding Apple Developer Program enrollment or signing prerequisites separately.

- [ ] **18. Rehearse review on both platforms.** Depends on the applicable items and decisions.

  Prepare disposable, ordinary reviewer accounts with sample data and access to Pro features. Avoid
  the restricted demo login. Exercise install, upgrade, sign-in, server switching, consent withdrawal,
  plugin installation and denial, media restrictions, reporting and account deletion. Verify the
  shipped permissions, privacy manifest, privacy disclosures, age ratings and health declarations
  against the actual builds. Document review steps and any unavailable features per platform.

  **Verify** a reviewer can complete the flows on a clean device without developer tooling. Record
  the release tag, build numbers, devices, OS versions, results and outstanding blockers. Keep
  credentials out of the repository. This plan ends before a store submission.

## Release decisions

These decisions affect what can ship. They do not block the independent work above.

| Decision | Evidence needed before release |
| --- | --- |
| iOS native plugin capabilities | Record Apple's response on [4.7.2](https://developer.apple.com/app-store/review/guidelines/#third-party-software). Enable only permitted capabilities in the iOS store build and verify the rest fall back safely. |
| Shared plugin consent | Ask Apple about group consent for named plugins sharing a JavaScript environment under [4.7.3](https://developer.apple.com/app-store/review/guidelines/#third-party-software). |
| Plugin index and universal links | Resolve [4.7.4](https://developer.apple.com/app-store/review/guidelines/#third-party-software) for private and self-hosted plugins with Apple. Avoid publishing private catalogs while awaiting guidance. |
| Plugin age restrictions | Decide how plugins declare ratings and how access is limited for underage users under [4.7.5](https://developer.apple.com/app-store/review/guidelines/#third-party-software). Include private and generated plugins. |
| Mobile payments | Map Cloud and Pro purchases, unlocks and links against [Apple 3.1](https://developer.apple.com/app-store/review/guidelines/#business) and [Google Play payments](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en). Decide whether either store needs in-app billing. |
| Cloud sign-in | Check the primary login options actually offered in the app against [Apple 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services). Decide whether to add Sign in with Apple. |

## Implementation handoff

For each change, update the relevant documentation, translations and release notes. Follow the
[repository workflow](AGENTS.md#workflow) for affected package checks, focused tests, cleanup and
final validation. Record the commands and outcomes with the work item. Use isolated payment,
telemetry and AI test services for destructive or data-sharing scenarios.
