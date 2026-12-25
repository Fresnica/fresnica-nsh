# Fresnica SEP-60 discovery candidate

The in-app browser publishes a document-scoped provider for draft SEP-0060
(0.1.0) alongside the existing `window.fresnica`, Freighter compatibility
globals, and legacy message protocol. See the [SEP-60 proposal](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0060.md)
and [SEP-43 proposal](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md).
Wallet identity `com.fresnica.app` equals the existing `nsh.json` application
ID. The configured FEX host is under fresnica.com. Publish this stable
identity when registering the static wallet module; it is self-attested
discovery metadata, not authentication or permission.

A top-level HTTPS document with the existing native bridge listens for
SEP-60 requests, creates one cryptographic UUID for that document, and
announces the same immutable provider/info/detail. The icon reuses the
existing 108×108 Fresnica PNG asset. Discovery calls no wallet methods,
does not reveal an address, and does not authorize a dApp.

The provider translates SEP-43 methods to the existing native approval
path: getAddress uses REQUEST_ACCESS (the existing origin/account/network
policy); getNetwork uses REQUEST_NETWORK_DETAILS; signTransaction returns
signed XDR only; signMessage asks the existing wire protocol for hex via
the supported API-version <4 encoding. Unicode is passed unchanged and
the existing Freighter session policy rejects disallowed control characters,
invalid UTF-16, and other unsupported input. No submitted transaction,
new native permissions, signing implementation, or authorization bypass.
The bridge's protocol-1 authorization-entry contract is not advertised as
working: signAuthEntry rejects explicitly, and submit/submitUrl are
rejected. SEP-43 client opt-in and error mapping do not make a native proof
available. A dropped/expired scoped request rejects after 125 seconds; no
automatic retry. Legacy methods and numeric request IDs remain unchanged.
The native document/URL/account proof and review gate must remain authoritative.
The current native trustworthy origin/document provenance release blocker
is not resolved by JavaScript or these tests.

## dApp integration

Wallets Kit V3 at `a54ac80e15dcbabee48104b2295ea2bf210550a2` must opt into
`sep60: { enabled: true }`. The default is disabled. An opt-in dynamic-only
configuration (`modules: []`) discovers `com.fresnica.app` without a static
Fresnica module. Other supported static modules can still be registered.

The separate, previously drafted FresnicaModule used product ID `fresnica`.
If both that draft and SEP-60 are enabled, an app needs
`sep60: { enabled: true, extraRdnsMap: { "com.fresnica.app": "fresnica" } }`
or a migration of the static module's product ID to `com.fresnica.app`.
Latest Kit prefers the known static module when identities match (even if it
is unavailable), so discovery-only tests should use dynamic-only mode until
native-proof gates are present. The old Freighter shim remains for backward
compatibility. An unpatched legacy Varial module may also detect that shim;
the separate Kit patch suppresses that misidentification. We do not spoof
another wallet's reverse-DNS identifier or alter third-party pages.

Blend currently uses a V2 Wallets Kit and cannot automatically discover
SEP-60 through the current picker; dApp upgrades/adoption remain necessary.
This candidate does not replace the separately drafted upstream FresnicaModule.

## Repeatable offline verification

Use a disposable checkout of NSH containing this patch and an independently
built Kit checkout at the above commit with the existing FresnicaModule patch.
The test runner uses that checkout's existing TypeScript and jsdom packages:
`WALLETS_KIT_CHECKOUT=/absolute/path/to/kit node --test scripts/verify_sep60_bridge.mjs`.
No new NSH production dependency is needed. The test script exercises generated
injection JS, the actual original Freighter session policy, and the actual
Kit dynamic discovery/legacy dedup behavior. The native proof and approval
are simulated; synthetic signatures are not real signatures. Device/WebView
origin and document proof, actual native user approval/decline, real chain
signatures and iOS remain unverified. No APK, release, upstream push or chain
transaction is part of this candidate.
