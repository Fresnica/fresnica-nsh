# Stage 4 — account/data surfaces and market activity parity

Reference: original Fresnica Mobile exact commit
`dd4227b7641b6c8bc65d12249512f40da3bcc704`, parent stage 3
`4f2ef1e71c5fb047124205e75f4e8b480c2446ff`. This stage is review-only until
the user merges its stacked PR. Runtime chain writes, production builds and
device installation were not performed.

## Exact rule ports and platform adapters

* **Accounts (A01–A10).** Stable immutable stored-name/address identity,
  one selected visible account per network, deterministic persisted ordering,
  hidden account inspection independent of the selected account, no hiding the
  last visible account, native deletion protection, selection fallback and
  scoped refresh when deriving/hiding/deleting. Legacy saved-name selection
  is resolved against the original network's wallet inventory, not a new
  arbitrary current account. The underlying native inventory is global for
  classic accounts; network-specific defaults remain separate.
* **Home and valuation (H01–H10).** A single foreground quote owner follows
  the original `useXlmQuote` policy (60-second refresh, 5-minute quote TTL,
  cancel/clear on background, network unavailability, currency changes and
  generation retirement); Home, native-asset detail and Send only display
  mainnet valuation. Original AccountAvatarPort reused without direct Image
  networking: native verifies a fixed HTTPS endpoint, validates canonical
  address, rejects redirects/unsafe DNS answers, pins the public socket
  address, bounds image size/dimensions/concurrency and validates the raster.
  Independent 64-entry/1MB scoped disk cache with TTL, opt-in and ordered
  consent-off clearing. Synchronous platform DNS resolution can delay return
  during OS resolution; cancellation prevents subsequent network transfer
  and keeps the limited slot occupied until exit.
* **Receive and Send.** Original `requestUri` and Request product policies
  are reused with NSH network context and current native account snapshot.
  XLM fallback is only an asset choice when issued-asset authority is absent;
  a malformed request never silently falls back to a plain address. Fixed
  and free amounts, exact issuer identity, typed Memo, testnet passphrase,
  public message, pinned 2-decimal fiat conversion and reviewed local QR.
  Audit correction: original Send does not implement fiat entry; it has
  read-only valuation (reference SendMemoReturnStepIntegration test).
  Send's reviewed recipient can save a missing typed contact without
  changing the draft; existing text Memo remains text even when numeric.
  Native typed contact storage canonicalizes ID/hash/return with atomic
  update, while preserving exact Text. Current Send uses scoped fresh balance,
  and native transaction preparation checks actual reserve/fee; the
  original later #355 exact live fee/reserve UI is not claimed complete.
* **Activity (T01–T10).** Native account operation head plus actual Horizon
  cursors, failed operations, bounded automatic anchor-fill/backfill (500
  rows/120 pages), manual continuation, exact network/account/node cache
  partitions and cursor ownership. Original rich mappers/projectors migrated
  from history capabilities, including contract, offer, sponsorship,
  control, failed outcomes, claimable proofs. Detail lookup uses operation ID
  and exact account association, independent of loaded list; effects are
  bounded and validated. Stale cache remains display-only until overlap;
  independent older-page retry, date rollover and filters do not mutate
  shared history. Submission convergence continues to use the actual fresh
  head, not merged historical cache as proof.
* **Markets and Claimable (M01–M09/C01–C08).** Complete native paginated
  open offers and pending claimables, node-scoped durable cache with true
  fetched time, ever-seen discovery scoped to account/network, original order
  text/asset/direction filters, explicit cached/error states and exact offer
  economic identity rechecked on cancel. Claimable uses original conservative
  predicate/clock policy, refreshing display every 30 seconds; modified
  ledger timestamp is not creation proof for relative predicates. User spam
  override scoped by network/account/balance ID. Exact current role, id,
  predicate and amount are reviewed/revalidated before signing; Activity and
  Home share the same read model. Home routes to the dedicated unified
  Claimable review; LP withdrawal now shares the transaction authorization
  gate. Soroban/SEP-53 retained in their independent tools entry, not mixed
  into the primary orders list.

## Verification and limits

The stage adds synthetic native HTTP/page/cache fixtures, original rule
regressions and headless UI tests. No real payments, offers, trustlines,
claimable claims or any other live chain writes are permitted during these
tests. Device-visible parity, actual camera/gallery, external avatar
service availability, Mainnet economics on real ledgers, Android/iOS system
authentication, and later stage UI parity remain separate acceptance.

Recorded local validation of the final phase-4 source:
* NSH 0.10.1 offline headless/native suite: **403/403 passed** (JUnit report,
  including real Send paste and Claimable same-ID 30-second wall-clock update).
* Vendored Rust client contacts suite: **10/10 passed**.
* TypeScript, Git staged diff whitespace and three-language validation:
  **passed**. Original locale packs match exact reference, 1,861 entries
  each, no value or key differences. App-specific translation pack remains
  separate. Existing NSH development-mode signal-in-effect warnings remain
  non-blocking; no claim of eliminating them in this stage.
