use std::ffi::OsString;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use fresnica_core::{
    parse_transaction_envelope_xdr, transaction_envelope_has_valid_signature, transaction_envelope_satisfies_signer_key,
    transaction_envelope_xdr, transaction_hash,
};
use fresnica_sdk::{FresnicaSdk, SdkErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use stellar_xdr::{
    AccountId, Memo, MuxedAccount, Operation, OperationBody, Preconditions, PublicKey,
    SequenceNumber, StringM, TimeBounds, TimePoint, Transaction, TransactionEnvelope, Limits, ReadXdr, WriteXdr,
    TransactionExt, TransactionV1Envelope, VecM,
};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::ledger_authorization::{
    load_classic_ledger_authorization_plan, plan_classic_ledger_authorization, satisfied_transaction_conditions, LedgerAuthorizationPlan,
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
    pending_transactions.ensure_legacy_clear(network,&record.address)?;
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

/// Product-specific final admission. The closure must call the supplied
/// durable claim while its own scope/lock gate is held, without network I/O.
pub type SubmissionAdmission<'a> = dyn Fn(&mut dyn FnMut()->Result<String,String>)->Result<String,String> + 'a;
pub fn allow_unscoped_claim(claim:&mut dyn FnMut()->Result<String,String>)->Result<String,String>{claim()}

pub(crate) fn sign_and_submit(
    storage: &WalletStorage,
    pending_transactions: &PendingTransactionStore,
    record: &WalletRecord,
    network: &str,
    envelope: &mut TransactionEnvelope,
    horizon: &HorizonGateway,
    passcode: &str,
    trustline_action:Option<&str>,
    admission:&SubmissionAdmission<'_>,
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    pending_transactions.candidate_proof(network,&record.address,envelope,trustline_action,horizon)?;
    let authorization = load_classic_ledger_authorization_plan(horizon, envelope)?;
    sign_with_local_ed25519(storage, &authorization, network, envelope, passcode)?;
    submit_signed_transaction(pending_transactions, record, network, envelope, horizon, &authorization,trustline_action,admission)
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
    trustline_action:Option<&str>,
    admission:&SubmissionAdmission<'_>,
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    pending_transactions.candidate_proof(network,&record.address,envelope,trustline_action,horizon)?;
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
    submit_signed_transaction(pending_transactions, record, network, envelope, horizon, &authorization,trustline_action,admission)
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
    authorization:&LedgerAuthorizationPlan,
    trustline_action:Option<&str>,
    admission:&SubmissionAdmission<'_>,
) -> Result<TransactionSubmission, String> {
    ensure_transaction_not_expired(envelope)?;
    let satisfied=satisfied_transaction_conditions(authorization,envelope,network_passphrase(network)?)?;
    if !authorization.is_satisfiable_by(&satisfied){return Err("Signing Coordination did not satisfy ledger authorization".into());}
    let keys=satisfied.into_iter().map(|c|c.key).collect::<Vec<_>>();
    let signed_bytes = transaction_xdr_bytes(envelope)?;
    pending_transactions.dispatch_with_signers(network,&record.address,&signed_bytes,Some(&keys),trustline_action,Some(horizon),admission,
        |encoded|horizon.submit_transaction(encoded))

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    journal: Option<JournalMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct JournalMeta {
    intent_key: String,
    state: JournalState,
    updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_checked_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ledger: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    result_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    original_hash: Option<String>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    authorization_keys: Option<Vec<String>>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    trustline_action:Option<String>,
    #[serde(default)]
    envelope_archived: bool,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all="lowercase")]
enum JournalState { Submitting, Uncertain, Confirmed, Rejected }
impl JournalState {
    fn blocking(self)->bool { matches!(self,Self::Submitting|Self::Uncertain) }
}
#[derive(Clone, Debug)]
struct Outcome { state: JournalState, ledger: Option<u64>, result_code:Option<String> }
fn iso_now()->Result<String,String>{OffsetDateTime::now_utc().format(&Rfc3339).map_err(|e|e.to_string())}
fn hash_valid(hash:&str)->bool { hash.len()==64 && hash.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)) }
fn result_code(reason:&str)->Option<String>{
    let code=reason.split("transaction=").nth(1)?.split(|c:char| c==';'||c.is_whitespace()).next()?;
    (code.starts_with("tx_")&&code.len()<=80&&code.bytes().all(|b|b.is_ascii_lowercase()||b.is_ascii_digit()||b==b'_')).then(||code.to_owned())
}
fn ledger_number(v:&Value)->Option<u64>{v.get("ledger").and_then(Value::as_u64).filter(|&v|v>0&&v<=9_007_199_254_740_991)}
fn outcome_from_ledger(expected:&str, response:Option<&Value>)->Result<Outcome,String>{
    let Some(v)=response else{return Ok(Outcome{state:JournalState::Uncertain,ledger:None,result_code:None});};
    if v["hash"].as_str()!=Some(expected){return Err("transaction-reconciliation-hash-mismatch".into());}
    let ledger=ledger_number(v).ok_or("transaction-reconciliation-invalid-ledger")?;
    let successful=v["successful"].as_bool().ok_or("transaction-reconciliation-invalid-result")?;
    Ok(Outcome{state:if successful{JournalState::Confirmed}else{JournalState::Rejected},ledger:Some(ledger),result_code:None})
}
// A fee-bump's outer inclusion is not the inner result unless the node
// identifies the exact wrapped hash. Failed outer results require an explicit
// parsed result-XDR inner failure, never infer failure from outer status alone.
fn proven_inner_outcome(v:&Value)->Option<(String,Outcome)>{
    let ledger=ledger_number(v)?;
    let linked=v["inner_transaction"]["hash"].as_str().filter(|h|hash_valid(h));
    if v["successful"].as_bool()==Some(true){
        if let Some(hash)=linked{return Some((hash.into(),Outcome{state:JournalState::Confirmed,ledger:Some(ledger),result_code:None}));}
    }
    let encoded=v["result_xdr"].as_str()?;
    if encoded.len()>MAX_LOCAL_SIGNED_XDR_BYTES.div_ceil(3)*4{return None;}
    let bytes=STANDARD.decode(encoded).ok()?;
    let result=stellar_xdr::TransactionResult::from_xdr(&bytes,Limits{depth:100,len:bytes.len()}).ok()?;
    let (pair,state,code)=match result.result{
        stellar_xdr::TransactionResultResult::TxFeeBumpInnerSuccess(pair) if v["successful"].as_bool()==Some(true)=>
            (pair,JournalState::Confirmed,None),
        stellar_xdr::TransactionResultResult::TxFeeBumpInnerFailed(pair) if v["successful"].as_bool()==Some(false)&&!matches!(&pair.result.result,stellar_xdr::InnerTransactionResultResult::TxSuccess(_))=>
            (pair,JournalState::Rejected,Some("tx_fee_bump_inner_failed".to_owned())),
        _=>return None,
    };
    let hash=hex(&pair.transaction_hash.0);
    if linked.is_some_and(|h|h!=hash){return None;}
    Some((hash,Outcome{state,ledger:Some(ledger),result_code:code}))
}
fn apply_outcome(meta:&mut JournalMeta,outcome:&Outcome,checked:&str){
    // Original RN nextPendingSubmission: retain equally strong terminal
    // evidence and never revert confirmed/rejected to an unknown observation.
    if !meta.state.blocking()&&(outcome.ledger.is_none()||meta.ledger.is_some()){return;}
    meta.state=outcome.state;meta.ledger=outcome.ledger;meta.result_code=outcome.result_code.clone();
    meta.updated_at=checked.to_owned();meta.last_checked_at=Some(checked.to_owned());
}
fn verify_journal_signer(envelope:&TransactionEnvelope,network:&str,account:&str,keys:Option<&[String]>)->Result<(),String>{
    if let Some(keys)=keys{
        // Only the internal coordinated sign-and-submit path can supply this
        // list, after satisfying the native ledger authorization plan.
        // Preserve alternate Ed25519, preauth and HashX signer support.
        for key in keys{
            let signer=stellar_xdr::SignerKey::from_str(key).map_err(|_|"invalid journal signer key")?;
            if !transaction_envelope_satisfies_signer_key(envelope,network_passphrase(network)?,&signer).map_err(|e|e.to_string())?{
                return Err("signed-submission-signer-mismatch".into());
            }
        }
    }else if !has_valid_transaction_signature(envelope,network,account)?{
        return Err("signed-submission-signer-mismatch".into());
    }
    Ok(())
}
fn archive_terminal_envelope(row:&mut PendingTransaction){
    if let Some(meta)=row.journal.as_mut(){
        if !meta.state.blocking()&&meta.ledger.is_some(){
            row.signed_xdr=None;row.expires_at_unix_seconds=None;meta.envelope_archived=true;
        }
    }
}
fn envelope_sequence(env:&TransactionEnvelope)->Option<i64>{
    match env{
        TransactionEnvelope::Tx(tx)=>Some(tx.tx.seq_num.0),
        TransactionEnvelope::TxFeeBump(outer)=>{let stellar_xdr::FeeBumpTransactionInnerTx::Tx(inner)=&outer.tx.inner_tx;Some(inner.tx.seq_num.0)},
        _=>None,
    }
}
#[derive(Clone,Copy)]
struct SequenceProof{account_sequence:i64,ledger_closed_at:u64}
fn prior_cannot_execute(row:&PendingTransaction,proof:&SequenceProof)->bool{
    // A 404 and local wall clock are never terminal or sufficient evidence.
    // A fresh verified ledger proves expiry or a consumed sequence instead.
    let Some(bytes)=row.signed_xdr.as_ref().and_then(|v|STANDARD.decode(v).ok()) else{return false;};
    let Ok(envelope)=parse_transaction_xdr(&bytes) else{return false;};
    let sequence=envelope_sequence(&envelope);
    sequence.is_some_and(|seq|seq<=proof.account_sequence)||
        row.expires_at_unix_seconds.is_some_and(|expiry|expiry<proof.ledger_closed_at)
}
fn xdr_key<T:WriteXdr>(value:&T)->Result<String,String>{value.to_xdr(Limits::none()).map(|bytes|hex(&bytes)).map_err(|_|"invalid-transaction-intent".into())}
fn intent_for(envelope:&TransactionEnvelope, network:&str, account:&str, original:Option<&str>,trustline_action:Option<&str>)->Result<(String,String,u64),String>{
    let source = AccountId::from_str(account).map_err(|_|"invalid journal account")?;
    match envelope {
        TransactionEnvelope::Tx(tx) if original.is_none() => {
            if tx.tx.source_account!=account_id_to_muxed(&source){return Err("signed-submission-source-mismatch".into());}
            let expiry=classic_transaction_expiry(envelope).ok_or("signed-submission-expiry-required")?;
            let kind=match tx.tx.operations.first().map(|op|&op.body){
                Some(OperationBody::Payment(_)|OperationBody::CreateAccount(_))=>"send",
                Some(OperationBody::PathPaymentStrictSend(_)|OperationBody::PathPaymentStrictReceive(_))=>"swap",
                Some(OperationBody::ChangeTrust(_))=>"trustline",
                Some(OperationBody::ManageSellOffer(_)|OperationBody::ManageBuyOffer(_)|OperationBody::CreatePassiveSellOffer(_))=>"offer",
                Some(OperationBody::ClaimClaimableBalance(_))=>"claimable",
                Some(OperationBody::LiquidityPoolWithdraw(_))=>"liquidity-withdraw",
                _=>"transaction",
            };
            // RN economic identities at dd4227b7. Quote-specific paths and
            // min/max estimates must not permit a duplicate economic intent.
            let mut normalized=tx.clone();
            normalized.tx.seq_num=SequenceNumber(0); normalized.tx.fee=0;
            normalized.tx.cond=Preconditions::None;normalized.signatures=VecM::default();
            let key=if normalized.tx.operations.len()==1{
                let mut operations=normalized.tx.operations.to_vec();
                match &mut operations[0].body{
                    OperationBody::PathPaymentStrictSend(op)=>{
                        op.dest_min=0;op.path=VecM::default();
                        normalized.tx.operations=operations.try_into().map_err(|_|"invalid-transaction-intent")?;
                        json!(["path-payment",hex(&Sha256::digest(transaction_xdr_bytes(&TransactionEnvelope::Tx(normalized))?))]).to_string()
                    },
                    OperationBody::PathPaymentStrictReceive(op)=>{
                        op.send_max=0;op.path=VecM::default();
                        normalized.tx.operations=operations.try_into().map_err(|_|"invalid-transaction-intent")?;
                        json!(["path-payment",hex(&Sha256::digest(transaction_xdr_bytes(&TransactionEnvelope::Tx(normalized))?))]).to_string()
                    },
                    OperationBody::ManageSellOffer(op)=>if op.offer_id!=0{json!(["market","offer",op.offer_id.to_string()]).to_string()}else{json!(["market","new",xdr_key(&op.selling)?,xdr_key(&op.buying)?]).to_string()},
                    OperationBody::ManageBuyOffer(op)=>if op.offer_id!=0{json!(["market","offer",op.offer_id.to_string()]).to_string()}else{json!(["market","new",xdr_key(&op.selling)?,xdr_key(&op.buying)?]).to_string()},
                    OperationBody::CreatePassiveSellOffer(op)=>json!(["market","new",xdr_key(&op.selling)?,xdr_key(&op.buying)?]).to_string(),
                    OperationBody::ClaimClaimableBalance(op)=>json!(["claimable",xdr_key(&op.balance_id)?]).to_string(),
                    OperationBody::LiquidityPoolWithdraw(op)=>json!(["market","pool",xdr_key(&op.liquidity_pool_id)?]).to_string(),
                    OperationBody::ChangeTrust(op)=>{
                        let action=trustline_action.unwrap_or(if op.limit==0{"remove"}else{"add-or-limit"});
                        if (op.limit==0)!=(action=="remove")||!["remove","add","limit","add-or-limit"].contains(&action){return Err("trustline-intent-mismatch".into());}
                        json!(["trustline",action,xdr_key(&op.line)?,op.limit.to_string()]).to_string()
                    },
                    _=>json!([kind,hex(&Sha256::digest(transaction_xdr_bytes(&TransactionEnvelope::Tx(normalized))?))]).to_string()
                }
            }else{json!([kind,hex(&Sha256::digest(transaction_xdr_bytes(&TransactionEnvelope::Tx(normalized))?))]).to_string()};
            Ok((kind.into(),key,expiry))
        },
        TransactionEnvelope::TxFeeBump(tx) if original.is_some()=>{
            let original=original.unwrap();
            let stellar_xdr::FeeBumpTransactionInnerTx::Tx(inner)=&tx.tx.inner_tx;
            let inner_env=TransactionEnvelope::Tx(inner.clone());
            if tx.tx.fee_source!=account_id_to_muxed(&source)||!has_valid_transaction_signature(envelope,network,account)?||
                hex(&transaction_hash_bytes(&inner_env,network)?)!=original||
                local_fee_bump_details(&inner_env,network,account).is_none(){return Err("fee-bump-source-or-hash-mismatch".into());}
            let expiry=classic_transaction_expiry(&inner_env).ok_or("fee-bump-unavailable")?;
            Ok(("fee-bump".into(),json!(["fee-bump",original]).to_string(),expiry))
        },
        _=>Err("unsupported-journal-envelope".into()),
    }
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
    /// Check-only gate used before preparing or signing another account write.
    pub fn ensure_submission_clear(&self, account: &str) -> Result<(), String> {
        self.pending_transaction_store().ensure_clear(self.network(), account)
    }
    /// Durable, atomic, exact signed-envelope claim. No POST is allowed before this succeeds.
    pub fn validate_submission_intent(&self,account:&str,unsigned:&[u8])->Result<(),String>{
        let envelope=parse_transaction_xdr(unsigned)?;
        self.pending_transaction_store().candidate_proof(self.network(),account,&envelope,None,self.gateway()).map(|_|())
    }
    pub fn submit_signed_submission(&self,account:&str,signed:&[u8],post:impl FnOnce(&str)->Result<Value,SubmissionError>)->Result<TransactionSubmission,String>{
        self.submit_signed_submission_guarded(account,signed,&allow_unscoped_claim,post)
    }
    pub fn submit_signed_submission_guarded(&self,account:&str,signed:&[u8],admission:&SubmissionAdmission<'_>,post:impl FnOnce(&str)->Result<Value,SubmissionError>)->Result<TransactionSubmission,String>{
        self.pending_transaction_store().dispatch_with_signers(self.network(),account,signed,None,None,Some(self.gateway()),admission,post)
    }
    pub fn claim_signed_submission(&self, account: &str, signed: &[u8], original_hash: Option<&str>) -> Result<String, String> {
        self.pending_transaction_store().claim_signed(self.network(), account, signed, original_hash)
    }
    pub fn finish_signed_submission(&self, account: &str, hash: &str, result: Result<Value, SubmissionError>) -> Result<TransactionSubmission, String> {
        self.pending_transaction_store().finish_post(self.network(), account, hash, result)
    }
    pub fn submission_journal_json(&self) -> Result<String, String> {
        self.pending_transaction_store().journal_json(self.network())
    }
    pub fn submission_row_json(&self, account: &str, hash: &str) -> Result<String,String> {
        self.pending_transaction_store().journal_row_json(self.network(), account, hash)
    }
    /// Exact hash lookup outcome already validated against the currently selected native read lease.
    pub fn reconcile_signed_submission(&self, account: &str, hash: &str, response: Option<&Value>) -> Result<String, String> {
        self.pending_transaction_store().reconcile_row(self.network(), account, hash, response)
    }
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

    /// Compatibility for callers outside the mobile bridge. Never removes modern
    /// claims based on age or mere existence.
    pub fn refresh_pending_fee_bumps(&self, address: &str) -> Result<(), String> {
        let store=self.pending_transaction_store();
        let gateway=HorizonGateway::new(self.network_profile().horizon_url());
        store.reconcile_all(self.network(),address,|hash|gateway.get_transaction(hash))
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
    Ok(store.load()?.into_iter().any(|row| row.account == address && store.row_pending(&row, now)))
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
            journal: None,
        })
    }

    fn row_pending(&self,row:&PendingTransaction,now:OffsetDateTime)->bool {
        row.journal.as_ref().map_or(!self.expired(row,now),|j|j.state.blocking())
    }

    fn public_row(&self,row:&PendingTransaction)->Value {
        let state=row.journal.as_ref().map_or(JournalState::Uncertain,|j|j.state);
        let eligible=state==JournalState::Uncertain&&row.fee_bump_hash.is_none()&&!self.expired(row,OffsetDateTime::now_utc())
            &&validated_pending_envelope(row).is_ok();
        json!({
            "network":row.network,"account":row.account,"tx_hash":row.tx_hash,"kind":row.kind,
            "submitted_at":row.submitted_at,"state":state,"legacy":row.journal.is_none(),
            "intent_key":row.journal.as_ref().map(|j|&j.intent_key),
            "updated_at":row.journal.as_ref().map_or(row.submitted_at.as_str(),|j|j.updated_at.as_str()),
            "last_checked_at":row.journal.as_ref().and_then(|j|j.last_checked_at.as_ref()),
            "ledger":row.journal.as_ref().and_then(|j|j.ledger),
            "result_code":row.journal.as_ref().and_then(|j|j.result_code.as_ref()),
            "original_hash":row.journal.as_ref().and_then(|j|j.original_hash.as_ref()),
            "fee_bump_hash":row.fee_bump_hash,
            "fee_bump_in_flight":state.blocking()&&row.fee_bump_hash.is_some(),"fee_bump_eligible":eligible,
        })
    }
    fn journal_json(&self,network:&str)->Result<String,String>{
        let now=OffsetDateTime::now_utc();
        let mut pending=Vec::new();let mut terminal=Vec::new();
        for row in self.load()?.into_iter().filter(|r|r.network==network){
            if self.row_pending(&row,now){pending.push(self.public_row(&row));}
            else if row.journal.is_some(){terminal.push(self.public_row(&row));}
        }
        // Keep exact-hash archive on disk for replay protection; bound the
        // public terminal projection while never truncating unresolved claims.
        terminal.sort_by(|a,b|b["updated_at"].as_str().cmp(&a["updated_at"].as_str()));
        terminal.truncate(512);pending.extend(terminal);
        serde_json::to_string(&pending).map_err(|e|e.to_string())
    }
    fn journal_row_json(&self,network:&str,account:&str,hash:&str)->Result<String,String>{
        let row=self.load()?.into_iter().find(|r|r.network==network&&r.account==account&&r.tx_hash==hash).ok_or("pending-submission-not-found")?;
        Ok(self.public_row(&row).to_string())
    }
    fn ensure_legacy_clear(&self,network:&str,account:&str)->Result<(),String>{
        let now=OffsetDateTime::now_utc();
        if let Some(row)=self.load()?.into_iter().find(|r|r.journal.is_none()&&r.network==network&&r.account==account&&self.row_pending(r,now)&&r.signed_xdr.is_none()){
            return Err(format!("A previous transaction is still pending confirmation: {}",row.tx_hash));
        }
        Ok(())
    }
    fn blocking_intent_key(&self,row:&PendingTransaction)->Result<String,String>{
        if let Some(j)=&row.journal{return Ok(j.intent_key.clone());}
        let bytes=STANDARD.decode(row.signed_xdr.as_ref().ok_or("legacy-pending-intent-unknown")?).map_err(|_|"legacy-pending-intent-unknown")?;
        let env=parse_transaction_xdr(&bytes)?;
        intent_for(&env,&row.network,&row.account,None,None).map(|(_,key,_)|key)
    }
    fn verify_candidate_rows(&self,items:&[PendingTransaction],network:&str,account:&str,env:&TransactionEnvelope,key:&str,proof:Option<&SequenceProof>)->Result<(),String>{
        let now=OffsetDateTime::now_utc();
        let hash=hex(&transaction_hash_bytes(env,network)?);
        if items.iter().any(|r|r.network==network&&r.tx_hash==hash){return Err("transaction-already-recorded".into());}
        let pending=items.iter().filter(|r|r.network==network&&r.account==account&&self.row_pending(r,now)).collect::<Vec<_>>();
        for row in &pending{
            let old=self.blocking_intent_key(row)?;
            let legacy_trustline=row.journal.is_none()&&old.starts_with("[\"trustline\"")&&key.starts_with("[\"trustline\"");
            if old==key||legacy_trustline{return Err(format!("A previous transaction is still pending confirmation: {}",row.tx_hash));}
        }
        for row in pending{
            let Some(proof)=proof else{return Err("account-submission-proof-required".into());};
            if envelope_sequence(env)!=proof.account_sequence.checked_add(1)||!prior_cannot_execute(row,proof){
                return Err(format!("A previous transaction is still pending confirmation: {}",row.tx_hash));
            }
        }
        Ok(())
    }
    pub(crate) fn check_candidate(&self,network:&str,account:&str,env:&TransactionEnvelope,action:Option<&str>,horizon:&HorizonGateway)->Result<(),String>{
        self.candidate_proof(network,account,env,action,horizon).map(|_|())
    }
    fn candidate_proof(&self,network:&str,account:&str,env:&TransactionEnvelope,action:Option<&str>,horizon:&HorizonGateway)->Result<Option<SequenceProof>,String>{
        let (_,key,_)=intent_for(env,network,account,None,action)?;
        let items=self.load()?;
        match self.verify_candidate_rows(&items,network,account,env,&key,None){
            Ok(())=>Ok(None),
            Err(e) if e=="account-submission-proof-required"=>{
                let (account_sequence,ledger_closed_at)=horizon.submission_sequence_proof(account,network_passphrase(network)?)?;
                let proof=SequenceProof{account_sequence,ledger_closed_at};
                self.verify_candidate_rows(&items,network,account,env,&key,Some(&proof))?;Ok(Some(proof))
            },
            Err(e)=>Err(e),
        }
    }
    fn claim_signed(&self,network:&str,account:&str,signed:&[u8],original_hash:Option<&str>)->Result<String,String>{
        self.claim_signed_with_signers(network,account,signed,original_hash,None,None,None)
    }
    fn claim_signed_with_signers(&self,network:&str,account:&str,signed:&[u8],original_hash:Option<&str>,keys:Option<&[String]>,trustline_action:Option<&str>,proof:Option<&SequenceProof>)->Result<String,String>{
        if signed.len()>MAX_LOCAL_SIGNED_XDR_BYTES{return Err("signed-submission-too-large".into());}
        let envelope=parse_transaction_xdr(signed)?;
        let hash=hex(&transaction_hash_bytes(&envelope,network)?);
        verify_journal_signer(&envelope,network,account,keys)?;
        let (kind,intent_key,expiry)=intent_for(&envelope,network,account,original_hash,trustline_action)?;
        if expiry<=u64::try_from(OffsetDateTime::now_utc().unix_timestamp()).unwrap_or(u64::MAX){return Err("Prepared transaction has expired; prepare and review the transaction again".into());}
        let now=OffsetDateTime::now_utc();let timestamp=iso_now()?;
        let _guard=pending_write_lock()?;let mut items=self.load()?;
        if items.iter().any(|r|r.network==network&&r.tx_hash==hash){return Err("transaction-already-recorded".into());}
        let original_index=if let Some(original_hash)=original_hash{
            let index=items.iter().position(|r|r.network==network&&r.account==account&&r.tx_hash==original_hash).ok_or("fee-bump-unavailable")?;
            let candidate=self.validate_fee_bump_candidate(items[index].clone())?;
            let TransactionEnvelope::TxFeeBump(outer)=&envelope else{return Err("fee-bump-unavailable".into());};
            let stellar_xdr::FeeBumpTransactionInnerTx::Tx(inner)=&outer.tx.inner_tx;
            if STANDARD.encode(transaction_xdr_bytes(&TransactionEnvelope::Tx(inner.clone()))?)!=candidate.signed_xdr{
                return Err("fee-bump-original-envelope-changed".into());
            }
            // No unrelated unresolved account write can race this replacement.
            if items.iter().enumerate().any(|(i,r)|i!=index&&r.network==network&&r.account==account&&self.row_pending(r,now)){return Err("account-submission-pending".into());}
            Some(index)
        }else{
            self.verify_candidate_rows(&items,network,account,&envelope,&intent_key,proof)?;
            None
        };
        let row=PendingTransaction{network:network.into(),account:account.into(),tx_hash:hash.clone(),kind,
            submitted_at:timestamp.clone(),signed_xdr:Some(STANDARD.encode(signed)),expires_at_unix_seconds:Some(expiry),fee_bump_hash:None,
            journal:Some(JournalMeta{intent_key,state:JournalState::Submitting,updated_at:timestamp,last_checked_at:None,ledger:None,result_code:None,original_hash:original_hash.map(str::to_owned),authorization_keys:keys.map(|k|k.to_vec()),trustline_action:trustline_action.map(str::to_owned),envelope_archived:false})};
        validate_pending(&row)?;
        if let Some(i)=original_index{items[i].fee_bump_hash=Some(hash.clone());}
        items.push(row);
        self.save(&items)?;Ok(hash)
    }
    fn dispatch(&self,network:&str,account:&str,signed:&[u8],post:impl FnOnce(&str)->Result<Value,SubmissionError>)->Result<TransactionSubmission,String>{
        self.dispatch_with_signers(network,account,signed,None,None,None,&allow_unscoped_claim,post)
    }
    fn dispatch_with_signers(&self,network:&str,account:&str,signed:&[u8],keys:Option<&[String]>,action:Option<&str>,gateway:Option<&HorizonGateway>,admission:&SubmissionAdmission<'_>,post:impl FnOnce(&str)->Result<Value,SubmissionError>)->Result<TransactionSubmission,String>{
        let proof=gateway.map(|h|parse_transaction_xdr(signed).and_then(|env|self.candidate_proof(network,account,&env,action,h))).transpose()?.flatten();
        let mut claim=||self.claim_signed_with_signers(network,account,signed,None,keys,action,proof.as_ref());
        let hash=admission(&mut claim)?;
        self.finish_post(network,account,&hash,post(&STANDARD.encode(signed)))
    }
    fn finish_post(&self,network:&str,account:&str,hash:&str,result:Result<Value,SubmissionError>)->Result<TransactionSubmission,String>{
        let mut linked_inner=None;
        let outcome=match &result {
            Ok(v) if v["hash"].as_str()==Some(hash)&&ledger_number(v).is_some()&&v["successful"].is_boolean()=>{
                linked_inner=proven_inner_outcome(v);
                Outcome{state:if v["successful"].as_bool()==Some(false){JournalState::Rejected}else{JournalState::Confirmed},ledger:ledger_number(v),result_code:None}
            },
            Err(SubmissionError::Rejected(reason)) if result_code(reason).is_some()=>Outcome{state:JournalState::Rejected,ledger:None,result_code:result_code(reason)},
            _=>Outcome{state:JournalState::Uncertain,ledger:None,result_code:None}
        };
        let stored=self.record_outcome(network,account,hash,&outcome,linked_inner)
            .or_else(|_|self.terminal_after_failure(network,account,hash)).map_err(|_|format!("Transaction submission status is uncertain for {hash}: durable outcome could not be saved; verify before retrying"))?;
        match stored.state {
            JournalState::Confirmed=>Ok(TransactionSubmission{hash:hash.into(),ledger:stored.ledger}),
            JournalState::Rejected=>Err(format!("Transaction rejected ({hash}): {}",stored.result_code.as_deref().unwrap_or("ledger rejected"))),
            _=>Err(format!("Transaction submission status is uncertain for {hash}: pending record saved; Fresnica will check this hash before allowing another write from the account."))
        }
    }
    fn reconcile_row(&self,network:&str,account:&str,hash:&str,response:Option<&Value>)->Result<String,String>{
        if !hash_valid(hash){return Err("invalid-transaction-hash".into());}
        if let Some(value)=response.filter(|v|v["hash"].as_str()!=Some(hash)){
            let row=self.load()?.into_iter().find(|r|r.network==network&&r.account==account&&r.tx_hash==hash).ok_or("pending-submission-not-found")?;
            if row.fee_bump_hash.as_deref()==value["hash"].as_str()&&row.fee_bump_hash.is_some(){
                let outer_hash=row.fee_bump_hash.as_deref().unwrap();
                outcome_from_ledger(outer_hash,Some(value))?;
                let outcome=proven_inner_outcome(value).filter(|(inner,_)|inner==hash).map(|(_,outcome)|outcome)
                    .unwrap_or(Outcome{state:JournalState::Uncertain,ledger:None,result_code:None});
                self.record_outcome(network,account,hash,&outcome,None)?;
                return self.journal_row_json(network,account,hash);
            }
        }
        let outcome=match outcome_from_ledger(hash,response){
            Ok(o)=>o,
            Err(e)=>{if self.terminal_after_failure(network,account,hash).is_ok(){return self.journal_row_json(network,account,hash);}return Err(e);}
        };
        let inner=response.and_then(proven_inner_outcome);
        self.record_outcome(network,account,hash,&outcome,inner).or_else(|e|self.terminal_after_failure(network,account,hash).map_err(|_|e))?;
        self.journal_row_json(network,account,hash)
    }
    fn terminal_after_failure(&self,network:&str,account:&str,hash:&str)->Result<JournalMeta,String>{
        self.load()?.into_iter().find(|r|r.network==network&&r.account==account&&r.tx_hash==hash)
            .and_then(|r|r.journal).filter(|m|!m.state.blocking()).ok_or("pending-submission-unresolved".into())
    }
    fn record_outcome(&self,network:&str,account:&str,hash:&str,outcome:&Outcome,linked_inner:Option<(String,Outcome)>)->Result<JournalMeta,String>{
        let _guard=pending_write_lock()?;let mut rows=self.load()?;let timestamp=iso_now()?;
        let before=rows.clone();
        let index=rows.iter().position(|r|r.network==network&&r.account==account&&r.tx_hash==hash).ok_or("pending-submission-not-found")?;
        let row=&mut rows[index];
        if row.journal.is_none(){
            // Only proven inclusion upgrades legacy rows; an absent observation
            // must not silently extend the pre-existing legacy TTL indefinitely.
            if outcome.ledger.is_none(){
                return Ok(JournalMeta{intent_key:json!(["legacy",hash]).to_string(),state:JournalState::Uncertain,updated_at:row.submitted_at.clone(),last_checked_at:None,ledger:None,result_code:None,original_hash:None,authorization_keys:None,trustline_action:None,envelope_archived:false});
            }
            row.journal=Some(JournalMeta{intent_key:json!(["legacy",hash]).to_string(),state:JournalState::Uncertain,updated_at:row.submitted_at.clone(),last_checked_at:None,ledger:None,result_code:None,original_hash:None,authorization_keys:None,trustline_action:None,envelope_archived:false});
        }
        let meta=row.journal.as_mut().unwrap();
        apply_outcome(meta,outcome,&timestamp);let stored=meta.clone();
        archive_terminal_envelope(row);
        if let Some(original)=&stored.original_hash{
            if let Some(original_row)=rows.iter_mut().find(|r|r.network==network&&r.account==account&&r.tx_hash==*original){
                if stored.state==JournalState::Rejected&&stored.ledger.is_none()&&stored.result_code.as_deref()==Some("tx_insufficient_fee")&&original_row.fee_bump_hash.as_deref()==Some(hash){
                    original_row.fee_bump_hash=None;
                }
                // Only exact linked result evidence from the retained outer observation
                // may settle its original; outer rejection alone never does.
                if let Some((inner,inner_outcome))=linked_inner.filter(|(inner,proof)|inner==original&&stored.ledger==proof.ledger&&stored.state==outcome.state&&stored.ledger==outcome.ledger){
                    let _=inner;
                    if original_row.journal.is_none(){original_row.journal=Some(JournalMeta{intent_key:json!(["legacy",original]).to_string(),state:JournalState::Uncertain,updated_at:original_row.submitted_at.clone(),last_checked_at:None,ledger:None,result_code:None,original_hash:None,authorization_keys:None,trustline_action:None,envelope_archived:false});}
                    apply_outcome(original_row.journal.as_mut().unwrap(),&inner_outcome,&timestamp);
                    archive_terminal_envelope(original_row);
                }
            }
        }
        if rows!=before{for row in &rows{validate_pending(row)?;}self.save(&rows)?;}
        Ok(stored)
    }

    fn activity_json(&self, network: &str) -> Result<String, String> {
        let now = OffsetDateTime::now_utc();
        let rows: Vec<_> = self.load()?.into_iter()
            .filter(|item| item.network == network && self.row_pending(item, now))
            .map(|row|self.public_row(&row)).collect();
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
        if self.expired(&row, OffsetDateTime::now_utc()) || row.fee_bump_hash.is_some() || row.journal.as_ref().is_some_and(|j|!j.state.blocking()||j.state==JournalState::Submitting) {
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

    fn reconcile_with<F>(&self,network:&str,account:&str,lookup:F)->Result<(),String>
    where F:FnMut(&str)->Result<Option<Value>,String>{
        self.reconcile_all(network,account,lookup)?;self.ensure_clear(network,account)
    }
    fn reconcile_all<F>(&self,network:&str,account:&str,mut lookup:F)->Result<(),String>
    where F:FnMut(&str)->Result<Option<Value>,String>{
        let now=OffsetDateTime::now_utc();let mut resolved=Vec::new();
        for row in self.load()?.into_iter().filter(|r|r.network==network&&r.account==account&&r.journal.is_none()){
            // Modern claims are reconciled only through the explicit scoped
            // mobile read lease. Legacy records retain their original expiry.
            let value=lookup(&row.tx_hash)?;
            if let Some(v)=value.as_ref(){
                if outcome_from_ledger(&row.tx_hash,Some(v)).is_ok(){self.reconcile_row(network,account,&row.tx_hash,Some(v))?;}
                else if !hash_valid(&row.tx_hash){resolved.push(row);} // pre-journal legacy metadata
                else{return Err("transaction-reconciliation-invalid-result".into());}
            }else if let Some(outer)=&row.fee_bump_hash{
                if !hash_valid(outer){return Err("pending fee-bump hash malformed".into());}
                if let Some(v)=lookup(outer)?{
                    outcome_from_ledger(outer,Some(&v))?;
                    if let Some((_,outcome))=proven_inner_outcome(&v).filter(|(hash,_)|hash==&row.tx_hash){
                        self.record_outcome(network,account,&row.tx_hash,&outcome,None)?;
                    }
                }else if self.expired(&row,now){resolved.push(row);}
            }else if self.expired(&row,now){resolved.push(row);}
        }
        self.remove_reconciled(&resolved)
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
        for item in self.load()?.into_iter().filter(|i| i.network == network && i.account == account && i.journal.is_none()) {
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
        if let Some(row) = self.load()?.into_iter().find(|i| i.network == network && i.account == account && self.row_pending(i,OffsetDateTime::now_utc())) {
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
            && item.tx_hash == pending.tx_hash && (item.fee_bump_hash.is_some()||item.journal.is_some())) {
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
            if item.journal.is_none() && item.signed_xdr.is_some() && self.expired(item, now) {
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
            #[cfg(unix)]
            if let Some(parent)=self.path.parent(){fs::File::open(parent).and_then(|f|f.sync_all()).map_err(|e|format!("Unable to sync pending transaction directory: {e}"))?;}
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
        (None,None,Some(bump))=>item.journal.as_ref().is_some_and(|j|j.envelope_archived&&j.ledger.is_some()&&!j.state.blocking())&&hash_valid(bump),
        (Some(xdr), Some(expiry), bump) => !xdr.trim().is_empty() && expiry != 0 &&
            bump.is_none_or(|hash| !hash.trim().is_empty()),
        _ => false,
    };
    if item.account.trim() != item.account || network_passphrase(&item.network).is_err() ||
        OffsetDateTime::parse(&item.submitted_at, &Rfc3339).is_err() || !deadline_shape_is_valid
    {
        return Err("Pending transaction state is malformed: invalid network, timestamp, or envelope metadata".to_owned());
    }
    if let Some(j)=&item.journal{
        if !hash_valid(&item.tx_hash)||j.intent_key.is_empty()||OffsetDateTime::parse(&j.updated_at,&Rfc3339).is_err()
            ||j.last_checked_at.as_ref().is_some_and(|v|OffsetDateTime::parse(v,&Rfc3339).is_err())
            ||j.ledger.is_some_and(|v|v==0||v>9_007_199_254_740_991)
            ||j.state.blocking()&&j.ledger.is_some(){
            return Err("Pending transaction journal metadata is malformed".into());
        }
        if j.envelope_archived{
            if j.state.blocking()||j.ledger.is_none()||item.signed_xdr.is_some()||item.expires_at_unix_seconds.is_some(){
                return Err("Pending transaction journal invalid archived envelope".into());
            }
        }else if j.intent_key!=json!(["legacy",item.tx_hash]).to_string(){
            let bytes=STANDARD.decode(item.signed_xdr.as_ref().ok_or("missing signed journal envelope")?).map_err(|_|"invalid signed journal envelope")?;
            if bytes.len()>MAX_LOCAL_SIGNED_XDR_BYTES{return Err("invalid signed journal envelope size".into());}
            let env=parse_transaction_xdr(&bytes)?;
            verify_journal_signer(&env,&item.network,&item.account,j.authorization_keys.as_deref())?;
            let (kind,key,expiry)=intent_for(&env,&item.network,&item.account,j.original_hash.as_deref(),j.trustline_action.as_deref())?;
            if item.tx_hash!=hex(&transaction_hash_bytes(&env,&item.network)?)||item.kind!=kind||j.intent_key!=key||item.expires_at_unix_seconds!=Some(expiry){
                return Err("Pending transaction journal identity mismatch".into());
            }
        }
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
    fn fee_bump_failed_inner_requires_exact_result_xdr_proof(){
        let inner_hash=hex(&[7u8;32]);
        let pair=stellar_xdr::InnerTransactionResultPair{
            transaction_hash:stellar_xdr::Hash([7;32]),
            result:stellar_xdr::InnerTransactionResult{fee_charged:100,
                result:stellar_xdr::InnerTransactionResultResult::TxFailed(VecM::default()),
                ext:stellar_xdr::InnerTransactionResultExt::V0},
        };
        let xdr=stellar_xdr::TransactionResult{fee_charged:200,
            result:stellar_xdr::TransactionResultResult::TxFeeBumpInnerFailed(pair),
            ext:stellar_xdr::TransactionResultExt::V0}.to_xdr(Limits::none()).unwrap();
        let v=json!({"successful":false,"ledger":100,"inner_transaction":{"hash":inner_hash},"result_xdr":STANDARD.encode(xdr)});
        let (hash,outcome)=proven_inner_outcome(&v).unwrap();
        assert_eq!(hash,inner_hash);assert_eq!(outcome.state,JournalState::Rejected);assert_eq!(outcome.ledger,Some(100));
        let mut wrong=v.clone();wrong["inner_transaction"]["hash"]=json!("08".repeat(32));
        assert!(proven_inner_outcome(&wrong).is_none());
        let mut incomplete=v.clone();incomplete.as_object_mut().unwrap().remove("result_xdr");
        assert!(proven_inner_outcome(&incomplete).is_none());
    }
    #[test]
    fn exact_economic_intent_ignores_swap_quote_and_offer_price(){
        let account=AccountId::from_str(SOURCE).unwrap();
        let body=|minimum,path|OperationBody::PathPaymentStrictSend(stellar_xdr::PathPaymentStrictSendOp{
            send_asset:stellar_xdr::Asset::Native,send_amount:20,destination:account_id_to_muxed(&account),
            dest_asset:stellar_xdr::Asset::Native,dest_min:minimum,path
        });
        let one=build_single_operation_envelope(SOURCE,body(10,VecM::default()),7,100,None).unwrap();
        let two=build_single_operation_envelope(SOURCE,body(11,vec![stellar_xdr::Asset::Native].try_into().unwrap()),8,200,None).unwrap();
        assert_eq!(intent_for(&one,"testnet",SOURCE,None,None).unwrap().1,intent_for(&two,"testnet",SOURCE,None,None).unwrap().1);
        let offer=|id,amount,price|OperationBody::ManageSellOffer(stellar_xdr::ManageSellOfferOp{
            selling:stellar_xdr::Asset::Native,buying:stellar_xdr::Asset::Native,amount,
            price:stellar_xdr::Price{n:price,d:1},offer_id:id,
        });
        for id in [0,7]{
            let one=build_single_operation_envelope(SOURCE,offer(id,20,5),7,100,None).unwrap();
            let two=build_single_operation_envelope(SOURCE,offer(id,90,1),8,200,None).unwrap();
            assert_eq!(intent_for(&one,"testnet",SOURCE,None,None).unwrap().1,intent_for(&two,"testnet",SOURCE,None,None).unwrap().1);
        }
    }
    #[test]
    fn distinct_intent_requires_consumed_sequence_or_verified_ledger_close_and_same_intent_stays_blocked(){
        let store=pending_store("sequence-proof");
        let pass="Synthetic-journal-sequence-2026";
        let secret=stellar_strkey::ed25519::PrivateKey([73;32]);
        let wallet=crate::import_secret_record("ProofFixture","testnet",&stellar_strkey::Unredacted(&secret).to_string(),pass).unwrap();
        let make=|bump,current|{
            build_single_operation_envelope(&wallet.address,OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp{bump_to:SequenceNumber(bump)}),current,100,None).unwrap()
        };
        let old=make(11,7);
        let signed=sign_transaction_xdr_with_passcode(&wallet,"testnet",transaction_xdr_bytes(&old).unwrap(),pass).unwrap();
        let hash=store.claim_signed("testnet",&wallet.address,&signed,None).unwrap();
        store.reconcile_row("testnet",&wallet.address,&hash,None).unwrap();
        let rows=store.load().unwrap();let expiry=rows[0].expires_at_unix_seconds.unwrap();
        let candidate=make(12,8);
        let key=intent_for(&candidate,"testnet",&wallet.address,None,None).unwrap().1;
        let verify=|env:&TransactionEnvelope,key:&str,proof:Option<&SequenceProof>|store.verify_candidate_rows(&rows,"testnet",&wallet.address,env,key,proof);
        assert!(verify(&candidate,&key,None).is_err());
        assert!(verify(&candidate,&key,Some(&SequenceProof{account_sequence:7,ledger_closed_at:expiry})).is_err());
        assert!(verify(&candidate,&key,Some(&SequenceProof{account_sequence:8,ledger_closed_at:expiry-1})).is_ok());
        let same_sequence=make(12,7);
        assert!(verify(&same_sequence,&key,Some(&SequenceProof{account_sequence:7,ledger_closed_at:expiry})).is_err());
        assert!(verify(&same_sequence,&key,Some(&SequenceProof{account_sequence:7,ledger_closed_at:expiry+1})).is_ok());
        let same_intent=make(11,8);let same_key=intent_for(&same_intent,"testnet",&wallet.address,None,None).unwrap().1;
        assert!(verify(&same_intent,&same_key,Some(&SequenceProof{account_sequence:8,ledger_closed_at:expiry+1})).is_err());
        let signed=sign_transaction_xdr_with_passcode(&wallet,"testnet",transaction_xdr_bytes(&candidate).unwrap(),pass).unwrap();
        assert!(store.claim_signed_with_signers("testnet",&wallet.address,&signed,None,None,None,Some(&SequenceProof{account_sequence:8,ledger_closed_at:expiry-1})).is_ok());
        assert_eq!(store.load().unwrap().len(),2);
        assert_eq!(store.load().unwrap()[0].journal.as_ref().unwrap().state,JournalState::Uncertain);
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
                journal: None,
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
