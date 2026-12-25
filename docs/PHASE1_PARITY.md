# Phase 1 — payment intent and app protection boundaries

Original RN source anchor: `luneShaoGM/fresnica@dd4227b7641b6c8bc65d12249512f40da3bcc704`.
NSH starting tree: `53c970a3577ac3ef83e86a22efba745abfceee99`.
No release, device data, or network transaction is part of this patch.

| Original contract | NSH entry point |
| --- | --- |
| New App Passphrase policy and vectors | Exact TS policy/vector copy under `src/core/ref`; original weak/predictable/short-risk checks also enforced by Rust |
| Existing protected accounts share one App Passphrase | Native provisioning/attach/derive and unlock verify the entire protected inventory, independent of selected network |
| Change App Passphrase | All signer envelopes staged and verified before the native storage journal; inventory and identities compared; protected accounts with deferred backup or known unresolved transactions block the change |
| Legacy separate passwords | Explicit all-account recovery: verify all former credentials, finish pending backup/transaction safeguards, then migrate together. No single-account bypass or implicit deletion |
| SEP-7 payment intent | Native strict payment parser + UI route adapts the original request URI rules, scopes to the selected network, requires exact issuer/asset, Memo and amount; no network switch or transaction approval from QR data |
| Swap quote policy | Reuse `src/core/ref/quotePolicy.ts`, native 30s monotonic/wall-clock quote lease, exact scope and route, 500ms debounce, native fresh ledger eligibility and XDR expiry bound |

Storage journal is a write-ahead **roll-forward** protocol: plaintext credentials are not stored; only replacement encrypted envelopes and preimage record hashes are persisted. Journal recovery occurs before subsequent wallet record reads/writes. Native wallet signer identity is checked for each replacement. Rotation atomically retires stale native review handles and rejects late async preparations from a prior protection generation; submission admission and registration are serialized with rotation, so an old review cannot be claimed after commit using a new passphrase or biometric key. Rotation renews enrolled biometric keys against the new envelope; key release checks the actual native slot, including legacy enrollments. Before rotation, a non-secret legacy slot marker is saved for older entries lacking receipts: an interrupted successful rotation is shown as unregistered rather than retaining an invalid key; a failed rotation does not change the old slot. No key is read during passive settings refresh.

Tests use synthetic wallets and local fixtures. No chain submission, live signing, user mnemonic inspection, APK install, real-device or iOS acceptance. Phase 2 data-refresh behavior is separate.
