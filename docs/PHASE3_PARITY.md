# Stage 3 — durable transaction submission and recovery

Reference: original Fresnica Mobile exact commit
`dd4227b7641b6c8bc65d12249512f40da3bcc704`, following stage 2
`2907b4e9fc0ef9c9c884d36260912f860177bbbb`.

## Original rules and ports

- `capabilities/transaction/pendingSubmission.ts` /
  `reconcilePendingSubmissions.ts`: persist exact network, account source,
  hash, economic intent and state before the first broadcast; only a verified
  ledger observation may supersede a weak rejection; unknown observations
  cannot downgrade a terminal outcome.
- `app/transaction/TransactionReconciliationCoordinator.ts`: one in-flight
  reconciliation run per network with one trailing reason. The original
  coordination algorithm is retained; native performs the actual CAS in
  the durable journal rather than maintaining a second JS database.
- `app/readModels/startPostSubmitReadConvergence.ts`: exact hash/account
  subscriptions, 1/2/4/8/16-second intervals, 60-second budget, at most 16
  jobs, runtime/node generation checks, and confirmation only when both
  the exact transaction appears in active history and the latest account
  balance is at or above the transaction's inclusion ledger (or the account
  has authoritative inactive status). A cache hit, SSE update or local
  balance change never proves a particular hash succeeded.
- Intent rules follow the original payment, path payment, trustline,
  claimable and market submission rules. In particular a changed quote
  route, path or destination-minimum does not create a new Swap economic
  intent. Existing offers are identified by offer ID; new offers by
  asset pair; withdrawals by pool ID; claimable by balance ID.

## Native authority

Payment/account creation, Trustline, Offer/Cancel, Swap, claimable and
liquidity-pool withdrawal use one native signed-envelope journal via the
vendored client. Wallet passphrase and system-auth routes converge there.
Fee-Bump claims the outer exact hash and original signed envelope link in the
same durable write before its first POST. Signing-only dApp/SEP-53/Soroban
exports do not create a submission journal or broadcast.

New rows retain unresolved state independent of elapsed time or Horizon
404; an already-recorded exact hash may not be posted again. A same economic
intent remains blocked while the original is unresolved. A distinct intent
can pass only after fresh, network-verified ledger close-time and account
sequence proof that the older signed envelope cannot execute, and that the
new candidate sequence is the exact next sequence. This is a safe additional
native sequence gate; it is not a substitute for original intent matching.
There is no automatic bad-sequence rebuild, re-sign or retry POST.
Signed XDR remains native and is archived away only with strong-inclusion
terminal evidence; the exact hash metadata remains for replay protection.
The public projection limits recent terminal rows, not unresolved claims.

Legacy pre-journal rows cannot be described as pre-broadcast durable claims.
Existing TTL/delete protection behavior is retained. Existing validated
signed envelope and Fee-Bump linkage keep their earlier qualification and
check-only recovery; a legacy hash-only row lacks intent/sequence proof.
Nothing treats 404 alone as a new terminal failure. New rows have a strong
and distinct recovery contract.

`listSubmissionJournal` exposes metadata only.
`listPendingTransactions` remains pending-only for Activity and acceleration.
`reconcilePendingTransaction` verifies exact source/network/hash and node
lease then performs GET and storage CAS, not POST. Hidden accounts remain
eligible for hash recovery; hidden balance/history is not loaded. App
background, lock, offline, node/account change retire old reads, and native
claim admission is scoped to the authorized context.

## Wiring and product behavior

Stage 2's read runtime remains the sole owner. Cold start, foreground,
connectivity recovery, node recovery, manual reads, account effect
notifications and explicit submit outcomes use the same coordinator.
Every ordinary prepared handle is centrally bound to its initiating wallet,
network, node and signing epoch before the UI may invoke native submission.
Old direct Claimable, Trustline and LP forms cannot authorize a stale handle
after a context change. Account revision invalidations refresh the relevant
Home, Activity, asset and market state. Convergence can read a different visible account on the same
verified network without painting that account into the selected account.

A POST response loss displays the original hash with the original status
uncertain / do not repeat message. It is not a success screen or an
invitation to re-sign. Activity derives both pending and terminal state from one native snapshot,
without duplicating a confirmed operation already present in
history. An explicit rejected outcome remains separate from uncertainty.

## Verification scope

Offline tests exercise the real Rust journal and bridge entry points with no
network submission, fake public ledger reads, and actual wallet/state
fixtures with a nonpersistent headless test transport. Coverage includes
synthetic prewrite then lost receipt, reopen and 404 beyond the 60-second
window, exact-hash late inclusion, replay prevention, economic intent
matching, proof-gated different intent, durable write failure, terminal
precedence, Fee-Bump links, hidden wallet recovery, cancellation before
claim, single-flight/trailing coordinator, exact timer schedule, account
and network transition, and history/ledger confirmation.

No APK build or installation, no user wallet access or live chain
transaction, and no actual Android/iOS or real-device verification in
this phase. The native WebView trusted transport blocker remains separate.
