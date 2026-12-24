# Stage 5 — dApp runtime boundary, directory and external request ingress

Reference original Fresnica Mobile exact
`dd4227b7641b6c8bc65d12249512f40da3bcc704`; parent Stage 4
`507df2f3f855900c73540b588266db2a720b2ef6`.

## D01, D02–D04, D06–D08: platform boundary and actual behavior

**P1 release blocker remains.** NSH 0.10.1's generated native event
`onMessage(e: { data: string })` is not proof of sender identity. The
platform source and current official main source were inspected independently:

- [Official Android WebBox.java](https://raw.githubusercontent.com/longbridge/nsh/main/crates/nsh-platform-android/java/com/longbridge/nsh/WebBox.java):
  attachment still installs a JavaScript interface and forwarding supplies
  only the string data. Navigation's main-frame check isn't message provenance.
- [Official iOS web.rs](https://raw.githubusercontent.com/longbridge/nsh/main/crates/nsh-platform-ios/src/web.rs):
  the script handler reads body and forwards data, without frame security
  origin, document identity or the corresponding one-shot reply channel.
- [Official current WebView API docs](https://github.com/longbridge/nsh/blob/main/website/docs/web-view-and-video.md):
  current application message callback continues to receive data only.

These latest-source observations were checked 2026-12-24, and are not a
claim of an installed newer runtime. The upstream implementation and native
acceptance plan is in [TRUSTED_WEBVIEW_CONTRACT.md](TRUSTED_WEBVIEW_CONTRACT.md).
No URL comparison, JavaScript token, JS-origin field, claimed frame flag,
or current WebView pointer can replace that native proof.

The real browser's message entrance now admits only a trusted native
transport's verified current document lease. The implementation for the
installed runtime is intentionally unavailable. Raw WebView messages
cannot open a review, return a wallet address/account/network details,
persist dApp authorization, create a signature, track an asset or deliver
OS notifications. No injected reply is sent to whichever page happens to
be active. Ordinary HTTPS browsing, native navigation and cosmetic sampled
appearance remain available. Old document/session callbacks are retired
on reload, navigation, renderer failure, selection/network/node changes,
lock/background, revoke and view teardown.

Original notification policy uses remembered exact connection authorization
as eligibility, not reusable notification approval. Individual requests
must have a current native reply lease and shared native monotonic clock
with no more than five seconds to decide/deliver; denial/expiry and session
retirement cannot produce delivery. Actual OS delivery is still blocked
until the native platform clock/delivery contract and provenance exist.
Connection consent is additionally bound to strict HTTPS origin, network,
immutable wallet storage name, current exact public wallet address and
scopes. Legacy name-only grants do not authorize a new identity; explicit
re-consent is required after native proof is available.

Original D08 classic asset flow (`createDappAssetRequest.ts`) validates
code, issuer, exact account/network/signer and an optional SAC-derived
contract alias, then reviews a prepared change-trust before explicit
passphrase authorization and journaled submit. Original contract-only flow
(`createDappContractTracking.ts`) requires current account/network/contract
identity and a reviewed tracking request. Both require native trusted
sender and document-bound response. The existing wallet's standalone
Manage Assets/tracking and journaled Trustline operations are retained,
not exposed through the untrusted browser. A future native bridge must
wire the original reviewed asset adapter; old browser requests may not
mutate wallet state. Android/iOS edge navigation and background appearance
still require actual device verification.

## SEP-60 Wallets Kit discovery

The user-reviewed exact candidate patch (SHA256
`4e2438a1cf5680368b8950a4b33f9279c7084892e9a9e1a5c82f22e52d263a3f`)
is included. See [SEP60_DISCOVERY.md](SEP60_DISCOVERY.md) for opt-in,
independent `com.fresnica.app` identity, document UUID, deduplication and
legacy static module mapping. No native data is read merely to announce
the wallet. Independently rerun Wallets Kit V3 exact
`a54ac80e15dcbabee48104b2295ea2bf210550a2` + jsdom synthetic compatibility
suite: **7/7 passed**. This proves discovery and mocked protocol behavior,
not signed native responses. A missing native proof remains fail-closed.
No new upstream implementation was submitted, no provider spoofing.

WalletConnect is separately enabled by the user's earlier decision and
keeps its own exact session/relay authorization. Real relay acceptance
still requires the Fresnica-owned Reown project ID; no invented project ID,
network session or real signed/broadcast transaction was used.

## L01–L06 external request ingress

Original `requestUri.ts:134` explicitly returns unsupported for
`web+stellar:tx`; its parser unit test and deep-link routing test assert
unsupported. Audit L04 observed a positive NSH parse and dead
`pendingDeepLinkTx` signal, not an original signing capability. This stage
corrects the audit interpretation: explicit unsupported, no dead pending,
no broadened signing or broadcasting. Existing dApp/WC transaction
review contracts remain independent from URI ingress.

SEP-7 pay assets/network/memo rules were completed in Stage 1 and Receive
Stage 4. Original request payer resolution is sequential and explicit;
exact candidate protected signer, canonical asset, actual ledger balance,
reserve/fee and network eligibility are read before presenting candidates
and freshly rechecked before selection. An alternate-account suitability
read cannot repaint the selected account. Accepted form prefill is one-shot,
bound to chosen account/network/active deadline; current balance and
normal transaction review remain required. Lock-deferred ingress carries
an exact scope and bounded lifetime and cannot silently redirect after
account/network/node changes. Real camera permission return and native
photo picker behavior remain device tests, not inferred from synthetic
deep-link regression.

## D05 and D09: directory, recent and public media

Recent records are per network, canonical HTTPS origin, limit 10; recording
occurs only on successfully loaded matching document. Favorites are keyed
by validated listing ID and canonical origin; old URL-only favorites are
retained as unreviewed sites, not inferred to be a newly matching listing.
Original catalog validation and scope-specific cache helpers are reused.
The cache preserves full validated directory and featured snapshot,
retires late network generations (including A→B→A), and validates details
against the exact listing/origin. The existing UI lacks the original
dedicated featured recommendation area and complete detail action buttons;
these are not claimed visually identical. Removal of the fabricated
offline curated fallback means unavailable remains unavailable. Public
icons use the original constrained SVG validator, HTTPS/public DNS checks,
bounded raster cache and request scope; actual platform SVG rendering and
real remote retrieval remain device acceptance.

### S21 original and companion linked fixture

Original exact `docs/behavior-specs/s21-dapp-local-notifications.md`
sets a single Android elapsed-realtime budget ≤5 seconds; explicit,
one-time notification consent is separate from saved connection permission.
Neither the notification owner nor the present unavailable runtime adapter
requests Android OS permission. Future native posting must synchronously
recheck that exact deadline, resumed foreground/focus, OS notification
permission from App Info, origin attribution, lock-screen privacy and ten
second rate limit. No OS posting/permission prompt is simulated as passed.
No equivalent iOS native clock/posting is available. Reload/navigation
retires signature and notification requests together, but each individual
deadline is independent.

The offline regression fixture copies the real companion Stellar Demo
PR23 `demo-dapp/src/wallet/notification.ts` at exact
`4e13c7c63a60c531713e3311680da029dda7412f`, Git blob
`27b81f9211042e8ede396757595ac985931ebcd2`. Only a TypeScript reference directive to test-only browser types is
added; the sender body is unchanged. It is used only in synthetic tests. The linked test exercises the session parser, one-time approval,
shared sender/owner clock, duplicates, expiry independent of signature
review, and old document retirement. Native show and document lease are
mocked; production WebView provenance and native notification posting
are still P1 blockers. The real injected sender clock is not present on
current NSH and the protocol remains unavailable in the actual browser.

## Verification of this source revision

- NSH 0.10.1 managed local wrapper native/TypeScript check passed.
- Complete offline NSH suite: **422/422 passed**, 0 failed. Includes
  actual Demo sender, linked owner timing, native payer/grant/catalog,
  deep-link form and directory/browser entry regressions.
- Three-language audit: reference 1,861 entries, application 891 entries
  per locale, zero violations; staged Git whitespace check passed.
- Separate real Wallets Kit V3/Mock Provider compatibility: 7/7 passed
  against exact revision identified above, not live provider permission.
- Physical-device/native WebView origin/document/notification proof,
  actual Android 35/36 gestures and camera permission, iOS, live relay,
  and blockchain signing/submission were not executed in this phase.
