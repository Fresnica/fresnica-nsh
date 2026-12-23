use std::ffi::OsString;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use fresnica_core::{
    parse_transaction_envelope_xdr, transaction_envelope_has_valid_signature,
    transaction_envelope_xdr, transaction_hash,
};
use fresnica_sdk::{FresnicaSdk, SdkErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use stellar_xdr::{
    AccountId, Memo, MuxedAccount, Operation, OperationBody, Preconditions, PublicKey,
    SequenceNumber, StringM, TimeBounds, TimePoint, Transaction, TransactionEnvelope,
    TransactionExt, TransactionV1Envelope, VecM,
};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::ledger_authorization::{
    load_classic_ledger_authorization_plan, plan_classic_ledger_authorization,
    LedgerAccountAuthorization, LedgerAuthorizationSnapshot,
};
use crate::signing_coordination::{
    review_ledger_authorization, sign_with_ed25519_providers, sign_with_local_ed25519,
    ExternalEd25519SigningProvider,
};
use crate::system_auth::SystemAuthUnlockProvider;
use crate::{HorizonGateway, SubmissionError, WalletRecord, WalletStorage};

pub const STROOPS_PER_XLM: i64 = 10_000_000;
pub const DEFAULT_CLASSIC_TRANSACTION_TIMEOUT_SECONDS: u64 = 5 * 60;
static PENDING_WRITES: Mutex<()> = Mutex::new(());
const MAX_LOCAL_SIGNED_XDR_BYTES: usize = 64 * 1024;
const PENDING_TTL_SECONDS: i64 = 210;
const MAINNET_PASSPHRASE: &str = "Public Global Stellar Network ; September 2015";
const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";

pub fn parse_transaction_xdr(xdr: &[u8]) -> Result<TransactionEnvelope, String> {
    parse_transaction_envelope_xdr(xdr)
        .map_err(|error| format!("invalid Stellar transaction XDR: {error}"))
}

pub fn transaction_xdr_bytes(envelope: &TransactionEnvelope) -> Result<Vec<u8>, String> {
    transaction_envelope_xdr(envelope).map_err(|error| error.to_string())
}

pub(crate) fn transaction_hash_bytes(
    envelope: &TransactionEnvelope,
    network: &str,
) -> Result<[u8; 32], String> {
    transaction_hash(envelope, network_passphrase(network)?)
        .map_err(|error| format!("Unable to hash Stellar transaction: {error}"))
}

pub fn has_valid_transaction_signature(
    envelope: &TransactionEnvelope,
    network: &str,
    signer_public_key: &str,
) -> Result<bool, String> {
    transaction_envelope_has_valid_signature(
        envelope,
        network_passphrase(network)?,
        signer_public_key,
    )
    .map_err(|error| format!("unable to verify transaction signature: {error}"))
}

pub(crate) fn resolve_write_wallet(
    storage: &WalletStorage,
    pending_transactions: &PendingTransactionStore,
    horizon: &HorizonGateway,
    network: &str,
    name: Option<&str>,
) -> Result<WalletRecord, String> {
    let record = resolve_network_wallet(storage, network, name)?;
    pending_transactions.reconcile_and_ensure_clear(network, &record.address, horizon)?;
    Ok(record)
}

pub(crate) fn resolve_network_wallet(
    storage: &WalletStorage,
    network: &str,
    name: Option<&str>,
) -> Result<WalletRecord, String> {
    let mut record = storage.resolve(name)?;
    if record.address.starts_with('G') {
        record.network = network.to_owned();
        return Ok(record);
    }
    if record.network != network {
        return Err(format!(
            "wallet \"{}\" is configured for {}; invoke with --network {}",
            record.name, record.network, record.network
        ));
    }
    Ok(record)
}

pub fn build_single_operation_envelope(
    source: &str,
    body: OperationBody,
    current_sequence: i64,
    base_fee: u32,
    memo: Option<&str>,
) -> Result<TransactionEnvelope, String> {
    build_single_operation_envelope_with_timeout(
        source,
        body,
        current_sequence,
        base_fee,
        memo,
        DEFAULT_CLASSIC_TRANSACTION_TIMEOUT_SECONDS,
    )
}

pub(crate) fn build_single_operation_envelope_with_timeout(
    source: &str,
    body: OperationBody,
    current_sequence: i64,
    base_fee: u32,
    memo: Option<&str>,
    timeout_seconds: u64,
) -> Result<TransactionEnvelope, String> {
    let memo = text_memo(memo)?;
    build_single_operation_envelope_with_memo_and_timeout(
        source,
        body,
        current_sequence,
        base_fee,
        memo,
        timeout_seconds,
    )
}

pub fn build_single_operation_envelope_with_memo(
    source: &str,
    body: OperationBody,
    current_sequence: i64,
    base_fee: u32,
    memo: Memo,
) -> Result<TransactionEnvelope, String> {
    build_single_operation_envelope_with_memo_and_timeout(
        source,
        body,
        current_sequence,
        base_fee,
        memo,
        DEFAULT_CLASSIC_TRANSACTION_TIMEOUT_SECONDS,
    )
}

pub(crate) fn build_single_operation_envelope_with_memo_and_timeout(
    source: &str,
    body: OperationBody,
    current_sequence: i64,
    base_fee: u32,
    memo: Memo,
    timeout_seconds: u64,
) -> Result<TransactionEnvelope, String> {
    build_operation_envelope_with_memo_and_timeout(
        source,
        vec![body],
        current_sequence,
        base_fee,
        memo,
        timeout_seconds,
    )
}

pub fn build_operation_envelope(
    source: &str,
    bodies: Vec<OperationBody>,
    current_sequence: i64,
    base_fee_per_operation: u32,
    memo: Option<&str>,
) -> Result<TransactionEnvelope, String> {
    build_operation_envelope_with_timeout(
        source,
        bodies,
        current_sequence,
        base_fee_per_operation,
        memo,
        DEFAULT_CLASSIC_TRANSACTION_TIMEOUT_SECONDS,
    )
}

pub(crate) fn build_operation_envelope_with_timeout(
    source: &str,
    bodies: Vec<OperationBody>,
    current_sequence: i64,
    base_fee_per_operation: u32,
    memo: Option<&str>,
    timeout_seconds: u64,
) -> Result<TransactionEnvelope, String> {
    let memo = text_memo(memo)?;
    build_operation_envelope_with_memo_and_timeout(
        source,
        bodies,
        current_sequence,
        base_fee_per_operation,
        memo,
        timeout_seconds,
    )
}

fn text_memo(memo: Option<&str>) -> Result<Memo, String> {
    match memo {
        Some(value) if !value.is_empty() => Ok(Memo::Text(
            StringM::<28>::try_from(value)
                .map_err(|_| "text memo must be at most 28 bytes".to_owned())?,
        )),
        _ => Ok(Memo::None),
    }
}

pub(crate) fn build_operation_envelope_with_memo_and_timeout(
    source: &str,
    bodies: Vec<OperationBody>,
    current_sequence: i64,
    base_fee_per_operation: u32,
    memo: Memo,
    timeout_seconds: u64,
) -> Result<TransactionEnvelope, String> {
    let timeout_seconds = validate_classic_transaction_timeout_seconds(timeout_seconds)?;
    if bodies.is_empty() {
        return Err("transaction must contain at least one operation".to_owned());
    }
    let source = AccountId::from_str(source)
        .map_err(|_| "wallet source must be a Classic G address".to_owned())?;
    let operation_count =
        u32::try_from(bodies.len()).map_err(|_| "too many transaction operations".to_owned())?;
    let operations: VecM<Operation, 100> = bodies
        .into_iter()
        .map(|body| Operation {
            source_account: None,
            body,
        })
        .collect::<Vec<_>>()
        .try_into()
        .map_err(|_| "too many transaction operations".to_owned())?;
    let fee = base_fee_per_operation
        .checked_mul(operation_count)
        .ok_or_else(|| "transaction fee overflow".to_owned())?;
    let sequence = current_sequence
        .checked_add(1)
        .ok_or_else(|| "account sequence overflow".to_owned())?;
    let max_time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "system clock is before Unix epoch".to_owned())?
        .as_secs()
        .checked_add(timeout_seconds)
        .ok_or_else(|| "transaction timeout overflow".to_owned())?;
    let transaction = Transaction {
        source_account: account_id_to_muxed(&source),
        fee,
        seq_num: SequenceNumber(sequence),
        cond: Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(max_time),
        }),
        memo,
        operations,
        ext: TransactionExt::V0,
    };
    Ok(TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: transaction,
        signatures: VecM::default(),
    }))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransactionSubmission {
    pub hash: String,
    pub ledger: Option<u64>,
}

pub(crate) fn validate_classic_transaction_timeout_seconds(
    timeout_seconds: u64,
) -> Result<u64, String> {
    if timeout_seconds == 0 {
        Err("Classic transaction timeout must be greater than zero seconds".to_owned())
    } else {
        Ok(timeout_seconds)
    }
}

pub(crate) fn ensure_transaction_not_expired(envelope: &TransactionEnvelope) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "system clock is before Unix epoch".to_owned())?
        .as_secs();
    ensure_transaction_not_expired_at(envelope, now)
}

/// Returns the expiry from an existing Classic envelope without changing it.
pub fn classic_transaction_expiry(envelope: &TransactionEnvelope) -> Option<u64> {
    let TransactionEnvelope::Tx(transaction) = envelope else {
        return None;
    };
    match &transaction.tx.cond {
        Preconditions::None => None,
        Preconditions::Time(bounds) => Some(bounds.max_time.0),
        Preconditions::V2(value) => value.time_bounds.as_ref().map(|bounds| bounds.max_time.0),
    }
    .filter(|max_time| *max_time != 0)
}

fn ensure_transaction_not_expired_at(
    envelope: &TransactionEnvelope,
    now_unix: u64,
) -> Result<(), String> {
    if classic_transaction_expiry(envelope).is_some_and(|max_time| now_unix > max_time) {
        return Err(
            "Prepared transaction has expired; prepare and review the transaction again".to_owned(),
        );
    }
    Ok(())
}

pub(crate) fn sign_and_submit(
    storage: &WalletStorage,
    pending_transactions: &PendingTransactionStore,
    record: &WalletRecord,
    network: &str,
    envelope: &mut TransactionEnvelope,
    horizon: &HorizonGateway,
    passcode: &str,
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    let authorization = load_classic_ledger_authorization_plan(horizon, envelope)?;
    sign_with_local_ed25519(storage, &authorization, network, envelope, passcode)?;
    submit_signed_transaction(pending_transactions, record, network, envelope, horizon)
}

pub(crate) fn sign_and_submit_with_providers(
    storage: &WalletStorage,
    pending_transactions: &PendingTransactionStore,
    record: &WalletRecord,
    network: &str,
    envelope: &mut TransactionEnvelope,
    horizon: &HorizonGateway,
    passcode: Option<&str>,
    system_auth_providers: &[SystemAuthUnlockProvider],
    external_providers: &[ExternalEd25519SigningProvider],
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    let authorization = load_classic_ledger_authorization_plan(horizon, envelope)?;
    sign_with_ed25519_providers(
        storage,
        &authorization,
        network,
        envelope,
        passcode,
        system_auth_providers,
        external_providers,
    )?;
    submit_signed_transaction(pending_transactions, record, network, envelope, horizon)
}

impl crate::FresnicaClient {
    /// A custom operation already submitted through the product's Horizon gateway returned
    /// an uncertain result. Use the same journal and transaction id as standard payments.
    pub fn remember_uncertain_custom_submission(&self, address: &str, signed_xdr: &[u8]) -> Result<(), String> {
        let envelope = parse_transaction_xdr(signed_xdr)?;
        let id = hex(&transaction_hash_bytes(&envelope, self.network())?);
        self.pending_transaction_store().remember_signed(
            self.network(), address, &id, &envelope, signed_xdr,
        )
    }
}

fn submit_signed_transaction(
    pending_transactions: &PendingTransactionStore,
    record: &WalletRecord,
    network: &str,
    envelope: &TransactionEnvelope,
    horizon: &HorizonGateway,
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    let network_passphrase = network_passphrase(network)?;

    let tx_hash = transaction_hash(envelope, network_passphrase)
        .map_err(|error| format!("Unable to hash signed transaction: {error}"))?;
    let tx_hash_hex = hex(&tx_hash);
    let signed_bytes = transaction_xdr_bytes(envelope)
        .map_err(|error| format!("Unable to encode signed transaction: {error}"))?;
    let encoded = STANDARD.encode(&signed_bytes);
    match horizon.submit_transaction(&encoded) {
        Ok(response) => Ok(TransactionSubmission {
            hash: response
                .get("hash")
                .and_then(Value::as_str)
                .unwrap_or(&tx_hash_hex)
                .to_owned(),
            ledger: response.get("ledger").and_then(Value::as_u64),
        }),
        Err(SubmissionError::Rejected(message)) => {
            Err(format!("Transaction rejected ({tx_hash_hex}): {message}"))
        }
        Err(SubmissionError::Uncertain(message)) => {
            let persist_result = pending_transactions.remember_signed(
                network, &record.address, &tx_hash_hex, envelope, &signed_bytes,
            );
            match persist_result {
                Ok(()) => Err(format!(
                    "Transaction submission status is uncertain for {tx_hash_hex}: {message}. A pending record was saved; Fresnica will check this hash before allowing another write from the account."
                )),
                Err(persist_error) => Err(format!(
                    "Transaction submission status is uncertain for {tx_hash_hex}: {message}. Fresnica could not persist pending-transaction protection: {persist_error}. Do not retry until you verify the transaction hash manually."
                )),
            }
        }
    }
}

pub(crate) fn prepared_classic_authorization_snapshot(
    storage: &WalletStorage,
    network: &str,
    envelope: &TransactionEnvelope,
    source_account: &Value,
) -> Result<LedgerAuthorizationSnapshot, String> {
    let account = LedgerAccountAuthorization::from_horizon(source_account).map_err(|error| {
        format!("Unable to interpret prepared transaction authorization: {error}")
    })?;
    let plan = plan_classic_ledger_authorization(envelope, &[account])?;
    review_ledger_authorization(storage, &plan, network, envelope)
}

pub fn sign_transaction_xdr_with_unlock_key(
    record: &WalletRecord,
    network: &str,
    transaction_xdr: Vec<u8>,
    unlock_key: Vec<u8>,
) -> Result<Vec<u8>, String> {
    if record.watch_only() || record.secret.is_none() {
        return Err(format!("wallet \"{}\" is watch-only", record.name));
    }
    let protected = record
        .secret
        .as_ref()
        .ok_or_else(|| "wallet has no protected signing material".to_owned())?;
    let protected_json = serde_json::to_string(protected)
        .map_err(|error| format!("Unable to encode protected signing material: {error}"))?;
    FresnicaSdk::new()
        .sign_transaction_xdr(
            protected_json,
            unlock_key,
            record.address.clone(),
            transaction_xdr,
            network_passphrase(network)?.to_owned(),
        )
        .map_err(|error| match error.code {
            SdkErrorCode::InvalidUnlockKey => {
                "Unable to unlock wallet: invalid system-auth unlock key".to_owned()
            }
            _ => format!("Unable to sign transaction: {error}"),
        })
}

pub fn sign_transaction_xdr_with_passcode(
    record: &WalletRecord,
    network: &str,
    transaction_xdr: Vec<u8>,
    passcode: &str,
) -> Result<Vec<u8>, String> {
    if record.watch_only() || record.secret.is_none() {
        return Err(format!("wallet \"{}\" is watch-only", record.name));
    }
    let protected = record
        .secret
        .as_ref()
        .ok_or_else(|| "wallet has no protected signing material".to_owned())?;
    let protected_json = serde_json::to_string(protected)
        .map_err(|error| format!("Unable to encode protected signing material: {error}"))?;
    let signed_xdr = FresnicaSdk::new()
        .sign_transaction_xdr_with_passcode(
            protected_json,
            passcode.to_owned(),
            record.address.clone(),
            transaction_xdr,
            network_passphrase(network)?.to_owned(),
        )
        .map_err(|error| match error.code {
            SdkErrorCode::InvalidPasscode => {
                "Unable to unlock wallet: invalid Fresnica passcode".to_owned()
            }
            _ => format!("Unable to sign transaction: {error}"),
        })?;
    Ok(signed_xdr)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct PendingTransaction {
    network: String,
    account: String,
    tx_hash: String,
    kind: String,
    submitted_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    signed_xdr: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at_unix_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fee_bump_hash: Option<String>,
}

fn pending_write_lock() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    PENDING_WRITES.lock().map_err(|_| "pending transaction journal unavailable".to_owned())
}

fn local_fee_bump_details(
    envelope: &TransactionEnvelope,
    network: &str,
    account: &str,
) -> Option<(u64, usize, u32)> {
    let TransactionEnvelope::Tx(inner) = envelope else { return None; };
    let source = AccountId::from_str(account).ok()?;
    // Only same-account, signed Classic writes with a finite deadline are eligible.
    if inner.tx.source_account != account_id_to_muxed(&source)
        || inner.tx.ext != TransactionExt::V0 || inner.tx.operations.is_empty()
        || !has_valid_transaction_signature(envelope, network, account).ok()?
    {
        return None;
    }
    Some((classic_transaction_expiry(envelope)?, inner.tx.operations.len(), inner.tx.fee))
}

pub struct PendingFeeBump {
    pub signed_xdr: String,
    pub expires_at_unix_seconds: u64,
    pub operation_count: usize,
    pub inner_fee_stroops: u32,
}

impl crate::FresnicaClient {
    /// Returns public Activity metadata only. Original signed envelopes stay in Rust.
    pub fn pending_activity_json(&self) -> Result<String, String> {
        self.pending_transaction_store().activity_json(self.network())
    }

    pub fn pending_fee_bump(&self, address: &str, hash: &str) -> Result<PendingFeeBump, String> {
        self.pending_transaction_store().fee_bump_candidate(self.network(), address, hash)
    }

    pub fn begin_pending_fee_bump(&self, address: &str, hash: &str, outer_hash: &str) -> Result<(), String> {
        self.pending_transaction_store().update_fee_bump(self.network(), address, hash, outer_hash, true)
    }

    pub fn reject_pending_fee_bump(&self, address: &str, hash: &str, outer_hash: &str) -> Result<(), String> {
        self.pending_transaction_store().update_fee_bump(self.network(), address, hash, outer_hash, false)
    }

    /// Removes rows only after the active network confirms their observed hash (or deadline).
    pub fn refresh_pending_fee_bumps(&self, address: &str) -> Result<(), String> {
        let store = self.pending_transaction_store();
        let gateway = HorizonGateway::new(self.network_profile().horizon_url());
        let now = OffsetDateTime::now_utc();
        let mut resolved = Vec::new();
        for row in store.load()?.into_iter().filter(|row| row.network == self.network() &&
            row.account == address && row.signed_xdr.is_some()) {
            if gateway.get_transaction(&row.tx_hash)?.is_some() ||
                match row.fee_bump_hash.as_deref() {
                    Some(hash) => gateway.get_transaction(hash)?.is_some(),
                    None => false,
                } || store.expired(&row, now)
            {
                resolved.push(row);
            }
        }
        store.remove_reconciled(&resolved)
    }

    pub fn fee_bump_transaction_hash(&self, envelope: &TransactionEnvelope) -> Result<String, String> {
        Ok(hex(&transaction_hash_bytes(envelope, self.network())?))
    }
}

/// Device-wide removal checks both networks against the same expiry policy as Activity.
pub fn account_has_pending_submission(home: &Path, address: &str) -> Result<bool, String> {
    let store = PendingTransactionStore::for_home(home);
    let _guard = pending_write_lock()?;
    let now = OffsetDateTime::now_utc();
    Ok(store.load()?.into_iter().any(|row| row.account == address && !store.expired(&row, now)))
}

pub(crate) struct PendingTransactionStore {
    path: PathBuf,
    ttl_seconds: i64,
}

impl PendingTransactionStore {
    pub(crate) fn for_home(home: &Path) -> Self {
        Self {
            path: home.join("pending-transactions.json"),
            ttl_seconds: PENDING_TTL_SECONDS,
        }
    }

    pub(crate) fn remember(&self, network: &str, account: &str, tx_hash: &str, kind: &str) -> Result<(), String> {
        self.remember_record(network, account, tx_hash, kind, None)
    }

    fn remember_signed(
        &self, network: &str, account: &str, tx_hash: &str,
        envelope: &TransactionEnvelope, signed_bytes: &[u8],
    ) -> Result<(), String> {
        let signed = (signed_bytes.len() <= MAX_LOCAL_SIGNED_XDR_BYTES)
            .then(|| local_fee_bump_details(envelope, network, account))
            .flatten()
            .map(|(expires, _, _)| (STANDARD.encode(signed_bytes), expires));
        self.remember_record(network, account, tx_hash, "transaction", signed)
    }

    fn remember_record(
        &self, network: &str, account: &str, tx_hash: &str, kind: &str,
        signed: Option<(String, u64)>,
    ) -> Result<(), String> {
        let submitted_at = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .map_err(|error| format!("unable to format pending transaction time: {error}"))?;
        let (signed_xdr, expires_at_unix_seconds) = signed.unzip();
        self.put(PendingTransaction {
            network: network.to_owned(),
            account: account.to_owned(),
            tx_hash: tx_hash.to_owned(),
            kind: kind.to_owned(),
            submitted_at,
            signed_xdr,
            expires_at_unix_seconds,
            fee_bump_hash: None,
        })
    }

    fn activity_json(&self, network: &str) -> Result<String, String> {
        let now = OffsetDateTime::now_utc();
        let rows: Vec<_> = self.load()?.into_iter()
            .filter(|item| item.network == network && !self.expired(item, now))
            .map(|item| serde_json::json!({
                "network": item.network,
                "account": item.account,
                "tx_hash": item.tx_hash,
                "kind": item.kind,
                "submitted_at": item.submitted_at,
                "fee_bump_in_flight": item.fee_bump_hash.is_some(),
                "fee_bump_eligible": item.signed_xdr.is_some() && item.fee_bump_hash.is_none(),
            }))
            .collect();
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    fn expired(&self, item: &PendingTransaction, now: OffsetDateTime) -> bool {
        // A signed envelope (also when wrapped in a Fee-Bump) binds its own
        // deadline. Do not retire it earlier at the legacy no-XDR journal TTL.
        if let Some(expiry) = item.expires_at_unix_seconds {
            return u64::try_from(now.unix_timestamp()).is_ok_and(|now| now > expiry);
        }
        pending_age_seconds(item, now) >= self.ttl_seconds
    }

    fn fee_bump_candidate(&self, network: &str, account: &str, hash: &str) -> Result<PendingFeeBump, String> {
        let row = self.load()?.into_iter().find(|row| row.network == network && row.account == account && row.tx_hash == hash)
            .ok_or_else(|| "fee-bump-unavailable".to_owned())?;
        self.validate_fee_bump_candidate(row)
    }

    fn validate_fee_bump_candidate(&self, row: PendingTransaction) -> Result<PendingFeeBump, String> {
        let unavailable = || "fee-bump-unavailable".to_owned();
        if self.expired(&row, OffsetDateTime::now_utc()) || row.fee_bump_hash.is_some() {
            return Err(unavailable());
        }
        let (expires_at_unix_seconds, operation_count, inner_fee_stroops) = validated_pending_envelope(&row)?;
        let signed_xdr = row.signed_xdr.ok_or_else(unavailable)?;
        Ok(PendingFeeBump { signed_xdr, expires_at_unix_seconds, operation_count, inner_fee_stroops })
    }

    fn update_fee_bump(&self, network: &str, account: &str, hash: &str, outer_hash: &str, begin: bool) -> Result<(), String> {
        let _guard = pending_write_lock()?;
        let mut items = self.load()?;
        let unavailable = || "fee-bump-unavailable".to_owned();
        let row = items.iter_mut().find(|row| row.network == network && row.account == account && row.tx_hash == hash)
            .ok_or_else(unavailable)?;
        if begin {
            self.validate_fee_bump_candidate(row.clone())?;
            row.fee_bump_hash = Some(outer_hash.to_owned());
        } else if row.fee_bump_hash.as_deref() == Some(outer_hash) {
            row.fee_bump_hash = None;
        } else {
            return Err(unavailable());
        }
        self.save(&items)
    }

    fn remove_reconciled(&self, observed: &[PendingTransaction]) -> Result<(), String> {
        if observed.is_empty() {
            return Ok(());
        }
        let _guard = pending_write_lock()?;
        let mut current = self.load()?;
        let before = current.len();
        current.retain(|row| !observed.contains(row));
        if current.len() != before { self.save(&current)?; }
        Ok(())
    }

    fn reconcile_and_ensure_clear(
        &self,
        network: &str,
        account: &str,
        horizon: &HorizonGateway,
    ) -> Result<(), String> {
        self.reconcile_with(network, account, |tx_hash| horizon.get_transaction(tx_hash))
    }

    fn reconcile_with<F>(&self, network: &str, account: &str, mut lookup: F) -> Result<(), String>
    where
        F: FnMut(&str) -> Result<Option<Value>, String>,
    {
        let now = OffsetDateTime::now_utc();
        let mut resolved = Vec::new();
        for item in self.load()?.into_iter().filter(|i| i.network == network && i.account == account) {
            let found = lookup(&item.tx_hash)?.is_some() ||
                match &item.fee_bump_hash {
                    Some(hash) => lookup(hash)?.is_some(),
                    None => false,
                };
            if found || self.expired(&item, now) {
                resolved.push(item);
            }
        }
        self.remove_reconciled(&resolved)?;
        self.ensure_clear(network, account)
    }

    pub(crate) async fn reconcile_with_async<F, Fut>(
        &self,
        network: &str,
        account: &str,
        mut lookup: F,
    ) -> Result<(), String>
    where
        F: FnMut(String) -> Fut,
        Fut: Future<Output = Result<bool, String>>,
    {
        let now = OffsetDateTime::now_utc();
        let mut resolved = Vec::new();
        for item in self.load()?.into_iter().filter(|i| i.network == network && i.account == account) {
            let found = lookup(item.tx_hash.clone()).await? ||
                match &item.fee_bump_hash {
                    Some(hash) => lookup(hash.clone()).await?,
                    None => false,
                };
            if found || self.expired(&item, now) {
                resolved.push(item);
            }
        }
        self.remove_reconciled(&resolved)?;
        self.ensure_clear(network, account)
    }

    fn ensure_clear(&self, network: &str, account: &str) -> Result<(), String> {
        if let Some(row) = self.load()?.into_iter().find(|i| i.network == network && i.account == account) {
            return Err(format!("A previous transaction is still pending confirmation: {}", row.tx_hash));
        }
        Ok(())
    }

    fn put(&self, pending: PendingTransaction) -> Result<(), String> {
        validate_pending(&pending)?;
        let _guard = pending_write_lock()?;
        let mut items = self.load()?;
        // An uncertainty response racing a replacement must not erase its claim.
        if items.iter().any(|item| item.network == pending.network && item.account == pending.account
            && item.tx_hash == pending.tx_hash && item.fee_bump_hash.is_some()) {
            return Ok(());
        }
        items.retain(|item| {
            !(item.network == pending.network
                && item.account == pending.account
                && item.tx_hash == pending.tx_hash)
        });
        items.push(pending);
        self.save(&items)
    }

    fn load(&self) -> Result<Vec<PendingTransaction>, String> {
        let text = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(format!(
                "Unable to read pending transaction state {}: {error}",
                self.path.display()
            )),
        };
        let items: Vec<PendingTransaction> = serde_json::from_str(&text).map_err(|error| {
            format!(
                "Pending transaction state is malformed {}: {error}",
                self.path.display()
            )
        })?;
        let now = OffsetDateTime::now_utc();
        for item in &items {
            validate_pending(item)?;
            if item.signed_xdr.is_some() && self.expired(item, now) {
                // Never drop a signed row based only on an expired-looking metadata field.
                validated_pending_envelope(item).map_err(|_| {
                    "Pending transaction state is malformed: signed deadline cannot be verified".to_owned()
                })?;
            }
        }
        Ok(items)
    }

    fn save(&self, items: &[PendingTransaction]) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "Unable to create pending transaction directory {}: {error}",
                    parent.display()
                )
            })?;
        }
        let text = serde_json::to_string_pretty(items)
            .map_err(|error| format!("Unable to encode pending transaction state: {error}"))?
            + "\n";
        let mut temporary_name: OsString = self.path.as_os_str().to_owned();
        temporary_name.push(".tmp");
        let temporary = PathBuf::from(temporary_name);
        let result = (|| {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            // App-private directory; remove a leftover interrupted temporary write.
            let _ = fs::remove_file(&temporary);
            use std::io::Write;
            let mut file = opts.open(&temporary).map_err(|e| e.to_string())?;
            file.write_all(text.as_bytes()).and_then(|_| file.sync_all()).map_err(|error| {
                format!(
                    "Unable to persist pending transaction state {}: {error}",
                    temporary.display()
                )
            })?;
            #[cfg(windows)]
            if self.path.exists() {
                fs::remove_file(&self.path).map_err(|error| {
                    format!(
                        "Unable to replace pending transaction state {}: {error}",
                        self.path.display()
                    )
                })?;
            }
            fs::rename(&temporary, &self.path).map_err(|error| {
                format!(
                    "Unable to replace pending transaction state {}: {error}",
                    self.path.display()
                )
            })?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }
}

fn validated_pending_envelope(row: &PendingTransaction) -> Result<(u64, usize, u32), String> {
    let unavailable = || "fee-bump-unavailable".to_owned();
    let signed_xdr = row.signed_xdr.as_ref().ok_or_else(unavailable)?;
    if signed_xdr.len() > MAX_LOCAL_SIGNED_XDR_BYTES.div_ceil(3) * 4 {
        return Err(unavailable());
    }
    let bytes = STANDARD.decode(signed_xdr).map_err(|_| unavailable())?;
    let envelope = parse_transaction_xdr(&bytes).map_err(|_| unavailable())?;
    let hash = hex(&transaction_hash_bytes(&envelope, &row.network)?);
    let details = local_fee_bump_details(&envelope, &row.network, &row.account).ok_or_else(unavailable)?;
    if row.tx_hash != hash || row.expires_at_unix_seconds != Some(details.0) {
        return Err(unavailable());
    }
    Ok(details)
}

fn validate_pending(item: &PendingTransaction) -> Result<(), String> {
    if [
        item.network.as_str(),
        item.account.as_str(),
        item.tx_hash.as_str(),
        item.kind.as_str(),
        item.submitted_at.as_str(),
    ]
    .iter()
    .any(|value| value.trim().is_empty())
    {
        return Err(
            "Pending transaction state is malformed: fields must be non-empty strings".to_owned(),
        );
    }
    let deadline_shape_is_valid = match (
        item.signed_xdr.as_deref(), item.expires_at_unix_seconds, item.fee_bump_hash.as_deref(),
    ) {
        (None, None, None) => true,
        (Some(xdr), Some(expiry), bump) => !xdr.trim().is_empty() && expiry != 0 &&
            bump.is_none_or(|hash| !hash.trim().is_empty()),
        _ => false,
    };
    if item.account.trim() != item.account || network_passphrase(&item.network).is_err() ||
        OffsetDateTime::parse(&item.submitted_at, &Rfc3339).is_err() || !deadline_shape_is_valid
    {
        return Err("Pending transaction state is malformed: invalid network, timestamp, or envelope metadata".to_owned());
    }
    Ok(())
}

fn pending_age_seconds(pending: &PendingTransaction, now: OffsetDateTime) -> i64 {
    let Ok(submitted) = OffsetDateTime::parse(&pending.submitted_at, &Rfc3339) else {
        return 0;
    };
    (now - submitted).whole_seconds().max(0)
}

pub fn account_sequence(account: &Value) -> Result<i64, String> {
    text(account, "sequence")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| "Horizon returned invalid account sequence".to_owned())
}

pub fn minimum_balance_stroops(account: &Value, base_reserve: i64) -> Result<i64, String> {
    let subentries = integer(account.get("subentry_count")).unwrap_or(0);
    let sponsoring = integer(account.get("num_sponsoring")).unwrap_or(0);
    let sponsored = integer(account.get("num_sponsored")).unwrap_or(0);
    let units = 2_i64
        .saturating_add(subentries)
        .saturating_add(sponsoring)
        .saturating_sub(sponsored)
        .max(0);
    units
        .checked_mul(base_reserve)
        .ok_or_else(|| "minimum balance overflow".to_owned())
}

pub fn balance_stroops(balance: &Value, field: &str) -> Result<i64, String> {
    let value = text(balance, field).unwrap_or("0");
    parse_stroops(value, false).map_err(|_| format!("Horizon returned invalid {field}: {value}"))
}

pub fn parse_positive_stroops(value: &str) -> Result<i64, String> {
    parse_stroops(value, true)
        .map_err(|_| "Amount must be greater than zero with at most 7 decimal places".to_owned())
}

pub fn parse_stroops(value: &str, require_positive: bool) -> Result<i64, ()> {
    let value = value.trim();
    if value.is_empty() || value.starts_with('-') || value.starts_with('+') {
        return Err(());
    }
    let mut parts = value.split('.');
    let whole = parts.next().ok_or(())?;
    let fraction = parts.next();
    if parts.next().is_some()
        || whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(());
    }
    let whole: i64 = whole.parse().map_err(|_| ())?;
    let mut fraction_value = 0_i64;
    if let Some(fraction) = fraction {
        if fraction.len() > 7 || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(());
        }
        if !fraction.is_empty() {
            fraction_value = fraction.parse::<i64>().map_err(|_| ())?;
            for _ in fraction.len()..7 {
                fraction_value = fraction_value.checked_mul(10).ok_or(())?;
            }
        }
    }
    let stroops = whole
        .checked_mul(STROOPS_PER_XLM)
        .and_then(|value| value.checked_add(fraction_value))
        .ok_or(())?;
    if require_positive && stroops <= 0 {
        return Err(());
    }
    Ok(stroops)
}

pub fn format_stroops(value: i64) -> String {
    let whole = value / STROOPS_PER_XLM;
    let fraction = value % STROOPS_PER_XLM;
    if fraction == 0 {
        return whole.to_string();
    }
    let fraction = format!("{:07}", fraction.abs());
    let fraction = fraction.trim_end_matches('0');
    format!("{whole}.{fraction}")
}

fn account_id_to_muxed(account: &AccountId) -> MuxedAccount {
    match &account.0 {
        PublicKey::PublicKeyTypeEd25519(key) => MuxedAccount::Ed25519(key.clone()),
    }
}

pub fn network_passphrase(network: &str) -> Result<&'static str, String> {
    match network {
        "mainnet" => Ok(MAINNET_PASSPHRASE),
        "testnet" => Ok(TESTNET_PASSPHRASE),
        other => Err(format!("unknown network: {other}")),
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn integer(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(value) => value.as_i64(),
        Value::String(value) => value.parse().ok(),
        _ => None,
    }
}

fn hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        write!(&mut output, "{byte:02x}").expect("writing to String cannot fail");
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::Duration;

    const SOURCE: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

    fn pending_store(label: &str) -> PendingTransactionStore {
        let nonce = OffsetDateTime::now_utc().unix_timestamp_nanos();
        let home = std::env::temp_dir().join(format!(
            "fresnica-pending-{label}-{}-{nonce}",
            std::process::id()
        ));
        PendingTransactionStore::for_home(&home)
    }

    #[test]
    fn exact_stroop_parser_rejects_rounding() {
        assert_eq!(parse_positive_stroops("1.2345678").unwrap(), 12_345_678);
        assert!(parse_positive_stroops("1.23456789").is_err());
        assert!(parse_positive_stroops("0").is_err());
    }

    #[test]
    fn multi_operation_builder_multiplies_base_fee() {
        let body = OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
            bump_to: SequenceNumber(9),
        });
        let envelope =
            build_operation_envelope(SOURCE, vec![body.clone(), body], 7, 100, None).unwrap();
        let TransactionEnvelope::Tx(envelope) = envelope else {
            panic!("expected v1 transaction envelope");
        };
        assert_eq!(envelope.tx.fee, 200);
        assert_eq!(envelope.tx.operations.len(), 2);
        assert_eq!(envelope.tx.seq_num, SequenceNumber(8));
    }

    #[test]
    fn expired_prepared_transaction_is_rejected_before_signing() {
        let body = OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
            bump_to: SequenceNumber(9),
        });
        let mut envelope = build_operation_envelope(SOURCE, vec![body], 7, 100, None).unwrap();
        let TransactionEnvelope::Tx(transaction) = &mut envelope else {
            panic!("expected v1 transaction envelope");
        };
        transaction.tx.cond = Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(100),
        });

        assert!(ensure_transaction_not_expired_at(&envelope, 100).is_ok());
        assert_eq!(
            ensure_transaction_not_expired_at(&envelope, 101).unwrap_err(),
            "Prepared transaction has expired; prepare and review the transaction again"
        );
    }

    #[test]
    fn classic_transaction_timeout_is_configurable_without_changing_default() {
        assert_eq!(DEFAULT_CLASSIC_TRANSACTION_TIMEOUT_SECONDS, 5 * 60);
        assert_eq!(
            validate_classic_transaction_timeout_seconds(42).unwrap(),
            42
        );
        assert_eq!(
            validate_classic_transaction_timeout_seconds(0).unwrap_err(),
            "Classic transaction timeout must be greater than zero seconds"
        );

        let body = OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
            bump_to: SequenceNumber(9),
        });
        let before = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let envelope =
            build_operation_envelope_with_timeout(SOURCE, vec![body], 7, 100, None, 42).unwrap();
        let after = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let TransactionEnvelope::Tx(envelope) = envelope else {
            panic!("expected v1 transaction envelope");
        };
        let Preconditions::Time(bounds) = envelope.tx.cond else {
            panic!("expected time bounds");
        };
        assert!(bounds.max_time.0 >= before + 42);
        assert!(bounds.max_time.0 <= after + 42);
    }

    #[test]
    fn pending_store_persists_public_metadata_only() {
        let store = pending_store("metadata");
        store
            .remember("testnet", "GACCOUNT", "abc123", "transaction")
            .unwrap();
        let text = fs::read_to_string(&store.path).unwrap();
        let raw: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(raw[0]["network"], "testnet");
        assert_eq!(raw[0]["account"], "GACCOUNT");
        assert_eq!(raw[0]["tx_hash"], "abc123");
        assert_eq!(raw[0]["kind"], "transaction");
        assert!(!text.to_ascii_lowercase().contains("secret"));
        assert!(!text.to_ascii_lowercase().contains("xdr"));
    }

    #[test]
    fn recent_not_found_pending_transaction_blocks_retry() {
        let store = pending_store("pending");
        store
            .remember("testnet", "GACCOUNT", "abc123", "transaction")
            .unwrap();
        let error = store
            .reconcile_with("testnet", "GACCOUNT", |_| Ok(None))
            .unwrap_err();
        assert_eq!(
            error,
            "A previous transaction is still pending confirmation: abc123"
        );
        assert_eq!(store.load().unwrap().len(), 1);
    }

    #[test]
    fn confirmed_pending_transaction_is_removed() {
        let store = pending_store("confirmed");
        store
            .remember("testnet", "GACCOUNT", "abc123", "transaction")
            .unwrap();
        store
            .reconcile_with("testnet", "GACCOUNT", |tx_hash| {
                Ok(Some(serde_json::json!({"hash": tx_hash})))
            })
            .unwrap();
        assert!(store.load().unwrap().is_empty());
    }

    #[test]
    fn old_not_found_pending_transaction_expires() {
        let store = pending_store("expired");
        let submitted_at = (OffsetDateTime::now_utc() - Duration::minutes(10))
            .format(&Rfc3339)
            .unwrap();
        store
            .put(PendingTransaction {
                network: "testnet".to_owned(),
                account: "GACCOUNT".to_owned(),
                tx_hash: "abc123".to_owned(),
                kind: "transaction".to_owned(),
                submitted_at,
                signed_xdr: None,
                expires_at_unix_seconds: None,
                fee_bump_hash: None,
            })
            .unwrap();
        store
            .reconcile_with("testnet", "GACCOUNT", |_| Ok(None))
            .unwrap();
        assert!(store.load().unwrap().is_empty());
    }

    #[test]
    fn pending_lookup_failure_keeps_record() {
        let store = pending_store("lookup-error");
        store
            .remember("testnet", "GACCOUNT", "abc123", "transaction")
            .unwrap();
        assert_eq!(
            store
                .reconcile_with("testnet", "GACCOUNT", |_| Err("offline".to_owned()))
                .unwrap_err(),
            "offline"
        );
        assert_eq!(store.load().unwrap().len(), 1);
    }
}
