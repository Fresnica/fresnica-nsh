use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use fresnica_client::contacts::{ContactStore,resolve_destination_typed};
use fresnica_client::wallet::{
    attach_mnemonic_record, attach_secret_record, create_mnemonic_record, detach_signer_record,
    import_mnemonic_record, import_secret_record, import_watch_record, reveal_record,
    verify_passcode, RevealedSigningMaterial,
};
use fresnica_client::{
    build_single_operation_envelope, classic_transaction_expiry, format_stroops, prepare_system_auth_enrollment, system_auth_slot,
    sign_sep53_message_with_system_auth, FresnicaClient, HistoryOperation,
    HistoryOperationKind, HorizonGateway, NetworkProfile, OfferRequest, OfferReviewDetails,
    OfferSide, PaymentMemo, PreparedOffer, PreparedPayment, PreparedTrustline,
    SystemAuthRelease, SystemAuthUnlockProvider, TrustlineAction, TrustlineRequest, WalletRecord,
    WalletStorage, sign_transaction_xdr_with_passcode, sign_transaction_xdr_with_unlock_key,
    account_sequence, balance_stroops, minimum_balance_stroops, has_valid_transaction_signature,
    LedgerAccountAuthorization, LedgerSignerKind,
};
use stellar_xdr::{Limits, ReadXdr, TransactionEnvelope, WriteXdr};
use fresnica_sdk::{FresnicaSdk, SdkAccountKind};
use nsh_core::prelude::*;
use serde_json::json;
use zeroize::Zeroizing;

use crate::blind_sign::{self, BlindSignGate, ReviewKind};
use crate::ops;
use crate::policy::{self, ClaimableWindow, SessionLockGate};
use crate::wc;
use crate::sep7::{
    build_sep7_pay_uri, extract_ed25519_sig_from_signed_auth_entry, inspect_auth_entry_xdr,
    inspect_external_xdr, parse_sep7_uri,
};
use crate::store::DappStore;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, PartialEq, Eq)]
struct PreparedGeneration { protection:u64, ledger:u64 }

enum PreparedOp {
    Payment {
        network: String,
        prepared: PreparedPayment,
    },
    Trustline {
        network: String,
        prepared: PreparedTrustline,
    },
    Offer {
        network: String,
        prepared: PreparedOffer,
    },
    CustomTx {
        network: String,
        wallet_name: String,
        unsigned_xdr: Vec<u8>,
        swap_deadline: Option<SwapDeadline>,
        claim_review:Option<serde_json::Value>,
    },
}

// A quote lease is local, single-consumption and account/network/node bound.
#[derive(Clone)]
struct SwapDeadline { wall_ms: u64, monotonic: std::time::Instant }
impl SwapDeadline {
    fn ensure_fresh(&self) -> Result<(), String> {
        let elapsed_ms = u64::try_from(self.monotonic.elapsed().as_millis()).unwrap_or(u64::MAX);
        if policy::is_quote_expired(self.wall_ms, 0, crate::store::now_unix_ms(), elapsed_ms) {
            return Err("quote_expired".to_owned());
        }
        Ok(())
    }
}
struct SwapQuoteLease {
    network: String, wallet_name: String, address: String, horizon: String,
    deadline: SwapDeadline, payload: serde_json::Value,
}

const FEE_BUMP_MAX_STROOPS: i64 = 50_000_000;

#[derive(Clone)]
struct FeeBumpReview {
    network: String,
    wallet_name: String,
    source: String,
    original_hash: String,
    horizon: String,
    fee_stroops: i64,
    unsigned_xdr: Vec<u8>,
    expires_at: u64,
    deadline: std::time::Instant,
}

fn fee_bump_bid(inner_fee: u32, operations: usize, per_op: u32) -> Option<i64> {
    if operations == 0 { return None; }
    let n = operations as u64;
    let total = (u64::from(inner_fee) * 10).div_ceil(n)
        .max(u64::from(per_op))
        .checked_mul(n.checked_add(1)?)?;
    if (200..=FEE_BUMP_MAX_STROOPS as u64).contains(&total) { Some(total as i64) } else { None }
}

impl FeeBumpReview {
    fn is_live(&self) -> bool {
        u64::try_from(policy::now_unix_secs()).unwrap_or(u64::MAX) < self.expires_at && std::time::Instant::now() < self.deadline
    }
}

struct MnemonicWalletDraft {
    id: String,
    record: WalletRecord,
    phrase: Zeroizing<String>,
    protection_inventory: Vec<WalletRecord>,
}

enum StagedProvisionOrigin {
    Generated { phrase: Zeroizing<String> },
    Imported,
    Derived,
}

struct StagedWalletProvision {
    seq: u64,
    network: String,
    origin: StagedProvisionOrigin,
    record: WalletRecord,
    protection_inventory: Vec<WalletRecord>,
    source_name: Option<String>,
    source_address: Option<String>,
    source_slot_id: Option<String>,
}

const MAX_STAGED_PROVISIONS: usize = 32;

fn ensure_custom_review_live(unsigned_xdr: &[u8]) -> Result<(), String> {
    let envelope = TransactionEnvelope::from_xdr(unsigned_xdr, Limits::none())
        .map_err(|error| error.to_string())?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "system clock is before Unix epoch".to_owned())?
        .as_secs();
    if classic_transaction_expiry(&envelope).is_some_and(|expires| now >= expires) {
        return Err("Prepared transaction has expired; prepare and review the transaction again".to_owned());
    }
    Ok(())
}

struct TempHomeGuard(Option<PathBuf>);

impl Drop for TempHomeGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

struct BridgeInner {
    home: PathBuf,
    persistent: bool,
    dapp_store: DappStore,
    network_nodes: Mutex<ops::NetworkNodesConfig>,
    mainnet_write_enabled: AtomicBool,
    lock_gate: SessionLockGate,
    blind_sign: BlindSignGate,
    fee_cache: Mutex<HashMap<String, (u32, std::time::Instant)>>,
    prepared: Mutex<HashMap<String, (PreparedGeneration, PreparedOp)>>,
    fee_bump_reviews: Mutex<HashMap<String, Arc<FeeBumpReview>>>,
    swap_quotes: Mutex<HashMap<String, SwapQuoteLease>>,
    active_submits: Mutex<HashMap<String, usize>>,
    mnemonic_draft: Mutex<Option<MnemonicWalletDraft>>,
    staged_provisions: Mutex<HashMap<String, StagedWalletProvision>>,
    protection_gate: Mutex<()>,
    protection_generation: AtomicU64,
    // Guarded by ledger_reads mutex; read-only inactive pauses do not retire signing approval.
    review_scope_generation: AtomicU64,
    ledger_reads: Mutex<crate::ledger_read::LedgerReads>,
    prep_seq: AtomicU64,
    _temp_guard: TempHomeGuard,
}

impl BridgeInner {
    fn open(data_dir: Option<PathBuf>) -> Result<Self, String> {
        let (home, persistent, dapp_store, guard) = match data_dir {
            Some(dir) => {
                let home = dir.join("fresnica-home");
                fs::create_dir_all(&home)
                    .map_err(|e| format!("unable to create fresnica-home: {e}"))?;
                let dapp_store = DappStore::open(&dir.join("fresnica-dapps.redb"))?;
                (home, true, dapp_store, TempHomeGuard(None))
            }
            None => {
                let n = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
                let home = std::env::temp_dir().join(format!(
                    "fresnica-bridge-headless-{}-{}",
                    std::process::id(),
                    n
                ));
                let _ = fs::remove_dir_all(&home);
                fs::create_dir_all(&home)
                    .map_err(|e| format!("unable to create headless home: {e}"))?;
                let dapp_store = DappStore::open_in_memory()?;
                (home.clone(), false, dapp_store, TempHomeGuard(Some(home)))
            }
        };
        let mut network_nodes: ops::NetworkNodesConfig = dapp_store
            .get_cache("config:network_nodes_v1")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        // Migrate legacy single-override endpoints if present
        if let Ok(Some(legacy_raw)) = dapp_store.get_cache("config:endpoints") {
            if let Ok(legacy_map) =
                serde_json::from_str::<HashMap<String, (Option<String>, Option<String>)>>(&legacy_raw)
            {
                for (net, (h_opt, r_opt)) in legacy_map {
                    if let Some(h) = h_opt {
                        if let Ok(norm) = ops::normalize_horizon_endpoint(&h) {
                            let _ = network_nodes.add_custom_node(&net, &norm);
                            let _ = network_nodes.select_node(&net, &norm);
                        }
                    }
                    if let Some(r) = r_opt {
                        if r.starts_with("https://") {
                            let _ = network_nodes.set_rpc_url(&net, Some(r));
                        }
                    }
                }
            }
        }
        network_nodes.sanitize();
        let mainnet_write = dapp_store
            .get_cache("config:mainnet_write")
            .ok()
            .flatten()
            .map(|s| s != "false")
            .unwrap_or(true);
        Ok(Self {
            home,
            persistent,
            dapp_store,
            network_nodes: Mutex::new(network_nodes),
            mainnet_write_enabled: AtomicBool::new(mainnet_write),
            lock_gate: SessionLockGate::new(),
            blind_sign: BlindSignGate::new(),
            fee_cache: Mutex::new(HashMap::new()),
            prepared: Mutex::new(HashMap::new()),
            fee_bump_reviews: Mutex::new(HashMap::new()),
            swap_quotes: Mutex::new(HashMap::new()),
            active_submits: Mutex::new(HashMap::new()),
            mnemonic_draft: Mutex::new(None),
            staged_provisions: Mutex::new(HashMap::new()),
            protection_gate: Mutex::new(()),
            protection_generation: AtomicU64::new(0),
            review_scope_generation: AtomicU64::new(0),
            ledger_reads: Mutex::new(crate::ledger_read::LedgerReads::default()),
            prep_seq: AtomicU64::new(1),
            _temp_guard: guard,
        })
    }

    fn persist_network_nodes(&self, cfg: &ops::NetworkNodesConfig) -> Result<(), String> {
        let encoded = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
        self.dapp_store.set_cache("config:network_nodes_v1", &encoded)
    }

    fn build_client(&self, network: &str) -> Result<FresnicaClient, String> {
        let mut profile = NetworkProfile::for_network(network)?;
        if let Ok(nodes) = self.network_nodes.lock() {
            if let Ok(hz) = nodes.active_horizon(network) {
                profile = profile.with_horizon_url(hz)?;
            }
            if let Some(rpc) = nodes.rpc_url(network) {
                profile = profile.with_rpc_url(rpc)?;
            }
        }
        FresnicaClient::from_profile(&self.home, profile)
    }

    fn build_client_for_endpoint(&self, network: &str, horizon_url: &str) -> Result<FresnicaClient, String> {
        let mut profile = NetworkProfile::for_network(network)?.with_horizon_url(horizon_url)?;
        if let Ok(nodes) = self.network_nodes.lock() {
            if let Some(rpc) = nodes.rpc_url(network) {
                profile = profile.with_rpc_url(rpc)?;
            }
        }
        FresnicaClient::from_profile(&self.home, profile)
    }

    fn active_ledger_endpoint(&self, network: &str) -> Result<String,String> {
        self.network_nodes.lock().map_err(|_| "node-read-unavailable".to_owned())?
            .active_horizon(network).map(str::to_owned)
    }
    fn effective_ledger_rpc(&self, network:&str)->Result<String,String>{
        let nodes=self.network_nodes.lock().map_err(|_|"node-read-unavailable")?;
        Ok(nodes.rpc_url(network).map(|v|v.trim().trim_end_matches('/').to_owned()).unwrap_or_else(||ops::default_soroban_rpc_url(network).to_owned()))
    }
    fn begin_ledger_read(&self, network:&str, name:&str, resource:&str) -> Result<crate::ledger_read::Lease,String> {
        let mut reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        let endpoint=self.active_ledger_endpoint(network)?;
        let address=if name.is_empty(){String::new()}else{
            let w=WalletStorage::new(&self.home)?.load(name)?;
            if !resource.starts_with("submission:")&&w.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true){return Err("node-read-request".into());}
            w.address
        };
        Ok(reads.issue(network.to_owned(),name.to_owned(),address,endpoint,resource))
    }
    fn validate_ledger_lease(&self, reads:&crate::ledger_read::LedgerReads, lease:&crate::ledger_read::Lease)->Result<(),String>{
        let current=reads.current(lease)&&self.active_ledger_endpoint(&lease.network)?==lease.endpoint
            && (lease.name.is_empty()||WalletStorage::new(&self.home).and_then(|s|s.load(&lease.name)).is_ok_and(|w|w.address==lease.address && (lease.resource.starts_with("submission:")||w.metadata.get("hidden").and_then(|v|v.as_bool())!=Some(true))));
        if current {self.lock_gate.ensure_unlocked()} else{Err("node-read-superseded".to_owned())}
    }
    fn finish_ledger_read(&self, lease:&crate::ledger_read::Lease, cache:Option<&str>)->Result<(),String>{
        let reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.validate_ledger_lease(&reads,lease)?;
        if let Some(payload)=cache {self.dapp_store.set_cache(&lease.key(),payload)?;}
        Ok(())
    }
    fn cached_market_snapshot(&self,network:&str,name:&str,resource:&str)->Result<Option<serde_json::Value>,String>{
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        let wallet=WalletStorage::new(&self.home)?.load(name.trim())?;
        if wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true){return Err("node-read-request".into());}
        let lease=crate::ledger_read::Lease{network:network.into(),name:wallet.name,address:wallet.address,
            endpoint:self.active_ledger_endpoint(network)?,resource:resource.into(),generation:0,request:0};
        let mut value=self.dapp_store.get_cache(&lease.key())?.and_then(|v|serde_json::from_str::<serde_json::Value>(&v).ok())
            .filter(|v|v["fetchedAtMs"].as_u64().is_some());
        if let Some(v)=&mut value{
            v["fromCache"]=json!(true);
            if resource=="claimable"&&self.dapp_store.get_cache(&claimable_discovery_key(&lease))?.as_deref()==Some("true"){v["everSeen"]=json!(true);}
        }
        Ok(value)
    }
    fn retire_review_scope(&self,reads:&mut crate::ledger_read::LedgerReads){
        self.review_scope_generation.fetch_add(1,Ordering::AcqRel);
        reads.retire();
    }
    fn retire_reads(&self)->Result<(),String>{
        let mut reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.retire_review_scope(&mut reads);
        self.prepared.lock().map_err(|_|"prepared map poisoned")?.clear();Ok(())
    }
    fn pause_reads(&self)->Result<(),String>{
        self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?.retire();Ok(())
    }
    fn verified_effect_endpoint(&self, network:&str, endpoint:&str,address:&str)->Result<String,String>{
        self.lock_gate.ensure_unlocked()?;
        crate::ledger_read::validate_address(address)?;
        let normalized=ops::normalize_horizon_endpoint(endpoint)?;
        if self.active_ledger_endpoint(network)?!=normalized{return Err("node-read-superseded".into());}
        Ok(normalized)
    }

    fn candidate_horizons(&self, network: &str) -> Result<Vec<String>, String> {
        let nodes = self.network_nodes.lock().map_err(|_| "network nodes poisoned".to_owned())?;
        nodes.candidate_horizons(network)
    }

    fn recommended_fee_stroops(&self, network: &str, horizon_url: &str, fallback_base_fee: u32) -> u32 {
        let key = format!("{network}:{horizon_url}");
        if let Ok(cache) = self.fee_cache.lock() {
            if let Some((fee, ts)) = cache.get(&key) {
                if ts.elapsed() < std::time::Duration::from_secs(15) {
                    return *fee;
                }
            }
        }
        let fee = ops::fetch_dynamic_fee_stroops(horizon_url, fallback_base_fee);
        if let Ok(mut cache) = self.fee_cache.lock() {
            cache.insert(key, (fee, std::time::Instant::now()));
        }
        fee
    }

    fn ensure_write_allowed(&self, network: &str) -> Result<(), String> {
        if network == "testnet" || self.mainnet_write_enabled.load(Ordering::Relaxed) {
            Ok(())
        } else {
            Err("Mainnet submission is disabled".to_owned())
        }
    }

    fn next_prep_id(&self, kind: &str) -> String {
        let n = self.prep_seq.fetch_add(1, Ordering::Relaxed);
        format!("{kind}-{n}")
    }

    // A short admission guard serializes review claim with protection rotation.
    // Never hold it across network calls; active_submits protects admitted writes.
    fn review_admission(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.protection_gate.try_lock().map_err(|_| "protection-busy".to_owned())
    }
    fn protection_generation(&self) -> Result<u64, String> {
        let _guard = self.review_admission()?;
        Ok(self.protection_generation.load(Ordering::Acquire))
    }
    fn review_commit_guard(&self, generation: u64) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        let guard = self.review_admission()?;
        if self.protection_generation.load(Ordering::Acquire) != generation {
            return Err("protection-context-changed".to_owned());
        }
        Ok(guard)
    }
    fn prepared_generation(&self)->Result<PreparedGeneration,String>{
        let _guard=self.review_admission()?;
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        Ok(PreparedGeneration{protection:self.protection_generation.load(Ordering::Acquire),ledger:self.review_scope_generation.load(Ordering::Acquire)})
    }
    fn store_prepared(&self,generation:PreparedGeneration,kind:&str,op:PreparedOp)->Result<String,String>{
        let _admission=self.review_commit_guard(generation.protection)?;
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        if self.review_scope_generation.load(Ordering::Acquire)!=generation.ledger{return Err("prepared-context-retired".into())}
        let id=self.next_prep_id(kind);
        let mut map=self.prepared.lock().map_err(|_|"prepared map poisoned")?;
        if map.len()>=32{map.clear();}
        map.insert(id.clone(),(generation,op));Ok(id)
    }
    // The caller holds review_admission. Remove first, then reject retired
    // generations. The returned epoch is verified again when the submission
    // scope is captured, closing the take->scope retirement race.
    fn take_prepared(&self,prep_id:&str)->Result<(PreparedOp,PreparedGeneration),String>{
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        let (generation,op)=self.prepared.lock().map_err(|_|"prepared map poisoned")?.remove(prep_id)
            .ok_or("prepared transaction expired or already consumed")?;
        if generation.protection!=self.protection_generation.load(Ordering::Acquire)||generation.ledger!=self.review_scope_generation.load(Ordering::Acquire){
            return Err("prepared-context-retired".into())
        }
        Ok((op,generation))
    }

    fn begin_submit(&self, name: &str, address: Option<&str>) -> Result<ActiveSubmit<'_>, String> {
        let mut active = self.active_submits.lock().map_err(|_| "account-removal-state-unknown".to_owned())?;
        let current = WalletStorage::new(&self.home)?.load(name)?;
        if current.watch_only() || address.is_some_and(|expected| expected != current.address) {
            return Err("account-signing-target-changed".to_owned());
        }
        if active.contains_key(&current.address){return Err("account-submission-in-progress".into());}
        active.insert(current.address.clone(),1);
        Ok(ActiveSubmit { inner: self, address: current.address })
    }

    // Capture under the pre-sign review admission. Native proof reads and
    // signing can run without holding either context mutex.
    fn submission_scope(&self,network:&str,name:&str,address:&str)->Result<SubmissionScope,String>{
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.lock_gate.ensure_unlocked()?;
        Ok(SubmissionScope{protection:self.protection_generation.load(Ordering::Acquire),ledger:self.review_scope_generation.load(Ordering::Acquire),
            network:network.into(),name:name.into(),address:address.into(),endpoint:self.active_ledger_endpoint(network)?})
    }
    fn admit_submission_claim(&self,scope:&SubmissionScope,claim:&mut dyn FnMut()->Result<String,String>)->Result<String,String>{
        let _protection=self.review_commit_guard(scope.protection)?;
        let _reads=self.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        if self.review_scope_generation.load(Ordering::Acquire)!=scope.ledger||self.active_ledger_endpoint(&scope.network)?!=scope.endpoint{
            return Err("submission-context-retired".into());
        }
        self.ensure_write_allowed(&scope.network)?;self.lock_gate.ensure_unlocked()?;
        let wallet=WalletStorage::new(&self.home)?.load(&scope.name)?;
        if wallet.address!=scope.address||wallet.watch_only()||wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true){
            return Err("account-signing-target-changed".into());
        }
        // Claim fsync is the linearization point. Lock/retirement cannot pass
        // this gate until the claim completes; network POST is outside it.
        claim()
    }
    fn ensure_prepare_write_clear(&self,client:&FresnicaClient,address:&str)->Result<(),String>{
        let active=self.active_submits.lock().map_err(|_|"account-submission-state-unknown")?;
        if active.contains_key(address){return Err("account-submission-in-progress".into());}
        let _=client;Ok(())
    }

    fn reinsert_prepared(&self,scope:&SubmissionScope,prep_id:String,op:PreparedOp){
        let Ok(_guard)=self.review_commit_guard(scope.protection)else{return};
        let Ok(_reads)=self.ledger_reads.lock()else{return};
        if self.lock_gate.ensure_unlocked().is_err()||self.review_scope_generation.load(Ordering::Acquire)!=scope.ledger||
            self.active_ledger_endpoint(&scope.network).ok().as_deref()!=Some(scope.endpoint.as_str()){return}
        if let Ok(mut map)=self.prepared.lock(){
            map.insert(prep_id,(PreparedGeneration{protection:scope.protection,ledger:scope.ledger},op));
        }
    }
}

struct SubmissionScope{
    protection:u64,ledger:u64,network:String,name:String,address:String,endpoint:String,
}
fn set_wallet_hidden_checked(inner:&BridgeInner,network:Option<&str>,name:&str,expected:Option<&str>,hidden:bool)->Result<String,String>{
    let _protection=inner.protection_gate.lock().map_err(|_|"protection-busy")?;
    let mut reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
    inner.lock_gate.ensure_unlocked()?;
    if name.trim().is_empty(){return Err("account-hide-target-changed".into());}
    let storage=WalletStorage::new(&inner.home)?;
    let mut record=storage.load(name.trim())?;
    if expected.is_some_and(|addr|addr.trim().is_empty()||addr.trim()!=record.address)
        ||network.is_some_and(|net|!wallet_available_on_network(&record,net)){
        return Err("account-hide-target-changed".into());
    }
    let out_net=network.unwrap_or(&record.network);
    let visible=|w:&WalletRecord|!is_hidden(w);
    if hidden==!visible(&record){return serde_json::to_string(&wallet_to_json_for_network(&record,out_net)).map_err(|e|e.to_string());}
    if hidden{
        if needs_backup(&record){
            return Err("account-hide-requires-verified-backup".into());
        }
        let others=storage.list()?;
        for net in ["mainnet","testnet"]{
            if wallet_available_on_network(&record,net)&&!others.iter().any(|w|w.name!=record.name&&visible(w)&&wallet_available_on_network(w,net)){
                return Err("account-hide-requires-visible-account".into());
            }
        }
    }
    record.metadata.insert("hidden".into(),json!(hidden));
    storage.save(&record,true)?;inner.retire_review_scope(&mut reads);
    serde_json::to_string(&wallet_to_json_for_network(&record,out_net)).map_err(|e|e.to_string())
}
struct ActiveSubmit<'a> { inner: &'a BridgeInner, address: String }
impl Drop for ActiveSubmit<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.inner.active_submits.lock() {
            if let Some(count) = active.get_mut(&self.address) {
                *count -= 1;
                if *count == 0 { active.remove(&self.address); }
            }
        }
    }
}

trait FeeBumpGateway {
    fn transaction_exists(&self, hash: &str) -> Result<bool, String>;
    fn fee_account(&self, source: &str) -> Result<serde_json::Value, String>;
    fn ledger_parameters(&self) -> Result<fresnica_client::horizon_gateway::LedgerParameters, String>;
    fn submit_fee_bump(&self, signed_xdr: &str) -> Result<serde_json::Value, fresnica_client::SubmissionError>;
}

impl FeeBumpGateway for HorizonGateway {
    fn transaction_exists(&self, hash: &str) -> Result<bool, String> {
        self.get_transaction(hash).map(|row| row.is_some())
    }
    fn fee_account(&self, source: &str) -> Result<serde_json::Value, String> { self.get_account(source) }
    fn ledger_parameters(&self) -> Result<fresnica_client::horizon_gateway::LedgerParameters, String> {
        self.get_ledger_parameters()
    }
    fn submit_fee_bump(&self, signed_xdr: &str) -> Result<serde_json::Value, fresnica_client::SubmissionError> {
        self.submit_transaction(signed_xdr)
    }
}

fn fee_bump_account(
    gw: &impl FeeBumpGateway, source: &str, original_hash: &str, signed_xdr: &str,
) -> Result<serde_json::Value, String> {
    // Treat a failed status read as unknown, not as eligible.
    if gw.transaction_exists(original_hash)? {
        return Err("fee-bump-unavailable".to_owned());
    }
    let envelope = fresnica_client::parse_transaction_xdr(
        &STANDARD.decode(signed_xdr).map_err(|_| "fee-bump-unavailable".to_owned())?,
    )?;
    let TransactionEnvelope::Tx(tx) = envelope else {
        return Err("fee-bump-unavailable".to_owned());
    };
    let account = gw.fee_account(source)?;
    let authorization = LedgerAccountAuthorization::from_horizon(&account)?;
    if account_sequence(&account)? >= tx.tx.seq_num.0 || authorization.account_id != source ||
        !authorization.signers.iter().any(|s| s.condition.kind == LedgerSignerKind::Ed25519PublicKey &&
            s.condition.key == source && s.weight >= authorization.low_threshold.max(1))
    {
        return Err("fee-bump-unavailable".to_owned());
    }
    Ok(account)
}

// Port of original preflightPathPayment.ts (dd4227b7), for our same-account
// strict-send route. Read all balance authority again before XDR construction;
// missing or malformed ledger data is not a zero balance.
fn assert_swap_preflight(
    account: &serde_json::Value, source: &str, send: &str, destination: &str,
    send_amount: i64, dest_amount: i64, reserve: i64, fee: u32,
) -> Result<(), String> {
    if account["account_id"] != source || reserve < 0 { return Err("quote_unavailable".into()); }
    let count = |field: &str| -> Result<i64, String> {
        account[field].as_u64().or_else(|| account[field].as_str()?.parse().ok())
            .filter(|value| *value <= u32::MAX as u64)
            .map(|value| value as i64).ok_or("quote_unavailable".into())
    };
    let reserve_units = (2 + count("subentry_count")? + count("num_sponsoring")? - count("num_sponsored")?).max(0);
    let lines = account["balances"].as_array().ok_or("quote_unavailable")?;
    let amount = |line: &serde_json::Value, field: &str| -> Result<i128, String> {
        let value = line[field].as_str().ok_or("quote_unavailable")?;
        // Exact original amount grammar, including zero.
        let canonical = value.split_once('.').map_or(value, |(whole,_)| whole);
        if value.len() > 20 || canonical.len() > 1 && canonical.starts_with('0') ||
            value.ends_with('.') || value.trim() != value { return Err("quote_unavailable".into()); }
        Ok(fresnica_client::parse_stroops(value, false).map_err(|_| "quote_unavailable")? as i128)
    };
    let find = |asset: &str| -> Option<&serde_json::Value> {
        if asset == "XLM" { return lines.iter().find(|line| line["asset_type"] == "native"); }
        let (code, issuer) = asset.split_once(':')?;
        lines.iter().find(|line| matches!(line["asset_type"].as_str(), Some("credit_alphanum4" | "credit_alphanum12"))
            && line["asset_code"] == code && line["asset_issuer"] == issuer)
    };
    let native = find("XLM").ok_or("insufficient_source")?;
    let native_available = amount(native, "balance")? - amount(native, "selling_liabilities")?
        - reserve_units as i128 * reserve as i128 - fee as i128;
    if native_available < 0 { return Err("insufficient_source".into()); }
    let external = |a: &str| a.split_once(':').is_some_and(|(_,issuer)| issuer != source);
    if send == "XLM" && send_amount as i128 > native_available { return Err("insufficient_source".into()); }
    if external(send) {
        let line = find(send).ok_or("insufficient_source")?;
        if line["is_authorized"] != true { return Err("not_authorized".into()); }
        if send_amount as i128 > amount(line, "balance")? - amount(line, "selling_liabilities")? {
            return Err("insufficient_source".into());
        }
    }
    if destination == "XLM" && amount(native, "balance")?
        + if native.get("buying_liabilities").is_some() { amount(native, "buying_liabilities")? } else { 0 }
        + dest_amount as i128 > i64::MAX as i128 { return Err("line_full".into()); }
    if external(destination) {
        let line = find(destination).ok_or("destination_no_trust")?;
        if line["is_authorized"] != true { return Err("not_authorized".into()); }
        if amount(line, "balance")? + amount(line, "buying_liabilities")? + dest_amount as i128 > amount(line, "limit")? {
            return Err("line_full".into());
        }
    }
    Ok(())
}

fn fetch_dapp_detail_inner(inner:&BridgeInner,lease:&crate::ledger_read::Lease,id:&str,force:bool)->Result<String,String>{
    let network=lease.network.as_str();
            let now=crate::store::now_unix_ms();
            let cache=cached_dapp_detail(&inner,network,id)?;
            if !force { if let Some(v)=&cache{
                if now.checked_sub(v["fetchedAtMs"].as_u64().unwrap_or(0)).is_some_and(|age|age<24*60*60*1000){
                    inner.finish_ledger_read(lease,None)?;
                    let mut v=v.clone();v["stale"]=json!(false);return Ok(v.to_string())
                }
            }
            }
            let key=format!("cache:{network}:dapp_detail_v1:{id}");
            let failure=format!("{key}:retry");
            if inner.dapp_store.get_cache(&failure)?.and_then(|v|v.parse::<u64>().ok()).is_some_and(|until|until>now){
                inner.finish_ledger_read(lease,None)?;
                return cache.map(|v|v.to_string()).ok_or("dapp-detail-unavailable".into())
            }
            let detail=ops::fetch_fchain_dapp_detail(network,id);
            let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,lease)?;
            match detail{
                Ok(value)=>{
                    let v=json!({"detail":value,"network":network,"fetchedAtMs":crate::store::now_unix_ms(),"fromCache":false,"stale":false});
                    inner.dapp_store.set_bounded_public_media_cache(&key,&v.to_string(),&format!("cache:{network}:dapp_detail_v1:"),"dapp_detail_v1:",1000,8*1024*1024)?;
                    inner.dapp_store.set_bounded_public_media_cache(&failure,"0",&format!("cache:{network}:dapp_detail_v1:"),"dapp_detail_v1:",1000,8*1024*1024)?;
                    Ok(v.to_string())
                }
                Err(_)=>{
                    inner.dapp_store.set_bounded_public_media_cache(&failure,&crate::store::now_unix_ms().saturating_add(30_000).to_string(),&format!("cache:{network}:dapp_detail_v1:"),"dapp_detail_v1:",1000,8*1024*1024)?;
                    cache.map(|v|v.to_string()).ok_or("dapp-detail-unavailable".into())
                }
            }
}

fn cached_dapp_detail(inner:&BridgeInner,network:&str,id:&str)->Result<Option<serde_json::Value>,String>{
    if !matches!(network,"mainnet"|"testnet")||!ops::valid_dapp_detail_id(id){return Err("dapp-detail-invalid".into())}
    Ok(inner.dapp_store.get_cache(&format!("cache:{network}:dapp_detail_v1:{id}"))?.and_then(|s|serde_json::from_str::<serde_json::Value>(&s).ok())
        .filter(|v|v["network"]==network&&v["detail"]["id"]==id&&v["fetchedAtMs"].as_u64().is_some_and(|t|t>0))
        .map(|mut v|{v["fromCache"]=json!(true);v["stale"]=json!(true);v}))
}

fn dapp_icon_v2_key(url:&str)->String{format!("{}:raster-v2",ops::dapp_icon_cache_key(url))}
fn cached_dapp_icon(inner:&BridgeInner,url:&str)->Result<Option<(String,u64)>,String>{
    Ok(inner.dapp_store.get_cache(&dapp_icon_v2_key(url))?.and_then(|s|serde_json::from_str::<serde_json::Value>(&s).ok()).and_then(|v|{
        let uri=v["uri"].as_str()?;let time=v["savedAt"].as_u64()?;
        (v["url"]==url&&uri.starts_with("data:image/png;base64,")&&time>0&&uri.len()<=262_144).then(||(uri.to_owned(),time))
    }))
}

fn cached_dapp_catalog(inner:&BridgeInner,network:&str)->Result<Option<serde_json::Value>,String>{
    let key=format!("cache:{network}:dapp_catalog_v2");
    Ok(inner.dapp_store.get_cache(&key)?.and_then(|v|serde_json::from_str::<serde_json::Value>(&v).ok())
        .filter(|v|v["network"]==network&&v["schemaVersion"]==1&&v["fetchedAtMs"].as_u64().is_some_and(|t|t>0)&&v["entries"].as_array().is_some_and(|rows|rows.len()<=500))
        .map(|mut v|{v["fromCache"]=json!(true);v["stale"]=json!(true);v}))
}

fn fetch_dapp_catalog_snapshot_inner(inner:&BridgeInner,lease:&crate::ledger_read::Lease)->Result<serde_json::Value,String>{
    let result=ops::fetch_fchain_dapp_catalog(&lease.network);
    let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
    inner.validate_ledger_lease(&reads,lease)?;
    match result{
        Ok(mut v)=>{
            v["schemaVersion"]=json!(1);v["network"]=json!(lease.network);
            v["fetchedAtMs"]=json!(crate::store::now_unix_ms());v["fromCache"]=json!(false);v["stale"]=json!(false);
            inner.dapp_store.set_cache(&format!("cache:{}:dapp_catalog_v2",lease.network),&v.to_string())?;
            Ok(v)
        }
        Err(_)=>cached_dapp_catalog(inner,&lease.network)?.ok_or("dapp-catalog-unavailable".into()),
    }
}

// Original assertPaymentSourceCanSendAsset (dd4227b7) with Horizon-native
// values. Malformed authority is lookup-failed, not an ineligible/zero account.
// Select from the same authoritative account read. Recheck the chosen
// identity through the normal asset-specific read before enabling Continue.
fn send_fallback(account:&serde_json::Value,source:&str,reserve:i64,fee:u32)->Option<String>{
    account["balances"].as_array()?.iter().find_map(|line|{
        if line["is_authorized"]!=true {return None}
        let code=line["asset_code"].as_str()?;
        let issuer=line["asset_issuer"].as_str()?;
        if !(1..=12).contains(&code.len()) || !code.bytes().all(|b|b.is_ascii_alphanumeric())
            || stellar_strkey::ed25519::PublicKey::from_string(issuer).ok()?.to_string()!=issuer {return None}
        let asset=format!("{code}:{issuer}");
        let (max,eligible)=send_availability(account,source,&asset,reserve,fee).ok()?;
        (eligible && max>0).then_some(asset)
    })
}

fn send_availability(account:&serde_json::Value,source:&str,asset:&str,reserve:i64,fee:u32)->Result<(i64,bool),String>{
    if account["account_id"]!=source || reserve<0 {return Err("node-read-protocol".into());}
    let available=|line:&serde_json::Value|->Result<i128,String>{
        let amount=|key:&str|->Result<i128,String>{
            let value=line[key].as_str().ok_or("node-read-protocol")?;
            let parsed=fresnica_client::parse_stroops(value,false).map_err(|_|"node-read-protocol")?;
            if parsed<0{return Err("node-read-protocol".into());}
            Ok(parsed as i128)
        };
        Ok(amount("balance")?-amount("selling_liabilities")?)
    };
    let lines=account["balances"].as_array().ok_or("node-read-protocol")?;
    let count=|field:&str|->Result<i128,String>{
        account[field].as_u64().or_else(||account[field].as_str()?.parse().ok())
            .filter(|v|*v<=u32::MAX as u64).map(i128::from).ok_or("node-read-protocol".into())
    };
    let mut native=lines.iter().filter(|row|row["asset_type"]=="native");
    let Some(line)=native.next() else{return Err("node-read-protocol".into())};
    if native.next().is_some(){return Err("node-read-protocol".into());}
    let units=(2+count("subentry_count")?+count("num_sponsoring")?-count("num_sponsored")?).max(0);
    let free=available(line)?-units*reserve as i128-fee as i128;
    if asset=="XLM"{return Ok((i64::try_from(free.max(0)).map_err(|_|"node-read-protocol")?,free>=0))}
    let (code,issuer)=asset.split_once(':').ok_or("invalid-request-asset")?;
    if issuer==source{return Err("send-asset-unavailable".into())}
    let mut matching=lines.iter().filter(|row|matches!(row["asset_type"].as_str(),Some("credit_alphanum4"|"credit_alphanum12"))
        &&row["asset_code"]==code&&row["asset_issuer"]==issuer);
    let Some(line)=matching.next() else{return Err("send-asset-unavailable".into())};
    if matching.next().is_some(){return Err("node-read-protocol".into());}
    let authorized=line["is_authorized"].as_bool().ok_or("node-read-protocol")?;
    if !authorized{return Err("send-asset-unavailable".into())}
    Ok((i64::try_from(available(line)?.max(0)).map_err(|_|"node-read-protocol")?,free>=0))
}
fn request_payer_eligible(account:&serde_json::Value,source:&str,asset:&str,requested:i64,reserve:i64,fee:u32)->Result<bool,String>{
    if requested<=0{return Err("node-read-protocol".into())}
    match send_availability(account,source,asset,reserve,fee){
        Ok((available,can_pay_fee))=>Ok(can_pay_fee&&available>=requested),
        Err(e) if e=="send-asset-unavailable"=>Ok(false),
        Err(e)=>Err(e)
    }
}

fn offer_review_details_json(details:&OfferReviewDetails)->serde_json::Value{
    match details{
        OfferReviewDetails::Trade{side,base,counter,amount,price,requested_price,price_n,price_d,total,trustline_asset,trustline_limit}=>json!({
            "kind":"trade","side":side.label(),"base":base,"counter":counter,"amount":amount,"price":price,"requestedPrice":requested_price,
            "priceN":price_n,"priceD":price_d,"total":total,"trustlineAsset":trustline_asset,"trustlineLimit":trustline_limit
        }),
        OfferReviewDetails::Cancel{selling,buying}=>json!({"kind":"cancel","selling":selling,"buying":buying}),
    }
}

fn check_fee_bump_balance(account: &serde_json::Value, base_reserve: i64, fee: i64) -> Result<(), String> {
    let native = account.get("balances").and_then(|v| v.as_array())
        .and_then(|rows| rows.iter().find(|row| row["asset_type"] == "native"))
        .ok_or_else(|| "fee-bump-fee-unavailable".to_owned())?;
    let reserve = minimum_balance_stroops(account, base_reserve)?;
    let available = balance_stroops(native, "balance")?
        .saturating_sub(balance_stroops(native, "selling_liabilities")?)
        .saturating_sub(reserve);
    if fee > available { Err("fee-bump-fee-unavailable".to_owned()) } else { Ok(()) }
}

fn submit_fee_bump_review<G: FeeBumpGateway>(
    inner: &BridgeInner, network: &str, wallet_name: &str, source: &str, prep_id: &str,
    gateway: impl FnOnce(&str) -> G,
    sign: impl FnOnce(&WalletRecord, Vec<u8>) -> Result<Vec<u8>, String>,
) -> Result<String, String> {
    inner.ensure_write_allowed(network)?;
    inner.lock_gate.ensure_unlocked()?;
    let unavailable = || "fee-bump-unavailable".to_owned();
    let admission = inner.review_admission()?;
    let review = inner.fee_bump_reviews.lock().map_err(|_| unavailable())?
        .get(prep_id).cloned().ok_or_else(unavailable)?;
    if !review.is_live() || review.network != network || review.wallet_name != wallet_name || review.source != source {
        return Err(unavailable());
    }
    let _active = inner.begin_submit(wallet_name, Some(source))?;
    let scope=inner.submission_scope(network,wallet_name,source)?;
    drop(admission);
    let client = inner.build_client(network)?;
    if client.network_profile().horizon_url() != review.horizon {
        return Err(unavailable());
    }
    let wallet = client.resolve_wallet(Some(wallet_name))?;
    if wallet.watch_only() || wallet.address != source { return Err(unavailable()); }
    let candidate = client.pending_fee_bump(source, &review.original_hash)?;
    let gw = gateway(&review.horizon);
    let fee_account = fee_bump_account(&gw, source, &review.original_hash, &candidate.signed_xdr)?;
    let params = gw.ledger_parameters()?;
    let min_fee = fee_bump_bid(candidate.inner_fee_stroops, candidate.operation_count, params.base_fee_in_stroops)
        .ok_or_else(|| "fee-bump-fee-unavailable".to_owned())?;
    if review.fee_stroops < min_fee { return Err("fee-bump-fee-unavailable".to_owned()); }
    check_fee_bump_balance(&fee_account, params.base_reserve_in_stroops, review.fee_stroops)?;
    let original = ops::build_fee_bump_envelope(&candidate.signed_xdr, source, review.fee_stroops)?;
    if review.unsigned_xdr != original || !review.is_live() { return Err(unavailable()); }
    inner.lock_gate.ensure_unlocked()?;
    let signed = sign(&wallet, original)?;
    let envelope = fresnica_client::parse_transaction_xdr(&signed)?;
    let unsigned = fresnica_client::parse_transaction_xdr(&review.unsigned_xdr)?;
    if !has_valid_transaction_signature(&envelope, network, source)? ||
        client.fee_bump_transaction_hash(&envelope)? != client.fee_bump_transaction_hash(&unsigned)?
    {
        return Err(unavailable());
    }
    let outer_hash = client.fee_bump_transaction_hash(&envelope)?;
    let mut claim=||{
        let mut pending_reviews=inner.fee_bump_reviews.lock().map_err(|_|unavailable())?;
        if !review.is_live()||!pending_reviews.get(prep_id).is_some_and(|r|Arc::ptr_eq(r,&review)){
            return Err(unavailable());
        }
        let claimed=client.claim_signed_submission(source,&signed,Some(&review.original_hash))?;
        if claimed!=outer_hash{return Err(unavailable());}
        pending_reviews.remove(prep_id);
        Ok(claimed)
    };
    inner.admit_submission_claim(&scope,&mut claim)?;

    // Never rebuild or retry a fee-bump automatically, including on tx_bad_seq.
    // Preserve the original hash for reconciliation, including on ambiguous responses.
    let result=gw.submit_fee_bump(&STANDARD.encode(signed));
    match client.finish_signed_submission(source,&outer_hash,result){
        Ok(sub)=>Ok(json!({"hash":sub.hash,"ledger":sub.ledger}).to_string()),
        Err(e) if e.ends_with(": tx_insufficient_fee")=>Err("fee-bump-fee-unavailable".to_owned()),
        Err(e) if e.starts_with("Transaction rejected")=>Err(e),
        _=>Err(format!("fee-bump-status-unknown {outer_hash}")),
    }
}


fn is_local_signing_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("passcode")
        || lower.contains("passphrase")
        || lower.contains("unlock key")
        || lower.contains("system-auth")
        || lower.contains("watch-only")
}

fn decode_unlock_key_b64(unlock_key_b64: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let key_bytes = Zeroizing::new(
        STANDARD
            .decode(unlock_key_b64.trim())
            .map_err(|e| format!("invalid base64 unlock key: {e}"))?,
    );
    if key_bytes.len() != 32 {
        return Err(format!(
            "invalid unlock key length: expected 32 bytes, got {}",
            key_bytes.len()
        ));
    }
    Ok(key_bytes)
}

// Pre-v28 records do not distinguish imported from generated mnemonics. Never
// infer proof of backup from the presence of an encrypted signer.
fn is_hidden(w: &WalletRecord) -> bool {
    w.metadata.get("hidden").and_then(|v| v.as_bool()) == Some(true)
}

fn is_supported_network(network: &str) -> bool {
    matches!(network, "mainnet" | "testnet")
}

fn wallet_available_on_network(w: &WalletRecord, network: &str) -> bool {
    is_supported_network(network) && (w.address.starts_with('G') || w.network == network)
}

fn wallet_to_json_for_network(w: &WalletRecord, network: &str) -> serde_json::Value {
    let mut obj = wallet_to_json(w);
    if w.address.starts_with('G') && is_supported_network(network) {
        obj["network"] = json!(network);
    }
    obj
}

fn needs_backup(w: &WalletRecord) -> bool {
    match w.wallet_type.as_str() {
        "watch-only" | "secret" => false,
        "mnemonic" => w.metadata.get("backupVerified").and_then(|v| v.as_bool()) != Some(true),
        _ => true,
    }
}

fn store_backup_state(w: &mut WalletRecord, verified: bool) {
    w.metadata.insert("backupVerified".to_owned(), json!(verified));
}

fn preserve_account_identity_metadata(
    src: &serde_json::Map<String, serde_json::Value>,
    dst: &mut serde_json::Map<String, serde_json::Value>,
) {
    if let Some(label) = src.get("label") {
        dst.insert("label".to_owned(), label.clone());
    }
    if let Some(hidden) = src.get("hidden") {
        dst.insert("hidden".to_owned(), hidden.clone());
    }
}

fn ensure_no_pending_submission(
    inner: &BridgeInner,
    address: &str,
    err_code: &str,
) -> Result<(), String> {
    let active = inner
        .active_submits
        .lock()
        .map_err(|_| "account-removal-state-unknown".to_owned())?;
    if active.contains_key(address) {
        return Err(err_code.to_owned());
    }
    if fresnica_client::transaction::account_has_pending_submission(&inner.home, address)
        .map_err(|_| "account-removal-state-unknown".to_owned())?
    {
        return Err(err_code.to_owned());
    }
    Ok(())
}

fn validate_mnemonic_import_options<'a>(
    account_index: u32,
    language: &'a str,
) -> Result<Option<&'a str>, String> {
    if account_index > 0x7fff_ffff {
        return Err("invalid-derivation-index".to_owned());
    }
    let trimmed = language.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    const SUPPORTED: [&str; 8] = [
        "english",
        "chinese_simplified",
        "chinese_traditional",
        "french",
        "italian",
        "japanese",
        "korean",
        "spanish",
    ];
    if !SUPPORTED.contains(&trimmed) {
        return Err("invalid-mnemonic-language".to_owned());
    }
    Ok(Some(trimmed))
}

fn insert_staged_provision(
    inner: &BridgeInner,
    network: &str,
    origin: StagedProvisionOrigin,
    record: WalletRecord,
    protection_inventory: Vec<WalletRecord>,
    source: Option<(String, String, String)>,
) -> Result<String, String> {
    let seq = inner.prep_seq.fetch_add(1, Ordering::Relaxed);
    let handle = format!("nsh-staged:{seq}:{}", record.address);
    let (source_name, source_address, source_slot_id) = match source {
        Some((n, a, s)) => (Some(n), Some(a), Some(s)),
        None => (None, None, None),
    };
    let mut map = inner
        .staged_provisions
        .lock()
        .map_err(|_| "staged-provision-unavailable".to_owned())?;
    while map.len() >= MAX_STAGED_PROVISIONS {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, v)| v.seq)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        } else {
            break;
        }
    }
    map.insert(
        handle.clone(),
        StagedWalletProvision {
            seq,
            network: network.to_owned(),
            origin,
            record,
            protection_inventory,
            source_name,
            source_address,
            source_slot_id,
        },
    );
    Ok(handle)
}

fn find_wallet_by_envelope_identity(
    storage: &WalletStorage,
    network: &str,
    envelope_json: &str,
    expected_public_key: &str,
) -> Result<Option<WalletRecord>, String> {
    let expected_pk = expected_public_key.trim();
    if expected_pk.is_empty() || envelope_json.is_empty() {
        return Ok(None);
    }
    for w in storage.list()? {
        if w.watch_only() || !wallet_available_on_network(&w, network) || w.address != expected_pk {
            continue;
        }
        let Ok(slot) = system_auth_slot(&w) else {
            continue;
        };
        let identity = format!("{}:{}:{}:{}", w.name, w.address, network, slot.storage_id());
        if identity == envelope_json {
            return Ok(Some(w));
        }
    }
    Ok(None)
}

fn unique_wallet_name(storage: &WalletStorage, requested: &str) -> Result<String, String> {
    let existing: std::collections::HashSet<String> =
        storage.list()?.into_iter().map(|w| w.name).collect();
    let base = {
        let trimmed = requested.trim();
        if trimmed.is_empty() { "Stellar account" } else { trimmed }
    };
    if !existing.contains(base) {
        return Ok(base.to_owned());
    }
    for idx in 2..=10_000 {
        let candidate = format!("{base} {idx}");
        if !existing.contains(&candidate) {
            return Ok(candidate);
        }
    }
    Err("unable to allocate unique wallet name".to_owned())
}

fn save_or_upgrade_visible_watch_only(
    storage: &WalletStorage,
    mut incoming: WalletRecord,
) -> Result<(WalletRecord, bool), String> {
    let matches: Vec<_> = storage
        .list()?
        .into_iter()
        .filter(|w| w.address == incoming.address)
        .collect();
    if matches.len() > 1 {
        return Err("duplicate-account-identity".to_owned());
    }
    if let Some(current) = matches.first() {
        if !current.watch_only() || is_hidden(current) {
            return Err("duplicate-account-identity".to_owned());
        }
        incoming.name = current.name.clone();
        preserve_account_identity_metadata(&current.metadata, &mut incoming.metadata);
        storage.save(&incoming, true)?;
        return Ok((incoming, true));
    }
    storage.save(&incoming, false)?;
    Ok((incoming, false))
}

fn detach_wallet_signer_impl(
    inner: &BridgeInner,
    network: &str,
    name: &str,
    expected_address: Option<&str>,
    expected_slot_id: Option<&str>,
    passcode: &str,
) -> Result<(WalletRecord, Vec<String>), String> {
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    inner.lock_gate.ensure_unlocked()?;
    if !is_supported_network(network) || name.trim().is_empty() {
        return Err("account-detach-target-changed".to_owned());
    }
    let passcode = Zeroizing::new(passcode.to_owned());
    let _client = inner.build_client(network)?;
    let storage = WalletStorage::new(&inner.home)?;
    let record = storage.load(name.trim())?;
    if !wallet_available_on_network(&record, network)
        || expected_address.is_some_and(|addr| addr.is_empty() || addr != record.address)
    {
        return Err("account-detach-target-changed".to_owned());
    }
    if record.watch_only() || is_hidden(&record) {
        return Err("watch-only-conversion-unavailable".to_owned());
    }
    if needs_backup(&record) {
        return Err("account-delete-requires-verified-backup".to_owned());
    }
    if storage.list()?.iter().filter(|w| w.address == record.address).count() != 1 {
        return Err("watch-only-conversion-unavailable".to_owned());
    }
    if let Some(expected_slot) = expected_slot_id {
        if expected_slot.is_empty() {
            return Err("watch-only-conversion-retired".to_owned());
        }
        let actual_slot = system_auth_slot(&record)?.storage_id();
        if actual_slot != expected_slot {
            return Err("watch-only-conversion-retired".to_owned());
        }
    }
    ensure_no_pending_submission(inner, &record.address, "watch-only-conversion-pending")?;
    let mut updated = detach_signer_record(&record, passcode.as_str())?;
    preserve_account_identity_metadata(&record.metadata, &mut updated.metadata);
    let mut reads = inner
        .ledger_reads
        .lock()
        .map_err(|_| "node-read-unavailable".to_owned())?;
    storage.save(&updated, true)?;
    inner.retire_review_scope(&mut reads);
    drop(reads);
    let mut cleanup_errors = Vec::new();
    for net in ["mainnet", "testnet"] {
        if let Err(err) = inner.dapp_store.clear_wallet_scope(net, name.trim()) {
            cleanup_errors.push(format!("{net}:{err}"));
        }
    }
    Ok((updated, cleanup_errors))
}

enum SlotExpectation<'a> {
    LegacyUnchecked,
    Checked(&'a str),
}

fn remove_wallet_impl(
    inner: &BridgeInner,
    network: &str,
    name: &str,
    expected_address: &str,
    expected_slot_id: SlotExpectation<'_>,
) -> Result<Vec<String>, String> {
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    let storage = WalletStorage::new(&inner.home)?;
    inner.lock_gate.ensure_unlocked()?;
    if !is_supported_network(network) || name.trim().is_empty() || expected_address.is_empty() {
        return Err("account-removal-target-changed".to_owned());
    }
    let record = storage.load(name.trim())?;
    if !wallet_available_on_network(&record, network) || record.address != expected_address {
        return Err("account-removal-target-changed".to_owned());
    }
    if let SlotExpectation::Checked(expected_slot) = expected_slot_id {
        if record.watch_only() {
            if !expected_slot.is_empty() {
                return Err("account-removal-target-changed".to_owned());
            }
        } else {
            if expected_slot.is_empty() {
                return Err("account-removal-target-changed".to_owned());
            }
            let actual_slot = system_auth_slot(&record)?.storage_id();
            if actual_slot != expected_slot {
                return Err("account-removal-target-changed".to_owned());
            }
        }
    }
    if needs_backup(&record) {
        return Err("account-delete-requires-verified-backup".to_owned());
    }
    let others: Vec<_> = storage
        .list()?
        .into_iter()
        .filter(|w| w.name != record.name)
        .collect();
    let visible = |w: &WalletRecord| !is_hidden(w);
    if visible(&record) && !others.is_empty() {
        for net in ["mainnet", "testnet"] {
            if wallet_available_on_network(&record, net)
                && others.iter().any(|w| wallet_available_on_network(w, net))
                && !others.iter().any(|w| visible(w) && wallet_available_on_network(w, net))
            {
                return Err("account-delete-requires-visible-account".to_owned());
            }
        }
    }
    ensure_no_pending_submission(
        inner,
        &record.address,
        "account-delete-blocked-by-pending-submission",
    )?;
    let mut reads = inner
        .ledger_reads
        .lock()
        .map_err(|_| "node-read-unavailable".to_owned())?;
    inner.retire_review_scope(&mut reads);
    storage.delete(name.trim())?;
    drop(reads);
    let mut cleanup_errors = Vec::new();
    for net in ["mainnet", "testnet"] {
        if let Err(err) = inner.dapp_store.clear_ledger_wallet(net, name.trim()) {
            cleanup_errors.push(format!("ledger:{net}:{err}"));
        }
        if let Err(err) = inner.dapp_store.clear_wallet_scope(net, name.trim()) {
            cleanup_errors.push(format!("dapp:{net}:{err}"));
        }
    }
    Ok(cleanup_errors)
}

fn derive_hd_wallet_impl(
    inner: &BridgeInner,
    network: &str,
    source_name: &str,
    expected_source_address: Option<&str>,
    expected_source_slot_id: Option<&str>,
    new_name: &str,
    account_index: u32,
    passcode: &str,
) -> Result<WalletRecord, String> {
    if account_index > 0x7fff_ffff {
        return Err("invalid-derivation-index".to_owned());
    }
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    inner.lock_gate.ensure_unlocked()?;
    if !is_supported_network(network) {
        return Err("unknown-network".to_owned());
    }
    let trimmed_source = source_name.trim();
    if trimmed_source.is_empty() {
        return Err("hd-source-not-eligible".to_owned());
    }
    let storage = WalletStorage::new(&inner.home)?;
    let source = storage
        .load(trimmed_source)
        .map_err(|_| "hd-source-not-eligible".to_owned())?;
    if !wallet_available_on_network(&source, network)
        || expected_source_address.is_some_and(|addr| addr.is_empty() || addr != source.address)
        || source.watch_only()
        || source.wallet_type != "mnemonic"
        || is_hidden(&source)
        || needs_backup(&source)
    {
        return Err("hd-source-not-eligible".to_owned());
    }
    if storage.list()?.iter().filter(|w| w.address == source.address).count() != 1 {
        return Err("hd-source-not-eligible".to_owned());
    }
    if let Some(expected_slot) = expected_source_slot_id {
        if expected_slot.is_empty() {
            return Err("hd-source-not-eligible".to_owned());
        }
        let actual_slot = system_auth_slot(&source)
            .map(|s| s.storage_id())
            .map_err(|_| "hd-source-not-eligible".to_owned())?;
        if actual_slot != expected_slot {
            return Err("hd-source-not-eligible".to_owned());
        }
    }
    let passcode = Zeroizing::new(passcode.to_owned());
    crate::app_protection::authorize_provision(&storage, passcode.as_str(), "", false)?;
    let RevealedSigningMaterial::Mnemonic {
        mnemonic,
        mnemonic_passphrase,
        language,
        ..
    } = reveal_record(&source, passcode.as_str())?
    else {
        return Err("hd-source-not-eligible".to_owned());
    };
    let mut derived = import_mnemonic_record(
        new_name.trim(),
        network,
        mnemonic.as_str(),
        mnemonic_passphrase.as_str(),
        account_index as usize,
        Some(&language),
        passcode.as_str(),
    )?;
    store_backup_state(&mut derived, true);
    let mut reads = inner
        .ledger_reads
        .lock()
        .map_err(|_| "node-read-unavailable".to_owned())?;
    let (saved, upgraded) = save_or_upgrade_visible_watch_only(&storage, derived)?;
    if upgraded {
        inner.retire_review_scope(&mut reads);
    }
    Ok(saved)
}

fn attach_wallet_secret_impl(
    inner: &BridgeInner,
    network: &str,
    name: &str,
    expected_address: Option<&str>,
    secret: &str,
    passcode: &str,
    confirmation: &str,
    short_risk_accepted: bool,
) -> Result<WalletRecord, String> {
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    let secret = Zeroizing::new(secret.to_owned());
    let passcode = Zeroizing::new(passcode.to_owned());
    let confirmation = Zeroizing::new(confirmation.to_owned());
    inner.lock_gate.ensure_unlocked()?;
    if !is_supported_network(network) || name.trim().is_empty() {
        return Err("watch-only-upgrade-unavailable".to_owned());
    }
    let storage = WalletStorage::new(&inner.home)?;
    let record = storage.load(name.trim())?;
    if !wallet_available_on_network(&record, network)
        || expected_address.is_some_and(|addr| addr.trim().is_empty() || addr.trim() != record.address)
        || !record.watch_only()
        || is_hidden(&record)
    {
        return Err("watch-only-upgrade-unavailable".to_owned());
    }
    if storage.list()?.iter().filter(|w| w.address == record.address).count() != 1 {
        return Err("duplicate-account-identity".to_owned());
    }
    let _protection_inventory = crate::app_protection::authorize_provision(
        &storage, passcode.as_str(), confirmation.as_str(), short_risk_accepted,
    )?;
    let mut updated = attach_secret_record(&record, secret.as_str().trim(), passcode.as_str())?;
    preserve_account_identity_metadata(&record.metadata, &mut updated.metadata);
    let mut reads = inner
        .ledger_reads
        .lock()
        .map_err(|_| "node-read-unavailable".to_owned())?;
    storage.save(&updated, true)?;
    inner.retire_review_scope(&mut reads);
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
fn attach_wallet_mnemonic_impl(
    inner: &BridgeInner,
    network: &str,
    name: &str,
    expected_address: Option<&str>,
    phrase: &str,
    mnemonic_passphrase: &str,
    account_index: u32,
    language: &str,
    passcode: &str,
    confirmation: &str,
    short_risk_accepted: bool,
) -> Result<WalletRecord, String> {
    let lang_opt = validate_mnemonic_import_options(account_index, language)?;
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    let phrase = Zeroizing::new(phrase.to_owned());
    let mnemonic_passphrase = Zeroizing::new(mnemonic_passphrase.to_owned());
    let passcode = Zeroizing::new(passcode.to_owned());
    let confirmation = Zeroizing::new(confirmation.to_owned());
    inner.lock_gate.ensure_unlocked()?;
    if !is_supported_network(network) || name.trim().is_empty() {
        return Err("watch-only-upgrade-unavailable".to_owned());
    }
    let storage = WalletStorage::new(&inner.home)?;
    let record = storage.load(name.trim())?;
    if !wallet_available_on_network(&record, network)
        || expected_address.is_some_and(|addr| addr.trim().is_empty() || addr.trim() != record.address)
        || !record.watch_only()
        || is_hidden(&record)
    {
        return Err("watch-only-upgrade-unavailable".to_owned());
    }
    if storage.list()?.iter().filter(|w| w.address == record.address).count() != 1 {
        return Err("duplicate-account-identity".to_owned());
    }
    let _protection_inventory = crate::app_protection::authorize_provision(
        &storage, passcode.as_str(), confirmation.as_str(), short_risk_accepted,
    )?;
    let mut updated = attach_mnemonic_record(
        &record,
        phrase.as_str().trim(),
        mnemonic_passphrase.as_str(),
        account_index as usize,
        lang_opt,
        passcode.as_str(),
    )?;
    store_backup_state(&mut updated, true);
    preserve_account_identity_metadata(&record.metadata, &mut updated.metadata);
    let mut reads = inner
        .ledger_reads
        .lock()
        .map_err(|_| "node-read-unavailable".to_owned())?;
    storage.save(&updated, true)?;
    inner.retire_review_scope(&mut reads);
    Ok(updated)
}

fn rename_wallet_checked(
    inner: &BridgeInner,
    network: Option<&str>,
    name: &str,
    expected_address: Option<&str>,
    label: &str,
) -> Result<String, String> {
    let _protection = inner.protection_gate.lock().map_err(|_| "protection-busy")?;
    inner.lock_gate.ensure_unlocked()?;
    if name.trim().is_empty() {
        return Err("account-rename-target-changed".to_owned());
    }
    let storage = WalletStorage::new(&inner.home)?;
    let mut record = storage.load(name.trim())?;
    if network.is_some_and(|net| !wallet_available_on_network(&record, net))
        || expected_address.is_some_and(|addr| addr.trim().is_empty() || addr.trim() != record.address)
    {
        return Err("account-rename-target-changed".to_owned());
    }
    let clean = label.trim();
    if clean.chars().count() > 48 {
        return Err("Account label must be 48 characters or fewer".to_owned());
    }
    if clean.is_empty() {
        record.metadata.remove("label");
    } else {
        record
            .metadata
            .insert("label".to_owned(), serde_json::Value::String(clean.to_owned()));
    }
    storage.save(&record, true)?;
    let out_net = network.unwrap_or(&record.network);
    serde_json::to_string(&wallet_to_json_for_network(&record, out_net)).map_err(|e| e.to_string())
}

fn wallet_to_json(w: &WalletRecord) -> serde_json::Value {
    let label = w
        .metadata
        .get("label")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let hidden = w
        .metadata
        .get("hidden")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    json!({
        "name": w.name,
        "label": label,
        "hidden": hidden,
        "address": w.address,
        "walletType": w.wallet_type,
        "network": w.network,
        "protected": !w.watch_only(),
        "backupPending": needs_backup(w),
    })
}

fn history_asset_json(asset: &fresnica_client::HistoryAsset) -> serde_json::Value {
    match asset {
        fresnica_client::HistoryAsset::Native => json!({ "kind": "native", "code": "XLM" }),
        fresnica_client::HistoryAsset::Issued { code, issuer } => {
            json!({ "kind": "credit", "code": code, "issuer": issuer })
        }
    }
}

fn history_entry_json(op: &HistoryOperation, account_address: &str) -> serde_json::Value {
    let id = op.operation_id.clone().unwrap_or_default();
    let paging_token = op.paging_token.clone().unwrap_or_else(|| id.clone());
    let op_type = op.kind.operation_type();
    let occurred_at = op.created_at.clone().unwrap_or_default();
    let tx_hash = op.transaction_hash.clone().unwrap_or_default();
    let source_account = op.source_account.clone().unwrap_or_default();

    let mut obj = if op.successful == Some(false) {
        json!({
            "kind": "failed",
            "successful": false,
            "relatedAccounts": [source_account],
        })
    } else {
        match &op.kind {
        HistoryOperationKind::Payment {
            from,
            to,
            amount,
            asset,
        } => {
            let from_str = from.clone().unwrap_or_else(|| source_account.clone());
            let to_str = to.clone().unwrap_or_default();
            let amt_str = amount.clone().unwrap_or_else(|| "0".to_owned());
            let from_self = !account_address.is_empty() && from_str == account_address;
            let to_self = !account_address.is_empty() && to_str == account_address;
            let direction = if from_self && to_self {
                "self"
            } else if to_self {
                "incoming"
            } else if from_self {
                "outgoing"
            } else {
                "neutral"
            };
            let counterparty = if from_self { to_str.clone() } else { from_str.clone() };
            let asset_val = asset
                .as_ref()
                .map(history_asset_json)
                .unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" }));
            json!({
                "kind": "payment",
                "successful": true,
                "direction": direction,
                "amount": amt_str,
                "asset": asset_val,
                "counterparty": counterparty,
                "participants": [
                    { "role": "sender", "identity": from_str },
                    { "role": "recipient", "identity": to_str },
                ],
            })
        }
        HistoryOperationKind::CreateAccount {
            funder,
            account,
            starting_balance,
        } => {
            let funder_str = funder.clone().unwrap_or_else(|| source_account.clone());
            let account_str = account.clone().unwrap_or_default();
            let sb = starting_balance.clone().unwrap_or_else(|| "0".to_owned());
            let from_self = !account_address.is_empty() && funder_str == account_address;
            let to_self = !account_address.is_empty() && account_str == account_address;
            let direction = if from_self && to_self {
                "self"
            } else if to_self {
                "incoming"
            } else if from_self {
                "outgoing"
            } else {
                "neutral"
            };
            let counterparty = if from_self {
                account_str.clone()
            } else {
                funder_str.clone()
            };
            json!({
                "kind": "create-account",
                "successful": true,
                "direction": direction,
                "startingBalance": sb,
                "counterparty": counterparty,
                "participants": [
                    { "role": "funder", "identity": funder_str },
                    { "role": "created-account", "identity": account_str },
                ],
            })
        }
        HistoryOperationKind::ChangeTrust { asset, limit } => match asset {
            fresnica_client::HistoryTrustAsset::Classic(a) => match a {
                fresnica_client::HistoryAsset::Issued { code, issuer } => json!({
                    "kind": "change-trust",
                    "successful": true,
                    "asset": { "kind": "credit", "code": code, "issuer": issuer },
                    "limit": limit.clone().unwrap_or_else(|| "0".to_owned()),
                    "participants": [
                        { "role": "trustor", "identity": source_account },
                        { "role": "issuer", "identity": issuer },
                    ],
                }),
                fresnica_client::HistoryAsset::Native => json!({
                    "kind": "unsupported",
                    "reason": "operation-shape",
                }),
            },
            _ => json!({
                "kind": "unsupported",
                "reason": "operation-shape",
            }),
        },
        HistoryOperationKind::ManageSellOffer {
            offer_id,
            amount,
            selling_asset,
            buying_asset,
            ..
        }
        | HistoryOperationKind::CreatePassiveSellOffer {
            offer_id,
            amount,
            selling_asset,
            buying_asset,
            ..
        }
        | HistoryOperationKind::ManageBuyOffer {
            offer_id,
            amount,
            selling_asset,
            buying_asset,
            ..
        } => {
            let amt = amount.clone().unwrap_or_else(|| "0".to_owned());
            let cancellation = amt == "0" || amt == "0.0000000";
            let mut val = json!({
                "kind": "offer",
                "successful": true,
                "buyingAsset": buying_asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" })),
                "sellingAsset": selling_asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" })),
                "amount": amt,
                "price": { "n": 1, "d": 1 },
                "cancellation": cancellation,
            });
            if let Some(oid) = offer_id {
                val["offerId"] = json!(oid);
            }
            val
        }
        HistoryOperationKind::ManageData { name } => {
            let mut val = json!({
                "kind": "maintenance",
                "successful": true,
            });
            if let Some(n) = name {
                val["dataName"] = json!(n);
            }
            val
        }
        HistoryOperationKind::BumpSequence { bump_to } => {
            let mut val = json!({
                "kind": "maintenance",
                "successful": true,
            });
            if let Some(b) = bump_to {
                val["bumpTo"] = json!(b);
            }
            val
        }
        HistoryOperationKind::Other { operation_type }
            if matches!(
                operation_type.as_str(),
                "begin_sponsoring_future_reserves"
                    | "end_sponsoring_future_reserves"
                    | "revoke_sponsorship"
                    | "extend_footprint_ttl"
                    | "restore_footprint"
            ) =>
        {
            json!({
                "kind": "maintenance",
                "successful": true,
            })
        }
        HistoryOperationKind::PathPaymentStrictReceive {
            from,
            to,
            amount,
            asset,
            source_amount,
            source_asset,
        }
        | HistoryOperationKind::PathPaymentStrictSend {
            from,
            to,
            amount,
            asset,
            source_amount,
            source_asset,
        } => {
            let from_str = from.clone().unwrap_or_else(|| source_account.clone());
            let to_str = to.clone().unwrap_or_default();
            let from_self = !account_address.is_empty() && from_str == account_address;
            let to_self = !account_address.is_empty() && to_str == account_address;
            let direction = if from_self && to_self {
                "self"
            } else if to_self {
                "incoming"
            } else if from_self {
                "outgoing"
            } else {
                "neutral"
            };
            let counterparty = if from_self { to_str.clone() } else { from_str.clone() };
            json!({
                "kind": "path-payment",
                "successful": true,
                "direction": direction,
                "sourceAmount": source_amount.clone().unwrap_or_else(|| "0".to_owned()),
                "sourceAsset": source_asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" })),
                "destinationAmount": amount.clone().unwrap_or_else(|| "0".to_owned()),
                "destinationAsset": asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" })),
                "counterparty": counterparty,
                "participants": [
                    { "role": "sender", "identity": from_str },
                    { "role": "recipient", "identity": to_str },
                ],
            })
        }
        HistoryOperationKind::CreateClaimableBalance {
            sponsor,
            amount,
            asset,
        } => {
            let role = if !account_address.is_empty() && sponsor.as_deref() == Some(account_address) {
                "funder"
            } else {
                "claimant"
            };
            json!({
                "kind": "claimable-create",
                "successful": true,
                "asset": asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "native", "code": "XLM" })),
                "amount": amount.clone().unwrap_or_else(|| "0".to_owned()),
                "claimants": [],
                "role": role,
            })
        }
        HistoryOperationKind::ClaimClaimableBalance { balance_id, .. } => json!({
            "kind": "claimable-reference",
            "successful": true,
            "balanceId": balance_id.clone().unwrap_or_default(),
        }),
        HistoryOperationKind::Clawback { from, amount, asset } => {
            let holder = from.clone().unwrap_or_default();
            let role = if !account_address.is_empty() && holder == account_address {
                "holder"
            } else {
                "issuer"
            };
            json!({
                "kind": "clawback",
                "successful": true,
                "asset": asset.as_ref().map(history_asset_json).unwrap_or_else(|| json!({ "kind": "credit", "code": "ASSET", "issuer": source_account })),
                "amount": amount.clone().unwrap_or_else(|| "0".to_owned()),
                "holder": holder,
                "holderBase": holder,
                "role": role,
            })
        }
        _ => json!({
            "kind": "unsupported",
            "reason": "operation-type",
        }),
        }
    };

    if let Some(map) = obj.as_object_mut() {
        map.insert("id".to_owned(), json!(id));
        map.insert("pagingToken".to_owned(), json!(paging_token));
        map.insert("operationType".to_owned(), json!(op_type));
        map.insert("occurredAt".to_owned(), json!(occurred_at));
        map.insert("transactionHash".to_owned(), json!(tx_hash));
        map.insert("sourceAccount".to_owned(), json!(source_account));
    }
    obj
}

fn claimable_discovery_key(lease:&crate::ledger_read::Lease)->String{
    // Discovery is account/network scoped as in RN; it is only a sticky
    // boolean, never a substitute for a node-scoped balance snapshot.
    let mut marker=lease.clone();marker.endpoint="claimable-discovery".into();marker.resource="claimable-ever-seen".into();marker.key()
}
fn fetch_market_snapshot(inner:&BridgeInner,lease:&crate::ledger_read::Lease,claimable:bool)->Result<serde_json::Value,String>{
    let rows=crate::market_read::fetch_complete(lease,claimable,||inner.finish_ledger_read(lease,None))?;
    let fetched=crate::store::now_unix_ms();
    let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
    inner.validate_ledger_lease(&reads,lease)?;
    let payload=if claimable{
        let prior=inner.dapp_store.get_cache(&lease.key())?.and_then(|v|serde_json::from_str::<serde_json::Value>(&v).ok());
        let marker=claimable_discovery_key(lease);
        let seen=inner.dapp_store.get_cache(&marker)?.as_deref()==Some("true")||!rows.is_empty()||
            prior.as_ref().is_some_and(|v|v["everSeen"]==true||v["balances"].as_array().is_some_and(|a|!a.is_empty()));
        if seen{inner.dapp_store.set_cache(&marker,"true")?;}
        json!({"balances":rows,"fromCache":false,"fetchedAtMs":fetched,"everSeen":seen})
    }else{json!({"offers":rows,"fromCache":false,"fetchedAtMs":fetched})};
    inner.dapp_store.set_cache(&lease.key(),&payload.to_string())?;Ok(payload)
}
fn history_payload(lease:&crate::ledger_read::Lease,exists:bool,raw:&[serde_json::Value],fetched:u64)->serde_json::Value{
    let ops=raw.iter().map(HistoryOperation::from_horizon).map(|op|format_history_op(&op,&lease.address)).collect::<Vec<_>>();
    json!({"exists":exists,"fromCache":false,"operations":ops,"rawRecords":raw,
      "primaryEndpoint":lease.endpoint,"servedEndpoint":lease.endpoint,"failoverUsed":false,"fetchedAtMs":fetched})
}
fn begin_history_page(inner:&BridgeInner,network:&str,name:&str,cursor:&str)->Result<crate::ledger_read::Lease,String>{
    if !cursor.is_empty()&&!crate::history_read::safe_cursor(cursor){return Err("node-read-request".into());}
    let lease=inner.begin_ledger_read(network,name,"history")?;
    let mut reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
    inner.validate_ledger_lease(&reads,&lease)?;
    if cursor.is_empty(){
        // Legacy head-only cache is still displayable but cannot prove an
        // overlap or donate a persisted cursor to this new native window.
        let base=inner.dapp_store.get_cache(&lease.key())?
            .and_then(|v|serde_json::from_str::<serde_json::Value>(&v).ok())
            .and_then(|v|v["rawRecords"].as_array().filter(|v|v.len()<=crate::history_read::HISTORY_CACHE_LIMIT).cloned())
            .unwrap_or_default();
        let previous=reads.history.remove(&lease.key());
        reads.history.insert(lease.key(),crate::history_read::HistoryWindow::new(lease.request,base).with_previous(previous));
    }else if !reads.history.get(&lease.key()).is_some_and(|w|w.allows(cursor)){return Err("history-repeated-or-retired-cursor".into());}
    Ok(lease)
}
fn fetch_history_page_inner(inner:&BridgeInner,lease:&crate::ledger_read::Lease,limit:u32,cursor:&str)->Result<String,String>{
    if !(1..=200).contains(&limit){return Err("node-read-request".into());}
    let limit=limit as usize;
    let query=format!("/accounts/{}/operations?include_failed=true&join=transactions&order=desc&limit={limit}{}",lease.address,
        if cursor.is_empty(){String::new()}else{format!("&cursor={}",crate::history_read::encode(cursor))});
    let value=crate::ledger_read::read_json(&lease.endpoint,&query,std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?;
    let (exists,raw)=match value{
        Some(v)=>(true,crate::ledger_read::records(&v,limit).map_err(|e|e.bridge_error())?.iter().map(crate::history_read::project).collect::<Result<Vec<_>,_>>()?),
        None=>{
            // Horizon operations 404 alone cannot classify an account inactive.
            inner.finish_ledger_read(lease,None)?;
            let account=crate::ledger_read::read_json(&lease.endpoint,&format!("/accounts/{}",lease.address),std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?;
            match account{
                None=>(false,vec![]),
                Some(v) if v["account_id"].as_str()==Some(lease.address.as_str())=>return Err("node-read-request".into()),
                _=>return Err("node-read-protocol".into()),
            }
        }
    };
    let next=if raw.len()==limit{Some(raw.last().and_then(|r|r["paging_token"].as_str()).ok_or("node-read-protocol")?.to_owned())}else{None};
    let fetched=crate::store::now_unix_ms();
    let mut reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
    inner.validate_ledger_lease(&reads,lease)?;
    let window=reads.history.get_mut(&lease.key()).ok_or("node-read-superseded")?;
    window.accept(cursor,raw.clone(),next.clone(),exists,fetched)?;
    if let Some((active,head_time,rows))=window.cache_rows(){
        let snapshot=history_payload(lease,active,&rows,head_time).to_string();
        inner.dapp_store.set_cache(&lease.key(),&snapshot)?;
    }
    let mut page=history_payload(lease,exists,&raw,fetched);page["nextCursor"]=json!(next);
    if let Some(continuation)=window.continuation_cursor(){page["continuationCursor"]=json!(continuation);}
    Ok(page.to_string())
}
fn read_history_detail(lease:&crate::ledger_read::Lease,id:&str)->Result<Option<serde_json::Value>,String>{
    let value=crate::ledger_read::read_json(&lease.endpoint,&format!("/operations/{}?join=transactions",crate::history_read::encode(id)),std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?;
    let Some(raw)=value else{return Ok(None);};
    let row=crate::history_read::project(&raw)?;
    if row["id"].as_str()!=Some(id){return Err("node-read-protocol".into());}
    Ok(Some(row))
}

fn format_history_op(op: &HistoryOperation, account_address: &str) -> serde_json::Value {
    let summary = match &op.kind {
        HistoryOperationKind::Payment {
            from,
            to,
            amount,
            asset,
        } => {
            let amt = amount.as_deref().unwrap_or("?");
            let code = asset
                .as_ref()
                .map(|a| a.identity())
                .unwrap_or_else(|| "XLM".to_owned());
            format!(
                "Payment {} {} ({} -> {})",
                amt,
                code,
                from.as_deref().map(|s| s.get(..s.len().min(6)).unwrap_or("?")).unwrap_or("?"),
                to.as_deref().map(|s| s.get(..s.len().min(6)).unwrap_or("?")).unwrap_or("?")
            )
        }
        HistoryOperationKind::CreateAccount {
            account,
            starting_balance,
            ..
        } => format!(
            "CreateAccount {} XLM -> {}",
            starting_balance.as_deref().unwrap_or("?"),
            account
                .as_deref()
                .map(|s| s.get(..s.len().min(8)).unwrap_or("?"))
                .unwrap_or("?")
        ),
        HistoryOperationKind::ChangeTrust { asset, limit } => {
            let label = match asset {
                fresnica_client::HistoryTrustAsset::Classic(a) => a.identity(),
                fresnica_client::HistoryTrustAsset::LiquidityPool { liquidity_pool_id } => {
                    format!("LP:{}..", liquidity_pool_id.get(..liquidity_pool_id.len().min(8)).unwrap_or("?"))
                }
                fresnica_client::HistoryTrustAsset::Unknown => "asset".to_owned(),
            };
            format!("ChangeTrust {} (limit {})", label, limit.as_deref().unwrap_or("max"))
        }
        HistoryOperationKind::ManageSellOffer {
            amount,
            selling_asset,
            buying_asset,
            price,
            ..
        }
        | HistoryOperationKind::ManageBuyOffer {
            amount,
            selling_asset,
            buying_asset,
            price,
            ..
        } => format!(
            "{} {} {} for {} @ {}",
            op.kind.operation_type(),
            amount.as_deref().unwrap_or("?"),
            selling_asset
                .as_ref()
                .map(|a| a.identity())
                .unwrap_or_else(|| "?".to_owned()),
            buying_asset
                .as_ref()
                .map(|a| a.identity())
                .unwrap_or_else(|| "?".to_owned()),
            price.as_deref().unwrap_or("?")
        ),
        HistoryOperationKind::PathPaymentStrictReceive {
            source_amount,
            source_asset,
            amount,
            asset,
            ..
        }
        | HistoryOperationKind::PathPaymentStrictSend {
            source_amount,
            source_asset,
            amount,
            asset,
            ..
        } => format!(
            "Swap {} {} -> {} {}",
            source_amount.as_deref().unwrap_or("?"),
            source_asset.as_ref().map(|a| a.identity()).unwrap_or_else(|| "XLM".to_owned()),
            amount.as_deref().unwrap_or("?"),
            asset.as_ref().map(|a| a.identity()).unwrap_or_else(|| "XLM".to_owned()),
        ),
        HistoryOperationKind::CreateClaimableBalance { amount, asset, .. } => format!(
            "CreateClaimable {} {}",
            amount.as_deref().unwrap_or("?"),
            asset.as_ref().map(|a| a.identity()).unwrap_or_else(|| "XLM".to_owned()),
        ),
        HistoryOperationKind::ClaimClaimableBalance { balance_id, .. } => format!(
            "ClaimBalance {}",
            balance_id.as_deref().map(|s| s.get(..s.len().min(10)).unwrap_or("?")).unwrap_or("?"),
        ),
        HistoryOperationKind::Clawback { amount, asset, .. } => format!(
            "Clawback {} {}",
            amount.as_deref().unwrap_or("?"),
            asset.as_ref().map(|a| a.identity()).unwrap_or_else(|| "?".to_owned()),
        ),
        other => other.operation_type().to_owned(),
    };
    let (from, to, amount, asset) = match &op.kind {
        HistoryOperationKind::Payment {
            from,
            to,
            amount,
            asset,
        } => (
            from.clone(),
            to.clone(),
            amount.clone(),
            asset.as_ref().map(|a| a.identity()),
        ),
        HistoryOperationKind::CreateAccount {
            funder,
            account,
            starting_balance,
        } => (
            funder.clone(),
            account.clone(),
            starting_balance.clone(),
            Some("XLM".to_owned()),
        ),
        HistoryOperationKind::AccountMerge { into } => (
            op.source_account.clone(),
            into.clone(),
            None,
            Some("XLM".to_owned()),
        ),
        HistoryOperationKind::PathPaymentStrictReceive { from, to, amount, asset, .. }
        | HistoryOperationKind::PathPaymentStrictSend { from, to, amount, asset, .. } => (
            from.clone(),
            to.clone(),
            amount.clone(),
            asset.as_ref().map(|a| a.identity()),
        ),
        HistoryOperationKind::CreateClaimableBalance { sponsor, amount, asset } => (
            sponsor.clone(),
            None,
            amount.clone(),
            asset.as_ref().map(|a| a.identity()),
        ),
        HistoryOperationKind::Clawback { from, amount, asset } => (
            from.clone(),
            op.source_account.clone(),
            amount.clone(),
            asset.as_ref().map(|a| a.identity()),
        ),
        _ => (op.source_account.clone(), None, None, None),
    };
    let entry = history_entry_json(op, account_address);
    json!({
        "operationId": op.operation_id,
        "type": op.kind.operation_type(),
        "txHash": op.transaction_hash,
        "createdAt": op.created_at,
        "sourceAccount": op.source_account,
        "from": from,
        "to": to,
        "amount": amount,
        "asset": asset,
        "summary": summary,
        "entry": entry,
    })
}

fn parse_legacy_credentials(raw: &str, expected: &[WalletRecord]) -> Result<HashMap<String, Zeroizing<String>>, String> {
    let pairs: Vec<(String, String)> = serde_json::from_str(raw).map_err(|_| "invalid-passcode")?;
    let pairs: Vec<_> = pairs.into_iter().map(|(name, value)| (name, Zeroizing::new(value))).collect();
    let count = pairs.len();
    let credentials: HashMap<_,_> = pairs.into_iter().collect();
    let targets: Vec<_> = expected.iter().filter(|r| !r.watch_only()).collect();
    if targets.is_empty() || credentials.len() != count || targets.len() != count { return Err("protection-context-changed".to_owned()); }
    let mut valid = true;
    for target in targets {
        valid &= credentials.get(&target.name).is_some_and(|c| verify_passcode(target, c.as_str()).is_ok());
    }
    if !valid { return Err("invalid-passcode".to_owned()); }
    Ok(credentials)
}

fn rotate_protected_inventory(
    inner: &BridgeInner, storage: &WalletStorage, expected: &[WalletRecord],
    credentials: HashMap<String, Zeroizing<String>>, new: &str,
) -> Result<(), String> {
    // Active submit gate prevents a ledger action from overlapping staged
    // reprotection, while persisted pending/backup state protects restart.
    let active = inner.active_submits.lock().map_err(|_| "protection-context-changed")?;
    let targets: Vec<_> = expected.iter().filter(|r| !r.watch_only()).collect();
    if targets.is_empty() || targets.iter().any(|r| needs_backup(r) || r.secret.is_none()) {
        return Err("protection-unavailable".to_owned());
    }
    if !active.is_empty() { return Err("protection-context-changed".to_owned()); }
    for r in &targets {
        if fresnica_client::transaction::account_has_pending_submission(&inner.home, &r.address)
            .map_err(|_| "protection-context-changed")? { return Err("protection-context-changed".to_owned()); }
    }
    let mut updates = Vec::new();
    for target in targets {
        inner.lock_gate.ensure_unlocked()?;
        let current = credentials.get(&target.name).ok_or("invalid-passcode")?;
        let envelope = target.secret.as_ref().ok_or("protection-unavailable")?.to_string();
        let protected = FresnicaSdk::new().reprotect(envelope, current.as_str().to_owned(), new.to_owned(), target.address.clone())
            .map_err(|_| "invalid-passcode")?;
        if protected.signer_public_key != target.address { return Err("protection-identity-mismatch".to_owned()); }
        let mut next = target.clone();
        next.secret = Some(serde_json::from_str(&protected.envelope_json).map_err(|_| "protection-verification-failed")?);
        if next.secret == target.secret || verify_passcode(&next, new).is_err() {
            return Err("protection-verification-failed".to_owned());
        }
        updates.push(next);
    }
    inner.lock_gate.ensure_unlocked()?;
    let result = storage.replace_protection(expected, &updates);
    // Retire even a possibly committed journal requiring recovery. No review
    // claim or late async callback can cross this generation boundary, because
    // the caller still owns the protection gate and we retain the active gate.
    if result.is_ok() || result.as_ref().is_err_and(|error| error == "protection-rotation-recovery-required") {
        inner.protection_generation.fetch_add(1, Ordering::AcqRel);
        // All old approvals are retired after the durable protection change.
        if let Ok(mut draft) = inner.mnemonic_draft.lock() { *draft = None; }
        if let Ok(mut prepared) = inner.prepared.lock() { prepared.clear(); }
        if let Ok(mut reviews) = inner.fee_bump_reviews.lock() { reviews.clear(); }
        if let Ok(mut quotes) = inner.swap_quotes.lock() { quotes.clear(); }
        inner.blind_sign.clear();
    }
    drop(active);
    result
}

fn sign_auth_entry_inner(
    inner: &BridgeInner, network: String, wallet_name: String, passcode: String, entry_xdr_b64: String,
) -> Result<String, String> {
    inner.lock_gate.ensure_unlocked()?;
    inner.ensure_write_allowed(&network)?;
    let passcode = Zeroizing::new(passcode);
    let client = inner.build_client(&network)?;
    let record = client.resolve_wallet(Some(wallet_name.trim()))?;
    if record.watch_only() || record.secret.is_none() {
        return Err(format!("wallet \"{}\" is watch-only", record.name));
    }
    let protected_json = serde_json::to_string(
        record.secret.as_ref().ok_or_else(|| "wallet has no signing material".to_owned())?,
    )
    .map_err(|e| format!("failed to serialize protected material: {e}"))?;
    let raw_bytes = STANDARD
        .decode(entry_xdr_b64.trim())
        .map_err(|e| format!("invalid base64 auth entry XDR: {e}"))?;
    let pass = fresnica_client::network_passphrase(&network)?;
    let signed_entry = FresnicaSdk::new()
        .sign_soroban_authorization_xdr_with_passcode(
            protected_json,
            passcode.to_string(),
            record.address.clone(),
            raw_bytes,
            pass.to_owned(),
        )
        .map_err(|e| format!("Unable to sign Soroban authorization: {e}"))?;
    let sig_bytes = extract_ed25519_sig_from_signed_auth_entry(&signed_entry)?;
    Ok(json!({
        "signature": STANDARD.encode(sig_bytes),
        "signerAddress": record.address,
        "signedAuthEntryXdr": STANDARD.encode(signed_entry),
    })
    .to_string())
}

fn sign_auth_entry_with_system_auth_key_inner(
    inner: &BridgeInner, network: String, wallet_name: String, unlock_key_b64: String, entry_xdr_b64: String,
) -> Result<String, String> {
    inner.lock_gate.ensure_unlocked()?;
    inner.ensure_write_allowed(&network)?;
    let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
    let client = inner.build_client(&network)?;
    let record = client.resolve_wallet(Some(wallet_name.trim()))?;
    if record.watch_only() || record.secret.is_none() {
        return Err(format!("wallet \"{}\" is watch-only", record.name));
    }
    let protected_json = serde_json::to_string(
        record.secret.as_ref().ok_or_else(|| "wallet has no signing material".to_owned())?,
    )
    .map_err(|e| format!("failed to serialize protected material: {e}"))?;
    let raw_bytes = STANDARD
        .decode(entry_xdr_b64.trim())
        .map_err(|e| format!("invalid base64 auth entry XDR: {e}"))?;
    let pass = fresnica_client::network_passphrase(&network)?;
    let signed_entry = FresnicaSdk::new()
        .sign_soroban_authorization_xdr(
            protected_json,
            key_bytes.to_vec(),
            record.address.clone(),
            raw_bytes,
            pass.to_owned(),
        )
        .map_err(|e| format!("Unable to sign Soroban authorization: {e}"))?;
    let sig_bytes = extract_ed25519_sig_from_signed_auth_entry(&signed_entry)?;
    Ok(json!({
        "signature": STANDARD.encode(sig_bytes),
        "signerAddress": record.address,
        "signedAuthEntryXdr": STANDARD.encode(signed_entry),
    })
    .to_string())
}

/// Thin NSH bridge over `fresnica-client` + `fresnica-sdk` + `redb` mobile dApp store.
#[class]
pub struct FresnicaBridge {
    inner: Arc<BridgeInner>,
}

#[class]
impl FresnicaBridge {
    /// Opens `fresnica-client` storage (`WalletStorage`, `ContactStore`, `PendingTransactionStore`) and `redb` dApp store.
    pub fn new() -> Result<Self, String> {
        let inner = BridgeInner::open(nsh_core::data_dir())?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }

    /// Whether storage is persisted on device (`true`) or isolated in-memory for headless tests (`false`).
    #[getter]
    pub fn persistent(&self) -> bool {
        self.inner.persistent
    }

    /// Returns Fresnica SDK & Core client API versions as JSON.
    pub fn sdk_version(&self) -> String {
        let v = FresnicaSdk::new().version();
        json!({
            "sdkApiVersion": v.sdk_api_version,
            "coreClientApiVersion": v.core_client_api_version,
        })
        .to_string()
    }

    /// Validates a Stellar Classic (`G...`) or Contract (`C...`) address via `fresnica-sdk`.
    pub fn parse_account(&self, address: String) -> Result<String, String> {
        let id = FresnicaSdk::new()
            .parse_account(address)
            .map_err(|e| e.to_string())?;
        let kind = match id.kind {
            SdkAccountKind::Classic => "classic",
            SdkAccountKind::Contract => "contract",
        };
        Ok(json!({
            "kind": kind,
            "address": id.address,
            "publicKey": id.public_key,
        })
        .to_string())
    }

    /// Lists wallets on `network` from `fresnica_client::WalletStorage`.
    pub fn list_wallets(&self, network: String) -> Result<String, String> {
        let client = self.inner.build_client(&network)?;
        let rows: Vec<serde_json::Value> = client.wallets()?.iter().map(wallet_to_json).collect();
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Imports and saves a watch-only Classic `G...` wallet via `fresnica-client`.
    pub fn add_watch_wallet(
        &self,
        network: String,
        name: String,
        address: String,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let record = import_watch_record(name.trim(), &network, address.trim())?;
        if storage.list()?.iter().any(|w| w.address == record.address) {
            return Err("duplicate-account-identity".to_owned());
        }
        storage.save(&record, false)?;
        serde_json::to_string(&wallet_to_json_for_network(&record, &network)).map_err(|e| e.to_string())
    }

    /// Generates an in-memory, protected 12- or 24-word draft without creating a wallet record.
    pub fn begin_mnemonic_wallet_draft(
        &self,
        network: String,
        name: String,
        passcode: String,
        word_count: u32,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let passcode = Zeroizing::new(passcode);
        let confirmation = Zeroizing::new(confirmation);
        self.inner.lock_gate.ensure_unlocked()?;
        let protection_storage = WalletStorage::new(&self.inner.home)?;
        let protection_inventory = crate::app_protection::authorize_provision(
            &protection_storage, passcode.as_str(), confirmation.as_str(), short_risk_accepted,
        )?;
        let strength = match word_count {
            12 => 128,
            24 => 256,
            _ => return Err("invalid-mnemonic-word-count".to_owned()),
        };
        let mut slot = self.inner.mnemonic_draft.lock().map_err(|_| "mnemonic-draft-unavailable")?;
        self.inner.lock_gate.ensure_unlocked()?;
        *slot = None;
        let (record, phrase) = create_mnemonic_record(
            name.trim(),
            &network,
            "",
            0,
            "english",
            strength,
            passcode.as_str(),
        )?;
        let id = format!("mnemonic-{}", self.inner.prep_seq.fetch_add(1, Ordering::Relaxed));
        let payload = json!({
            "draftId": id,
            "wordCount": word_count,
            "phrase": phrase.as_str(),
        })
        .to_string();
        *slot = Some(MnemonicWalletDraft { id, record, phrase, protection_inventory });
        Ok(payload)
    }

    /// Drops only the matching draft, such as the one owned by a departing screen.
    pub fn discard_mnemonic_wallet_draft(&self, draft_id: String) -> Result<bool, String> {
        let mut slot = self.inner.mnemonic_draft.lock().map_err(|_| "mnemonic-draft-unavailable")?;
        let matches = slot.as_ref().is_some_and(|d| d.id == draft_id);
        if matches { *slot = None; }
        Ok(matches)
    }

    /// Commits the exact draft. JSON null defers verification; three exact answers verify it.
    pub fn save_mnemonic_wallet_draft(
        &self,
        draft_id: String,
        network: String,
        proof_json: String,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let proof_json = Zeroizing::new(proof_json);
        let mut slot = self.inner.mnemonic_draft.lock().map_err(|_| "mnemonic-draft-unavailable")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let draft = slot.as_mut()
            .filter(|d| d.id == draft_id && d.record.network == network)
            .ok_or("mnemonic-draft-unavailable")?;
        let proof: Option<Vec<(usize, String)>> = serde_json::from_str(proof_json.as_str())
            .map_err(|_| "mnemonic-backup-mismatch")?;
        let verified = match proof {
            None => false,
            Some(answers) => {
                let answers: Vec<_> = answers.into_iter().map(|(i, w)| (i, Zeroizing::new(w))).collect();
                let words: Vec<_> = draft.phrase.split_whitespace().collect();
                let positions: std::collections::HashSet<_> = answers.iter().map(|(i, _)| *i).collect();
                if answers.len() != 3 || positions.len() != 3 || !answers.iter().all(|(i, answer)| {
                    words.get(*i).is_some_and(|word| word.eq_ignore_ascii_case(answer.trim()))
                }) {
                    return Err("mnemonic-backup-mismatch".to_owned());
                }
                true
            }
        };
        store_backup_state(&mut draft.record, verified);
        let storage = WalletStorage::new(&self.inner.home)?;
        let existing = storage.list()?;
        if existing != draft.protection_inventory { return Err("protection-context-changed".to_owned()); }
        if existing.iter().any(|w| w.address == draft.record.address) {
            return Err("duplicate-account-identity".to_owned());
        }
        storage.save(&draft.record, false)?;
        let payload = wallet_to_json_for_network(&draft.record, &network).to_string();
        *slot = None;
        Ok(payload)
    }

    /// Imports and protects an existing `S...` secret key via `fresnica-client`.
    pub fn import_secret_wallet(
        &self,
        network: String,
        name: String,
        secret: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let secret = Zeroizing::new(secret);
        let passcode = Zeroizing::new(passcode);
        let confirmation = Zeroizing::new(confirmation);
        self.inner.lock_gate.ensure_unlocked()?;
        let protection_storage = WalletStorage::new(&self.inner.home)?;
        let _protection_inventory = crate::app_protection::authorize_provision(
            &protection_storage, passcode.as_str(), confirmation.as_str(), short_risk_accepted,
        )?;
        let storage = WalletStorage::new(&self.inner.home)?;
        let record = import_secret_record(
            name.trim(),
            &network,
            secret.as_str().trim(),
            passcode.as_str(),
        )?;
        let mut reads = self
            .inner
            .ledger_reads
            .lock()
            .map_err(|_| "node-read-unavailable".to_owned())?;
        let (saved, upgraded) = save_or_upgrade_visible_watch_only(&storage, record)?;
        if upgraded {
            self.inner.retire_review_scope(&mut reads);
        }
        serde_json::to_string(&wallet_to_json_for_network(&saved, &network)).map_err(|e| e.to_string())
    }

    /// Imports and protects a BIP-39 mnemonic with explicit passphrase, derivation index, and language.
    /// Atomically upgrades a matching visible watch-only Classic wallet instead of duplicating it.
    #[allow(clippy::too_many_arguments)]
    pub fn import_mnemonic_wallet_with_options(
        &self,
        network: String,
        name: String,
        phrase: String,
        mnemonic_passphrase: String,
        account_index: u32,
        language: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let lang_opt = validate_mnemonic_import_options(account_index, &language)?;
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let phrase = Zeroizing::new(phrase);
        let mnemonic_passphrase = Zeroizing::new(mnemonic_passphrase);
        let passcode = Zeroizing::new(passcode);
        let confirmation = Zeroizing::new(confirmation);
        self.inner.lock_gate.ensure_unlocked()?;
        let protection_storage = WalletStorage::new(&self.inner.home)?;
        let _protection_inventory = crate::app_protection::authorize_provision(
            &protection_storage, passcode.as_str(), confirmation.as_str(), short_risk_accepted,
        )?;
        let storage = WalletStorage::new(&self.inner.home)?;
        let mut record = import_mnemonic_record(
            name.trim(),
            &network,
            phrase.as_str().trim(),
            mnemonic_passphrase.as_str(),
            account_index as usize,
            lang_opt,
            passcode.as_str(),
        )?;
        store_backup_state(&mut record, true);
        let mut reads = self
            .inner
            .ledger_reads
            .lock()
            .map_err(|_| "node-read-unavailable".to_owned())?;
        let (saved, upgraded) = save_or_upgrade_visible_watch_only(&storage, record)?;
        if upgraded {
            self.inner.retire_review_scope(&mut reads);
        }
        serde_json::to_string(&wallet_to_json_for_network(&saved, &network)).map_err(|e| e.to_string())
    }

    /// Imports and protects an existing BIP-39 mnemonic phrase via `fresnica-client`.
    pub fn import_mnemonic_wallet(
        &self,
        network: String,
        name: String,
        phrase: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        self.import_mnemonic_wallet_with_options(
            network,
            name,
            phrase,
            String::new(),
            0,
            String::new(),
            passcode,
            confirmation,
            short_risk_accepted,
        )
    }

    /// Attaches a secret key (`S...`) to an existing watch-only wallet, preserving identity verification.
    pub fn attach_wallet_secret(
        &self,
        network: String,
        name: String,
        secret: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let updated = attach_wallet_secret_impl(
            &self.inner, &network, &name, None, &secret, &passcode, &confirmation, short_risk_accepted,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&updated, &network)).map_err(|e| e.to_string())
    }

    /// Attaches a secret key bound strictly to the expected watch-only account address and network.
    #[allow(clippy::too_many_arguments)]
    pub fn attach_wallet_secret_checked(
        &self,
        network: String,
        name: String,
        expected_address: String,
        secret: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let updated = attach_wallet_secret_impl(
            &self.inner, &network, &name, Some(&expected_address), &secret, &passcode, &confirmation, short_risk_accepted,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&updated, &network)).map_err(|e| e.to_string())
    }

    /// Attaches a BIP-39 mnemonic with explicit passphrase, derivation index, and language while preserving account metadata.
    #[allow(clippy::too_many_arguments)]
    pub fn attach_wallet_mnemonic_with_options(
        &self,
        network: String,
        name: String,
        phrase: String,
        mnemonic_passphrase: String,
        account_index: u32,
        language: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let updated = attach_wallet_mnemonic_impl(
            &self.inner, &network, &name, None, &phrase, &mnemonic_passphrase, account_index, &language, &passcode, &confirmation, short_risk_accepted,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&updated, &network)).map_err(|e| e.to_string())
    }

    /// Attaches a BIP-39 mnemonic bound strictly to the expected watch-only account address and network.
    #[allow(clippy::too_many_arguments)]
    pub fn attach_wallet_mnemonic_checked(
        &self,
        network: String,
        name: String,
        expected_address: String,
        phrase: String,
        mnemonic_passphrase: String,
        account_index: u32,
        language: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        let updated = attach_wallet_mnemonic_impl(
            &self.inner, &network, &name, Some(&expected_address), &phrase, &mnemonic_passphrase, account_index, &language, &passcode, &confirmation, short_risk_accepted,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&updated, &network)).map_err(|e| e.to_string())
    }

    /// Attaches a BIP-39 mnemonic phrase to an existing watch-only wallet, preserving identity verification.
    pub fn attach_wallet_mnemonic(
        &self,
        network: String,
        name: String,
        phrase: String,
        passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<String, String> {
        self.attach_wallet_mnemonic_with_options(
            network,
            name,
            phrase,
            String::new(),
            0,
            String::new(),
            passcode,
            confirmation,
            short_risk_accepted,
        )
    }

    /// Detaches signing material from a protected wallet after passcode verification, leaving it watch-only.
    pub fn detach_wallet_signer(
        &self,
        network: String,
        name: String,
        passcode: String,
    ) -> Result<String, String> {
        let (updated, _cleanup) = detach_wallet_signer_impl(
            &self.inner,
            &network,
            &name,
            None,
            None,
            &passcode,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&updated, &network)).map_err(|e| e.to_string())
    }

    /// Checked watch-only conversion bound to exact address and current slot fingerprint.
    /// Reports post-commit dApp cleanup status separately so committed detach is never misreported.
    pub fn detach_wallet_signer_checked(
        &self,
        network: String,
        name: String,
        expected_address: String,
        expected_slot_id: String,
        passcode: String,
    ) -> Result<String, String> {
        let (updated, cleanup_errors) = detach_wallet_signer_impl(
            &self.inner,
            &network,
            &name,
            Some(expected_address.trim()),
            Some(expected_slot_id.trim()),
            &passcode,
        )?;
        Ok(json!({
            "wallet": wallet_to_json_for_network(&updated, &network),
            "detached": true,
            "cleanupPending": !cleanup_errors.is_empty(),
            "cleanupErrors": cleanup_errors,
        })
        .to_string())
    }

    /// Reveals recovery mnemonic or secret key after fresh passcode verification via `reveal_record`.
    pub fn reveal_wallet_backup(
        &self,
        network: String,
        name: String,
        passcode: String,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(name.trim()))?;
        let payload = match reveal_record(&record, passcode.as_str())? {
            RevealedSigningMaterial::Secret { secret } => json!({
                "kind": "secret",
                "secret": secret.as_str(),
            }),
            RevealedSigningMaterial::Mnemonic {
                mnemonic,
                index,
                language,
                mnemonic_passphrase,
            } => {
                let mut obj = json!({
                    "kind": "mnemonic",
                    "mnemonic": mnemonic.as_str(),
                    "index": index,
                    "language": language,
                });
                if !mnemonic_passphrase.is_empty() {
                    obj["mnemonicPassphrase"] = json!(mnemonic_passphrase.as_str());
                }
                obj
            }
        };
        Ok(payload.to_string())
    }

    /// Changes the uniform App Passphrase for every protected record. Stage and
    /// verify all envelopes before one durable inventory commit.
    pub fn reprotect_wallet_passcode(
        &self,
        _network: String,
        _name: String,
        current_passcode: String,
        new_passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<bool, String> {
        let _protection = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        let current = Zeroizing::new(current_passcode);
        let new = Zeroizing::new(new_passcode);
        let confirmation = Zeroizing::new(confirmation);
        crate::app_protection::assert_new_passphrase(new.as_str(), short_risk_accepted)?;
        if current.is_empty() || new.as_str() != confirmation.as_str() || new.as_str() == current.as_str() {
            return Err("passphrase-confirmation-invalid".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let expected = storage.list()?;
        if !crate::app_protection::verify_all(&expected, current.as_str())? {
            return Err("invalid-passcode".to_owned());
        }
        let credentials = expected.iter().filter(|r| !r.watch_only())
            .map(|r| (r.name.clone(), Zeroizing::new(current.as_str().to_owned()))).collect();
        rotate_protected_inventory(&self.inner, &storage, &expected, credentials, new.as_str())?;
        Ok(true)
    }

    /// Explicit repair for existing installs with different account passcodes.
    /// All existing credentials must be proved; no account is omitted or reset.
    pub fn migrate_legacy_app_passphrase(
        &self,
        current_credentials_json: String,
        new_passcode: String,
        confirmation: String,
        short_risk_accepted: bool,
    ) -> Result<bool, String> {
        let _protection = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        let new = Zeroizing::new(new_passcode);
        let confirmation = Zeroizing::new(confirmation);
        let credentials_json = Zeroizing::new(current_credentials_json);
        crate::app_protection::assert_new_passphrase(new.as_str(), short_risk_accepted)?;
        if new.as_str() != confirmation.as_str() { return Err("passphrase-confirmation-invalid".to_owned()); }
        let storage = WalletStorage::new(&self.inner.home)?;
        let expected = storage.list()?;
        let credentials = parse_legacy_credentials(credentials_json.as_str(), &expected)?;
        if credentials.values().all(|v| v.as_str() == new.as_str()) { return Err("passphrase-confirmation-invalid".to_owned()); }
        rotate_protected_inventory(&self.inner, &storage, &expected, credentials, new.as_str())?;
        Ok(true)
    }

    /// Legacy users who have pending backups can authenticate *every* old
    /// credential to access those backups, then repair the uniform protection.
    pub fn unlock_session_with_legacy_passcodes(&self, current_credentials_json: String) -> Result<bool, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let credentials_json = Zeroizing::new(current_credentials_json);
        let storage = WalletStorage::new(&self.inner.home)?;
        let expected = storage.list()?;
        parse_legacy_credentials(credentials_json.as_str(), &expected)?;
        self.inner.lock_gate.unlock();
        Ok(true)
    }

    /// Updates a wallet's user-facing display label in `WalletRecord.metadata`.
    pub fn rename_wallet(&self, name: String, label: String) -> Result<String, String> {
        rename_wallet_checked(&self.inner, None, &name, None, &label)
    }

    /// Updates a wallet's display label bound strictly to exact network, name, and address.
    pub fn rename_wallet_for_account(
        &self,
        network: String,
        name: String,
        expected_address: String,
        label: String,
    ) -> Result<String, String> {
        rename_wallet_checked(&self.inner, Some(&network), &name, Some(&expected_address), &label)
    }

    /// Marks a wallet hidden/visible, preserving compatibility with legacy callers.
    pub fn set_wallet_hidden(&self,name:String,hidden:bool)->Result<String,String>{
        set_wallet_hidden_checked(&self.inner,None,&name,None,hidden)
    }
    /// Scope and exact address admission for the current settings account.
    pub fn set_wallet_hidden_for_account(&self,network:String,name:String,expected_address:String,hidden:bool)->Result<String,String>{
        set_wallet_hidden_checked(&self.inner,Some(&network),&name,Some(&expected_address),hidden)
    }

    /// Called only after the existing backup reducer verifies the offline answers.
    pub fn finish_wallet_backup(&self, name: String, address: String) -> Result<bool, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let storage = WalletStorage::new(&self.inner.home)?;
        let mut record = storage.load(name.trim())?;
        if record.address != address || record.wallet_type != "mnemonic" {
            return Err("account-backup-target-changed".to_owned());
        }
        store_backup_state(&mut record, true);
        storage.save(&record, true)?;
        Ok(true)
    }

    /// Remove only after checking the durable signer and transaction state.
    pub fn remove_wallet(&self, network: String, name: String, expected_address: String) -> Result<bool, String> {
        let _cleanup = remove_wallet_impl(&self.inner, &network, &name, expected_address.trim(), SlotExpectation::LegacyUnchecked)?;
        Ok(true)
    }

    /// Checked deletion bound to exact address and current slot fingerprint (for protected wallets).
    /// Reports post-commit cache/grant cleanup status separately so committed deletion is never misreported.
    pub fn remove_wallet_checked(
        &self,
        network: String,
        name: String,
        expected_address: String,
        expected_slot_id: String,
    ) -> Result<String, String> {
        let cleanup_errors = remove_wallet_impl(
            &self.inner,
            &network,
            &name,
            expected_address.trim(),
            SlotExpectation::Checked(expected_slot_id.trim()),
        )?;
        Ok(json!({
            "deleted": true,
            "cleanupPending": !cleanup_errors.is_empty(),
            "cleanupErrors": cleanup_errors,
        })
        .to_string())
    }

    /// Verifies `passcode` against the named wallet using `fresnica-client::wallet::verify_passcode`.
    pub fn verify_wallet_passcode(
        &self,
        network: String,
        name: String,
        passcode: String,
    ) -> Result<bool, String> {
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(name.trim()))?;
        match verify_passcode(&record, passcode.as_str()) {
            Ok(()) => Ok(true),
            Err(msg) if msg.to_lowercase().contains("passcode") || msg.to_lowercase().contains("passphrase") => {
                Ok(false)
            }
            Err(msg) => Err(msg),
        }
    }

    /// Signs a UTF-8 message according to SEP-53 via `FresnicaClient::sign_sep53_message`.
    pub fn sign_sep53_message(
        &self,
        network: String,
        name: String,
        passcode: String,
        message: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let sig = client.sign_sep53_message(
            Some(name.trim()),
            message.as_bytes(),
            Some(passcode.as_str()),
            &[],
        )?;
        Ok(json!({
            "walletName": sig.wallet_name,
            "signerPublicKey": sig.signer_public_key,
            "signature": STANDARD.encode(sig.signature),
        })
        .to_string())
    }

    /// Lists contacts stored by `fresnica_client::contacts::ContactStore`.
    pub fn list_contacts(&self) -> Result<String, String> {
        let list = ContactStore::for_home(&self.inner.home).list()?;
        serde_json::to_string(&list).map_err(|e| e.to_string())
    }

    /// Adds a validated contact via `ContactStore`.
    pub fn add_contact(
        &self,
        name: String,
        address: String,
        memo: String,
    ) -> Result<String, String> {
        let memo_opt = (!memo.is_empty()).then_some(memo.as_str());
        let saved = ContactStore::for_home(&self.inner.home).add(
            name.trim(),
            address.trim(),
            memo_opt,
        )?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Explicitly typed contact memo; preserves exact text bytes.
    pub fn add_contact_typed(&self,name:String,address:String,memo_type:String,memo:String)->Result<String,String>{
        let store=ContactStore::for_home(&self.inner.home);
        let kind=(!memo_type.is_empty()).then_some(memo_type.as_str());
        let value=(!memo.is_empty()).then_some(memo.as_str());
        let saved=store.add_typed(name.trim(),address.trim(),value,kind)?;
        serde_json::to_string(&saved).map_err(|e|e.to_string())
    }

    /// Legacy update is atomic and cannot implicitly convert typed memo to text.
    pub fn update_contact(&self,old_name:String,new_name:String,address:String,memo:String)->Result<String,String>{
        let store=ContactStore::for_home(&self.inner.home);
        let saved=store.update_typed(old_name.trim(),new_name.trim(),address.trim(),(!memo.is_empty()).then_some(memo.as_str()),None)?;
        serde_json::to_string(&saved).map_err(|e|e.to_string())
    }

    /// Explicit typed atomic update (including explicit none to clear).
    pub fn update_contact_typed(&self,old_name:String,new_name:String,address:String,memo_type:String,memo:String)->Result<String,String>{
        let store=ContactStore::for_home(&self.inner.home);
        let kind=(!memo_type.is_empty()).then_some(memo_type.as_str());
        let value=(!memo.is_empty()).then_some(memo.as_str());
        let saved=store.update_typed(old_name.trim(),new_name.trim(),address.trim(),value,kind)?;
        serde_json::to_string(&saved).map_err(|e|e.to_string())
    }

    /// Removes a contact by name via `ContactStore`.
    pub fn remove_contact(&self, name: String) -> Result<bool, String> {
        ContactStore::for_home(&self.inner.home).remove(name.trim())?;
        Ok(true)
    }

    /// Lists pending transactions recorded by `fresnica-client` on `network`.
    pub fn list_pending_transactions(&self, network: String) -> Result<String, String> {
        self.inner.build_client(&network)?.pending_activity_json()
    }

    /// Public journal projection, unresolved and bounded recent terminal rows.
    pub fn list_submission_journal(&self,network:String)->Result<String,String>{
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.build_client(&network)?.submission_journal_json()
    }

    /// Check a durable hash against the exact active node. GET only; an invalid
    /// or retired response may never make a journal row terminal.
    pub async fn reconcile_pending_transaction(this:Instance<FresnicaBridge>,network:String,wallet_name:String,hash:String)->Result<String,String>{
        if hash.len()!=64||!hash.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){
            return Err("node-read-request".into());
        }
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("submission:{hash}"))?;
        blocking(move||{
            let client=inner.build_client_for_endpoint(&lease.network,&lease.endpoint)?;
            let row:serde_json::Value=serde_json::from_str(&client.submission_row_json(&lease.address,&hash)?).map_err(|_|"node-read-protocol")?;
            let mut value=crate::ledger_read::read_json(&lease.endpoint,&format!("/transactions/{hash}"),std::time::Duration::from_secs(10))
                .map_err(|e|e.bridge_error())?;
            if value.is_none(){
                if let Some(outer)=row["fee_bump_hash"].as_str().filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))){
                    inner.finish_ledger_read(&lease,None)?;
                    value=crate::ledger_read::read_json(&lease.endpoint,&format!("/transactions/{outer}"),std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?;
                }
            }
            let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,&lease)?;
            client.reconcile_signed_submission(&lease.address,&hash,value.as_ref())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Non-secret identity of the exact currently encrypted software signer.
    pub fn system_auth_slot_id(&self, network: String, name: String) -> Result<String, String> {
        let record = self.inner.build_client(&network)?.resolve_wallet(Some(name.trim()))?;
        Ok(system_auth_slot(&record)?.storage_id())
    }

    /// Derives a verified 32-byte `system_auth` unlock key to deposit into `nsh-secure-storage` (AndroidKeyStore/Keychain).
    pub fn prepare_system_auth_key(
        &self,
        network: String,
        name: String,
        passcode: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(name.trim()))?;
        let enrollment = prepare_system_auth_enrollment(&record, passcode.as_str())?;
        let slot_id = enrollment.slot.storage_id();
        let key_b64 = STANDARD.encode(enrollment.unlock_key());
        Ok(json!({
            "slotId": slot_id,
            "unlockKeyB64": key_b64,
        })
        .to_string())
    }

    /// Signs a UTF-8 message under SEP-53 using a `system_auth` unlock key retrieved from `nsh-secure-storage`.
    pub fn sign_sep53_with_system_auth_key(
        &self,
        network: String,
        name: String,
        unlock_key_b64: String,
        message: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        let key_bytes = Zeroizing::new(
            STANDARD
                .decode(unlock_key_b64.trim())
                .map_err(|e| format!("invalid base64 unlock key: {e}"))?,
        );
        if key_bytes.len() != 32 {
            return Err(format!(
                "invalid unlock key length: expected 32 bytes, got {}",
                key_bytes.len()
            ));
        }
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(name.trim()))?;
        let key_vec = key_bytes.to_vec();
        let provider = SystemAuthUnlockProvider::new(&record.address, move |_| {
            SystemAuthRelease::UnlockKey(key_vec.clone())
        })?;
        let sig = sign_sep53_message_with_system_auth(&record, message.as_bytes(), None, &[provider])?;
        Ok(json!({
            "walletName": sig.wallet_name,
            "signerPublicKey": sig.signer_public_key,
            "signature": STANDARD.encode(sig.signature),
        })
        .to_string())
    }

    /// Submits a previously prepared payment using a `system_auth` unlock key retrieved from `nsh-secure-storage`.
    pub async fn submit_prepared_payment_with_system_auth_key(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        unlock_key_b64: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        let key_bytes = Zeroizing::new(
            STANDARD
                .decode(unlock_key_b64.trim())
                .map_err(|e| format!("invalid base64 unlock key: {e}"))?,
        );
        if key_bytes.len() != 32 {
            return Err(format!(
                "invalid unlock key length: expected 32 bytes, got {}",
                key_bytes.len()
            ));
        }
        blocking(move || {
            let admission = inner.review_admission()?;
            inner.lock_gate.ensure_unlocked()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Payment {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not a payment".to_owned());
            };
            if prep_net != network {
                return Err("prepared payment network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            let key_vec = key_bytes.to_vec();
            let provider =
                SystemAuthUnlockProvider::new(&prepared.review.source, move |_| {
                    SystemAuthRelease::UnlockKey(key_vec.clone())
                })?;
            match client.submit_payment_with_providers_guarded(&prepared, None, &[provider], &[],&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Payment {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Submits a previously prepared trustline using a `system_auth` unlock key retrieved from `nsh-secure-storage`.
    pub async fn submit_prepared_trustline_with_system_auth_key(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        unlock_key_b64: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
        blocking(move || {
            let admission = inner.review_admission()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Trustline {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not a trustline".to_owned());
            };
            if prep_net != network {
                return Err("prepared trustline network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            let key_vec = key_bytes.to_vec();
            let provider =
                SystemAuthUnlockProvider::new(&prepared.review.source, move |_| {
                    SystemAuthRelease::UnlockKey(key_vec.clone())
                })?;
            match client.submit_trustline_with_providers_guarded(&prepared, None, &[provider], &[],&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Trustline {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Submits a previously prepared SDEX offer using a `system_auth` unlock key retrieved from `nsh-secure-storage`.
    pub async fn submit_prepared_offer_with_system_auth_key(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        unlock_key_b64: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
        blocking(move || {
            let admission = inner.review_admission()?;
            inner.lock_gate.ensure_unlocked()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Offer {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not an offer".to_owned());
            };
            if prep_net != network {
                return Err("prepared offer network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            let key_vec = key_bytes.to_vec();
            let provider =
                SystemAuthUnlockProvider::new(&prepared.review.source, move |_| {
                    SystemAuthRelease::UnlockKey(key_vec.clone())
                })?;
            match client.submit_offer_with_providers_guarded(&prepared, None, &[provider], &[],&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Offer {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Signs and submits a prepared swap / claimable balance / LP withdraw transaction using a `system_auth` unlock key.
    pub async fn submit_prepared_custom_tx_with_system_auth_key(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        unlock_key_b64: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
        blocking(move || {
            let admission = inner.review_admission()?;
            inner.lock_gate.ensure_unlocked()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::CustomTx {
                network: prep_net,
                wallet_name,
                unsigned_xdr,
                swap_deadline,
                claim_review,
            } = prepared_op
            else {
                return Err("prepared handle is not a custom transaction".to_owned());
            };
            if prep_net != network {
                return Err("prepared transaction network mismatch".to_owned());
            }
            ensure_custom_review_live(&unsigned_xdr)?;
            if let Some(deadline) = &swap_deadline { deadline.ensure_fresh()?; }
            let _active = inner.begin_submit(&wallet_name, None)?;
            let scope=inner.submission_scope(&network,&wallet_name,&_active.address)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            let record = client.resolve_wallet(Some(&wallet_name))?;
            client.validate_submission_intent(&record.address,&unsigned_xdr)?;
            if let Some(review)=&claim_review{
                let id=review["id"].as_str().ok_or("claimable-review-xdr-mismatch")?;
                crate::market_read::verify_claim(client.network_profile().horizon_url(),&record.address,id,Some(review))?;
            }
            let signed_bytes = match sign_transaction_xdr_with_unlock_key(
                &record,
                &network,
                unsigned_xdr.clone(),
                key_bytes.to_vec(),
            ) {
                Ok(bytes) => bytes,
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::CustomTx {
                                network: prep_net,
                                wallet_name,
                                unsigned_xdr,
                                swap_deadline,
                                claim_review,
                            },
                        );
                    }
                    return Err(e);
                }
            };
            if let Some(deadline) = &swap_deadline { deadline.ensure_fresh()?; }
            if let Some(review)=&claim_review{
                let id=review["id"].as_str().ok_or("claimable-review-xdr-mismatch")?;
                crate::market_read::verify_claim(client.network_profile().horizon_url(),&record.address,id,Some(review))?;
            }
            inner.lock_gate.ensure_unlocked()?;
            let gw=HorizonGateway::new(client.network_profile().horizon_url());
            let sub=client.submit_signed_submission_guarded(&record.address,&signed_bytes,&claim_gate,|encoded|gw.submit_transaction(encoded))?;
            Ok(json!({"hash":sub.hash,"ledger":sub.ledger}).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Signs an external base64 TransactionEnvelope using a `system_auth` unlock key (Testnet or unlocked Mainnet).
    pub fn sign_external_xdr_with_system_auth_key(
        &self,
        network: String,
        wallet_name: String,
        unlock_key_b64: String,
        tx_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(wallet_name.trim()))?;
        let raw_bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 XDR: {e}"))?;
        let signed = sign_transaction_xdr_with_unlock_key(
            &record,
            &network,
            raw_bytes,
            key_bytes.to_vec(),
        )?;
        Ok(json!({ "signedXdr": STANDARD.encode(signed) }).to_string())
    }

    /// Lists granted strict-HTTPS dApp origins for `(network, wallet_name)` from `redb`.
    pub fn list_dapp_grants(&self, network: String, wallet_name: String) -> Result<String, String> {
        let _reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let Ok(wallet)=WalletStorage::new(&self.inner.home)?.load(wallet_name.trim())else{return Ok("[]".into())};
        let rows=self.inner.dapp_store.list_dapp_grants(&network,wallet_name.trim())?
            .into_iter().filter(|r|r.network==network&&r.wallet_name==wallet_name.trim()&&r.wallet_address.as_deref()==Some(wallet.address.as_str())).collect::<Vec<_>>();
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Normalizes and grants an `https://` origin for `(network, wallet_name)` in `redb`.
    pub fn grant_dapp_origin(
        &self,
        network: String,
        wallet_name: String,
        origin: String,
        scopes_json: String,
    ) -> Result<String, String> {
        let scopes: Vec<String> =
            serde_json::from_str(&scopes_json).map_err(|e| format!("invalid scopes json: {e}"))?;
        let _reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let wallet=WalletStorage::new(&self.inner.home)?.load(wallet_name.trim())?;
        if wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true) {return Err("dapp-account-ineligible".into())}
        let saved=self.inner.dapp_store.grant_dapp_origin_bound(&network,wallet_name.trim(),Some(&wallet.address),&origin,scopes)?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Revokes a granted `https://` origin for `(network, wallet_name)` in `redb`.
    pub fn revoke_dapp_origin(
        &self,
        network: String,
        wallet_name: String,
        origin: String,
    ) -> Result<bool, String> {
        self.inner
            .dapp_store
            .revoke_dapp_origin(&network, wallet_name.trim(), &origin)
    }

    /// Builds a canonical `web+stellar:pay?...` SEP-0007 URI.
    pub fn build_sep7_pay_uri(&self, params_json: String) -> Result<String, String> {
        build_sep7_pay_uri(&params_json)
    }

    /// Parses a Stellar `G...` address or `web+stellar:pay?...` URI (rejects callbacks).
    pub fn parse_sep7_uri(&self, raw: String) -> Result<String, String> {
        Ok(parse_sep7_uri(&raw)?.to_string())
    }

    /// Decodes an external base64 TransactionEnvelope for dApp review.
    pub fn inspect_external_xdr(&self, tx_xdr_b64: String, network: String) -> Result<String, String> {
        Ok(inspect_external_xdr(&tx_xdr_b64, &network)?.to_string())
    }

    /// Decodes a base64 Soroban `HashIdPreimage` or `SorobanAuthorizationEntry` for dApp review.
    pub fn inspect_auth_entry_xdr(
        &self,
        entry_xdr_b64: String,
        network: String,
    ) -> Result<String, String> {
        Ok(inspect_auth_entry_xdr(&entry_xdr_b64, &network)?.to_string())
    }

    /// Signs a Soroban `SorobanAuthorizationEntry` XDR with passcode via `fresnica-sdk` and returns base64 64-byte signature.
    pub fn sign_auth_entry(
        &self,
        network: String,
        wallet_name: String,
        passcode: String,
        entry_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        sign_auth_entry_inner(&self.inner, network, wallet_name, passcode, entry_xdr_b64)
    }

    /// Signs a Soroban `SorobanAuthorizationEntry` XDR with a biometric unlock key via `fresnica-sdk`.
    pub fn sign_auth_entry_with_system_auth_key(
        &self,
        network: String,
        wallet_name: String,
        unlock_key_b64: String,
        entry_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        sign_auth_entry_with_system_auth_key_inner(&self.inner, network, wallet_name, unlock_key_b64, entry_xdr_b64)
    }

    /// Signs an external base64 TransactionEnvelope using `fresnica_client::sign_transaction_xdr_with_passcode` (Testnet only).
    pub fn sign_external_xdr(
        &self,
        network: String,
        wallet_name: String,
        passcode: String,
        tx_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(wallet_name.trim()))?;
        let raw_bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 XDR: {e}"))?;
        let signed = sign_transaction_xdr_with_passcode(
            &record,
            &network,
            raw_bytes,
            passcode.as_str(),
        )?;
        Ok(json!({ "signedXdr": STANDARD.encode(signed) }).to_string())
    }

    /// Read-only exact payer eligibility; no selected-account paint, signing or preparation.
    pub async fn check_request_payer(this:Instance<FresnicaBridge>,network:String,wallet_name:String,expected_address:String,asset:String,amount:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let wallet=match WalletStorage::new(&inner.home).and_then(|s|s.load(&wallet_name)){Ok(w)=>w,Err(_)=>return Ok("ineligible".into())};
        if wallet.address!=expected_address||wallet.watch_only()||wallet.secret.is_none()||
            wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true)||
            !stellar_strkey::ed25519::PublicKey::from_string(&expected_address).is_ok_and(|v|v.to_string().as_str()==expected_address.as_str()){
            return Ok("ineligible".into())
        }
        if asset!="XLM"&&!asset.split_once(':').is_some_and(|(code,issuer)|(1..=12).contains(&code.len())&&code.bytes().all(|v|v.is_ascii_alphanumeric())
            &&stellar_strkey::ed25519::PublicKey::from_string(issuer).is_ok_and(|v|v.to_string()==issuer)&&issuer!=expected_address){
            return Ok("ineligible".into())
        }
        let requested=if amount.is_empty(){1}else{match fresnica_client::parse_positive_stroops(&amount){Ok(v)=>v,Err(_)=>return Ok("ineligible".into())}};
        let lease=match inner.begin_ledger_read(&network,&wallet_name,"request-payer"){Ok(v)=>v,Err(_)=>return Ok("lookup-failed".into())};
        if lease.address!=expected_address{return Ok("ineligible".into())}
        blocking(move||{
            let outcome=(||->Result<bool,String>{
                let raw=crate::ledger_read::read_json(&lease.endpoint,&format!("/accounts/{}",lease.address),std::time::Duration::from_secs(10))
                    .map_err(|e|e.bridge_error())?;
                let Some(account)=raw else{return Ok(false)};
                let ledger=HorizonGateway::new(&lease.endpoint).get_ledger_parameters()?;
                request_payer_eligible(&account,&lease.address,&asset,requested,ledger.base_reserve_in_stroops,ledger.base_fee_in_stroops)
            })();
            if inner.finish_ledger_read(&lease,None).is_err(){return Ok("lookup-failed".into())}
            Ok(match outcome{Ok(true)=>"eligible",Ok(false)=>"ineligible",Err(_)=>"lookup-failed"}.to_owned())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Exact live Send amount authority (original #355); no cached/fixed fee fallback.
    pub async fn fetch_send_availability(this:Instance<FresnicaBridge>,network:String,wallet_name:String,expected_address:String,asset:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let wallet=WalletStorage::new(&inner.home)?.load(&wallet_name)?;
        if wallet.address!=expected_address||wallet.watch_only()||wallet.secret.is_none()||
            wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true)||
            !stellar_strkey::ed25519::PublicKey::from_string(&expected_address).is_ok_and(|v|v.to_string().as_str()==expected_address.as_str()){
            return Err("send-account-ineligible".into())
        }
        if asset!="XLM"&&!asset.split_once(':').is_some_and(|(code,issuer)|(1..=12).contains(&code.len())&&code.bytes().all(|b|b.is_ascii_alphanumeric())
            &&stellar_strkey::ed25519::PublicKey::from_string(issuer).is_ok_and(|v|v.to_string()==issuer)&&issuer!=expected_address){
            return Err("send-asset-unavailable".into())
        }
        let lease=inner.begin_ledger_read(&network,&wallet_name,"send-availability")?;
        if lease.address!=expected_address{return Err("send-account-ineligible".into())}
        blocking(move||{
            let account=crate::ledger_read::read_json(&lease.endpoint,&format!("/accounts/{}",lease.address),std::time::Duration::from_secs(10))
                .map_err(|e|e.bridge_error())?.ok_or("send-account-inactive")?;
            let ledger=HorizonGateway::new(&lease.endpoint).get_ledger_parameters()?;
            let (max,can_pay_fee)=send_availability(&account,&lease.address,&asset,ledger.base_reserve_in_stroops,ledger.base_fee_in_stroops)?;
            inner.finish_ledger_read(&lease,None)?;
            let fallback=if asset=="XLM" && max==0 && can_pay_fee {
                send_fallback(&account,&lease.address,ledger.base_reserve_in_stroops,ledger.base_fee_in_stroops)
            }else{None};
            Ok(json!({"fallback":fallback,"maxAmount":format_stroops(max),"canPayFee":can_pay_fee,
                "feeStroops":ledger.base_fee_in_stroops,"baseReserveStroops":ledger.base_reserve_in_stroops,
                "network":lease.network,"walletName":lease.name,"source":lease.address,"asset":asset,
                "fetchedAtMs":crate::store::now_unix_ms()}).to_string())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Fetches live account state & balances via `FresnicaClient::account` + `balances` off the UI thread (with `redb` offline cache).
    pub async fn fetch_balances(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network, wallet_name.trim(),"balances")?;
        blocking(move || {
            let endpoint=lease.endpoint.clone();
            let raw=crate::ledger_read::read_json(&endpoint,&format!("/accounts/{}",lease.address),std::time::Duration::from_secs(10))
                .map_err(|e|e.bridge_error())?;
            let Some(account)=raw else{
                let payload=json!({"exists":false,"fromCache":false,"sequence":"0","subentryCount":0,"xlmBalance":"0","assets":[],"balanceLines":[],
                    "primaryEndpoint":endpoint,"servedEndpoint":endpoint,"failoverUsed":false,"fetchedAtMs":crate::store::now_unix_ms()}).to_string();
                inner.finish_ledger_read(&lease,Some(&payload))?;return Ok(payload);
            };
            let wallet=WalletStorage::new(&inner.home)?.load(&lease.name)?;
            let state=fresnica_client::AccountState::from_horizon(&account).map_err(|_|"node-read-protocol")?;
            if state.account_id!=lease.address || wallet.address!=lease.address {return Err("node-read-protocol".into());}
            let balances=account.get("balances").and_then(serde_json::Value::as_array).ok_or("node-read-protocol")?
                .iter().map(fresnica_client::AssetBalance::from_horizon).collect::<Result<Vec<_>,_>>().map_err(|_|"node-read-protocol")?;
            if balances.iter().filter(|b|matches!(b.asset,fresnica_client::BalanceAsset::Native)).count()!=1 {
                return Err("node-read-protocol".into());
            }
            let acct_snap=fresnica_client::AccountSnapshot{wallet:wallet.clone(),account:state};
            let bal_snap=fresnica_client::BalanceSnapshot{wallet,balances};
            let primary_endpoint=endpoint.clone();let served_endpoint=endpoint;
                    let assets: Vec<serde_json::Value> = bal_snap
                        .balances
                        .iter()
                        .map(|b| {
                            json!({
                                "identity": b.asset.identity(),
                                "balance": b.balance,
                                "sellingLiabilities": b.selling_liabilities,
                                "buyingLiabilities": b.buying_liabilities,
                            })
                        })
                        .collect();
                    let stellar_balances: Vec<serde_json::Value> = bal_snap
                        .balances
                        .iter()
                        .map(|b| match &b.asset {
                            fresnica_client::BalanceAsset::Native => json!({
                                "kind": "native",
                                "balance": b.balance,
                                "buyingLiabilities": b.buying_liabilities,
                                "sellingLiabilities": b.selling_liabilities,
                            }),
                            fresnica_client::BalanceAsset::Issued { code, issuer } => {
                                let mut obj = json!({
                                    "kind": "credit",
                                    "code": code,
                                    "issuer": issuer,
                                    "balance": b.balance,
                                    "buyingLiabilities": b.buying_liabilities,
                                    "sellingLiabilities": b.selling_liabilities,
                                    "isAuthorized": b.is_authorized.unwrap_or(false),
                                    "isAuthorizedToMaintainLiabilities": b.is_authorized_to_maintain_liabilities.unwrap_or(false),
                                    "isClawbackEnabled": b.is_clawback_enabled.unwrap_or(false),
                                });
                                if let Some(limit) = &b.limit {
                                    obj["limit"] = json!(limit);
                                }
                                obj
                            },
                            fresnica_client::BalanceAsset::LiquidityPoolShare { liquidity_pool_id } => json!({
                                "kind": "liquidity-pool-share",
                                "balance": b.balance,
                                "liquidityPoolId": liquidity_pool_id,
                            }),
                        })
                        .collect();
                    let balance_lines: Vec<serde_json::Value> = bal_snap
                        .balances
                        .iter()
                        .filter_map(|b| match &b.asset {
                            fresnica_client::BalanceAsset::Native => Some(json!({
                                "asset": { "kind": "native", "code": "XLM" },
                                "balance": b.balance,
                                "buyingLiabilities": b.buying_liabilities,
                                "sellingLiabilities": b.selling_liabilities,
                            })),
                            fresnica_client::BalanceAsset::Issued { code, issuer } => {
                                let mut obj = json!({
                                    "asset": { "kind": "credit", "code": code, "issuer": issuer },
                                    "balance": b.balance,
                                    "buyingLiabilities": b.buying_liabilities,
                                    "sellingLiabilities": b.selling_liabilities,
                                    "isAuthorized": b.is_authorized.unwrap_or(false),
                                    "isAuthorizedToMaintainLiabilities": b.is_authorized_to_maintain_liabilities.unwrap_or(false),
                                    "isClawbackEnabled": b.is_clawback_enabled.unwrap_or(false),
                                });
                                if let Some(limit) = &b.limit {
                                    obj["limit"] = json!(limit);
                                }
                                Some(obj)
                            },
                            fresnica_client::BalanceAsset::LiquidityPoolShare { .. } => None,
                        })
                        .collect();
                    let account_state = json!({
                        "address": acct_snap.account.account_id,
                        "sequence": acct_snap.account.sequence.to_string(),
                        "lastModifiedLedger": account.get("last_modified_ledger").and_then(|v|v.as_u64()),
                        "subentryCount": acct_snap.account.subentry_count,
                        "numSponsoring": acct_snap.account.num_sponsoring,
                        "numSponsored": acct_snap.account.num_sponsored,
                        "flags": {
                            "authRequired": account.get("flags").and_then(|v|v.get("auth_required")).and_then(|v|v.as_bool()).unwrap_or(false),
                            "authClawbackEnabled": account.get("flags").and_then(|v|v.get("auth_clawback_enabled")).and_then(|v|v.as_bool()).unwrap_or(false),
                        },
                        "balances": stellar_balances,
                    });
                    let xlm = bal_snap
                        .balances
                        .iter()
                        .find(|b| matches!(b.asset, fresnica_client::BalanceAsset::Native))
                        .map(|b| b.balance.clone())
                        .unwrap_or_else(|| "0".to_owned());
                    let signers: Vec<serde_json::Value> = acct_snap
                        .account
                        .signers
                        .iter()
                        .map(|s| {
                            json!({
                                "key": s.condition.key,
                                "weight": s.weight,
                                "kind": format!("{:?}", s.condition.kind),
                            })
                        })
                        .collect();
                    let payload = json!({
                        "exists": true,
                        "fromCache": false,
                        "sequence": acct_snap.account.sequence.to_string(),
                        "lastModifiedLedger": account.get("last_modified_ledger").and_then(|v|v.as_u64()),
                        "subentryCount": acct_snap.account.subentry_count,
                        "numSponsoring": acct_snap.account.num_sponsoring,
                        "numSponsored": acct_snap.account.num_sponsored,
                        "homeDomain": acct_snap.account.home_domain,
                        "thresholds": {
                            "low": acct_snap.account.thresholds.low,
                            "medium": acct_snap.account.thresholds.medium,
                            "high": acct_snap.account.thresholds.high,
                        },
                        "signers": signers,
                        "xlmBalance": xlm,
                        "assets": assets,
                        "accountState": account_state,
                        "balanceLines": balance_lines,
                        "primaryEndpoint": primary_endpoint,
                        "servedEndpoint": served_endpoint,
                        "failoverUsed": false,
                        "fetchedAtMs": crate::store::now_unix_ms(),
                    })
                    .to_string();
            inner.finish_ledger_read(&lease,Some(&payload))?;
            Ok(payload)
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Compatibility head read; same native cursor and cache owner as the paged API.
    pub async fn fetch_history(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=begin_history_page(&inner,&network,wallet_name.trim(),"")?;
        blocking(move||fetch_history_page_inner(&inner,&lease,limit,"")).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Account-scoped operations, including failed operations and joined memo
    /// metadata. Empty cursor starts a new head; only current native cursor continues.
    pub async fn fetch_history_page(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32,cursor:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=begin_history_page(&inner,&network,wallet_name.trim(),&cursor)?;
        blocking(move||fetch_history_page_inner(&inner,&lease,limit,&cursor)).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Exact public operation detail. The selected wallet must be associated
    /// with the record, not merely know its identifier.
    pub async fn fetch_history_operation(this:Instance<FresnicaBridge>,network:String,wallet_name:String,operation_id:String)->Result<String,String>{
        let id=operation_id.trim().to_owned();
        if !crate::history_read::safe_cursor(&id){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("history-detail:{id}"))?;
        if crate::ledger_read::validate_address(&lease.address).is_err(){return Ok(json!({"status":"unsupported-account"}).to_string());}
        blocking(move||{
            let row=read_history_detail(&lease,&id)?;
            inner.finish_ledger_read(&lease,None)?;
            match row{
                None=>Ok(json!({"status":"not-found"}).to_string()),
                Some(row) if !crate::history_read::associated(&row,&lease.address)=>Ok(json!({"status":"not-associated"}).to_string()),
                Some(row)=>Ok(json!({"status":"ready","operation":format_history_op(&HistoryOperation::from_horizon(&row),&lease.address),"rawRecord":row}).to_string()),
            }
        }).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Original complete operation effect proof (bounded two pages; never
    /// return partial evidence or follow arbitrary provider hyperlinks).
    pub async fn fetch_history_operation_effects(this:Instance<FresnicaBridge>,network:String,wallet_name:String,operation_id:String)->Result<String,String>{
        let id=operation_id.trim().to_owned();
        if !crate::history_read::safe_cursor(&id){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("history-effect:{id}"))?;
        let mut cache_lease=lease.clone();cache_lease.resource="history".into();
        let (head,known)={
            let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,&lease)?;
            reads.history.get(&cache_lease.key()).map_or((None,false),|w|(Some(w.head_request),w.contains(&id)))
        };
        blocking(move||{
            if !known{
                let row=read_history_detail(&lease,&id)?.ok_or("node-read-request")?;
                if !crate::history_read::associated(&row,&lease.address){return Err("node-read-request".into());}
            }
            let mut cursor=String::new();let mut effects=Vec::new();let mut complete=false;
            for _ in 0..2{
                inner.finish_ledger_read(&lease,None)?;
                let path=format!("/operations/{}/effects?order=asc&limit=200{}",crate::history_read::encode(&id),
                    if cursor.is_empty(){String::new()}else{format!("&cursor={}",crate::history_read::encode(&cursor))});
                let raw=crate::ledger_read::read_json(&lease.endpoint,&path,std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?.ok_or("node-read-protocol")?;
                let page=crate::ledger_read::records(&raw,200).map_err(|e|e.bridge_error())?;
                for row in page{effects.push(crate::history_read::effect_projection(row,&id)?);}
                if page.len()<200{complete=true;break;}
                let next=page.last().and_then(|r|r["paging_token"].as_str()).filter(|v|crate::history_read::safe_cursor(v)&&*v!=cursor).ok_or("node-read-protocol")?;
                cursor=next.to_owned();
            }
            if !complete{effects.clear();}
            let proof=json!({"operationId":id,"complete":complete,"records":effects});
            let mut reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,&lease)?;
            if reads.history.get(&cache_lease.key()).map(|w|w.head_request)!=head{return Err("node-read-superseded".into());}
            if complete{
                if let Some(w)=reads.history.get_mut(&cache_lease.key()).filter(|w|Some(w.head_request)==head){
                    w.attach_effects(&id,&proof);
                    if let Some((active,time,rows))=w.cache_rows(){inner.dapp_store.set_cache(&cache_lease.key(),&history_payload(&cache_lease,active,&rows,time).to_string())?;}
                }
            }
            Ok(proof.to_string())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Requests Testnet Friendbot funding (`https://friendbot.stellar.org`) off the UI thread.
    pub async fn fund_testnet_friendbot(
        this: Instance<FresnicaBridge>,
        address: String,
    ) -> Result<bool, String> {
        let _ = this;
        blocking(move || {
            let url = format!("https://friendbot.stellar.org/?addr={}", address.trim());
            match ureq::get(&url).call() {
                Ok(_) => Ok(true),
                Err(e) => Err(format!("Friendbot error: {e}")),
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Prepares a Payment (supporting `none`, `text`, `id`, `hash`, `return` memos) via `FresnicaClient`.
    pub async fn prepare_payment(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        destination: String,
        amount: String,
        asset: String,
        memo_type: String,
        memo: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            let chosen_asset = if asset.trim().is_empty() {
                "XLM".to_owned()
            } else {
                asset.trim().to_owned()
            };
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let kind_lc=memo_type.trim().to_ascii_lowercase();
            let resolved=resolve_destination_typed(&ContactStore::for_home(&inner.home),destination.trim(),
                if memo.is_empty(){None}else{Some(memo.as_str())},
                (!kind_lc.is_empty()).then_some(kind_lc.as_str()))?;
            let payment_memo=match (resolved.memo_type.as_deref(),resolved.memo.as_deref()){
                (None,None)=>PaymentMemo::None,
                (Some("text"),Some(value))=>PaymentMemo::from_text(Some(value)),
                (Some(kind),Some(value))=>PaymentMemo::from_user_fields(kind,value)?,
                _=>return Err("payment-memo-invalid".into()),
            };
            let prepared = client.prepare_payment_to_address(
                &wallet,
                amount.trim(),
                &chosen_asset,
                &resolved.address,
                resolved.contact_name.as_deref(),
                payment_memo,
            )?;
            let review = json!({
                "operation": prepared.review.operation.label(),
                "walletName": prepared.review.wallet_name,
                "source": prepared.review.source,
                "destination": prepared.review.destination,
                "contactName": prepared.review.contact_name,
                "amount": prepared.review.amount,
                "asset": prepared.review.asset,
                "feeXlm": prepared.review.fee_xlm,
                "network": prepared.review.network,
                "expiresAtUnixSeconds": prepared.expires_at_unix_seconds(),
                "memo": prepared.review.memo.as_ref().map(|m| format!("{}:{}", m.memo_type, m.value)),
                "memoType":prepared.review.memo.as_ref().map(|m|m.memo_type.clone()),
                "memoValue":prepared.review.memo.as_ref().map(|m|m.value.clone()),
            });
            let prep_id = inner.store_prepared(
                generation,
                "pay",
                PreparedOp::Payment {
                    network,
                    prepared,
                },
            )?;
            Ok(json!({ "prepId": prep_id, "review": review }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Submits a previously prepared payment on Testnet via `FresnicaClient::submit_payment`.
    pub async fn submit_prepared_payment(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        passcode: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let passcode = Zeroizing::new(passcode);
        blocking(move || {
            let admission = inner.review_admission()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Payment {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not a payment".to_owned());
            };
            if prep_net != network {
                return Err("prepared payment network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            match client.submit_payment_guarded(&prepared, passcode.as_str(),&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Payment {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Prepares a Trustline change (`add`, `limit`, `remove`) via `FresnicaClient::prepare_trustline`.
    pub async fn prepare_trustline(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        asset: String,
        action_kind: String,
        limit: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            let wallet=client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let action = match action_kind.trim().to_ascii_lowercase().as_str() {
                "remove" => TrustlineAction::Remove,
                "limit" => TrustlineAction::SetLimit {
                    limit: limit.trim().to_owned(),
                },
                _ => TrustlineAction::Add {
                    limit: (!limit.trim().is_empty()).then(|| limit.trim().to_owned()),
                },
            };
            let prepared = client.prepare_trustline(&TrustlineRequest {
                wallet: Some(wallet_name.trim().to_owned()),
                asset: asset.trim().to_owned(),
                action,
            })?;
            let expiry=prepared.expires_at_unix_seconds().ok_or("trustline-review-expiry-required")?;
            let review = json!({
                "operation": prepared.review.operation.label(),
                "asset": prepared.review.asset,
                "limit": prepared.review.limit,
                "feeXlm": prepared.review.fee_xlm,
                "network": network,
                "source":prepared.review.source,
                "expiresAtUnixSeconds":expiry,
                "authorization":prepared.review.authorization.map(|v|v.label()),
                "clawbackEnabled":prepared.review.clawback_enabled,
            });
            let prep_id = inner.store_prepared(
                generation,
                "trust",
                PreparedOp::Trustline {
                    network,
                    prepared,
                },
            )?;
            Ok(json!({ "prepId": prep_id, "review": review }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Submits a previously prepared trustline change on Testnet via `FresnicaClient::submit_trustline`.
    pub async fn submit_prepared_trustline(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        passcode: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let passcode = Zeroizing::new(passcode);
        blocking(move || {
            let admission = inner.review_admission()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Trustline {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not a trustline".to_owned());
            };
            if prep_net != network {
                return Err("prepared trustline network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            match client.submit_trustline_guarded(&prepared, passcode.as_str(),&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Trustline {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Prepares a SDEX offer (`buy` or `sell`) via `FresnicaClient::prepare_offer`.
    pub async fn prepare_offer(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        side_str: String,
        base: String,
        counter: String,
        amount: String,
        price: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            let wallet=client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let side = if side_str.trim().eq_ignore_ascii_case("buy") {
                OfferSide::Buy
            } else {
                OfferSide::Sell
            };
            let prepared = client.prepare_offer(&OfferRequest::Create {
                wallet: Some(wallet_name.trim().to_owned()),
                side,
                base: base.trim().to_owned(),
                counter: counter.trim().to_owned(),
                amount: amount.trim().to_owned(),
                price: price.trim().to_owned(),
                allow_trustline: false,
            })?;
            let summary = match &prepared.review.details {
                OfferReviewDetails::Trade {
                    side,
                    base,
                    counter,
                    amount,
                    price,
                    total,
                    ..
                } => format!("{} {} {} @ {} {} (total {})", side.label(), amount, base, price, counter, total),
                OfferReviewDetails::Cancel { selling, buying } => format!("Cancel {selling}/{buying}"),
            };
            let review = json!({
                "action": prepared.review.action.label(),
                "operation": prepared.review.operation.label(),
                "summary": summary,
                "details":offer_review_details_json(&prepared.review.details),
                "offerId":prepared.review.offer_id.map(|id|id.to_string()),
                "feeXlm": prepared.review.fee_xlm,
                "network": network,
                "source": prepared.review.source,
                "expiresAtUnixSeconds": prepared.expires_at_unix_seconds(),
            });
            let prep_id = inner.store_prepared(
                generation,
                "offer",
                PreparedOp::Offer {
                    network,
                    prepared,
                },
            )?;
            Ok(json!({ "prepId": prep_id, "review": review }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Submits a previously prepared SDEX offer on Testnet via `FresnicaClient::submit_offer`.
    pub async fn submit_prepared_offer(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        passcode: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let passcode = Zeroizing::new(passcode);
        blocking(move || {
            let admission = inner.review_admission()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::Offer {
                network: prep_net,
                prepared,
            } = prepared_op
            else {
                return Err("prepared handle is not an offer".to_owned());
            };
            if prep_net != network {
                return Err("prepared offer network mismatch".to_owned());
            }
            let _active = inner.begin_submit(&prepared.review.wallet_name, Some(&prepared.review.source))?;
            let scope=inner.submission_scope(&network,&prepared.review.wallet_name,&prepared.review.source)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            match client.submit_offer_guarded(&prepared, passcode.as_str(),&claim_gate) {
                Ok(sub) => Ok(json!({ "hash": sub.hash, "ledger": sub.ledger }).to_string()),
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::Offer {
                                network: prep_net,
                                prepared,
                            },
                        );
                    }
                    Err(e)
                }
            }
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Queries the live SDEX order book via `FresnicaClient::order_book`.
    pub async fn fetch_order_book(
        this: Instance<FresnicaBridge>,
        network: String,
        base: String,
        counter: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,"","order-book")?;
        blocking(move||{
            let path=fresnica_client::market_read_path(base.trim(),counter.trim(),None).map_err(|_|"node-read-request")?;
            let raw=crate::ledger_read::read_json(&lease.endpoint,&path,std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?.ok_or("node-read-request")?;
            let snap=fresnica_client::OrderBookSnapshot::from_horizon(base.trim(),counter.trim(),&raw).map_err(|_|"node-read-protocol")?;
            inner.finish_ledger_read(&lease,None)?;
            serde_json::to_string(&snap).map_err(|e|e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Inspects a Soroban smart contract ABI via `FresnicaClient::contract_interface` (`stellar-rpc-client` + `soroban-spec-tools`).
    pub async fn inspect_contract(
        this: Instance<FresnicaBridge>,
        network: String,
        contract_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let client = inner.build_client(&network)?;
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("tokio rt error: {e}"))?;
            let iface = rt.block_on(client.contract_interface(contract_id.trim()))?;
            let funcs: Vec<serde_json::Value> = iface
                .functions
                .iter()
                .map(|f| {
                    json!({
                        "name": f.name,
                        "outputs": f.outputs.iter().map(|o| format!("{o:?}")).collect::<Vec<_>>(),
                    })
                })
                .collect();
            Ok(json!({
                "contractId": iface.contract_id,
                "functions": funcs,
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Exhausts current-scope open offers (original 200×20 pages); never
    /// publishes or overwrites a cache with a partial listing.
    pub async fn fetch_open_offers(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32)->Result<String,String>{
        if !(1..=200).contains(&limit){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),"offers")?;
        blocking(move||fetch_market_snapshot(&inner,&lease,false).map(|v|v["offers"].to_string())).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Same complete active-node offers with native completion timestamp.
    pub async fn fetch_open_offers_snapshot(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32)->Result<String,String>{
        if !(1..=200).contains(&limit){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),"offers")?;
        blocking(move||fetch_market_snapshot(&inner,&lease,false).map(|v|v.to_string())).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Independent exact network/account/node open-offer display cache.
    pub fn get_cached_open_offers(&self,network:String,wallet_name:String)->Result<String,String>{
        Ok(self.inner.cached_market_snapshot(&network,&wallet_name,"offers")?.unwrap_or(serde_json::Value::Null).to_string())
    }
    /// Exact fresh offer identity owned by the selected wallet.
    pub async fn fetch_open_offer_by_id(this:Instance<FresnicaBridge>,network:String,wallet_name:String,offer_id:String)->Result<String,String>{
        if offer_id.parse::<i64>().ok().filter(|i|*i>0&&i.to_string()==offer_id).is_none(){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("offer:{offer_id}"))?;
        blocking(move||{
            let raw=crate::ledger_read::read_json(&lease.endpoint,&format!("/offers/{offer_id}"),std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?;
            let row=match raw{None=>serde_json::Value::Null,Some(v)=>{
                let r=crate::market_read::offer_from_horizon(&v,&lease.address)?;
                if r["offerId"].as_str()!=Some(offer_id.as_str()){return Err("node-read-protocol".into());}r
            }};
            inner.finish_ledger_read(&lease,None)?;Ok(row.to_string())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Prepares cancellation of an existing SDEX offer via `FresnicaClient::prepare_offer`.
    pub async fn prepare_cancel_offer(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        offer_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let id_num: i64 = offer_id
                .trim()
                .parse()
                .map_err(|_| format!("invalid offer id: {offer_id}"))?;
            let client = inner.build_client(&network)?;
            let wallet=client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let prepared = client.prepare_offer(&OfferRequest::Cancel {
                wallet: Some(wallet_name.trim().to_owned()),
                offer_id: id_num,
            })?;
            let summary = match &prepared.review.details {
                OfferReviewDetails::Cancel { selling, buying } => {
                    format!("Cancel #{id_num} ({selling} -> {buying})")
                }
                OfferReviewDetails::Trade { base, counter, .. } => {
                    format!("Cancel #{id_num} ({base}/{counter})")
                }
            };
            let review = json!({
                "action": prepared.review.action.label(),
                "operation": prepared.review.operation.label(),
                "summary": summary,
                "details":offer_review_details_json(&prepared.review.details),
                "offerId":prepared.review.offer_id.map(|id|id.to_string()),
                "feeXlm": prepared.review.fee_xlm,
                "network": network,
                "source": prepared.review.source,
                "expiresAtUnixSeconds": prepared.expires_at_unix_seconds(),
                "openOffer":prepared.reviewed_open_offer().map(crate::market_read::offer_json),
            });
            let prep_id = inner.store_prepared(
                generation,
                "offer",
                PreparedOp::Offer {
                    network,
                    prepared,
                },
            )?;
            Ok(json!({ "prepId": prep_id, "review": review }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Fetches recent SDEX pair trades via `FresnicaClient::pair_trades`.
    pub async fn fetch_pair_trades(
        this: Instance<FresnicaBridge>,
        network: String,
        base: String,
        counter: String,
        limit: u32,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,"","pair-trades")?;
        blocking(move||{
            let limit=(limit as usize).clamp(1,30);
            let path=fresnica_client::market_read_path(base.trim(),counter.trim(),Some(limit)).map_err(|_|"node-read-request")?;
            let raw=crate::ledger_read::read_json(&lease.endpoint,&path,std::time::Duration::from_secs(10)).map_err(|e|e.bridge_error())?.ok_or("node-read-request")?;
            let rows=crate::ledger_read::records(&raw,limit).map_err(|e|e.bridge_error())?.clone();
            let snap=fresnica_client::PairTradesSnapshot::from_horizon(base.trim(),counter.trim(),rows).map_err(|_|"node-read-protocol")?;
            inner.finish_ledger_read(&lease,None)?;
            serde_json::to_string(&snap).map_err(|e|e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Loads verified Stellar asset catalog via `FresnicaClient::asset_catalog`.
    pub async fn fetch_asset_catalog(
        this: Instance<FresnicaBridge>,
        network: String,
        limit: u32,
        refresh: bool,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,"","catalog")?;
        blocking(move || {
            let client = inner.build_client_for_endpoint(&network,&lease.endpoint)?;
            let snap = client.asset_catalog_guarded((limit as usize).clamp(1,50),refresh,|write|{
                let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
                inner.validate_ledger_lease(&reads,&lease)?;
                write()
            })?;
            inner.finish_ledger_read(&lease,None)?;
            Ok(json!({
                "refreshed": snap.refreshed,
                "entries": snap.entries,
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Discovers Stellar Anchor SEP-6/10/12/24 endpoints via `FresnicaClient::discover_anchor`.
    pub async fn discover_anchor(
        this: Instance<FresnicaBridge>,
        network: String,
        asset_text: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let client = inner.build_client(&network)?;
            let disc = client.discover_anchor(asset_text.trim())?;
            serde_json::to_string(&disc).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Returns built-in, active, and custom Horizon nodes plus optional Soroban RPC overrides for both networks.
    pub fn get_network_nodes(&self) -> Result<String, String> {
        let nodes = self
            .inner
            .network_nodes
            .lock()
            .map_err(|_| "network nodes mutex poisoned".to_owned())?;
        Ok(nodes.to_json_value().to_string())
    }

    /// Probes a Horizon server's root endpoint and validates its `network_passphrase` off the UI thread.
    pub async fn probe_horizon_node(
        this: Instance<FresnicaBridge>,
        network: String,
        endpoint: String,
    ) -> Result<String, String> {
        let _ = this;
        blocking(move || {
            let res = ops::probe_horizon_node_sync(&network, &endpoint)?;
            Ok(res.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Validates, probes live, and persists a custom Horizon server URL for `network`.
    pub async fn add_horizon_node(
        this: Instance<FresnicaBridge>,
        network: String,
        endpoint: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let normalized = ops::normalize_horizon_endpoint(&endpoint)?;
            {
                let nodes = inner
                    .network_nodes
                    .lock()
                    .map_err(|_| "network nodes mutex poisoned".to_owned())?;
                let default = ops::default_horizon_for(&network)?;
                let list = nodes.custom_list(&network)?;
                if normalized == default || list.iter().any(|x| x == &normalized) {
                    return Err("duplicate-node".to_owned());
                }
                if list.len() >= ops::MAX_CUSTOM_HORIZON_NODES {
                    return Err("node-limit".to_owned());
                }
            }
            let probe = ops::probe_horizon_node_sync(&network, &normalized)?;
            let status = probe.get("status").and_then(|v| v.as_str()).unwrap_or("unavailable");
            if status == "wrong-network" {
                return Err("wrong-network".to_owned());
            }
            if status != "reachable" {
                return Err("node-unavailable".to_owned());
            }
            let mut nodes = inner
                .network_nodes
                .lock()
                .map_err(|_| "network nodes mutex poisoned".to_owned())?;
            nodes.add_custom_node(&network, &normalized)?;
            inner.persist_network_nodes(&nodes)?;
            Ok(json!({
                "nodes": nodes.to_json_value(),
                "probe": probe,
                "endpoint": normalized,
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Validates and atomically replaces an unselected custom Horizon node after a live probe.
    pub async fn edit_horizon_node(
        this: Instance<FresnicaBridge>,
        network: String,
        existing: String,
        replacement: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let endpoint = {
                let nodes = inner
                    .network_nodes
                    .lock()
                    .map_err(|_| "network nodes mutex poisoned".to_owned())?;
                nodes.clone().replace_custom_node(&network, &existing, &replacement)?
            };
            let probe = ops::probe_horizon_node_sync(&network, &endpoint)?;
            match probe.get("status").and_then(|v| v.as_str()) {
                Some("reachable") => (),
                Some("wrong-network") => return Err("wrong-network".to_owned()),
                _ => return Err("node-unavailable".to_owned()),
            }
            let mut nodes = inner
                .network_nodes
                .lock()
                .map_err(|_| "network nodes mutex poisoned".to_owned())?;
            // Revalidate against the current config; persist before publishing the replacement.
            let mut next = nodes.clone();
            next.replace_custom_node(&network, &existing, &endpoint)?;
            inner.persist_network_nodes(&next)?;
            *nodes = next;
            Ok(json!({ "nodes": nodes.to_json_value(), "probe": probe, "endpoint": endpoint }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Switches the active Horizon server for `network` (must be the built-in default or an added custom node).
    pub fn select_horizon_node(&self, network: String, endpoint: String) -> Result<String, String> {
        let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        let mut nodes=self.inner.network_nodes.lock().map_err(|_|"network nodes mutex poisoned")?;
        let mut next=nodes.clone();
        next.select_node(&network,&endpoint)?;
        self.inner.persist_network_nodes(&next)?;
        *nodes=next;self.inner.retire_review_scope(&mut reads);Ok(nodes.to_json_value().to_string())

    }

    /// Removes a custom Horizon server for `network`; resets active node to default if it was selected.
    pub fn remove_horizon_node(&self, network: String, endpoint: String) -> Result<String, String> {
        let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        let mut nodes=self.inner.network_nodes.lock().map_err(|_|"network nodes mutex poisoned")?;
        let mut next=nodes.clone();
        next.remove_custom_node(&network,&endpoint)?;
        self.inner.persist_network_nodes(&next)?;
        *nodes=next;self.inner.retire_review_scope(&mut reads);Ok(nodes.to_json_value().to_string())

    }

    /// Returns active network URLs, optional custom overrides, and Mainnet write gate status.
    pub fn get_network_config(&self, network: String) -> Result<String, String> {
        let client = self.inner.build_client(&network)?;
        let default_hz = ops::default_horizon_for(&network)?;
        let (custom_h, custom_r) = {
            let nodes = self
                .inner
                .network_nodes
                .lock()
                .map_err(|_| "network nodes mutex poisoned".to_owned())?;
            let active = nodes.active_horizon(&network)?;
            let ch = (active != default_hz).then(|| active.to_owned());
            let cr = nodes.rpc_url(&network).map(str::to_owned);
            (ch, cr)
        };
        Ok(json!({
            "network": network,
            "horizonUrl": client.network_profile().horizon_url(),
            "rpcUrl": client.network_profile().rpc_url(),
            "customHorizonUrl": custom_h,
            "customRpcUrl": custom_r,
            "mainnetWriteEnabled": self.inner.mainnet_write_enabled.load(Ordering::Relaxed),
        })
        .to_string())
    }

    /// Configures optional HTTPS custom Horizon/Soroban RPC endpoints for `network` (empty resets).
    pub fn set_custom_endpoints(
        &self,
        network: String,
        horizon_url: String,
        rpc_url: String,
    ) -> Result<String, String> {
        let h_opt = (!horizon_url.trim().is_empty()).then(|| horizon_url.trim().to_owned());
        let r_opt = (!rpc_url.trim().is_empty()).then(|| rpc_url.trim().to_owned());
        if let Some(h) = h_opt.as_deref() {
            if !h.starts_with("https://") {
                return Err("Custom Horizon URL must start with https://".to_owned());
            }
        }
        if let Some(r) = r_opt.as_deref() {
            if !r.starts_with("https://") {
                return Err("Custom RPC URL must start with https://".to_owned());
            }
        }
        let mut profile = NetworkProfile::for_network(&network)?;
        if let Some(h) = h_opt.as_deref() {
            profile = profile.with_horizon_url(h)?;
        }
        if let Some(r) = r_opt.as_deref() {
            let _ = profile.with_rpc_url(r)?;
        }
        {
            let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            let mut nodes = self
                .inner
                .network_nodes
                .lock()
                .map_err(|_| "network nodes mutex poisoned".to_owned())?;
            let mut next=nodes.clone();
            let default = ops::default_horizon_for(&network)?;
            match h_opt.as_deref() {
                Some(h) => {
                    let norm = ops::normalize_horizon_endpoint(h)?;
                    if norm != default && !next.custom_list(&network)?.contains(&norm) {
                        next.add_custom_node(&network, &norm)?;
                    }
                    next.select_node(&network, &norm)?;
                }
                None => {
                    next.select_node(&network, default)?;
                }
            }
            next.set_rpc_url(&network, r_opt.clone())?;
            self.inner.persist_network_nodes(&next)?;
            *nodes=next;self.inner.retire_review_scope(&mut reads);
        }
        self.get_network_config(network)
    }

    /// Enables or disables Mainnet transaction signing/submission (persisted in `redb`).
    pub fn set_mainnet_write_enabled(&self, enabled: bool) -> Result<bool, String> {
        let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        // Disabling is fail-closed even if persistence fails; enabling must be
        // durable before a new native submission can claim.
        if !enabled{self.inner.mainnet_write_enabled.store(false,Ordering::Release);self.inner.retire_review_scope(&mut reads);}
        self.inner.dapp_store.set_cache("config:mainnet_write",if enabled{"true"}else{"false"})?;
        if enabled&&!self.inner.mainnet_write_enabled.swap(true,Ordering::AcqRel){self.inner.retire_review_scope(&mut reads);}
        Ok(enabled)

    }

    /// Derives a new HD sub-account (`m/44'/148'/{account_index}'`) from an existing mnemonic wallet.
    pub fn derive_hd_wallet(
        &self,
        network: String,
        source_name: String,
        new_name: String,
        account_index: u32,
        passcode: String,
    ) -> Result<String, String> {
        let derived = derive_hd_wallet_impl(
            &self.inner,
            &network,
            &source_name,
            None,
            None,
            &new_name,
            account_index,
            &passcode,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&derived, &network)).map_err(|e| e.to_string())
    }

    /// HD derivation bound to explicit user-selected source address & slot fingerprint.
    /// Rejects unverified/unknown-backup sources and indices > 0x7fff_ffff; index 0 is valid.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_hd_wallet_checked(
        &self,
        network: String,
        source_name: String,
        expected_source_address: String,
        expected_source_slot_id: String,
        new_name: String,
        account_index: u32,
        passcode: String,
    ) -> Result<String, String> {
        let derived = derive_hd_wallet_impl(
            &self.inner,
            &network,
            &source_name,
            Some(expected_source_address.trim()),
            Some(expected_source_slot_id.trim()),
            &new_name,
            account_index,
            &passcode,
        )?;
        serde_json::to_string(&wallet_to_json_for_network(&derived, &network)).map_err(|e| e.to_string())
    }

    /// Fetches strict-send path payment swap quotes from Horizon off the UI thread.
    pub async fn quote_swap(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        source_asset: String,
        source_amount: String,
        dest_asset: String,
        slippage_bps: u32,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.protection_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            inner.lock_gate.ensure_unlocked()?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            if wallet.watch_only() { return Err("invalid_request".to_owned()); }
            let horizon = client.network_profile().horizon_url().to_owned();
            let mut res = ops::quote_strict_send_swap(
                &horizon,
                &source_asset,
                &source_amount,
                &dest_asset,
                slippage_bps,
            )?;
            inner.lock_gate.ensure_unlocked()?;
            if inner.build_client(&network)?.network_profile().horizon_url() != horizon ||
                inner.build_client(&network)?.resolve_wallet(Some(wallet_name.trim()))?.address != wallet.address {
                return Err("quote_context_changed".to_owned());
            }
            let deadline = SwapDeadline { wall_ms: crate::store::now_unix_ms(), monotonic: std::time::Instant::now() };
            let quote_id = inner.next_prep_id("quote");
            res["quoteId"] = json!(quote_id);
            res["quotedAtUnixMs"] = json!(deadline.wall_ms);
            res["expiresAtUnixMs"] = json!(deadline.wall_ms + policy::QUOTE_TTL_MS);
            res["walletName"] = json!(wallet.name);
            res["sourceAddress"] = json!(wallet.address);
            res["network"] = json!(network);
            res["horizonUrl"] = json!(horizon);
            let _admission = inner.review_commit_guard(generation)?;
            let mut leases = inner.swap_quotes.lock().map_err(|_| "quote_unavailable")?;
            leases.retain(|_,lease| lease.deadline.ensure_fresh().is_ok());
            if leases.len() >= 32 { leases.clear(); }
            leases.insert(quote_id, SwapQuoteLease { network, wallet_name: wallet.name, address: wallet.address, horizon, deadline, payload: res.clone() });
            Ok(res.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Prepares a `PathPaymentStrictSend` swap transaction envelope off the UI thread.
    pub async fn prepare_swap(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        send_asset: String,
        send_amount: String,
        dest_asset: String,
        dest_min: String,
        path_json: String,
        quote_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let path_vec: Vec<String> = serde_json::from_str(&path_json)
                .map_err(|e| format!("invalid swap path JSON: {e}"))?;
            let client = inner.build_client(&network)?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let lease = inner.swap_quotes.lock().map_err(|_| "quote_unavailable")?
                .remove(&quote_id).ok_or("quote_expired")?;
            lease.deadline.ensure_fresh()?;
            if lease.network != network || lease.wallet_name != wallet.name ||
                lease.address != wallet.address || lease.horizon != client.network_profile().horizon_url() ||
                lease.payload["sourceAsset"].as_str() != Some(send_asset.trim()) ||
                lease.payload["sourceAmount"].as_str() != Some(send_amount.trim()) ||
                lease.payload["destAsset"].as_str() != Some(dest_asset.trim()) {
                return Err("quote_context_changed".to_owned());
            }
            let expected = lease.payload["quotes"].as_array().and_then(|q| q.first()).ok_or("route_unavailable")?;
            if expected["path"] != json!(path_vec) ||
                expected["destMin"].as_str().and_then(|v| policy::parse_stroops_i64(v).ok()) != Some(policy::parse_stroops_i64(dest_min.trim())?) {
                return Err("quote_context_changed".to_owned());
            }
            let gw = HorizonGateway::new(client.network_profile().horizon_url());
            let account = gw.get_account(&wallet.address)?;
            let mut issuers = std::collections::HashSet::new();
            for asset in [&send_asset, &dest_asset] {
                if let Some((_,issuer)) = asset.split_once(':') {
                    if issuer != wallet.address && issuers.insert(issuer) &&
                        gw.get_account_optional(issuer)?.is_none_or(|account| account["account_id"] != issuer) {
                        return Err("issuer_missing".into());
                    }
                }
            }
            let params = gw.get_ledger_parameters()?;
            assert_swap_preflight(&account, &wallet.address, &send_asset, &dest_asset,
                policy::parse_stroops_i64(&send_amount)?,
                policy::parse_stroops_i64(expected["destinationAmount"].as_str().ok_or("quote_unavailable")?)?,
                params.base_reserve_in_stroops, params.base_fee_in_stroops)?;
            let op_body = ops::build_swap_operation(
                &wallet.address,
                &send_asset,
                &send_amount,
                &dest_asset,
                &dest_min,
                &path_vec,
            )?;
            let mut env = build_single_operation_envelope(
                &wallet.address,
                op_body,
                account_sequence(&account)?,
                params.base_fee_in_stroops,
                None,
            )?;
            lease.deadline.ensure_fresh()?;
            inner.lock_gate.ensure_unlocked()?;
            if inner.build_client(&network)?.network_profile().horizon_url() != lease.horizon ||
                inner.build_client(&network)?.resolve_wallet(Some(wallet_name.trim()))?.address != lease.address {
                return Err("quote_context_changed".to_owned());
            }
            // Quote expiry and transaction expiry are distinct. Cap the native
            // envelope timebound as well as the local monotonic review deadline.
            let expiry = classic_transaction_expiry(&env).ok_or("prepared swap has no expiry")?
                .min((lease.deadline.wall_ms + policy::QUOTE_TTL_MS) / 1000);
            if expiry <= u64::try_from(policy::now_unix_secs()).unwrap_or(u64::MAX) { return Err("quote_expired".to_owned()); }
            if let TransactionEnvelope::Tx(ref mut tx) = env {
                match &mut tx.tx.cond {
                    stellar_xdr::Preconditions::Time(bounds) => bounds.max_time.0 = expiry,
                    stellar_xdr::Preconditions::V2(cond) => {
                        cond.time_bounds.as_mut().ok_or("prepared swap has no expiry")?.max_time.0 = expiry;
                    },
                    _ => return Err("prepared swap has no expiry".to_owned()),
                }
            } else { return Err("invalid prepared swap".to_owned()); }
            let source = wallet.address.clone();
            let xdr = env.to_xdr(Limits::none()).map_err(|e| e.to_string())?;
            client.validate_submission_intent(&wallet.address,&xdr)?;
            let summary = format!(
                "Swap {} {} -> min {} {}",
                send_amount.trim(),
                send_asset.trim(),
                dest_min.trim(),
                dest_asset.trim()
            );
            let fee_xlm = format_stroops(params.base_fee_in_stroops as i64);
            let prep_id = inner.store_prepared(
                generation,
                "custom",
                PreparedOp::CustomTx {
                    network: network.clone(),
                    wallet_name: wallet.name,
                    unsigned_xdr: xdr,
                    swap_deadline: Some(lease.deadline),
                    claim_review:None,
                },
            )?;
            Ok(json!({
                "prepId": prep_id,
                "review": {
                    "operation": "PathPaymentStrictSend",
                    "summary": summary,
                    "feeXlm": fee_xlm,
                    "network": network,
                    "source": source,
                    "expiresAtUnixSeconds": expiry,
                },
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Lists tracked Soroban contract tokens persisted in `redb` for `(network, wallet_name)`.
    pub fn list_contract_tokens(&self, network: String, wallet_name: String) -> Result<String, String> {
        let client = self.inner.build_client(&network)?;
        let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
        let rows = self.inner.dapp_store.list_contract_assets(&network, &wallet.address)?;
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Reads Soroban SAC token metadata + balance via unsigned RPC simulation and saves to `redb`.
    pub async fn track_contract_token(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        contract_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let cid=contract_id.trim().to_owned();
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("contract:{cid}"))?;
        blocking(move || {
            let client = inner.build_client_for_endpoint(&network,&lease.endpoint)?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            if wallet.address!=lease.address{return Err("node-read-superseded".into());}
            let rpc_url = client
                .network_profile()
                .rpc_url()
                .map(str::to_owned)
                .unwrap_or_else(|| ops::default_soroban_rpc_url(&network).to_owned());
            let expected_pass = fresnica_client::network_passphrase(&network)?;
            let read = ops::read_soroban_contract_token(&rpc_url, expected_pass, &cid, &wallet.address)?;
            let now = crate::store::now_unix_ms();
            let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,&lease)?;
            if inner.effective_ledger_rpc(&network)?!=rpc_url{return Err("node-read-superseded".into());}
            let existing = inner.dapp_store.get_contract_asset(&network, &wallet.address, &cid)?;
            let tracked_at = existing.map(|e| e.tracked_at).unwrap_or(now);
            let meta = read.get("metadata").ok_or_else(|| "missing metadata".to_owned())?;
            let bal_opt = read.get("balance").and_then(|v| {
                if v.is_null() {
                    None
                } else {
                    Some(crate::store::ContractBalanceObservation {
                        base_units: v.get("baseUnits")?.as_str()?.to_owned(),
                        ledger: v.get("ledger")?.as_u64()?,
                        observed_at: now,
                    })
                }
            });
            let record = crate::store::ContractTokenRecord {
                network_id: if network.trim().eq_ignore_ascii_case("testnet") {
                    "stellar-testnet".to_owned()
                } else {
                    "stellar-mainnet".to_owned()
                },
                account_address: wallet.address.clone(),
                contract_id: cid,
                metadata: crate::store::ContractTokenMetadata {
                    name: meta.get("name").and_then(serde_json::Value::as_str).unwrap_or("").to_owned(),
                    symbol: meta.get("symbol").and_then(serde_json::Value::as_str).unwrap_or("").to_owned(),
                    decimals: meta.get("decimals").and_then(serde_json::Value::as_u64).unwrap_or(0) as u32,
                },
                tracked_at,
                attempted_at: now,
                balance_unavailable: bal_opt.is_none(),
                balance: bal_opt,
            };
            inner.dapp_store.upsert_contract_asset(&network, &record)?;
            serde_json::to_string(&record).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Refreshes a tracked Soroban contract token balance; on RPC failure preserves last observed balance.
    pub async fn refresh_contract_token(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        contract_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let cid=contract_id.trim().to_owned();
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("contract:{cid}"))?;
        blocking(move || {
            let client = inner.build_client_for_endpoint(&network,&lease.endpoint)?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            if wallet.address!=lease.address{return Err("node-read-superseded".into());}
            let existing = inner
                .dapp_store
                .get_contract_asset(&network, &wallet.address, &cid)?
                .ok_or_else(|| "contract token not tracked".to_owned())?;
            let rpc_url = client
                .network_profile()
                .rpc_url()
                .map(str::to_owned)
                .unwrap_or_else(|| ops::default_soroban_rpc_url(&network).to_owned());
            let expected_pass = fresnica_client::network_passphrase(&network)?;
            let response=ops::read_soroban_contract_token(&rpc_url,expected_pass,&cid,&wallet.address);
            let now=crate::store::now_unix_ms();
            let reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.validate_ledger_lease(&reads,&lease)?;
            if inner.effective_ledger_rpc(&network)?!=rpc_url || inner.dapp_store.get_contract_asset(&network,&wallet.address,&cid)?.is_none_or(|r|r.tracked_at!=existing.tracked_at){
                return Err("node-read-superseded".into());
            }
            let updated = match response {
                Ok(read) => {
                    let meta = read.get("metadata").unwrap_or(&serde_json::Value::Null);
                    let bal_opt = read.get("balance").and_then(|v| {
                        if v.is_null() {
                            None
                        } else {
                            Some(crate::store::ContractBalanceObservation {
                                base_units: v.get("baseUnits")?.as_str()?.to_owned(),
                                ledger: v.get("ledger")?.as_u64()?,
                                observed_at: now,
                            })
                        }
                    });
                    crate::store::ContractTokenRecord {
                        network_id: existing.network_id,
                        account_address: existing.account_address,
                        contract_id: existing.contract_id,
                        metadata: crate::store::ContractTokenMetadata {
                            name: meta.get("name").and_then(serde_json::Value::as_str).unwrap_or(&existing.metadata.name).to_owned(),
                            symbol: meta.get("symbol").and_then(serde_json::Value::as_str).unwrap_or(&existing.metadata.symbol).to_owned(),
                            decimals: meta.get("decimals").and_then(serde_json::Value::as_u64).unwrap_or(existing.metadata.decimals as u64) as u32,
                        },
                        tracked_at: existing.tracked_at,
                        attempted_at: now,
                        balance_unavailable: bal_opt.is_none(),
                        balance: bal_opt.or(existing.balance),
                    }
                }
                Err(_) => crate::store::ContractTokenRecord {
                    attempted_at: now,
                    balance_unavailable: true,
                    ..existing
                },
            };
            inner.dapp_store.upsert_contract_asset(&network, &updated)?;
            serde_json::to_string(&updated).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Removes a tracked Soroban contract token from `redb`.
    pub fn remove_contract_token(
        &self,
        network: String,
        wallet_name: String,
        contract_id: String,
    ) -> Result<bool, String> {
        let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        let endpoint=self.inner.active_ledger_endpoint(&network)?;
        let client = self.inner.build_client(&network)?;
        let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
        reads.issue(network.clone(),wallet.name.clone(),wallet.address.clone(),endpoint,&format!("contract:{}",contract_id.trim()));
        self.inner
            .dapp_store
            .remove_contract_asset(&network, &wallet.address, contract_id.trim())
    }

    /// Exhausts original claimant pages (50×20) and writes one complete,
    /// independent scoped snapshot; a sponsor-only row never authorizes claim.
    pub async fn fetch_claimable_balances(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32)->Result<String,String>{
        if !(1..=200).contains(&limit){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),"claimable")?;
        blocking(move||fetch_market_snapshot(&inner,&lease,true).map(|v|v["balances"].to_string())).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Same complete claimant rows with native timestamp/discovery metadata.
    pub async fn fetch_claimable_balances_snapshot(this:Instance<FresnicaBridge>,network:String,wallet_name:String,limit:u32)->Result<String,String>{
        if !(1..=200).contains(&limit){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),"claimable")?;
        blocking(move||fetch_market_snapshot(&inner,&lease,true).map(|v|v.to_string())).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Sticky discovery-only boolean; no balance or claim authority.
    pub fn get_claimable_ever_seen(&self,network:String,wallet_name:String)->Result<bool,String>{
        let _reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        self.inner.lock_gate.ensure_unlocked()?;
        let wallet=WalletStorage::new(&self.inner.home)?.load(wallet_name.trim())?;
        if wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true){return Err("node-read-request".into());}
        let lease=crate::ledger_read::Lease{network:network.clone(),name:wallet.name,address:wallet.address,
            endpoint:self.inner.active_ledger_endpoint(&network)?,resource:"claimable".into(),generation:0,request:0};
        Ok(self.inner.dapp_store.get_cache(&claimable_discovery_key(&lease))?.as_deref()==Some("true"))
    }
    /// Independent claimable cache, never a signing authority.
    pub fn get_cached_claimable_balances(&self,network:String,wallet_name:String)->Result<String,String>{
        Ok(self.inner.cached_market_snapshot(&network,&wallet_name,"claimable")?.unwrap_or(serde_json::Value::Null).to_string())
    }
    /// Exact currently available claimant record for the selected account.
    pub async fn fetch_claimable_balance_by_id(this:Instance<FresnicaBridge>,network:String,wallet_name:String,id:String)->Result<String,String>{
        if !crate::market_read::claim_id(&id){return Err("node-read-request".into());}
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),&format!("claimable:{id}"))?;
        blocking(move||{
            let row=crate::market_read::claimable_by_id(&lease.endpoint,&lease.address,&id)?;
            inner.finish_ledger_read(&lease,None)?;
            Ok(row.unwrap_or(serde_json::Value::Null).to_string())
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Prepares a `ClaimClaimableBalance` transaction envelope.
    pub async fn prepare_claim_balance(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        balance_id: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            if wallet.watch_only()||wallet.metadata.get("hidden").and_then(|v|v.as_bool())==Some(true){return Err("claimable-network-account-mismatch".into());}
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let endpoint=client.network_profile().horizon_url().to_owned();
            let claim=crate::market_read::verify_claim(&endpoint,&wallet.address,&balance_id,None)?;
            let acct = client.account(Some(wallet_name.trim()))?;
            let gw = HorizonGateway::new(client.network_profile().horizon_url());
            let params = gw.get_ledger_parameters()?;
            let dyn_fee = inner.recommended_fee_stroops(&network, client.network_profile().horizon_url(), params.base_fee_in_stroops);
            let op_body = ops::build_claim_balance_operation(&balance_id)?;
            let env = build_single_operation_envelope(
                &wallet.address,
                op_body,
                acct.account.sequence,
                dyn_fee,
                None,
            )?;
            let xdr = env.to_xdr(Limits::none()).map_err(|e| e.to_string())?;
            client.validate_submission_intent(&wallet.address,&xdr)?;
            let short_id = &balance_id.trim()[..balance_id.trim().len().min(12)];
            let summary = format!("Claim balance {short_id}...");
            let fee_xlm = format_stroops(dyn_fee as i64);
            let expires=classic_transaction_expiry(&env).ok_or("claimable-build-xdr-mismatch")?;
            if inner.active_ledger_endpoint(&network)?!=endpoint{return Err("claimable-session-retired".into());}
            let source=wallet.address.clone();
            let prep_id = inner.store_prepared(
                generation,
                "custom",
                PreparedOp::CustomTx {
                    network: network.clone(),
                    wallet_name: wallet.name,
                    unsigned_xdr: xdr,
                    swap_deadline: None,
                    claim_review:Some(claim.clone()),
                },
            )?;
            Ok(json!({
                "prepId": prep_id,
                "review": {
                    "operation": "ClaimClaimableBalance",
                    "summary": summary,
                    "feeXlm": fee_xlm,
                    "network": network,
                    "source":source,"expiresAtUnixSeconds":expires,
                    "id":claim["id"],"amount":claim["amount"],"asset":claim["asset"],
                    "sponsor":claim["sponsor"],"predicate":claim["predicate"],"risk":claim["risk"],
                },
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Lists liquidity pool shares held by `wallet_name` with live pool reserves.
    pub async fn fetch_liquidity_pools(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,wallet_name.trim(),"liquidity")?;
        blocking(move || {
            let account=crate::ledger_read::read_json(&lease.endpoint,&format!("/accounts/{}",lease.address),std::time::Duration::from_secs(10))
                .map_err(|e|e.bridge_error())?;
            let mut rows=vec![];
            if let Some(account)=account {
                if account.get("account_id").and_then(serde_json::Value::as_str)!=Some(&lease.address){return Err("node-read-protocol".into());}
                for balance in account.get("balances").and_then(serde_json::Value::as_array).ok_or("node-read-protocol")? {
                    let balance=fresnica_client::AssetBalance::from_horizon(balance).map_err(|_|"node-read-protocol")?;
                    if let fresnica_client::BalanceAsset::LiquidityPoolShare {liquidity_pool_id}=balance.asset {
                        if liquidity_pool_id.len()!=64 || !liquidity_pool_id.bytes().all(|c|c.is_ascii_hexdigit()){return Err("node-read-protocol".into());}
                        inner.finish_ledger_read(&lease,None)?;
                        let pool=crate::ledger_read::read_json(&lease.endpoint,&format!("/liquidity_pools/{liquidity_pool_id}"),std::time::Duration::from_secs(10))
                            .map_err(|e|e.bridge_error())?.ok_or("node-read-protocol")?;
                        if pool.get("id").and_then(serde_json::Value::as_str)!=Some(&liquidity_pool_id){return Err("node-read-protocol".into());}
                        let reserves=pool.get("reserves").and_then(serde_json::Value::as_array).ok_or("node-read-protocol")?.iter().map(|r|{
                            let asset=r.get("asset").and_then(serde_json::Value::as_str).ok_or("node-read-protocol")?;
                            let amount=r.get("amount").and_then(serde_json::Value::as_str).ok_or("node-read-protocol")?;
                            Ok::<_,&str>(json!({"asset":if asset=="native"{"XLM"}else{asset},"amount":amount}))
                        }).collect::<Result<Vec<_>,_>>()?;
                        rows.push(json!({"poolId":liquidity_pool_id,"shares":balance.balance,
                            "totalShares":pool.get("total_shares").and_then(serde_json::Value::as_str).ok_or("node-read-protocol")?,
                            "feeBp":pool.get("fee_bp").and_then(serde_json::Value::as_u64),
                            "totalTrustlines":pool.get("total_trustlines").and_then(serde_json::Value::as_u64),
                            "lastModifiedLedger":pool.get("last_modified_ledger").and_then(serde_json::Value::as_u64),"reserves":reserves}));
                    }
                }
            }
            inner.finish_ledger_read(&lease,None)?;
            serde_json::to_string(&rows).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Prepares a `LiquidityPoolWithdraw` transaction envelope.
    pub async fn prepare_lp_withdraw(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        pool_id: String,
        amount: String,
        min_a: String,
        min_b: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.prepared_generation()?;
        blocking(move || {
            let client = inner.build_client(&network)?;
            let wallet = client.resolve_wallet(Some(wallet_name.trim()))?;
            inner.ensure_prepare_write_clear(&client,&wallet.address)?;
            let acct = client.account(Some(wallet_name.trim()))?;
            let gw = HorizonGateway::new(client.network_profile().horizon_url());
            let params = gw.get_ledger_parameters()?;
            let op_body = ops::build_lp_withdraw_operation(&pool_id, &amount, &min_a, &min_b)?;
            let env = build_single_operation_envelope(
                &wallet.address,
                op_body,
                acct.account.sequence,
                params.base_fee_in_stroops,
                None,
            )?;
            let xdr = env.to_xdr(Limits::none()).map_err(|e| e.to_string())?;
            client.validate_submission_intent(&wallet.address,&xdr)?;
            let short_id = &pool_id.trim()[..pool_id.trim().len().min(10)];
            let summary = format!("Withdraw {} LP shares ({short_id}...)", amount.trim());
            let fee_xlm = format_stroops(params.base_fee_in_stroops as i64);
            let prep_id = inner.store_prepared(
                generation,
                "custom",
                PreparedOp::CustomTx {
                    network: network.clone(),
                    wallet_name: wallet.name,
                    unsigned_xdr: xdr,
                    swap_deadline: None,
                    claim_review:None,
                },
            )?;
            Ok(json!({
                "prepId": prep_id,
                "review": {
                    "operation": "LiquidityPoolWithdraw",
                    "summary": summary,
                    "feeXlm": fee_xlm,
                    "network": network,
                },
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Signs and submits a prepared swap / claimable balance / LP withdraw transaction.
    pub async fn submit_prepared_custom_tx(
        this: Instance<FresnicaBridge>,
        network: String,
        prep_id: String,
        passcode: String,
    ) -> Result<String, String> {
        this.with(|b| b.inner.ensure_write_allowed(&network))?;
        let inner = this.with(|b| Arc::clone(&b.inner));
        this.with(|b| b.inner.lock_gate.ensure_unlocked())?;
        let passcode = Zeroizing::new(passcode);
        blocking(move || {
            let admission = inner.review_admission()?;
            let (prepared_op,prepared_generation)=inner.take_prepared(&prep_id)?;
            let PreparedOp::CustomTx {
                network: prep_net,
                wallet_name,
                unsigned_xdr,
                swap_deadline,
                claim_review,
            } = prepared_op
            else {
                return Err("prepared handle is not a custom transaction".to_owned());
            };
            if prep_net != network {
                return Err("prepared transaction network mismatch".to_owned());
            }
            ensure_custom_review_live(&unsigned_xdr)?;
            if let Some(deadline) = &swap_deadline { deadline.ensure_fresh()?; }
            let _active = inner.begin_submit(&wallet_name, None)?;
            let scope=inner.submission_scope(&network,&wallet_name,&_active.address)?;
            if scope.protection!=prepared_generation.protection||scope.ledger!=prepared_generation.ledger{return Err("prepared-context-retired".into())}
            drop(admission);
            let claim_gate=|claim:&mut dyn FnMut()->Result<String,String>|inner.admit_submission_claim(&scope,claim);
            let client = inner.build_client(&network)?;
            let record = client.resolve_wallet(Some(&wallet_name))?;
            client.validate_submission_intent(&record.address,&unsigned_xdr)?;
            if let Some(review)=&claim_review{
                let id=review["id"].as_str().ok_or("claimable-review-xdr-mismatch")?;
                crate::market_read::verify_claim(client.network_profile().horizon_url(),&record.address,id,Some(review))?;
            }
            let signed_bytes = match sign_transaction_xdr_with_passcode(
                &record,
                &network,
                unsigned_xdr.clone(),
                passcode.as_str(),
            ) {
                Ok(bytes) => bytes,
                Err(e) => {
                    if is_local_signing_error(&e) {
                        inner.reinsert_prepared(
                            &scope,prep_id,
                            PreparedOp::CustomTx {
                                network: prep_net,
                                wallet_name,
                                unsigned_xdr,
                                swap_deadline,
                                claim_review,
                            },
                        );
                    }
                    return Err(e);
                }
            };
            if let Some(deadline) = &swap_deadline { deadline.ensure_fresh()?; }
            if let Some(review)=&claim_review{
                let id=review["id"].as_str().ok_or("claimable-review-xdr-mismatch")?;
                crate::market_read::verify_claim(client.network_profile().horizon_url(),&record.address,id,Some(review))?;
            }
            inner.lock_gate.ensure_unlocked()?;
            let gw=HorizonGateway::new(client.network_profile().horizon_url());
            let sub=client.submit_signed_submission_guarded(&record.address,&signed_bytes,&claim_gate,|encoded|gw.submit_transaction(encoded))?;
            Ok(json!({"hash":sub.hash,"ledger":sub.ledger,"retriedBadSeq":false}).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Cached directory is display-only and never live authorization.
    pub fn get_cached_dapp_catalog(&self,network:String)->Result<String,String>{
        if !matches!(network.as_str(),"mainnet"|"testnet"){return Err("dapp-catalog-unavailable".into())}
        Ok(cached_dapp_catalog(&self.inner,&network)?.unwrap_or(serde_json::Value::Null).to_string())
    }

    /// Compatibility array, backed by the same validated snapshot.
    pub async fn fetch_dapp_catalog(this:Instance<FresnicaBridge>,network:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,"","dapp-catalog")?;
        blocking(move||Ok(fetch_dapp_catalog_snapshot_inner(&inner,&lease)?["entries"].to_string()))
            .await.map_err(|e|format!("task failed: {e}"))?
    }

    pub async fn fetch_dapp_catalog_snapshot(this:Instance<FresnicaBridge>,network:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let lease=inner.begin_ledger_read(&network,"","dapp-catalog")?;
        blocking(move||Ok(fetch_dapp_catalog_snapshot_inner(&inner,&lease)?.to_string()))
            .await.map_err(|e|format!("task failed: {e}"))?
    }

    pub fn get_cached_dapp_public_detail(&self,network:String,id:String)->Result<String,String>{
        Ok(cached_dapp_detail(&self.inner,&network,&id)?.unwrap_or(serde_json::Value::Null).to_string())
    }
    pub async fn fetch_dapp_public_detail(this:Instance<FresnicaBridge>,network:String,id:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        if !ops::valid_dapp_detail_id(&id){return Err("dapp-detail-invalid".into())}
        let lease=inner.begin_ledger_read(&network,"",&format!("dapp-detail:{id}"))?;
        blocking(move||fetch_dapp_detail_inner(&inner,&lease,&id,false)).await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Explicit detail refresh bypasses the 24h display TTL, not the short failure cooldown.
    pub async fn refresh_dapp_public_detail(this:Instance<FresnicaBridge>,network:String,id:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        if !ops::valid_dapp_detail_id(&id){return Err("dapp-detail-invalid".into())}
        let lease=inner.begin_ledger_read(&network,"",&format!("dapp-detail:{id}"))?;
        blocking(move||fetch_dapp_detail_inner(&inner,&lease,&id,true)).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Read validated raster cache only (legacy SVG rows are intentionally ignored).
    pub fn get_cached_dapp_icon(&self,icon_url:String)->Result<String,String>{
        let url=ops::normalize_dapp_icon_url(&icon_url)?;
        Ok(cached_dapp_icon(&self.inner,&url)?.map(|(uri,_)|uri).unwrap_or_default())
    }
    pub fn get_cached_dapp_icons(&self,urls_json:String)->Result<String,String>{
        let urls:Vec<String>=serde_json::from_str(&urls_json).map_err(|_|"invalid urls json")?;
        if urls.len()>500{return Err("invalid urls json".into())}
        let mut map=serde_json::Map::new();
        for raw in urls{if let Ok(url)=ops::normalize_dapp_icon_url(&raw){
            if let Ok(Some((uri,_)))=cached_dapp_icon(&self.inner,&url){map.insert(raw,json!(uri));}
        }}
        Ok(serde_json::Value::Object(map).to_string())
    }
    pub async fn fetch_dapp_icon(this:Instance<FresnicaBridge>,icon_url:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let url=ops::normalize_dapp_icon_url(&icon_url)?;
        blocking(move||{
            const TTL:u64=30*24*60*60*1000;
            let now=crate::store::now_unix_ms();
            let cached=cached_dapp_icon(&inner,&url)?;
            if let Some((uri,at))=&cached{if now.checked_sub(*at).is_some_and(|age|age<TTL){return Ok(uri.clone())}}
            let key=dapp_icon_v2_key(&url);
            let failure_key=format!("{key}:failure");
            if inner.dapp_store.get_cache(&failure_key)?.and_then(|v|v.parse::<u64>().ok()).is_some_and(|until|until>now){
                return cached.map(|(uri,_)|uri).ok_or("asset-download-transient".into())
            }
            match ops::fetch_public_dapp_icon(&url){
                Ok(uri)=>{
                    if uri.starts_with("data:image/png;base64,"){
                        inner.dapp_store.set_bounded_public_media_cache(&key,&json!({"uri":uri,"url":url,"savedAt":crate::store::now_unix_ms()}).to_string(),"cache:dapp_icon:",":raster-v2",1000,20*1024*1024)?;
                    }
                    inner.dapp_store.set_bounded_public_media_cache(&failure_key,"0","cache:dapp_icon:",":raster-v2",1000,20*1024*1024)?;
                    Ok(uri)
                }
                Err(err)=>{
                    let ttl=if err=="asset-download-transient"{30*1000}else{24*60*60*1000};
                    inner.dapp_store.set_bounded_public_media_cache(&failure_key,&crate::store::now_unix_ms().saturating_add(ttl).to_string(),"cache:dapp_icon:",":raster-v2",1000,20*1024*1024)?;
                    cached.map(|(uri,_)|uri).ok_or(err)
                }
            }
        }).await.map_err(|e|format!("task failed: {e}"))?
    }

    /// Reads persisted app preferences JSON from the `redb` `app_prefs` table (R7).
    pub fn get_app_prefs(&self) -> Result<String, String> {
        Ok(self.inner.dapp_store.get_pref("prefs_v1")?.unwrap_or_default())
    }

    /// Persists app preferences JSON to the `redb` `app_prefs` table (R7).
    pub fn set_app_prefs(&self, prefs_json: String) -> Result<(), String> {
        self.inner.dapp_store.set_pref("prefs_v1", &prefs_json)
    }

    /// Returns a cached sanitized token icon `data:image/...` URI from `redb` without network (R5).
    pub fn get_cached_token_icon(&self, icon_url: String) -> Result<String, String> {
        let Ok(url) = ops::validate_public_https_icon_url(&icon_url) else {
            return Ok(String::new());
        };
        let key = ops::token_icon_cache_key(&url);
        if let Some(raw) = self.inner.dapp_store.get_cache(&key)? {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(uri) = val.get("uri").and_then(serde_json::Value::as_str) {
                    if uri.starts_with("data:image/") {
                        return Ok(uri.to_owned());
                    }
                }
            }
        }
        Ok(String::new())
    }

    /// Fetches, sanitizes, and caches a remote token icon in `redb` (R5).
    /// Synchronously reads a previously resolved token icon (`stellar.toml` / catalog) from `redb`.
    pub fn get_cached_resolved_token_icon(
        &self,
        network: String,
        code: String,
        issuer: String,
    ) -> Result<String, String> {
        let key = format!("token_resolved:{}:{}:{}", network.trim(), code.trim(), issuer.trim());
        if let Some(raw) = self.inner.dapp_store.get_cache(&key)? {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(uri) = val.get("uri").and_then(serde_json::Value::as_str) {
                    if uri.starts_with("data:image/") {
                        return Ok(uri.to_owned());
                    }
                }
            }
        }
        Ok(String::new())
    }

    /// Resolves a classic token icon via `redb` cache -> curated catalog -> Horizon issuer `stellar.toml`.
    pub async fn resolve_token_icon(
        this: Instance<FresnicaBridge>,
        network: String,
        code: String,
        issuer: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let net = network.trim().to_owned();
            let code = code.trim().to_owned();
            let issuer = issuer.trim().to_owned();
            let key = format!("token_resolved:{net}:{code}:{issuer}");
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            if let Ok(Some(raw)) = inner.dapp_store.get_cache(&key) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(uri) = val.get("uri").and_then(serde_json::Value::as_str) {
                        if uri.starts_with("data:image/") {
                            return Ok(uri.to_owned());
                        }
                    }
                    if let Some(missing_at) = val.get("missingAt").and_then(serde_json::Value::as_u64) {
                        if now_ms.saturating_sub(missing_at) < 10 * 60 * 1000 {
                            return Ok(String::new());
                        }
                    }
                }
            }

            let identity = format!("{code}:{issuer}");
            if let Ok(client) = inner.build_client(&net) {
                if let Ok(snap) = client.asset_catalog(50, false) {
                    if let Some(entry) = snap.entries.iter().find(|e| e.identity == identity) {
                        if let Some(img_url) = entry.image.as_deref() {
                            if let Ok(uri) = ops::fetch_and_encode_dapp_icon(img_url) {
                                let rec = json!({ "uri": uri, "savedAt": now_ms, "source": "catalog" }).to_string();
                                let _ = inner.dapp_store.set_cache(&key, &rec);
                                return Ok(uri);
                            }
                        }
                    }
                }
            }

            if let Ok(candidates) = inner.candidate_horizons(&net) {
                for hz in candidates {
                    match ops::resolve_stellar_toml_token_icon(&hz, &code, &issuer) {
                        Ok(Some(uri)) => {
                            let rec = json!({ "uri": uri, "savedAt": now_ms, "source": "stellar.toml" }).to_string();
                            let _ = inner.dapp_store.set_cache(&key, &rec);
                            return Ok(uri);
                        }
                        Ok(None) => break,
                        Err(_) => continue,
                    }
                }
            }

            let miss = json!({ "missingAt": now_ms }).to_string();
            let _ = inner.dapp_store.set_cache(&key, &miss);
            Ok(String::new())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    pub async fn fetch_token_icon(
        this: Instance<FresnicaBridge>,
        icon_url: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let url = ops::validate_public_https_icon_url(&icon_url)?;
            let key = ops::token_icon_cache_key(&url);
            if let Ok(Some(raw)) = inner.dapp_store.get_cache(&key) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(uri) = val.get("uri").and_then(serde_json::Value::as_str) {
                        if uri.starts_with("data:image/") {
                            return Ok(uri.to_owned());
                        }
                    }
                }
            }
            let uri = ops::fetch_and_encode_dapp_icon(&url)?;
            let saved_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let record = json!({ "uri": uri, "url": url, "savedAt": saved_at }).to_string();
            let _ = inner.dapp_store.set_cache(&key, &record);
            Ok(uri)
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Preflights an external dApp transaction for SEP-0029 memo requirements and Classic offer cancellations (R6).
    pub async fn preflight_dapp_tx(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        xdr_b64: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let inspected = inspect_external_xdr(&xdr_b64, &network)?;
            let memo_type = inspected
                .get("memoType")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("none")
                .to_owned();
            let details = inspected
                .get("operationDetails")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default();
            let client = inner.build_client(&network)?;
            let horizon = client.network_profile().horizon_url().trim_end_matches('/').to_owned();

            let mut memo_required_dests: Vec<String> = Vec::new();
            let mut cancel_ids: Vec<String> = Vec::new();
            let mut warnings: Vec<String> = Vec::new();

            for d in &details {
                if memo_type == "none"
                    && d.get("kind").and_then(serde_json::Value::as_str) == Some("Payment")
                {
                    if let Some(dest) = d.get("destination").and_then(serde_json::Value::as_str) {
                        if !memo_required_dests.contains(&dest.to_owned()) {
                            let url = format!("{horizon}/accounts/{dest}");
                            if let Ok(mut resp) = ureq::get(&url)
                                .config()
                                .timeout_global(Some(std::time::Duration::from_secs(6)))
                                .build()
                                .call()
                            {
                                if let Ok(acct_json) = resp.body_mut().read_json::<serde_json::Value>() {
                                    let req_flag = acct_json
                                        .get("data")
                                        .and_then(|m| m.get("config.memo_required"))
                                        .and_then(serde_json::Value::as_str)
                                        .unwrap_or("");
                                    if req_flag == "MQ==" || req_flag == "1" {
                                        memo_required_dests.push(dest.to_owned());
                                        warnings.push(format!(
                                            "Destination {}..{} requires a memo (SEP-0029), but this transaction has none.",
                                            &dest[..dest.len().min(6)],
                                            &dest[dest.len().saturating_sub(4)..]
                                        ));
                                    }
                                }
                            }
                        }
                    }
                }
                if d.get("isCancellation").and_then(serde_json::Value::as_bool) == Some(true) {
                    if let Some(oid) = d.get("offerId").and_then(serde_json::Value::as_str) {
                        cancel_ids.push(oid.to_owned());
                    }
                }
            }

            let mut verified_cancel: Vec<String> = Vec::new();
            let mut missing_cancel: Vec<String> = Vec::new();
            if !cancel_ids.is_empty() {
                if let Ok(snap) = client.open_offers(Some(wallet_name.trim()), 50) {
                    let live_ids: std::collections::HashSet<String> = snap
                        .offers
                        .iter()
                        .map(|o| o.offer_id.to_string())
                        .collect();
                    for oid in &cancel_ids {
                        if live_ids.contains(oid) {
                            verified_cancel.push(oid.clone());
                        } else {
                            missing_cancel.push(oid.clone());
                        }
                    }
                    if !missing_cancel.is_empty() {
                        warnings.push(format!(
                            "Offer cancellation references {} offer(s) not currently open on-chain.",
                            missing_cancel.len()
                        ));
                    }
                } else {
                    warnings.push("Could not verify open offers on Horizon before cancellation.".to_owned());
                }
            }

            Ok(json!({
                "memoType": memo_type,
                "memoRequiredDestinations": memo_required_dests,
                "cancelOfferCount": cancel_ids.len(),
                "verifiedCancelOfferIds": verified_cancel,
                "missingCancelOfferIds": missing_cancel,
                "warnings": warnings,
            })
            .to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    // -----------------------------------------------------------------------
    // Phase 2: Rust Session Lock Hard Gate (P2-5)
    // -----------------------------------------------------------------------

    /// Public-avatar preference and session admission; disabling synchronously
    /// revokes and interrupts native pending image requests.
    pub fn set_account_avatar_enabled(&self,enabled:bool)->Result<bool,String>{
        let _reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        if enabled{self.inner.lock_gate.ensure_unlocked()?;}
        crate::account_avatar::set_enabled(enabled)?;Ok(enabled)
    }
    /// Fixed-origin public raster only; request registration is synchronous
    /// and cancellable before spawning the I/O worker.
    pub async fn fetch_account_avatar(this:Instance<FresnicaBridge>,request_id:String,address:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let job={
            let _reads=inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
            inner.lock_gate.ensure_unlocked()?;
            crate::account_avatar::begin(&request_id,&address)?
        };
        blocking(move||job.run().map(|v|v.to_string())).await.map_err(|e|format!("task failed: {e}"))?
    }
    pub fn cancel_account_avatar_fetch(&self,request_id:String)->Result<bool,String>{
        crate::account_avatar::cancel(&request_id)?;Ok(true)
    }

    /// Configures whether the Rust hard session-lock gate is enabled.
    pub fn set_app_lock_enabled(&self, enabled: bool) -> bool {
        self.inner.lock_gate.set_enabled(enabled);
        self.inner.lock_gate.is_locked()
    }

    /// Locks the Rust session immediately (hard-blocks signing/reveal/reprotect/HD).
    pub fn lock_session(&self) -> bool {
        let draft = self.inner.mnemonic_draft.lock();
        match self.inner.ledger_reads.lock(){
            Ok(mut reads)=>{self.inner.lock_gate.lock();self.inner.retire_review_scope(&mut reads);let _=crate::account_avatar::set_enabled(false);},
            Err(_)=>{self.inner.lock_gate.lock();let _=crate::account_avatar::set_enabled(false);},
        }
        if let Ok(mut prepared)=self.inner.prepared.lock(){prepared.clear();}
        if let Ok(mut reviews) = self.inner.fee_bump_reviews.lock() { reviews.clear(); }
        if let Ok(mut quotes) = self.inner.swap_quotes.lock() { quotes.clear(); }
        if let Ok(mut staged) = self.inner.staged_provisions.lock() { staged.clear(); }
        if let Ok(mut slot) = draft { *slot = None; }
        self.inner.lock_gate.is_locked()
    }

    /// Verifies the unified App Passphrase across all protected wallets WITHOUT mutating session lock state.
    pub fn verify_app_passphrase(&self, passcode: String) -> Result<bool, String> {
        let passcode = Zeroizing::new(passcode);
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let records = WalletStorage::new(&self.inner.home)?.list()?;
        crate::app_protection::verify_all(&records, passcode.as_str())
    }

    /// Unlocks the Rust session after verifying wallet passcode inside Rust.
    pub fn unlock_session_with_passcode(
        &self,
        network: String,
        wallet_name: String,
        passcode: String,
    ) -> Result<bool, String> {
        let passcode = Zeroizing::new(passcode);
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let _ = (network, wallet_name); // legacy bridge contract; app credential covers all networks
        let records = WalletStorage::new(&self.inner.home)?.list()?;
        let ok = crate::app_protection::verify_all(&records, passcode.as_str())?;
        if ok {
            self.inner.lock_gate.unlock();
        }
        Ok(ok)
    }

    /// Unlocks the Rust session after host biometric verification succeeded.
    pub fn unlock_session_with_biometrics(&self) -> bool {
        self.inner.lock_gate.unlock();
        self.inner.lock_gate.is_locked()
    }

    /// Returns whether the Rust session-lock hard gate is currently locked.
    pub fn is_session_locked(&self) -> bool {
        self.inner.lock_gate.is_locked()
    }

    // -----------------------------------------------------------------------
    // Phase 2: Synchronous SWR Cache Read (P2-9)
    // -----------------------------------------------------------------------

    /// Reads cached balances & history synchronously from `redb` with zero network I/O.
    pub fn get_cached_wallet_state(&self, network: String, wallet_name: String) -> Result<String, String> {
        let _reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        let Ok(wallet)=WalletStorage::new(&self.inner.home).and_then(|s|s.load(wallet_name.trim())) else{
            return Ok(json!({"balances":null,"history":null,"cachedAtMs":null}).to_string());
        };
        let endpoint=self.inner.active_ledger_endpoint(&network)?;
        let read=|resource:&str|->Result<Option<serde_json::Value>,String>{
            let lease=crate::ledger_read::Lease{network:network.clone(),name:wallet.name.clone(),address:wallet.address.clone(),
                endpoint:endpoint.clone(),resource:resource.to_owned(),generation:0,request:0};
            let mut value=self.inner.dapp_store.get_cache(&lease.key())?.and_then(|v|serde_json::from_str::<serde_json::Value>(&v).ok())
                .filter(|v|v.get("fetchedAtMs").and_then(serde_json::Value::as_u64).is_some());
            if let Some(v)=&mut value {v["fromCache"]=json!(true);}
            Ok(value)
        };
        let balances=read("balances")?;let history=read("history")?;
        let cached_at=balances.as_ref().and_then(|v|v.get("fetchedAtMs")).and_then(serde_json::Value::as_u64);
        Ok(json!({"balances":balances,"history":history,"cachedAtMs":cached_at}).to_string())
    }

    /// A transient inactive OS modal must stop network reads and streams,
    /// but does not itself destroy an otherwise valid reviewed transaction.
    pub fn retire_ledger_reads(&self)->Result<bool,String>{self.inner.pause_reads()?;Ok(true)}

    /// Actual background, account/network/node/lock or signing-policy changes
    /// retire both native read ownership and all prepared signing authority.
    pub fn retire_prepared_authority(&self)->Result<bool,String>{self.inner.retire_reads()?;Ok(true)}

    /// Root probe for the shared node read session. Returns only safe typed metadata.
    pub async fn probe_ledger_node(this:Instance<FresnicaBridge>,network:String,endpoint:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));
        let endpoint=ops::normalize_horizon_endpoint(&endpoint)?;
        if inner.active_ledger_endpoint(&network)?!=endpoint{return Err("node-read-superseded".into());}
        blocking(move||Ok(match crate::ledger_read::probe(&endpoint){Ok(p)=>json!({"ok":true,"networkPassphrase":p}),Err(e)=>e.json()}.to_string()))
            .await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Reads the most recent effects token; 404 alone denotes an unfunded account.
    pub async fn latest_account_effect(this:Instance<FresnicaBridge>,network:String,endpoint:String,address:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));let endpoint=inner.verified_effect_endpoint(&network,&endpoint,&address)?;
        blocking(move||Ok(match crate::ledger_read::latest(&endpoint,&address){Ok(v)=>v,Err(e)=>e.json()}.to_string()))
            .await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Confirms account absence from the account endpoint; malformed responses are errors.
    pub async fn confirm_missing_account(this:Instance<FresnicaBridge>,network:String,endpoint:String,address:String)->Result<String,String>{
        let inner=this.with(|b|Arc::clone(&b.inner));let endpoint=inner.verified_effect_endpoint(&network,&endpoint,&address)?;
        blocking(move||Ok(match crate::ledger_read::missing(&endpoint,&address){Ok(m)=>json!({"ok":true,"missing":m}),Err(e)=>e.json()}.to_string()))
            .await.map_err(|e|format!("task failed: {e}"))?
    }
    /// Opens an actual native Horizon text/event-stream. Cursor remains opaque.
    pub fn start_account_effects(&self,network:String,endpoint:String,address:String,cursor:String)->Result<String,String>{
        let mut reads=self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?;
        let endpoint=self.inner.verified_effect_endpoint(&network,&endpoint,&address)?;
        reads.start_stream(endpoint,address,cursor)
    }
    /// Drains a bounded local queue; this method performs no network requests.
    pub fn drain_account_effects(&self,id:String)->Result<String,String>{
        Ok(self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?.drain_stream(&id).to_string())
    }
    /// Retires this SSE handle immediately; transport read has a bounded deadline.
    pub fn stop_account_effects(&self,id:String)->Result<bool,String>{
        Ok(self.inner.ledger_reads.lock().map_err(|_|"node-read-unavailable")?.stop_stream(&id))
    }

    // -----------------------------------------------------------------------
    // Phase 2: Dynamic Fee Stats & Fee-Bump Acceleration (P2-9)
    // -----------------------------------------------------------------------

    /// Returns the dynamic recommended fee in stroops (cached 15s, clamped 100..=100_000).
    pub async fn fetch_recommended_fee(
        this: Instance<FresnicaBridge>,
        network: String,
    ) -> Result<u32, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        blocking(move || {
            let client = inner.build_client(&network)?;
            let hz = client.network_profile().horizon_url().to_owned();
            let gw = HorizonGateway::new(&hz);
            let base = gw
                .get_ledger_parameters()
                .map(|p| p.base_fee_in_stroops)
                .unwrap_or(100);
            Ok(inner.recommended_fee_stroops(&network, &hz, base))
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Quotes a replacement for a locally journaled, signed Classic transaction.
    /// No XDR, timeout, or fee is accepted from JS, and preparation does not submit.
    pub async fn prepare_fee_bump(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        source: String,
        original_hash: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.protection_generation()?;
        blocking(move || {
            inner.ensure_write_allowed(&network)?;
            inner.lock_gate.ensure_unlocked()?;
            let client = inner.build_client(&network)?;
            let wallet = client.resolve_wallet(Some(&wallet_name))?;
            if wallet.watch_only() || wallet.address != source {
                return Err("fee-bump-unavailable".to_owned());
            }
            let candidate = client.pending_fee_bump(&source, &original_hash)?;
            let horizon = client.network_profile().horizon_url().to_owned();
            let gw = HorizonGateway::new(&horizon);
            let fee_state = fee_bump_account(&gw, &source, &original_hash, &candidate.signed_xdr)?;
            let params = gw.get_ledger_parameters()?;
            let per_op = inner.recommended_fee_stroops(&network, &horizon, params.base_fee_in_stroops)
                .max(params.base_fee_in_stroops);
            let fee = fee_bump_bid(candidate.inner_fee_stroops, candidate.operation_count, per_op)
                .ok_or_else(|| "fee-bump-fee-unavailable".to_owned())?;
            check_fee_bump_balance(&fee_state, params.base_reserve_in_stroops, fee)?;
            let fb_xdr = ops::build_fee_bump_envelope(&candidate.signed_xdr, &source, fee)?;
            let now = u64::try_from(policy::now_unix_secs()).map_err(|_| "fee-bump-unavailable".to_owned())?;
            let expires_at = candidate.expires_at_unix_seconds.min(now.saturating_add(60));
            if expires_at <= now { return Err("fee-bump-unavailable".to_owned()); }
            let id = inner.next_prep_id("feebump-review");
            let _admission = inner.review_commit_guard(generation)?;
            let mut reviews = inner.fee_bump_reviews.lock().map_err(|_| "fee-bump-unavailable".to_owned())?;
            inner.lock_gate.ensure_unlocked()?;
            reviews.retain(|_, r| r.is_live());
            if reviews.len() >= 32 { return Err("fee-bump-unavailable".to_owned()); }
            reviews.insert(id.clone(), Arc::new(FeeBumpReview {
                network: network.clone(),
                wallet_name,
                source: source.clone(),
                original_hash: original_hash.clone(),
                horizon,
                fee_stroops: fee,
                unsigned_xdr: fb_xdr,
                expires_at,
                deadline: std::time::Instant::now() + std::time::Duration::from_secs(expires_at - now),
            }));
            Ok(json!({
                "prepId": id,
                "review": {
                    "source": source,
                    "network": network,
                    "originalHash": original_hash,
                    "originalFeeXlm": format_stroops(i64::from(candidate.inner_fee_stroops)),
                    "feeXlm": format_stroops(fee),
                    "expiresAtUnixSeconds": expires_at,
                },
            }).to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    pub fn discard_fee_bump(&self, prep_id: String) -> Result<bool, String> {
        let mut reviews = self.inner.fee_bump_reviews.lock().map_err(|_| "fee-bump-unavailable".to_owned())?;
        Ok(reviews.remove(&prep_id).is_some())
    }

    pub async fn submit_fee_bump(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        source: String,
        prep_id: String,
        passcode: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let passcode = Zeroizing::new(passcode);
        blocking(move || {
            submit_fee_bump_review(&inner, &network, &wallet_name, &source, &prep_id, |horizon| HorizonGateway::new(horizon), |record, bytes| {
                sign_transaction_xdr_with_passcode(record, &network, bytes, passcode.as_str())
            })
        }).await.map_err(|e| format!("task failed: {e}"))?
    }

    pub async fn submit_fee_bump_with_system_auth_key(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        source: String,
        prep_id: String,
        unlock_key_b64: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let key = decode_unlock_key_b64(&unlock_key_b64)?;
        blocking(move || {
            submit_fee_bump_review(&inner, &network, &wallet_name, &source, &prep_id, |horizon| HorizonGateway::new(horizon), |record, bytes| {
                sign_transaction_xdr_with_unlock_key(record, &network, bytes, key.to_vec())
            })
        }).await.map_err(|e| format!("task failed: {e}"))?
    }

    /// Evaluates whether a claimable balance predicate is available at ledger close time.
    pub fn evaluate_claimable_window_json(
        &self,
        predicate_json: String,
        last_modified_time: String,
    ) -> Result<String, String> {
        let pred: serde_json::Value =
            serde_json::from_str(&predicate_json).map_err(|e| format!("invalid predicate json: {e}"))?;
        let lm = if last_modified_time.trim().is_empty() {
            None
        } else {
            Some(last_modified_time.trim())
        };
        let state = match policy::evaluate_claimable_window(&pred, lm, policy::now_unix_secs()) {
            ClaimableWindow::Available => "available",
            ClaimableWindow::Locked => "locked",
            ClaimableWindow::Expired => "expired",
            ClaimableWindow::Unknown => "unknown",
        };
        Ok(state.to_owned())
    }

    // -----------------------------------------------------------------------
    // Phase 2: Rust Anti-Blind-Signing Review Gate (P2-4)
    // -----------------------------------------------------------------------

    /// Issues a single-use `reviewId` after XDR inspect, SEP-0029 check, cancel check, and Soroban simulation.
    pub async fn prepare_dapp_tx_review(
        this: Instance<FresnicaBridge>,
        network: String,
        wallet_name: String,
        xdr_b64: String,
        origin: String,
    ) -> Result<String, String> {
        let inner = this.with(|b| Arc::clone(&b.inner));
        let generation = inner.protection_generation()?;
        blocking(move || {
            let inspected = inspect_external_xdr(&xdr_b64, &network)?;
            let memo_type = inspected
                .get("memoType")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("none")
                .to_owned();
            let details = inspected
                .get("operationDetails")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default();
            let client = inner.build_client(&network)?;
            let horizon = client.network_profile().horizon_url().trim_end_matches('/').to_owned();
            let rpc_url = inner
                .network_nodes
                .lock()
                .ok()
                .and_then(|n| n.rpc_url(&network).map(str::to_owned));

            let mut memo_missing_required = false;
            let mut cancel_ids: Vec<String> = Vec::new();
            for d in &details {
                if memo_type == "none"
                    && d.get("kind").and_then(serde_json::Value::as_str) == Some("Payment")
                {
                    if let Some(dest) = d.get("destination").and_then(serde_json::Value::as_str) {
                        let url = format!("{horizon}/accounts/{dest}");
                        if let Ok(mut resp) = ureq::get(&url)
                            .config()
                            .timeout_global(Some(std::time::Duration::from_secs(5)))
                            .build()
                            .call()
                        {
                            if let Ok(acct_json) = resp.body_mut().read_json::<serde_json::Value>() {
                                let req_flag = acct_json
                                    .get("data")
                                    .and_then(|m| m.get("config.memo_required"))
                                    .and_then(serde_json::Value::as_str)
                                    .unwrap_or("");
                                if req_flag == "MQ==" || req_flag == "1" {
                                    memo_missing_required = true;
                                }
                            }
                        }
                    }
                }
                if d.get("isCancel").and_then(serde_json::Value::as_bool) == Some(true) {
                    if let Some(oid) = d.get("offerId").and_then(serde_json::Value::as_str) {
                        cancel_ids.push(oid.to_owned());
                    }
                }
            }

            let mut verified_cancel: Vec<String> = Vec::new();
            if !cancel_ids.is_empty() {
                if let Ok(offers) = client.open_offers(Some(wallet_name.trim()), 200) {
                    let live_ids: std::collections::HashSet<String> =
                        offers.offers.into_iter().map(|o| o.offer_id.to_string()).collect();
                    for oid in &cancel_ids {
                        if live_ids.contains(oid) {
                            verified_cancel.push(oid.clone());
                        }
                    }
                }
            }

            let packet = blind_sign::build_tx_review_packet(
                |hash_hex| {
                    let _admission = inner.review_commit_guard(generation)?;
                    inner.lock_gate.ensure_unlocked()?;
                    inner.blind_sign.issue(ReviewKind::Transaction, &network, wallet_name.trim(), &xdr_b64, hash_hex)
                },
                &network,
                wallet_name.trim(),
                &xdr_b64,
                origin.trim(),
                memo_missing_required,
                verified_cancel,
                cancel_ids.len(),
                rpc_url.as_deref(),
            )?;
            Ok(packet.to_string())
        })
        .await
        .map_err(|e| format!("task failed: {e}"))?
    }

    /// Signs an external transaction XDR ONLY if `review_id` is valid, unexpired, and matches payload.
    pub fn sign_reviewed_external_xdr(
        &self,
        review_id: String,
        network: String,
        wallet_name: String,
        passcode: String,
        tx_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        self.inner.blind_sign.consume(
            &review_id,
            ReviewKind::Transaction,
            &network,
            wallet_name.trim(),
            &tx_xdr_b64,
        )?;
        let passcode = Zeroizing::new(passcode);
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(wallet_name.trim()))?;
        let raw_bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 XDR: {e}"))?;
        let signed = sign_transaction_xdr_with_passcode(&record, &network, raw_bytes, passcode.as_str())?;
        Ok(json!({ "signedXdr": STANDARD.encode(signed) }).to_string())
    }

    /// Biometric variant of `sign_reviewed_external_xdr` (enforces `review_id` + lock gate).
    pub fn sign_reviewed_external_xdr_with_system_auth_key(
        &self,
        review_id: String,
        network: String,
        wallet_name: String,
        unlock_key_b64: String,
        tx_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        self.inner.blind_sign.consume(
            &review_id,
            ReviewKind::Transaction,
            &network,
            wallet_name.trim(),
            &tx_xdr_b64,
        )?;
        let key_bytes = decode_unlock_key_b64(&unlock_key_b64)?;
        let client = self.inner.build_client(&network)?;
        let record = client.resolve_wallet(Some(wallet_name.trim()))?;
        let raw_bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 XDR: {e}"))?;
        let signed = sign_transaction_xdr_with_unlock_key(&record, &network, raw_bytes, key_bytes.to_vec())?;
        Ok(json!({ "signedXdr": STANDARD.encode(signed) }).to_string())
    }

    /// Issues a single-use `reviewId` for Soroban `SUBMIT_AUTH_ENTRY`.
    pub fn prepare_auth_entry_review(
        &self,
        network: String,
        wallet_name: String,
        entry_xdr_b64: String,
        origin: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        let packet = blind_sign::build_auth_review_packet(
            &self.inner.blind_sign,
            &network,
            wallet_name.trim(),
            &entry_xdr_b64,
            origin.trim(),
        )?;
        Ok(packet.to_string())
    }

    /// Signs a Soroban auth entry ONLY if `review_id` is valid, unexpired, and matches payload.
    pub fn sign_reviewed_auth_entry(
        &self,
        review_id: String,
        network: String,
        wallet_name: String,
        passcode: String,
        entry_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        self.inner.blind_sign.consume(
            &review_id,
            ReviewKind::AuthEntry,
            &network,
            wallet_name.trim(),
            &entry_xdr_b64,
        )?;
        sign_auth_entry_inner(&self.inner, network, wallet_name, passcode, entry_xdr_b64)
    }

    /// Biometric variant of `sign_reviewed_auth_entry`.
    pub fn sign_reviewed_auth_entry_with_system_auth_key(
        &self,
        review_id: String,
        network: String,
        wallet_name: String,
        unlock_key_b64: String,
        entry_xdr_b64: String,
    ) -> Result<String, String> {
        let _admission = self.inner.review_admission()?;
        self.inner.lock_gate.ensure_unlocked()?;
        self.inner.ensure_write_allowed(&network)?;
        self.inner.blind_sign.consume(
            &review_id,
            ReviewKind::AuthEntry,
            &network,
            wallet_name.trim(),
            &entry_xdr_b64,
        )?;
        sign_auth_entry_with_system_auth_key_inner(&self.inner, network, wallet_name, unlock_key_b64, entry_xdr_b64)
    }

    // -----------------------------------------------------------------------
    // Phase 2: WalletConnect v2 Sign Protocol Bridge (P2-7)
    // -----------------------------------------------------------------------

    /// Parses and validates a `wc:<topic>@2?relay-protocol=irn&symKey=...` URI.
    pub fn wc_parse_uri(&self, uri: String) -> Result<String, String> {
        let parsed = wc::parse_wc_uri(&uri)?;
        serde_json::to_string(&parsed).map_err(|e| e.to_string())
    }

    /// Builds a `did:key` Ed25519 JWT for WalletConnect IRN Relay authentication.
    pub fn wc_build_relay_auth_jwt(&self, relay_url: String) -> Result<String, String> {
        wc::build_relay_auth_jwt(&relay_url, None)
    }

    /// The Fresnica-owned WalletConnect Cloud project identifier, supplied by the app build.
    pub fn wc_relay_project_id(&self) -> String {
        option_env!("FRESNICA_WC_PROJECT_ID").unwrap_or("").trim().to_owned()
    }

    /// Derives the protocol topic by hashing the decoded session symmetric key.
    pub fn wc_session_topic(&self, sym_key_hex: String) -> Result<String, String> {
        let bytes = Zeroizing::new(hex::decode(sym_key_hex.trim())
            .map_err(|_| "Invalid WalletConnect symmetric key".to_owned())?);
        if bytes.len() != 32 {
            return Err("Invalid WalletConnect symmetric key".to_owned());
        }
        Ok(wc::sha256_topic(&bytes))
    }

    /// Generates an ephemeral X25519 keypair (`{ secretHex, publicHex }`).
    pub fn wc_generate_keypair(&self) -> Result<String, String> {
        let (sk, pk) = wc::generate_x25519_keypair_hex()?;
        Ok(json!({ "secretHex": &*sk, "publicHex": pk }).to_string())
    }

    /// Derives WalletConnect v2 shared symKey via X25519 + HKDF-SHA256.
    pub fn wc_derive_shared_key(
        &self,
        self_secret_hex: String,
        peer_public_hex: String,
    ) -> Result<String, String> {
        let sym = wc::derive_shared_sym_key_hex(&self_secret_hex, &peer_public_hex)?;
        Ok((*sym).clone())
    }

    /// Encrypts a WalletConnect v2 Type 0 / Type 1 envelope.
    pub fn wc_encrypt_envelope(
        &self,
        sym_key_hex: String,
        plaintext_json: String,
        type1_sender_pub_hex: String,
    ) -> Result<String, String> {
        let sender = if type1_sender_pub_hex.trim().is_empty() {
            None
        } else {
            Some(type1_sender_pub_hex.trim())
        };
        wc::encrypt_envelope(&sym_key_hex, &plaintext_json, sender)
    }

    /// Decrypts a WalletConnect v2 Type 0 / Type 1 envelope.
    pub fn wc_decrypt_envelope(
        &self,
        sym_key_hex: String,
        envelope_b64: String,
    ) -> Result<String, String> {
        let (plaintext, sender_pub) = wc::decrypt_envelope(&sym_key_hex, &envelope_b64)?;
        Ok(json!({ "plaintext": plaintext, "senderPublicKey": sender_pub }).to_string())
    }

    /// Builds CAIP-2 Stellar session namespaces (`stellar:pubnet` / `stellar:testnet`).
    pub fn wc_build_namespaces(&self, network: String, address: String) -> String {
        wc::build_stellar_namespaces(&network, &address).to_string()
    }

    /// Lists persisted WalletConnect v2 sessions from `redb`.
    pub fn wc_list_sessions(&self) -> Result<String, String> {
        let list = self.inner.dapp_store.list_wc_sessions()?;
        let parsed: Vec<serde_json::Value> = list
            .into_iter()
            .filter_map(|s| serde_json::from_str(&s).ok())
            .collect();
        Ok(serde_json::Value::Array(parsed).to_string())
    }

    /// Persists an approved WalletConnect v2 session record in `redb`.
    pub fn wc_save_session(&self, topic: String, session_json: String) -> Result<(), String> {
        let _: wc::WcSessionRecord =
            serde_json::from_str(&session_json).map_err(|e| format!("invalid wc session: {e}"))?;
        self.inner.dapp_store.upsert_wc_session(topic.trim(), &session_json)
    }

    /// Durably claims a request ID for this session, without storing the payload.
    pub fn wc_claim_session_request(
        &self, topic: String, request_id: String, retain_until_secs: String,
    ) -> Result<String, String> {
        let request_id = request_id.parse::<u64>()
            .ok().filter(|id| *id <= 9_007_199_254_740_991)
            .ok_or_else(|| "Invalid WalletConnect request ID".to_owned())?;
        let retain_until_secs = retain_until_secs.parse::<u64>()
            .map_err(|_| "Invalid WalletConnect expiry".to_owned())?;
        let now = u64::try_from(policy::now_unix_secs())
            .map_err(|_| "Invalid local time for WalletConnect".to_owned())?;
        self.inner.dapp_store
            .claim_wc_session_request(topic.trim(), request_id, retain_until_secs, now)
            .map(str::to_owned)
    }

    /// Removes a WalletConnect v2 session from `redb`.
    pub fn wc_remove_session(&self, topic: String) -> Result<bool, String> {
        self.inner.dapp_store.remove_wc_session(topic.trim())
    }

    /// Stages a protected Classic secret signer in memory for verbatim `provisionAccount` orchestration.
    /// Returns JSON `{ "signerPublicKey": "...", "envelopeJson": "nsh-staged:..." }`.
    pub fn prepare_protected_secret(
        &self,
        network: String,
        secret: String,
        passcode: String,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let secret = Zeroizing::new(secret);
        let passcode = Zeroizing::new(passcode);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let inventory = storage.list()?;
        let record = import_secret_record(
            "__staged__",
            &network,
            secret.as_str().trim(),
            passcode.as_str(),
        )?;
        let public_key = record.address.clone();
        let handle = insert_staged_provision(&self.inner, &network, StagedProvisionOrigin::Imported, record, inventory, None)?;
        Ok(json!({
            "signerPublicKey": public_key,
            "envelopeJson": handle,
        })
        .to_string())
    }

    /// Stages a protected BIP-39 mnemonic signer with explicit passphrase, derivation index, and language.
    /// Returns JSON `{ "signerPublicKey": "...", "envelopeJson": "nsh-staged:..." }`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_protected_mnemonic(
        &self,
        network: String,
        mnemonic: String,
        mnemonic_passphrase: String,
        index: u32,
        language: String,
        passcode: String,
    ) -> Result<String, String> {
        let lang_opt = validate_mnemonic_import_options(index, &language)?;
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let mnemonic = Zeroizing::new(mnemonic);
        let mnemonic_passphrase = Zeroizing::new(mnemonic_passphrase);
        let passcode = Zeroizing::new(passcode);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let inventory = storage.list()?;
        let record = import_mnemonic_record(
            "__staged__",
            &network,
            mnemonic.as_str().trim(),
            mnemonic_passphrase.as_str(),
            index as usize,
            lang_opt,
            passcode.as_str(),
        )?;
        let public_key = record.address.clone();
        let handle = insert_staged_provision(&self.inner, &network, StagedProvisionOrigin::Imported, record, inventory, None)?;
        Ok(json!({
            "signerPublicKey": public_key,
            "envelopeJson": handle,
        })
        .to_string())
    }

    /// Generates and stages a protected BIP-39 mnemonic draft in `english`, `chinese_simplified`, or `chinese_traditional`.
    /// The phrase is returned once and NOT retained inside `staged_provisions`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_generated_mnemonic(
        &self,
        network: String,
        language: String,
        strength: u32,
        mnemonic_passphrase: String,
        index: u32,
        passcode: String,
    ) -> Result<String, String> {
        let lang = language.trim();
        if !matches!(lang, "english" | "chinese_simplified" | "chinese_traditional") {
            return Err("invalid-mnemonic-language".to_owned());
        }
        if !matches!(strength, 128 | 256) {
            return Err("invalid-mnemonic-word-count".to_owned());
        }
        if index > 0x7fff_ffff {
            return Err("invalid-derivation-index".to_owned());
        }
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let mnemonic_passphrase = Zeroizing::new(mnemonic_passphrase);
        let passcode = Zeroizing::new(passcode);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let inventory = storage.list()?;
        let (record, phrase) = create_mnemonic_record(
            "__staged__",
            &network,
            mnemonic_passphrase.as_str(),
            index as usize,
            lang,
            strength as usize,
            passcode.as_str(),
        )?;
        let public_key = record.address.clone();
        let handle = insert_staged_provision(&self.inner, &network, StagedProvisionOrigin::Generated { phrase: Zeroizing::new(phrase.as_str().to_owned()) }, record, inventory, None)?;
        Ok(json!({
            "signer": {
                "signerPublicKey": public_key,
                "envelopeJson": handle,
            },
            "mnemonic": phrase.as_str(),
            "language": lang,
            "index": index,
        })
        .to_string())
    }

    /// Derives and stages a protected HD sub-account signer (`index` 0..=0x7fffffff).
    /// Enforces all source eligibility checks BEFORE passphrase verification.
    pub fn prepare_derived_mnemonic_signer(
        &self,
        network: String,
        source_envelope_json: String,
        expected_source_public_key: String,
        index: u32,
        passcode: String,
    ) -> Result<String, String> {
        if index > 0x7fff_ffff {
            return Err("invalid-derivation-index".to_owned());
        }
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let passcode = Zeroizing::new(passcode);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let inventory = storage.list()?;
        let Some(source) = find_wallet_by_envelope_identity(
            &storage,
            &network,
            source_envelope_json.trim(),
            expected_source_public_key.trim(),
        )?
        else {
            return Err("hd-source-not-eligible".to_owned());
        };
        if source.watch_only()
            || source.wallet_type != "mnemonic"
            || is_hidden(&source)
            || needs_backup(&source)
            || inventory.iter().filter(|w| w.address == source.address).count() != 1
        {
            return Err("hd-source-not-eligible".to_owned());
        }
        let actual_slot = system_auth_slot(&source)
            .map(|s| s.storage_id())
            .map_err(|_| "hd-source-not-eligible".to_owned())?;
        let source_name = source.name.clone();
        let source_address = source.address.clone();
        let RevealedSigningMaterial::Mnemonic {
            mnemonic,
            mnemonic_passphrase,
            language,
            ..
        } = reveal_record(&source, passcode.as_str()).map_err(|_| "invalid-passcode".to_owned())?
        else {
            return Err("hd-source-not-eligible".to_owned());
        };
        let derived = import_mnemonic_record(
            "__staged__",
            &network,
            mnemonic.as_str(),
            mnemonic_passphrase.as_str(),
            index as usize,
            Some(&language),
            passcode.as_str(),
        )?;
        let public_key = derived.address.clone();
        let handle = insert_staged_provision(
            &self.inner,
            &network,
            StagedProvisionOrigin::Derived,
            derived,
            inventory,
            Some((source_name, source_address, actual_slot)),
        )?;
        Ok(json!({
            "signerPublicKey": public_key,
            "envelopeJson": handle,
        })
        .to_string())
    }

    /// Verifies an App Passphrase against either a staged provision handle or a stored wallet envelope identity.
    pub fn verify_protected_signer_passphrase(
        &self,
        network: String,
        envelope_json: String,
        expected_public_key: String,
        passcode: String,
    ) -> Result<bool, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let passcode = Zeroizing::new(passcode);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let env = envelope_json.trim();
        let expected_pk = expected_public_key.trim();
        if env.starts_with("nsh-staged:") {
            let map = self
                .inner
                .staged_provisions
                .lock()
                .map_err(|_| "staged-provision-unavailable".to_owned())?;
            let Some(staged) = map.get(env) else {
                return Err("staged-provision-not-found".to_owned());
            };
            if staged.network != network || staged.record.address != expected_pk {
                return Ok(false);
            }
            return Ok(fresnica_client::wallet::verify_passcode(&staged.record, passcode.as_str()).is_ok());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let Some(record) = find_wallet_by_envelope_identity(&storage, &network, env, expected_pk)? else {
            return Ok(false);
        };
        Ok(fresnica_client::wallet::verify_passcode(&record, passcode.as_str()).is_ok())
    }

    /// Atomically commits a single-use staged provision into `WalletStorage`.
    /// Enforces lock gate, protection inventory, HD source re-check, address uniqueness, and visible watch-only upgrade.
    #[allow(clippy::too_many_arguments)]
    pub fn commit_staged_wallet_provision(
        &self,
        network: String,
        staged_handle: String,
        expected_address: String,
        label: String,
        backup_state: String,
        upgrade_wallet_name: String,
        upgrade_expected_address: String,
        proof_json: String,
    ) -> Result<String, String> {
        let _protection = self.inner.protection_gate.lock().map_err(|_| "protection-busy")?;
        let proof_json = Zeroizing::new(proof_json);
        self.inner.lock_gate.ensure_unlocked()?;
        if !is_supported_network(&network) {
            return Err("unknown-network".to_owned());
        }
        let storage = WalletStorage::new(&self.inner.home)?;
        let existing = storage.list()?;
        let upgrade_name = upgrade_wallet_name.trim();
        let state = backup_state.trim();
        // Peek and validate BEFORE removing staged_handle so recoverable validation errors
        // (such as a wrong 3-word proof) preserve the draft for retry.
        let backup_verified = {
            let map = self
                .inner
                .staged_provisions
                .lock()
                .map_err(|_| "staged-provision-unavailable".to_owned())?;
            let staged = map
                .get(staged_handle.trim())
                .ok_or_else(|| "staged-provision-not-found".to_owned())?;
            if staged.network != network || staged.record.address != expected_address.trim() {
                return Err("staged-provision-mismatch".to_owned());
            }
            let verified = match &staged.origin {
                StagedProvisionOrigin::Generated { phrase } => match state {
                    "confirmed" => {
                        let parsed: Vec<(usize, String)> = serde_json::from_str(proof_json.as_str())
                            .map_err(|_| "mnemonic-backup-mismatch".to_owned())?;
                        let answers: Vec<_> = parsed
                            .into_iter()
                            .map(|(i, w)| (i, Zeroizing::new(w)))
                            .collect();
                        let words: Vec<_> = phrase.split_whitespace().collect();
                        let positions: std::collections::HashSet<_> =
                            answers.iter().map(|(i, _)| *i).collect();
                        if answers.len() != 3
                            || positions.len() != 3
                            || !answers.iter().all(|(i, answer)| {
                                words
                                    .get(*i)
                                    .is_some_and(|word| word.eq_ignore_ascii_case(answer.trim()))
                            })
                        {
                            return Err("mnemonic-backup-mismatch".to_owned());
                        }
                        true
                    }
                    "deferred" | "pending" => false,
                    _ => return Err("invalid-backup-state".to_owned()),
                },
                StagedProvisionOrigin::Imported | StagedProvisionOrigin::Derived => match state {
                    "confirmed" | "not-required" => true,
                    _ => return Err("invalid-backup-state".to_owned()),
                },
            };
            if existing != staged.protection_inventory {
                return Err("protection-context-changed".to_owned());
            }
            if let (Some(src_name), Some(src_addr), Some(src_slot)) = (
                staged.source_name.as_deref(),
                staged.source_address.as_deref(),
                staged.source_slot_id.as_deref(),
            ) {
                let source = storage
                    .load(src_name)
                    .map_err(|_| "hd-source-not-eligible".to_owned())?;
                if !wallet_available_on_network(&source, &network)
                    || source.address != src_addr
                    || source.watch_only()
                    || source.wallet_type != "mnemonic"
                    || is_hidden(&source)
                    || needs_backup(&source)
                    || existing.iter().filter(|w| w.address == source.address).count() != 1
                {
                    return Err("hd-source-not-eligible".to_owned());
                }
                let actual_slot = system_auth_slot(&source)
                    .map(|s| s.storage_id())
                    .map_err(|_| "hd-source-not-eligible".to_owned())?;
                if actual_slot != src_slot {
                    return Err("hd-source-not-eligible".to_owned());
                }
            }
            if !upgrade_name.is_empty() {
                if upgrade_expected_address.trim() != staged.record.address {
                    return Err("watch-only-address-mismatch".to_owned());
                }
                let target = storage
                    .load(upgrade_name)
                    .map_err(|_| "watch-only-upgrade-unavailable".to_owned())?;
                if !wallet_available_on_network(&target, &network)
                    || target.address != staged.record.address
                    || !target.watch_only()
                    || is_hidden(&target)
                {
                    return Err("watch-only-upgrade-unavailable".to_owned());
                }
            } else if existing.iter().any(|w| w.address == staged.record.address) {
                return Err("duplicate-account-identity".to_owned());
            }
            verified
        };
        let mut staged = {
            let mut map = self
                .inner
                .staged_provisions
                .lock()
                .map_err(|_| "staged-provision-unavailable".to_owned())?;
            map.remove(staged_handle.trim())
                .ok_or_else(|| "staged-provision-not-found".to_owned())?
        };
        if staged.record.wallet_type == "mnemonic" {
            store_backup_state(&mut staged.record, backup_verified);
        }
        let mut reads = self
            .inner
            .ledger_reads
            .lock()
            .map_err(|_| "node-read-unavailable".to_owned())?;
        let saved = if !upgrade_name.is_empty() {
            let (upgraded, _) = save_or_upgrade_visible_watch_only(&storage, staged.record)?;
            upgraded
        } else {
            let trimmed_label = label.trim();
            let name = unique_wallet_name(&storage, trimmed_label)?;
            staged.record.name = name;
            if !trimmed_label.is_empty() {
                staged
                    .record
                    .metadata
                    .insert("label".to_owned(), json!(trimmed_label));
            }
            storage.save(&staged.record, false)?;
            staged.record
        };
        self.inner.retire_review_scope(&mut reads);
        let _ = self.inner.protection_generation.fetch_add(1, Ordering::Relaxed);
        serde_json::to_string(&wallet_to_json_for_network(&saved, &network)).map_err(|e| e.to_string())
    }

    /// Drops all in-memory staged wallet provisions for `network` (or all networks if empty).
    pub fn discard_staged_provisions(&self, network: String) -> Result<u32, String> {
        let net = network.trim();
        let mut map = self
            .inner
            .staged_provisions
            .lock()
            .map_err(|_| "staged-provision-unavailable".to_owned())?;
        let before = map.len();
        if net.is_empty() {
            map.clear();
        } else {
            map.retain(|_, v| v.network != net);
        }
        Ok((before - map.len()) as u32)
    }

    /// Clears persisted Soroban contract-asset rows scoped to `(network, account_address)`.
    pub fn clear_contract_assets_partition(
        &self,
        network: String,
        account_address: String,
    ) -> Result<u32, String> {
        let count = self
            .inner
            .dapp_store
            .clear_contract_assets_for_account(&network, &account_address)?;
        Ok(count as u32)
    }

    /// Reads the durable pending account cleanup queue from `redb`.
    pub fn get_pending_account_cleanups(&self) -> Result<String, String> {
        Ok(self
            .inner
            .dapp_store
            .get_cache("sys:pending-account-cleanups")?
            .unwrap_or_else(|| "[]".to_owned()))
    }

    /// Persists the durable pending account cleanup queue (JSON string array) into `redb`.
    pub fn set_pending_account_cleanups(&self, entries_json: String) -> Result<(), String> {
        let parsed: Vec<String> = serde_json::from_str(&entries_json)
            .map_err(|_| "invalid-pending-cleanups".to_owned())?;
        let encoded = serde_json::to_string(&parsed).map_err(|e| e.to_string())?;
        self.inner
            .dapp_store
            .set_cache("sys:pending-account-cleanups", &encoded)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn custom_review_rejects_expired_envelope_before_signing() {
        use stellar_xdr::{MuxedAccount, OperationBody, PaymentOp, Preconditions, TimeBounds, TimePoint, Uint256};
        let pk = stellar_strkey::ed25519::PublicKey::from_string(WATCH_ADDR).unwrap();
        let body = OperationBody::Payment(PaymentOp {
            destination: MuxedAccount::Ed25519(Uint256(pk.0)),
            asset: stellar_xdr::Asset::Native,
            amount: 1,
        });
        let mut env = build_single_operation_envelope(WATCH_ADDR, body, 1, 100, None).unwrap();
        assert!(ensure_custom_review_live(&env.to_xdr(Limits::none()).unwrap()).is_ok());
        let TransactionEnvelope::Tx(tx) = &mut env else { panic!("expected Classic transaction"); };
        tx.tx.cond = Preconditions::Time(TimeBounds { min_time: TimePoint(0), max_time: TimePoint(1) });
        assert!(ensure_custom_review_live(&env.to_xdr(Limits::none()).unwrap()).unwrap_err().contains("expired"));
    }

    use super::*;

    const WATCH_ADDR: &str = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    const CONTACT_ADDR: &str = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

    #[test]
    fn complete_market_cache_is_node_scoped_but_claimable_discovery_is_not(){
        let bridge=FresnicaBridge{inner:Arc::new(BridgeInner::open(None).unwrap())};
        bridge.add_watch_wallet("testnet".into(),"MarketA".into(),WATCH_ADDR.into()).unwrap();
        bridge.add_watch_wallet("testnet".into(),"MarketB".into(),CONTACT_ADDR.into()).unwrap();
        let offers=bridge.inner.begin_ledger_read("testnet","MarketA","offers").unwrap();
        bridge.inner.finish_ledger_read(&offers,Some(&json!({"offers":[{"offerId":"42"}],"fromCache":false,"fetchedAtMs":123}).to_string())).unwrap();
        let claimable=bridge.inner.begin_ledger_read("testnet","MarketA","claimable").unwrap();
        bridge.inner.finish_ledger_read(&claimable,Some(&json!({"balances":[{"id":"claim"}],"everSeen":true,"fromCache":false,"fetchedAtMs":456}).to_string())).unwrap();
        bridge.inner.dapp_store.set_cache(&claimable_discovery_key(&claimable),"true").unwrap();
        let cached:serde_json::Value=serde_json::from_str(&bridge.get_cached_open_offers("testnet".into(),"MarketA".into()).unwrap()).unwrap();
        assert_eq!(cached["fetchedAtMs"],123);assert_eq!(cached["fromCache"],true);
        assert_eq!(bridge.get_cached_open_offers("testnet".into(),"MarketB".into()).unwrap(),"null");
        assert!(!bridge.get_claimable_ever_seen("testnet".into(),"MarketB".into()).unwrap());
        let node="https://market-fixture.invalid";
        bridge.inner.network_nodes.lock().unwrap().add_custom_node("testnet",node).unwrap();
        bridge.select_horizon_node("testnet".into(),node.into()).unwrap();
        assert_eq!(bridge.get_cached_open_offers("testnet".into(),"MarketA".into()).unwrap(),"null");
        assert_eq!(bridge.get_cached_claimable_balances("testnet".into(),"MarketA".into()).unwrap(),"null");
        assert!(bridge.get_claimable_ever_seen("testnet".into(),"MarketA".into()).unwrap());
        assert!(!bridge.get_claimable_ever_seen("mainnet".into(),"MarketA".into()).unwrap());
        assert!(bridge.inner.finish_ledger_read(&offers,Some("{}")).is_err());
    }

    #[test]
    fn ledger_cache_keeps_true_timestamp_and_rejects_old_scope() {
        let bridge=FresnicaBridge{inner:Arc::new(BridgeInner::open(None).unwrap())};
        bridge.add_watch_wallet("testnet".into(),"ledger-fixture".into(),WATCH_ADDR.into()).unwrap();
        let issue=||bridge.inner.begin_ledger_read("testnet","ledger-fixture","balances").unwrap();
        let old=issue();let newer=issue();
        let first=json!({"exists":true,"xlmBalance":"9","fetchedAtMs":100}).to_string();
        let second=json!({"exists":true,"xlmBalance":"10","fetchedAtMs":200}).to_string();
        bridge.inner.finish_ledger_read(&newer,Some(&second)).unwrap();
        assert!(bridge.inner.finish_ledger_read(&old,Some(&first)).is_err());
        for _ in 0..2{
            let cached:serde_json::Value=serde_json::from_str(&bridge.get_cached_wallet_state("testnet".into(),"ledger-fixture".into()).unwrap()).unwrap();
            assert_eq!(cached["cachedAtMs"],200);assert_eq!(cached["balances"]["fetchedAtMs"],200);assert_eq!(cached["balances"]["xlmBalance"],"10");
        }
        let late=issue();
        let alternate="https://horizon-fixture.invalid";
        bridge.inner.network_nodes.lock().unwrap().add_custom_node("testnet",alternate).unwrap();
        bridge.select_horizon_node("testnet".into(),alternate.into()).unwrap();
        assert!(bridge.inner.finish_ledger_read(&late,Some(&first)).is_err());
        let cached:serde_json::Value=serde_json::from_str(&bridge.get_cached_wallet_state("testnet".into(),"ledger-fixture".into()).unwrap()).unwrap();
        assert!(cached["balances"].is_null());
        let current=issue();
        bridge.inner.finish_ledger_read(&current,Some(&first)).unwrap();
        let late=issue();
        bridge.remove_wallet("testnet".into(),"ledger-fixture".into(),WATCH_ADDR.into()).unwrap();
        bridge.add_watch_wallet("testnet".into(),"ledger-fixture".into(),WATCH_ADDR.into()).unwrap();
        assert!(bridge.inner.finish_ledger_read(&late,Some(&second)).is_err());
        let cached:serde_json::Value=serde_json::from_str(&bridge.get_cached_wallet_state("testnet".into(),"ledger-fixture".into()).unwrap()).unwrap();
        assert!(cached["balances"].is_null());
    }

    #[test]
    fn contract_remove_retires_inflight_refresh_for_same_row() {
        let b=FresnicaBridge{inner:Arc::new(BridgeInner::open(None).unwrap())};
        b.add_watch_wallet("testnet".into(),"scope-contract".into(),WATCH_ADDR.into()).unwrap();
        let cid=stellar_strkey::Contract([19u8;32]).to_string().as_str().to_owned();
        let resource=format!("contract:{cid}");
        let lease=b.inner.begin_ledger_read("testnet","scope-contract",&resource).unwrap();
        let _=b.remove_contract_token("testnet".into(),"scope-contract".into(),cid.to_string()).unwrap();
        assert!(b.inner.finish_ledger_read(&lease,None).is_err());
        let current=b.inner.begin_ledger_read("testnet","scope-contract",&resource).unwrap();
        assert!(b.inner.finish_ledger_read(&current,None).is_ok());
    }

    #[test]
    fn strict_send_preflight_checks_fee_reserve_liabilities_and_exact_credit() {
        let credit = format!("USD:{CONTACT_ADDR}");
        let mut account = json!({"account_id":WATCH_ADDR,"sequence":"42",
            "subentry_count":1,"num_sponsoring":0,"num_sponsored":0,"balances":[
                {"asset_type":"native","balance":"5","selling_liabilities":"1","buying_liabilities":"0"},
                {"asset_type":"credit_alphanum4","asset_code":"USD","asset_issuer":CONTACT_ADDR,
                 "balance":"3","selling_liabilities":"2","buying_liabilities":"1","limit":"10","is_authorized":true}
            ]});
        let check = |a: &serde_json::Value, send: &str, dest: &str, sa, da|
            assert_swap_preflight(a,WATCH_ADDR,send,dest,sa,da,5_000_000,100);
        assert!(check(&account,"XLM",&credit,10_000_000,10_000_000).is_ok());
        assert_eq!(check(&account,"XLM",&credit,25_000_000,10_000_000).unwrap_err(),"insufficient_source");
        assert_eq!(check(&account,"XLM",&credit,10_000_000,60_000_001).unwrap_err(),"line_full");
        assert_eq!(check(&account,&credit,"XLM",10_000_001,10_000_000).unwrap_err(),"insufficient_source");
        account["balances"][1]["is_authorized"] = json!(false);
        assert_eq!(check(&account,"XLM",&credit,10_000_000,10_000_000).unwrap_err(),"not_authorized");
        account.as_object_mut().unwrap().remove("num_sponsored");
        assert_eq!(check(&account,"XLM",&credit,10_000_000,10_000_000).unwrap_err(),"quote_unavailable");
    }
    #[test]
    fn swap_native_deadline_rejects_clock_rollback_and_monotonic_expiry() {
        use std::time::{Duration, Instant};
        let now = crate::store::now_unix_ms();
        assert!(SwapDeadline { wall_ms:now, monotonic:Instant::now() }.ensure_fresh().is_ok());
        assert!(SwapDeadline { wall_ms:now+1000, monotonic:Instant::now() }.ensure_fresh().is_err());
        assert!(SwapDeadline { wall_ms:now, monotonic:Instant::now()-Duration::from_secs(30) }.ensure_fresh().is_err());
    }

    #[test]
    fn prepared_authority_rejects_scope_retirement_at_prepare_take_and_retry(){
        let inner=BridgeInner::open(None).unwrap();
        let op=||PreparedOp::CustomTx{network:"testnet".into(),wallet_name:"fixture".into(),unsigned_xdr:vec![],swap_deadline:None,claim_review:None};
        let generation=inner.prepared_generation().unwrap();
        // Non-retiring reads do not invalidate the handle.
        inner.ledger_reads.lock().unwrap().issue("testnet".into(),"fixture".into(),WATCH_ADDR.into(),"https://horizon-testnet.stellar.org".into(),"balances");
        let id=inner.store_prepared(generation,"custom",op()).unwrap();
        let (_,taken)=inner.take_prepared(&id).unwrap();assert!(taken==generation);
        let id=inner.store_prepared(generation,"custom",op()).unwrap();
        // A native generation retirement may occur independently of JS UI.
        inner.pause_reads().unwrap();
        assert!(inner.take_prepared(&id).is_ok());
        let id=inner.store_prepared(generation,"custom",op()).unwrap();
        inner.retire_reads().unwrap();
        assert!(inner.take_prepared(&id).is_err());
        assert!(inner.store_prepared(generation,"custom",op()).is_err());
        let scope=SubmissionScope{protection:generation.protection,ledger:generation.ledger,network:"testnet".into(),name:"fixture".into(),address:WATCH_ADDR.into(),endpoint:inner.active_ledger_endpoint("testnet").unwrap()};
        inner.reinsert_prepared(&scope,"cancelled".into(),op());
        assert!(inner.take_prepared("cancelled").is_err());
    }

    #[test]
    fn old_review_generation_cannot_be_committed_after_protection_rotation() {
        let inner = BridgeInner::open(None).unwrap();
        let generation = inner.prepared_generation().unwrap();
        let rotation = inner.review_admission().unwrap();
        assert!(inner.review_admission().is_err());
        inner.protection_generation.fetch_add(1, Ordering::AcqRel);
        drop(rotation);
        assert!(inner.review_commit_guard(generation.protection).is_err());
        assert!(inner.review_commit_guard(inner.protection_generation().unwrap()).is_ok());
        let old = PreparedOp::CustomTx { network:"testnet".into(),wallet_name:"fixture".into(),unsigned_xdr:vec![],swap_deadline:None,claim_review:None };
        assert!(inner.store_prepared(generation,"custom",old).is_err());
    }

    fn create_test_mnemonic_wallet(
        b: &FresnicaBridge,
        network: String,
        name: String,
        passcode: String,
        word_count: u32,
    ) -> Result<String, String> {
        let confirmation = passcode.clone();
        let staged: serde_json::Value = serde_json::from_str(
            &b.begin_mnemonic_wallet_draft(network.clone(), name, passcode, word_count, confirmation, true)?,
        ).map_err(|e| e.to_string())?;
        let id = staged["draftId"].as_str().ok_or("missing-draft-id")?;
        let saved: serde_json::Value = serde_json::from_str(
            &b.save_mnemonic_wallet_draft(id.to_owned(), network, "null".to_owned())?,
        ).map_err(|e| e.to_string())?;
        Ok(json!({"wallet": saved, "phrase": staged["phrase"]}).to_string())
    }

    #[test]
    fn unified_protection_requires_every_credential_and_migrates_legacy_inventory() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let storage = WalletStorage::new(&b.inner.home).unwrap();
        let secret_a = stellar_strkey::ed25519::PrivateKey([21;32]);
        let secret_b = stellar_strkey::ed25519::PrivateKey([22;32]);
        let a = import_secret_record("Legacy A", "mainnet", &stellar_strkey::Unredacted(&secret_a).to_string(), "amber river").unwrap();
        let other = import_secret_record("Legacy B", "testnet", &stellar_strkey::Unredacted(&secret_b).to_string(), "violet cloud").unwrap();
        storage.save(&a,false).unwrap(); storage.save(&other,false).unwrap();
        b.set_app_lock_enabled(true);
        b.lock_session();
        assert!(!b.unlock_session_with_passcode("testnet".into(),"Legacy A".into(),"amber river".into()).unwrap());
        assert!(b.is_session_locked());
        assert!(b.unlock_session_with_legacy_passcodes(json!([["Legacy A","amber river"]]).to_string()).is_err());
        assert!(b.unlock_session_with_legacy_passcodes(json!([["Legacy A","amber river"],["Legacy B","violet cloud"]]).to_string()).unwrap());
        assert!(b.reprotect_wallet_passcode("mainnet".into(),"Legacy A".into(),"amber river".into(),"cedar lake blue moon".into(),"cedar lake blue moon".into(),false).is_err());
        assert_eq!(storage.load("Legacy A").unwrap(), a);
        assert_eq!(storage.load("Legacy B").unwrap(), other);
        let generation = b.inner.prepared_generation().unwrap();
        let old_prep = b.inner.store_prepared(generation, "custom", PreparedOp::CustomTx {
            network:"mainnet".into(),wallet_name:"Legacy A".into(),unsigned_xdr:vec![],swap_deadline:None,claim_review:None,
        }).unwrap();
        let old_ticket = b.inner.blind_sign.issue(ReviewKind::Transaction,"mainnet","Legacy A","AAAA","test-hash").unwrap();
        assert!(b.migrate_legacy_app_passphrase(json!([["Legacy A","amber river"],["Legacy B","violet cloud"]]).to_string(),"cedar lake blue moon".into(),"cedar lake blue moon".into(),false).unwrap());
        assert!(b.inner.take_prepared(&old_prep).is_err());
        assert!(b.inner.review_commit_guard(generation.protection).is_err());
        assert!(b.inner.blind_sign.consume(&old_ticket, ReviewKind::Transaction,"mainnet","Legacy A","AAAA").is_err());
        for r in ["Legacy A","Legacy B"] {
            assert!(verify_passcode(&storage.load(r).unwrap(),"cedar lake blue moon").is_ok());
        }
        b.lock_session();
        assert!(!b.unlock_session_with_passcode("mainnet".into(),"Legacy A".into(),"amber river".into()).unwrap());
        assert!(b.unlock_session_with_passcode("testnet".into(),"Legacy B".into(),"cedar lake blue moon".into()).unwrap());
        assert!(b.import_secret_wallet("testnet".into(),"New".into(),stellar_strkey::Unredacted(&secret_a).to_string().to_string(),"violet cloud".into(),"violet cloud".into(),true).is_err());
    }

    #[test]
    fn protection_journal_rolls_forward_after_partial_write() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let storage = WalletStorage::new(&b.inner.home).unwrap();
        let a_key = stellar_strkey::ed25519::PrivateKey([31;32]);
        let b_key = stellar_strkey::ed25519::PrivateKey([32;32]);
        let a = import_secret_record("A","mainnet",&stellar_strkey::Unredacted(&a_key).to_string(),"old fixture pass").unwrap();
        let other = import_secret_record("B","testnet",&stellar_strkey::Unredacted(&b_key).to_string(),"old fixture pass").unwrap();
        storage.save(&a,false).unwrap(); storage.save(&other,false).unwrap();
        let next_a = import_secret_record("A","mainnet",&stellar_strkey::Unredacted(&a_key).to_string(),"new fixture pass").unwrap();
        let next_b = import_secret_record("B","testnet",&stellar_strkey::Unredacted(&b_key).to_string(),"new fixture pass").unwrap();
        use sha2::Digest;
        let digest = |r: &WalletRecord| hex::encode(sha2::Sha256::digest(serde_json::to_vec(r).unwrap()));
        // Simulate the exact journal durable, one of two account files replaced,
        // and process interruption before the second record or journal deletion.
        storage.save(&next_a,true).unwrap();
        let journal = json!({"version":1,"entries":[{"old_digest":digest(&a),"updated":next_a},{"old_digest":digest(&other),"updated":next_b}]});
        let path = b.inner.home.join("wallets/.protection-rotation-v1.json");
        fs::write(&path,journal.to_string()).unwrap();
        let reopened = WalletStorage::new(&b.inner.home).unwrap();
        assert!(!path.exists());
        assert!(verify_passcode(&reopened.load("A").unwrap(),"new fixture pass").is_ok());
        assert!(verify_passcode(&reopened.load("B").unwrap(),"new fixture pass").is_ok());
        assert!(verify_passcode(&reopened.load("B").unwrap(),"old fixture pass").is_err());
    }

    fn journal_fixture()->(FresnicaBridge,WalletRecord,Vec<u8>,String){
        let bridge=FresnicaBridge{inner:Arc::new(BridgeInner::open(None).unwrap())};
        let passcode="Synthetic-offline-journal-2026";
        let secret=stellar_strkey::ed25519::PrivateKey([72;32]);
        let wallet=import_secret_record("JournalFixture","testnet",&stellar_strkey::Unredacted(&secret).to_string(),passcode).unwrap();
        WalletStorage::new(&bridge.inner.home).unwrap().save(&wallet,false).unwrap();
        let env=build_single_operation_envelope(&wallet.address,
            stellar_xdr::OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp{bump_to:stellar_xdr::SequenceNumber(11)}),9,100,None).unwrap();
        let bytes=sign_transaction_xdr_with_passcode(&wallet,"testnet",env.to_xdr(Limits::none()).unwrap(),passcode).unwrap();
        let hash=bridge.inner.build_client("testnet").unwrap().fee_bump_transaction_hash(&env).unwrap();
        (bridge,wallet,bytes,hash)
    }
    #[test]
    fn incomplete_post_needs_explicit_ledger_outcome(){
        for flag in [None,Some(json!("true")),Some(json!(null)),Some(json!(1))] {
            let (bridge,wallet,signed,hash)=journal_fixture();
            let source=&wallet.address;
            let client=bridge.inner.build_client("testnet").unwrap();
            let mut post=json!({"hash":hash,"ledger":123});
            if let Some(value)=flag {post["successful"]=value;}
            let result=client.submit_signed_submission(source,&signed,|_|Ok(post));
            assert!(result.err().unwrap().contains("uncertain"));
            let row:serde_json::Value=serde_json::from_str(&client.submission_row_json(source,&hash).unwrap()).unwrap();
            assert_eq!(row["state"],"uncertain");
            let rejected=json!({"hash":hash,"ledger":123,"successful":false});
            let row:serde_json::Value=serde_json::from_str(&client.reconcile_signed_submission(source,&hash,Some(&rejected)).unwrap()).unwrap();
            assert_eq!(row["state"],"rejected");
        }
    }

    #[test]
    fn prepost_journal_survives_crash_and_never_resends_same_hash(){
        let (bridge,wallet,signed,hash)=journal_fixture();
        let source=&wallet.address;let client=bridge.inner.build_client("testnet").unwrap();
        let calls=std::cell::Cell::new(0usize);
        let crashed=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||{
            let _=client.submit_signed_submission(source,&signed,|encoded|{
                calls.set(calls.get()+1);
                let raw:serde_json::Value=serde_json::from_str(&fs::read_to_string(bridge.inner.home.join("pending-transactions.json")).unwrap()).unwrap();
                assert_eq!(raw[0]["tx_hash"],hash);
                assert_eq!(raw[0]["signed_xdr"],encoded);
                assert_eq!(raw[0]["journal"]["state"],"submitting");
                panic!("synthetic interruption after POST boundary");
            });
        }));
        assert!(crashed.is_err());assert_eq!(calls.get(),1);
        let reopened=bridge.inner.build_client("testnet").unwrap();
        let public:serde_json::Value=serde_json::from_str(&reopened.submission_journal_json().unwrap()).unwrap();
        assert_eq!(public[0]["state"],"submitting");assert_eq!(public[0]["tx_hash"],hash);
        assert!(!public.to_string().contains("signed_xdr"));
        assert!(reopened.ensure_submission_clear(source).is_err());
        let path=bridge.inner.home.join("pending-transactions.json");
        let mut raw:serde_json::Value=serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        raw[0]["submitted_at"]=json!("2000-01-01T00:00:00Z");
        raw[0]["journal"]["updated_at"]=json!("2000-01-01T00:00:00Z");
        fs::write(&path,raw.to_string()).unwrap();
        assert!(reopened.submit_signed_submission(source,&signed,|_|{calls.set(calls.get()+1);Ok(json!({}))}).is_err());
        assert_eq!(calls.get(),1);
        assert!(bridge.inner.build_client("mainnet").unwrap().claim_signed_submission(source,&signed,None).is_err(),"wrong-network signature accepted");
        assert!(reopened.claim_signed_submission(WATCH_ADDR,&signed,None).is_err());
        let unknown=serde_json::from_str::<serde_json::Value>(&reopened.reconcile_signed_submission(source,&hash,None).unwrap()).unwrap();
        assert_eq!(unknown["state"],"uncertain");
        let confirmed=json!({"hash":hash,"ledger":123,"successful":true});
        assert!(reopened.reconcile_signed_submission(WATCH_ADDR,&hash,Some(&confirmed)).is_err());
        assert!(reopened.reconcile_signed_submission(source,&hash,Some(&json!({"hash":"00".repeat(32),"ledger":123,"successful":true}))).is_err());
        let row=serde_json::from_str::<serde_json::Value>(&reopened.reconcile_signed_submission(source,&hash,Some(&confirmed)).unwrap()).unwrap();
        assert_eq!(row["state"],"confirmed");assert_eq!(row["ledger"],123);
        // An older/not-found or contradictory ledger observation cannot undo
        // an already committed terminal inclusion.
        for candidate in [None,Some(json!({"hash":hash,"ledger":124,"successful":false}))]{
            let retained=serde_json::from_str::<serde_json::Value>(&reopened.reconcile_signed_submission(source,&hash,candidate.as_ref()).unwrap()).unwrap();
            assert_eq!(retained["state"],"confirmed");assert_eq!(retained["ledger"],123);
        }
        let archived:serde_json::Value=serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert!(archived[0].get("signed_xdr").is_none());
        assert_eq!(archived[0]["journal"]["envelope_archived"],true);
        assert_eq!(reopened.pending_activity_json().unwrap(),"[]");
        assert!(reopened.ensure_submission_clear(source).is_ok());
        assert!(reopened.submit_signed_submission(source,&signed,|_|panic!("duplicate POST")).is_err());
    }
    #[test]
    fn guarded_journal_rejects_retired_scope_without_post(){
        let (bridge,wallet,signed,hash)=journal_fixture();
        let client=bridge.inner.build_client("testnet").unwrap();
        let scope=bridge.inner.submission_scope("testnet",&wallet.name,&wallet.address).unwrap();
        bridge.inner.retire_reads().unwrap();
        let gate=|claim:&mut dyn FnMut()->Result<String,String>|bridge.inner.admit_submission_claim(&scope,claim);
        assert!(client.submit_signed_submission_guarded(&wallet.address,&signed,&gate,|_|panic!("retired scope POST")).is_err());
        assert!(client.submission_row_json(&wallet.address,&hash).is_err());
        let scope=bridge.inner.submission_scope("testnet",&wallet.name,&wallet.address).unwrap();
        let endpoint="https://journal-fixture.invalid";
        bridge.inner.network_nodes.lock().unwrap().add_custom_node("testnet",endpoint).unwrap();
        bridge.select_horizon_node("testnet".into(),endpoint.into()).unwrap();
        let gate=|claim:&mut dyn FnMut()->Result<String,String>|bridge.inner.admit_submission_claim(&scope,claim);
        assert!(client.submit_signed_submission_guarded(&wallet.address,&signed,&gate,|_|panic!("old node POST")).is_err());
        assert!(client.submission_row_json(&wallet.address,&hash).is_err());
        let scope=bridge.inner.submission_scope("testnet",&wallet.name,&wallet.address).unwrap();
        bridge.set_app_lock_enabled(true);bridge.lock_session();
        let gate=|claim:&mut dyn FnMut()->Result<String,String>|bridge.inner.admit_submission_claim(&scope,claim);
        assert!(client.submit_signed_submission_guarded(&wallet.address,&signed,&gate,|_|panic!("locked scope POST")).is_err());
        assert!(client.submission_row_json(&wallet.address,&hash).is_err());
    }
    #[test]
    fn fee_bump_journal_exact_outer_and_inner_confirmation(){
        let (bridge,wallet,signed,hash)=journal_fixture();
        let client=bridge.inner.build_client("testnet").unwrap();let source=&wallet.address;
        client.claim_signed_submission(source,&signed,None).unwrap();
        assert!(client.pending_activity_json().unwrap().contains(r#""fee_bump_eligible":false"#));
        client.reconcile_signed_submission(source,&hash,None).unwrap();
        let xdr=ops::build_fee_bump_envelope(&STANDARD.encode(&signed),source,3000).unwrap();
        let signed_outer=sign_transaction_xdr_with_passcode(&wallet,"testnet",xdr,"Synthetic-offline-journal-2026").unwrap();
        let outer=client.claim_signed_submission(source,&signed_outer,Some(&hash)).unwrap();
        assert_ne!(outer,hash);
        let rejected=json!({"hash":outer,"ledger":199,"successful":false});
        let row:serde_json::Value=serde_json::from_str(&client.reconcile_signed_submission(source,&hash,Some(&rejected)).unwrap()).unwrap();
        assert_eq!(row["state"],"uncertain");
        let included=json!({"hash":outer,"ledger":200,"successful":true,"inner_transaction":{"hash":hash}});
        client.reconcile_signed_submission(source,&outer,Some(&included)).unwrap();
        let journal:serde_json::Value=serde_json::from_str(&client.submission_journal_json().unwrap()).unwrap();
        assert_eq!(journal.as_array().unwrap().len(),2);
        assert!(journal.as_array().unwrap().iter().all(|r|r["state"]=="confirmed"&&r["ledger"]==200));
        let raw:serde_json::Value=serde_json::from_str(&fs::read_to_string(bridge.inner.home.join("pending-transactions.json")).unwrap()).unwrap();
        assert!(raw.as_array().unwrap().iter().all(|r|r.get("signed_xdr").is_none()));
        assert_eq!(client.pending_activity_json().unwrap(),"[]");
    }

    #[test]
    fn journal_persistence_failure_blocks_post_and_authoritative_inclusion_supersedes_weak_rejection(){
        let (bridge,wallet,signed,hash)=journal_fixture();
        let client=bridge.inner.build_client("testnet").unwrap();
        let path=bridge.inner.home.join("pending-transactions.json");
        fs::create_dir(&path).unwrap();
        let calls=std::cell::Cell::new(0usize);
        assert!(client.submit_signed_submission(&wallet.address,&signed,|_|{calls.set(1);Ok(json!({}))}).is_err());
        assert_eq!(calls.get(),0);
        fs::remove_dir(&path).unwrap();
        assert!(client.submit_signed_submission(&wallet.address,&signed,|_|{
            calls.set(1);
            Err(fresnica_client::SubmissionError::Rejected("Horizon rejected the transaction with HTTP 400: transaction=tx_bad_seq".into()))
        }).unwrap_err().contains("tx_bad_seq"));
        assert_eq!(calls.get(),1);
        let row=serde_json::from_str::<serde_json::Value>(&client.submission_row_json(&wallet.address,&hash).unwrap()).unwrap();
        assert_eq!(row["state"],"rejected");assert!(row["ledger"].is_null());
        let row=serde_json::from_str::<serde_json::Value>(&client.reconcile_signed_submission(&wallet.address,&hash,Some(&json!({"hash":hash,"ledger":123,"successful":true}))).unwrap()).unwrap();
        assert_eq!(row["state"],"confirmed");assert_eq!(row["ledger"],123);
    }
    #[test]
    fn hidden_journal_scope_and_concurrent_submit_guard(){
        let (bridge,wallet,signed,hash)=journal_fixture();let source=&wallet.address;
        let client=bridge.inner.build_client("testnet").unwrap();
        let active=bridge.inner.begin_submit(&wallet.name,Some(source)).unwrap();
        assert!(bridge.inner.begin_submit(&wallet.name,Some(source)).is_err());
        assert!(bridge.inner.ensure_prepare_write_clear(&client,source).is_err());
        drop(active);
        client.claim_signed_submission(source,&signed,None).unwrap();
        assert!(client.validate_submission_intent(source,&signed).is_err());
        assert!(bridge.set_wallet_hidden_for_account("testnet".into(),wallet.name.clone(),source.clone(),true).is_err());
        bridge.add_watch_wallet("testnet".into(),"VisibleFixture".into(),CONTACT_ADDR.into()).unwrap();
        assert!(bridge.set_wallet_hidden_for_account("testnet".into(),wallet.name.clone(),WATCH_ADDR.into(),true).is_err());
        bridge.set_wallet_hidden_for_account("testnet".into(),wallet.name.clone(),source.clone(),true).unwrap();
        assert!(bridge.inner.begin_ledger_read("testnet",&wallet.name,"balances").is_err());
        let lease=bridge.inner.begin_ledger_read("testnet",&wallet.name,&format!("submission:{hash}")).unwrap();
        {
            let reads=bridge.inner.ledger_reads.lock().unwrap();assert!(bridge.inner.validate_ledger_lease(&reads,&lease).is_ok());
        }
        bridge.inner.retire_reads().unwrap();
        let reads=bridge.inner.ledger_reads.lock().unwrap();assert!(bridge.inner.validate_ledger_lease(&reads,&lease).is_err());
    }

    #[test]
    fn fee_bump_quotes_total_replacement_bid_with_caps() {
        assert_eq!(fee_bump_bid(100, 1, 100), Some(2_000));
        assert_eq!(fee_bump_bid(203, 2, 100), Some(3_045));
        assert_eq!(fee_bump_bid(100, 1, 3_000), Some(6_000));
        assert_eq!(fee_bump_bid(100, 0, 100), None);
        assert_eq!(fee_bump_bid(u32::MAX, 1, 100), None);
    }

    struct MockFeeBumpLedger {
        confirmed: bool,
        calls: std::cell::Cell<usize>,
        reply: Result<serde_json::Value, fresnica_client::SubmissionError>,
    }

    impl FeeBumpGateway for &MockFeeBumpLedger {
        fn transaction_exists(&self, _: &str) -> Result<bool, String> { Ok(self.confirmed) }
        fn fee_account(&self, source: &str) -> Result<serde_json::Value, String> {
            Ok(json!({
                "account_id": source, "sequence": "9", "subentry_count": 0,
                "num_sponsoring": 0, "num_sponsored": 0,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "signers": [{ "key": source, "weight": 1, "type": "ed25519_public_key" }],
                "balances": [{ "asset_type": "native", "balance": "10", "selling_liabilities": "0" }],
            }))
        }
        fn ledger_parameters(&self) -> Result<fresnica_client::horizon_gateway::LedgerParameters, String> {
            Ok(fresnica_client::horizon_gateway::LedgerParameters {
                base_fee_in_stroops: 100, base_reserve_in_stroops: 5_000_000,
            })
        }
        fn submit_fee_bump(&self, _: &str) -> Result<serde_json::Value, fresnica_client::SubmissionError> {
            self.calls.set(self.calls.get() + 1);
            self.reply.clone()
        }
    }

    #[test]
    fn fee_bump_signed_journal_scope_review_cancel_and_uncertain_send() {
        let bridge = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let passcode = "Synthetic-offline-2026";
        let secret = stellar_strkey::ed25519::PrivateKey([37; 32]);
        let wallet = import_secret_record("FeeFixture", "testnet", &stellar_strkey::Unredacted(&secret).to_string(), passcode).unwrap();
        let source = &wallet.address;
        WalletStorage::new(&bridge.inner.home).unwrap().save(&wallet, false).unwrap();
        let client = bridge.inner.build_client("testnet").unwrap();
        let network = client.network();
        let horizon = client.network_profile().horizon_url();
        let envelope = build_single_operation_envelope(
            source,
            stellar_xdr::OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
                bump_to: stellar_xdr::SequenceNumber(11),
            }),
            9, 100, None,
        ).unwrap();
        let unsigned = envelope.to_xdr(Limits::none()).unwrap();
        let hash = client.fee_bump_transaction_hash(&envelope).unwrap();
        client.remember_uncertain_custom_submission(source, &unsigned).unwrap();
        assert!(client.pending_fee_bump(source, &hash).is_err(), "unsigned entries are ineligible");
        assert!(client.pending_activity_json().unwrap().contains(r#""fee_bump_eligible":false"#));
        let wrong_network = sign_transaction_xdr_with_passcode(&wallet, "mainnet", unsigned.clone(), passcode).unwrap();
        client.remember_uncertain_custom_submission(source, &wrong_network).unwrap();
        assert!(client.pending_fee_bump(source, &hash).is_err(), "signer signatures are network-bound");
        let signed = sign_transaction_xdr_with_passcode(&wallet, network, unsigned, passcode).unwrap();
        client.remember_uncertain_custom_submission(source, &signed).unwrap();
        let candidate = client.pending_fee_bump(source, &hash).unwrap();
        assert_eq!(candidate.signed_xdr, STANDARD.encode(&signed));
        assert!(client.pending_fee_bump(WATCH_ADDR, &hash).is_err());
        let mainnet = bridge.inner.build_client("mainnet").unwrap();
        assert!(mainnet.pending_fee_bump(source, &hash).is_err());
        let activity = client.pending_activity_json().unwrap();
        assert!(activity.contains(r#""fee_bump_eligible":true"#));
        assert!(!activity.contains("signed_xdr"));
        assert!(!activity.contains(&candidate.signed_xdr));
        let xdr = ops::build_fee_bump_envelope(&candidate.signed_xdr, source, 2_000).unwrap();
        let review = Arc::new(FeeBumpReview {
            network: network.to_owned(), wallet_name: wallet.name.clone(), source: source.clone(),
            original_hash: hash.clone(), horizon: horizon.to_owned(), fee_stroops: 2000, unsigned_xdr: xdr,
            expires_at: candidate.expires_at_unix_seconds,
            deadline: std::time::Instant::now() + std::time::Duration::from_secs(60),
        });
        let insert = || {
            let id = bridge.inner.next_prep_id("feebump-review");
            bridge.inner.fee_bump_reviews.lock().unwrap().insert(id.clone(), review.clone());
            id
        };
        let uncertain = MockFeeBumpLedger {
            confirmed: false, calls: std::cell::Cell::new(0),
            reply: Err(fresnica_client::SubmissionError::Uncertain("offline dummy".into())),
        };
        let run = |ledger: &MockFeeBumpLedger, source: &str, id: &str| submit_fee_bump_review(
            &bridge.inner, network, &wallet.name, source, id, |_| ledger,
            |r, bytes| sign_transaction_xdr_with_passcode(r, network, bytes, passcode),
        );

        let cancelled = insert();
        assert!(bridge.discard_fee_bump(cancelled.clone()).unwrap());
        assert!(run(&uncertain, source, &cancelled).is_err());
        let id = insert();
        assert!(run(&uncertain, WATCH_ADDR, &id).is_err());
        let already_confirmed = MockFeeBumpLedger {
            confirmed: true, calls: std::cell::Cell::new(0), reply: Ok(json!({})),
        };
        assert!(run(&already_confirmed, source, &id).is_err());
        assert_eq!(already_confirmed.calls.get(), 0);
        assert_eq!(uncertain.calls.get(), 0);

        let declined = MockFeeBumpLedger {
            confirmed: false, calls: std::cell::Cell::new(0),
            reply: Err(fresnica_client::SubmissionError::Rejected(
                "Horizon rejected the transaction with HTTP 400: transaction=tx_insufficient_fee".into(),
            )),
        };
        assert_eq!(run(&declined, source, &id).unwrap_err(), "fee-bump-fee-unavailable");
        assert_eq!(declined.calls.get(), 1);
        assert!(client.pending_fee_bump(source, &hash).is_ok());
        let id = bridge.inner.next_prep_id("feebump-review");
        let xdr=ops::build_fee_bump_envelope(&candidate.signed_xdr,source,3000).unwrap();
        let outer=fresnica_client::parse_transaction_xdr(&xdr).unwrap();
        let outer_hash=client.fee_bump_transaction_hash(&outer).unwrap();
        bridge.inner.fee_bump_reviews.lock().unwrap().insert(id.clone(),Arc::new(FeeBumpReview{fee_stroops:3000,unsigned_xdr:xdr,..(*review).clone()}));
        assert_eq!(run(&uncertain, source, &id).unwrap_err(), format!("fee-bump-status-unknown {outer_hash}"));
        assert_eq!(uncertain.calls.get(), 1);
        assert!(run(&uncertain, source, &id).is_err());
        assert_eq!(uncertain.calls.get(), 1, "never retry a possibly dispatched envelope");
        assert!(client.pending_fee_bump(source, &hash).is_err());
        assert!(client.pending_activity_json().unwrap().contains(r#""fee_bump_in_flight":true"#));
    }

    #[test]
    fn mnemonic_draft_never_saves_until_explicit_commit_with_matching_scope() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let draft = |name: &str| -> serde_json::Value {
            serde_json::from_str(&b.begin_mnemonic_wallet_draft(
                "testnet".to_owned(), name.to_owned(), "test-passphrase".to_owned(), 24, "test-passphrase".to_owned(), true
            ).unwrap()).unwrap()
        };
        let first = draft("Discarded");
        let id = first["draftId"].as_str().unwrap().to_owned();
        assert_eq!(b.list_wallets("testnet".to_owned()).unwrap(), "[]");
        assert!(b.discard_mnemonic_wallet_draft(id.clone()).unwrap());
        assert!(b.save_mnemonic_wallet_draft(id, "testnet".to_owned(), "null".to_owned()).is_err());
        let d = draft("Retained");
        let id = d["draftId"].as_str().unwrap().to_owned();
        assert!(b.save_mnemonic_wallet_draft(id.clone(), "mainnet".to_owned(), "null".to_owned()).is_err());
        assert!(b.save_mnemonic_wallet_draft(id.clone(), "testnet".to_owned(), "[]".to_owned()).is_err());
        assert_eq!(b.list_wallets("testnet".to_owned()).unwrap(), "[]");
        let words: Vec<_> = d["phrase"].as_str().unwrap().split_whitespace().collect();
        let proof = json!([(0, words[0]), (10, words[10]), (23, words[23])]).to_string();
        let saved: serde_json::Value = serde_json::from_str(
            &b.save_mnemonic_wallet_draft(id.clone(), "testnet".to_owned(), proof).unwrap()
        ).unwrap();
        assert_eq!(saved["backupPending"], false);
        assert!(b.save_mnemonic_wallet_draft(id, "testnet".to_owned(), "null".to_owned()).is_err());
    }

    #[test]
    fn removal_guards_are_per_identity_across_networks_and_fail_closed() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        b.add_watch_wallet("mainnet".into(), "First".into(), WATCH_ADDR.into()).unwrap();
        b.add_watch_wallet("mainnet".into(), "Second".into(), CONTACT_ADDR.into()).unwrap();
        let path = b.inner.home.join("pending-transactions.json");
        let remove = || b.remove_wallet("mainnet".into(), "First".into(), WATCH_ADDR.into());
        let row = |submitted_at: &str| json!({
            "account": WATCH_ADDR, "network": "testnet", "tx_hash": "11".repeat(32),
            "kind": "transaction", "submitted_at": submitted_at,
        });

        fs::write(&path, "broken").unwrap();
        assert_eq!(remove().unwrap_err(), "account-removal-state-unknown");
        fs::write(&path, json!([{ "account": WATCH_ADDR, "network": "testnet" }]).to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-removal-state-unknown");
        fs::write(&path, json!([row("invalid-clock-data")]).to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-removal-state-unknown");

        // Future metadata still counts as unresolved; it cannot age out by underflow.
        fs::write(&path, json!([row("2099-01-01T00:00:00Z")]).to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-delete-blocked-by-pending-submission");
        assert!(b.remove_wallet("mainnet".into(), "Second".into(), CONTACT_ADDR.into()).unwrap());

        fs::write(&path, json!([row("2000-01-01T00:00:00Z")]).to_string()).unwrap();
        assert_eq!(b.list_pending_transactions("testnet".into()).unwrap(), "[]");
        b.inner.active_submits.lock().unwrap().insert(WATCH_ADDR.into(), 1);
        assert_eq!(remove().unwrap_err(), "account-delete-blocked-by-pending-submission");
        b.inner.active_submits.lock().unwrap().clear();
        assert!(remove().unwrap());
    }

    #[test]
    fn removal_respects_signed_deadline_even_when_legacy_ttl_elapsed() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let passcode = "Synthetic-offline-2026";
        let secret = stellar_strkey::ed25519::PrivateKey([51; 32]);
        let wallet = import_secret_record(
            "FeeDeadlineFixture", "testnet", &stellar_strkey::Unredacted(&secret).to_string(), passcode,
        ).unwrap();
        WalletStorage::new(&b.inner.home).unwrap().save(&wallet, false).unwrap();
        let client = b.inner.build_client("testnet").unwrap();
        let path = b.inner.home.join("pending-transactions.json");
        let remove = || b.remove_wallet("mainnet".into(), wallet.name.clone(), wallet.address.clone());
        let include = |deadline: u64, fee_bump: bool| {
            let mut envelope = build_single_operation_envelope(
                &wallet.address,
                stellar_xdr::OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
                    bump_to: stellar_xdr::SequenceNumber(11),
                }),
                9, 100, None,
            ).unwrap();
            let TransactionEnvelope::Tx(ref mut inner) = envelope else { panic!("expected Classic v1"); };
            inner.tx.cond = stellar_xdr::Preconditions::Time(stellar_xdr::TimeBounds {
                min_time: stellar_xdr::TimePoint(0), max_time: stellar_xdr::TimePoint(deadline),
            });
            let signed = sign_transaction_xdr_with_passcode(
                &wallet, "testnet", envelope.to_xdr(Limits::none()).unwrap(), passcode,
            ).unwrap();
            fs::write(&path, "[]").unwrap();
            client.remember_uncertain_custom_submission(&wallet.address, &signed).unwrap();
            let mut rows: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            rows[0]["submitted_at"] = json!("2000-01-01T00:00:00Z");
            if fee_bump { rows[0]["fee_bump_hash"] = json!("22".repeat(32)); }
            fs::write(&path, rows.to_string()).unwrap();
            rows
        };

        let now = policy::now_unix_secs() as u64;
        let mut future = include(now + 600, false);
        assert_ne!(b.list_pending_transactions("testnet".into()).unwrap(), "[]");
        assert_eq!(remove().unwrap_err(), "account-delete-blocked-by-pending-submission");
        future[0]["fee_bump_hash"] = json!("22".repeat(32));
        fs::write(&path, future.to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-delete-blocked-by-pending-submission");
        future[0]["expires_at_unix_seconds"] = json!(now - 60);
        fs::write(&path, future.to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-removal-state-unknown");

        let expired = include(now - 60, true);
        let mut corrupt = expired.clone();
        corrupt[0]["signed_xdr"] = json!("bad");
        fs::write(&path, corrupt.to_string()).unwrap();
        assert_eq!(remove().unwrap_err(), "account-removal-state-unknown");
        fs::write(&path, expired.to_string()).unwrap();
        assert_eq!(b.list_pending_transactions("testnet".into()).unwrap(), "[]");
        assert!(remove().unwrap());
    }

    #[test]
    fn unknown_legacy_mnemonic_is_not_assumed_to_be_backed_up() {
        let mut record = import_watch_record("fixture", "testnet", WATCH_ADDR).unwrap();
        assert!(!needs_backup(&record));
        record.wallet_type = "mnemonic".into();
        assert!(needs_backup(&record));
        store_backup_state(&mut record, false);
        assert!(needs_backup(&record));
        store_backup_state(&mut record, true);
        assert!(!needs_backup(&record));
    }

    #[test]
    fn bridge_wraps_fresnica_client_wallets_contacts_sep53_and_dapps() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        assert!(!b.persistent());
        assert!(b.sdk_version().contains("sdkApiVersion"));
        assert!(b.parse_account("BAD".to_owned()).is_err());

        let w_json = create_test_mnemonic_wallet(
            &b,
            "testnet".to_owned(),
            "MainWallet".to_owned(),
            "pass-123".to_owned(),
            24,
        )
        .unwrap();
        let w_val: serde_json::Value = serde_json::from_str(&w_json).unwrap();
        assert_eq!(w_val["wallet"]["name"], "MainWallet");
        assert_eq!(w_val["phrase"].as_str().unwrap().split_whitespace().count(), 24);

        assert!(
            b.verify_wallet_passcode(
                "testnet".to_owned(),
                "MainWallet".to_owned(),
                "pass-123".to_owned()
            )
            .unwrap()
        );
        assert!(
            !b.verify_wallet_passcode(
                "testnet".to_owned(),
                "MainWallet".to_owned(),
                "wrong".to_owned()
            )
            .unwrap()
        );

        let sig_json = b
            .sign_sep53_message(
                "testnet".to_owned(),
                "MainWallet".to_owned(),
                "pass-123".to_owned(),
                "hello fresnica".to_owned(),
            )
            .unwrap();
        assert!(sig_json.contains("signature"));

        b.add_watch_wallet(
            "testnet".to_owned(),
            "Watch".to_owned(),
            WATCH_ADDR.to_owned(),
        )
        .unwrap();
        let listed: Vec<serde_json::Value> =
            serde_json::from_str(&b.list_wallets("testnet".to_owned()).unwrap()).unwrap();
        assert_eq!(listed.len(), 2);

        b.add_contact(
            "Alice".to_owned(),
            CONTACT_ADDR.to_owned(),
            "memo-1".to_owned(),
        )
        .unwrap();
        let contacts: Vec<serde_json::Value> =
            serde_json::from_str(&b.list_contacts().unwrap()).unwrap();
        assert_eq!(contacts.len(), 1);
        assert!(b.remove_contact("Alice".to_owned()).unwrap());

        b.grant_dapp_origin(
            "testnet".to_owned(),
            "MainWallet".to_owned(),
            "https://app.stellar.org".to_owned(),
            "[\"getPublicKey\"]".to_owned(),
        )
        .unwrap();
        assert_eq!(b.remove_wallet("testnet".into(), "MainWallet".into(), w_val["wallet"]["address"].as_str().unwrap().into()).unwrap_err(), "account-delete-requires-verified-backup");
        b.finish_wallet_backup("MainWallet".to_owned(), w_val["wallet"]["address"].as_str().unwrap().to_owned()).unwrap();
        assert!(b.remove_wallet("testnet".into(), "MainWallet".into(), w_val["wallet"]["address"].as_str().unwrap().into()).unwrap());
        let grants: Vec<serde_json::Value> = serde_json::from_str(
            &b.list_dapp_grants("testnet".to_owned(), "MainWallet".to_owned())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(grants.len(), 0);
    }

    #[test]
    fn bridge_wallet_lifecycle_import_attach_detach_reveal_and_reprotect() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };

        let created: serde_json::Value = serde_json::from_str(
            &create_test_mnemonic_wallet(
                &b,
                "testnet".to_owned(),
                "Src".to_owned(),
                "init-1234".to_owned(),
                24,
            )
            .unwrap(),
        )
        .unwrap();
        let addr = created["wallet"]["address"].as_str().unwrap().to_owned();
        let phrase = created["phrase"].as_str().unwrap().to_owned();
        assert!(b.finish_wallet_backup("Src".to_owned(), addr.clone()).unwrap());

        // Duplicate protected address under another name must be rejected
        assert_eq!(
            b.import_mnemonic_wallet(
                "testnet".to_owned(),
                "Restored".to_owned(),
                phrase.clone(),
                "init-1234".to_owned(), String::new(), false,
            )
            .unwrap_err(),
            "duplicate-account-identity"
        );

        let revealed: serde_json::Value = serde_json::from_str(
            &b.reveal_wallet_backup("testnet".to_owned(), "Src".to_owned(), "init-1234".to_owned())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(revealed["kind"], "mnemonic");
        assert_eq!(revealed["mnemonic"], phrase);

        assert!(
            b.reprotect_wallet_passcode(
                "testnet".to_owned(),
                "Src".to_owned(),
                "init-1234".to_owned(),
                "pass-b222".to_owned(), "pass-b222".to_owned(), true,
            )
            .unwrap()
        );
        assert!(
            !b.verify_wallet_passcode("testnet".to_owned(), "Src".to_owned(), "init-1234".to_owned())
                .unwrap()
        );
        assert!(
            b.verify_wallet_passcode("testnet".to_owned(), "Src".to_owned(), "pass-b222".to_owned())
                .unwrap()
        );

        // Preserve identity metadata (label) across detach & re-attach
        b.rename_wallet("Src".to_owned(), "Primary Label".to_owned()).unwrap();
        let detached: serde_json::Value = serde_json::from_str(
            &b.detach_wallet_signer("testnet".to_owned(), "Src".to_owned(), "pass-b222".to_owned())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(detached["protected"].as_bool().unwrap(), false);
        assert_eq!(detached["label"].as_str().unwrap(), "Primary Label");

        let reattached: serde_json::Value = serde_json::from_str(
            &b.attach_wallet_mnemonic(
                "testnet".to_owned(),
                "Src".to_owned(),
                phrase,
                "pass-b222".to_owned(), "pass-b222".to_owned(), true,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(reattached["protected"].as_bool().unwrap(), true);
        assert_eq!(reattached["label"].as_str().unwrap(), "Primary Label");
    }

    #[test]
    fn bridge_hd_derivation_and_network_config_gate() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };

        let created: serde_json::Value = serde_json::from_str(
            &create_test_mnemonic_wallet(
                &b,
                "testnet".to_owned(),
                "Root".to_owned(),
                "hd-pass-1".to_owned(),
                24,
            )
            .unwrap(),
        )
        .unwrap();
        let root_addr = created["wallet"]["address"].as_str().unwrap().to_owned();
        // Unverified backup source must be rejected for HD derivation
        assert_eq!(
            b.derive_hd_wallet(
                "testnet".to_owned(),
                "Root".to_owned(),
                "Root-HD1".to_owned(),
                1,
                "hd-pass-1".to_owned(),
            )
            .unwrap_err(),
            "hd-source-not-eligible"
        );
        assert!(b.finish_wallet_backup("Root".to_owned(), root_addr.clone()).unwrap());

        let hd1: serde_json::Value = serde_json::from_str(
            &b.derive_hd_wallet(
                "testnet".to_owned(),
                "Root".to_owned(),
                "Root-HD1".to_owned(),
                1,
                "hd-pass-1".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_ne!(hd1["address"].as_str().unwrap(), root_addr);
        assert_eq!(hd1["protected"].as_bool().unwrap(), true);

        let cfg0: serde_json::Value =
            serde_json::from_str(&b.get_network_config("mainnet".to_owned()).unwrap()).unwrap();
        assert_eq!(cfg0["mainnetWriteEnabled"].as_bool().unwrap(), true);
        assert!(!b.set_mainnet_write_enabled(false).unwrap());
        assert!(b.set_mainnet_write_enabled(true).unwrap());

        assert!(b
            .set_custom_endpoints("testnet".to_owned(), "http://insecure.local".to_owned(), "".to_owned())
            .is_err());
        let custom_cfg: serde_json::Value = serde_json::from_str(
            &b.set_custom_endpoints(
                "testnet".to_owned(),
                "https://horizon-testnet.example.org/".to_owned(),
                "".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            custom_cfg["customHorizonUrl"].as_str().unwrap(),
            "https://horizon-testnet.example.org"
        );
    }

    #[test]
    fn bridge_system_auth_enrollment_and_sep53_signing() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };

        create_test_mnemonic_wallet(
            &b,
            "testnet".to_owned(),
            "BioWallet".to_owned(),
            "bio-pass-1".to_owned(),
            24,
        )
        .unwrap();

        let enrolled: serde_json::Value = serde_json::from_str(
            &b.prepare_system_auth_key(
                "testnet".to_owned(),
                "BioWallet".to_owned(),
                "bio-pass-1".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        let unlock_b64 = enrolled["unlockKeyB64"].as_str().unwrap().to_owned();
        assert!(enrolled["slotId"].as_str().unwrap().contains(':'));

        let sig: serde_json::Value = serde_json::from_str(
            &b.sign_sep53_with_system_auth_key(
                "testnet".to_owned(),
                "BioWallet".to_owned(),
                unlock_b64,
                "biometric challenge".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(sig["signature"].as_str().unwrap().len() > 20);

        let wrong_key = STANDARD.encode([0u8; 32]);
        assert!(b
            .sign_sep53_with_system_auth_key(
                "testnet".to_owned(),
                "BioWallet".to_owned(),
                wrong_key,
                "biometric challenge".to_owned(),
            )
            .is_err());
        assert!(b
            .sign_sep53_with_system_auth_key(
                "testnet".to_owned(),
                "BioWallet".to_owned(),
                "AA==".to_owned(),
                "biometric challenge".to_owned(),
            )
            .is_err());
    }

    #[test]
    fn bridge_system_auth_external_xdr_and_reprotect_preservation() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };

        let created: serde_json::Value = serde_json::from_str(
            &create_test_mnemonic_wallet(
                &b,
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                "old-pass-1".to_owned(),
                24,
            )
            .unwrap(),
        )
        .unwrap();
        let addr = created["wallet"]["address"].as_str().unwrap().to_owned();

        let enrolled1: serde_json::Value = serde_json::from_str(
            &b.prepare_system_auth_key(
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                "old-pass-1".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        let key1 = enrolled1["unlockKeyB64"].as_str().unwrap().to_owned();

        // Build a minimal unsigned claim-balance TransactionEnvelope XDR
        let balance_id = "00000000".to_owned() + &"11".repeat(32);
        let body = ops::build_claim_balance_operation(&balance_id).unwrap();
        let env = build_single_operation_envelope(&addr, body, 1, 100, None).unwrap();
        let tx_xdr_b64 = STANDARD.encode(env.to_xdr(Limits::none()).unwrap());

        let signed1: serde_json::Value = serde_json::from_str(
            &b.sign_external_xdr_with_system_auth_key(
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                key1.clone(),
                tx_xdr_b64.clone(),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(signed1["signedXdr"].as_str().unwrap().len() > 40);

        assert!(b.finish_wallet_backup("BioTxWallet".to_owned(), addr.clone()).unwrap());
        // Reprotect wallet passcode -> old unlock key fails closed, re-enrolled key succeeds
        b.reprotect_wallet_passcode(
            "testnet".to_owned(),
            "BioTxWallet".to_owned(),
            "old-pass-1".to_owned(),
            "new-pass-2".to_owned(), "new-pass-2".to_owned(), true,
        )
        .unwrap();
        assert!(b
            .sign_external_xdr_with_system_auth_key(
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                key1,
                tx_xdr_b64.clone(),
            )
            .is_err());

        let enrolled2: serde_json::Value = serde_json::from_str(
            &b.prepare_system_auth_key(
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                "new-pass-2".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        let key2 = enrolled2["unlockKeyB64"].as_str().unwrap().to_owned();
        let signed2: serde_json::Value = serde_json::from_str(
            &b.sign_external_xdr_with_system_auth_key(
                "testnet".to_owned(),
                "BioTxWallet".to_owned(),
                key2,
                tx_xdr_b64,
            )
            .unwrap(),
        )
        .unwrap();
        assert!(signed2["signedXdr"].as_str().unwrap().len() > 40);
        assert!(is_local_signing_error("Unable to unlock wallet: invalid Fresnica passcode"));
        assert!(!is_local_signing_error("tx_insufficient_balance"));
    }

    #[test]
    fn send_default_requires_spendable_authorized_credit_and_fee(){
        let mut a=json!({"account_id":WATCH_ADDR,"subentry_count":1,"num_sponsoring":0,"num_sponsored":0,
            "balances":[{"asset_type":"native","balance":"1.5000100","selling_liabilities":"0"},
                {"asset_type":"credit_alphanum4","asset_code":"USD","asset_issuer":CONTACT_ADDR,"balance":"10","selling_liabilities":"2","is_authorized":true}]});
        assert_eq!(send_availability(&a,WATCH_ADDR,"XLM",5_000_000,100).unwrap(),(0,true));
        assert_eq!(send_fallback(&a,WATCH_ADDR,5_000_000,100),Some(format!("USD:{CONTACT_ADDR}")));
        assert_eq!(send_fallback(&a,WATCH_ADDR,5_000_000,101),None);
        a["balances"][1]["is_authorized"]=json!(false);
        assert_eq!(send_fallback(&a,WATCH_ADDR,5_000_000,100),None);
        a["balances"][1]["is_authorized"]=json!(true);
        a["balances"][1]["selling_liabilities"]=json!("10");
        assert_eq!(send_fallback(&a,WATCH_ADDR,5_000_000,100),None);
    }

    #[test]
    fn request_payer_requires_fee_capacity_exact_asset_and_authoritative_account(){
        let mut a=json!({"account_id":WATCH_ADDR,"subentry_count":1,"num_sponsoring":0,"num_sponsored":0,
            "balances":[{"asset_type":"native","balance":"2","selling_liabilities":"0"},
                {"asset_type":"credit_alphanum4","asset_code":"USD","asset_issuer":CONTACT_ADDR,"balance":"10","selling_liabilities":"2","is_authorized":true}]});
        let usd=format!("USD:{CONTACT_ADDR}");
        assert!(request_payer_eligible(&a,WATCH_ADDR,&usd,80_000_000,5_000_000,100).unwrap());
        assert!(!request_payer_eligible(&a,WATCH_ADDR,&usd,80_000_001,5_000_000,100).unwrap());
        assert!(!request_payer_eligible(&a,WATCH_ADDR,"XLM",5_000_000,5_000_000,100).unwrap());
        a["balances"][1]["is_authorized"]=json!(false);
        assert!(!request_payer_eligible(&a,WATCH_ADDR,&usd,1,5_000_000,100).unwrap());
        assert!(request_payer_eligible(&a,CONTACT_ADDR,"XLM",1,5_000_000,100).is_err());
        a["balances"][0]["selling_liabilities"]=json!("not-a-balance");
        assert!(request_payer_eligible(&a,WATCH_ADDR,"XLM",1,5_000_000,100).is_err());
    }

    #[test]
    fn dapp_grants_never_transfer_to_recreated_wallet_or_legacy(){
        let inner=Arc::new(BridgeInner::open(None).unwrap());let b=FresnicaBridge{inner};
        b.add_watch_wallet("testnet".into(),"GrantWallet".into(),WATCH_ADDR.into()).unwrap();
        b.inner.dapp_store.grant_dapp_origin("testnet","GrantWallet","https://legacy.example.org",vec!["getPublicKey".into()]).unwrap();
        b.inner.dapp_store.grant_dapp_origin_bound("testnet","GrantWallet",Some(CONTACT_ADDR),"https://old.example.org",vec!["getPublicKey".into()]).unwrap();
        assert_eq!(b.list_dapp_grants("testnet".into(),"GrantWallet".into()).unwrap(),"[]");
        b.grant_dapp_origin("testnet".into(),"GrantWallet".into(),"https://current.example.org".into(),"[\"getPublicKey\"]".into()).unwrap();
        let v:serde_json::Value=serde_json::from_str(&b.list_dapp_grants("testnet".into(),"GrantWallet".into()).unwrap()).unwrap();
        assert_eq!(v.as_array().unwrap().len(),1);assert_eq!(v[0]["walletAddress"],WATCH_ADDR);
        assert!(b.revoke_dapp_origin("testnet".into(),"GrantWallet".into(),"https://old.example.org".into()).unwrap());
    }

    #[test]
    fn persists_and_reads_dapp_icons_from_redb_without_network() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        let url = "https://cdn.example.org/blend.png";
        assert_eq!(b.get_cached_dapp_icon(url.to_owned()).unwrap(), "");

        let key = dapp_icon_v2_key(url);
        let sample_uri = "data:image/png;base64,iVBORw0KGgo=";
        b.inner
            .dapp_store
            .set_cache(
                &key,
                &json!({ "uri": sample_uri, "url": url, "savedAt": 1700000000000u64 }).to_string(),
            )
            .unwrap();

        assert_eq!(b.get_cached_dapp_icon(url.to_owned()).unwrap(), sample_uri);
        let batch: serde_json::Value = serde_json::from_str(
            &b.get_cached_dapp_icons(json!([url, "https://cdn.example.org/missing.png"]).to_string())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(batch[url].as_str(), Some(sample_uri));
        assert!(batch.get("https://cdn.example.org/missing.png").is_none());
    }

    #[test]
    fn classic_wallets_shared_across_networks_and_rename_hide() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };

        create_test_mnemonic_wallet(
            &b,
            "mainnet".to_owned(),
            "Primary".to_owned(),
            "pass-shared-123".to_owned(),
            24,
        )
        .unwrap();

        let mainnet_list: Vec<serde_json::Value> =
            serde_json::from_str(&b.list_wallets("mainnet".to_owned()).unwrap()).unwrap();
        let testnet_list: Vec<serde_json::Value> =
            serde_json::from_str(&b.list_wallets("testnet".to_owned()).unwrap()).unwrap();
        assert_eq!(mainnet_list.len(), 1);
        assert_eq!(testnet_list.len(), 1);
        assert_eq!(mainnet_list[0]["address"], testnet_list[0]["address"]);
        assert_eq!(testnet_list[0]["network"].as_str().unwrap(), "testnet");

        // Signing / verification works across both networks
        assert!(b
            .verify_wallet_passcode("testnet".to_owned(), "Primary".to_owned(), "pass-shared-123".to_owned())
            .unwrap());

        // Rename & hide persist across networks
        let renamed: serde_json::Value = serde_json::from_str(
            &b.rename_wallet("Primary".to_owned(), "Daily Spending".to_owned()).unwrap(),
        )
        .unwrap();
        assert_eq!(renamed["label"].as_str().unwrap(), "Daily Spending");
        // New authoritative guard prevents hiding the final visible account.
        assert!(b.set_wallet_hidden("Primary".into(),true).is_err());
        b.add_watch_wallet("mainnet".into(),"ZZ Visible".into(),CONTACT_ADDR.into()).unwrap();
        assert_eq!(b.set_wallet_hidden("Primary".to_owned(), true).unwrap_err(), "account-hide-requires-verified-backup");
        b.finish_wallet_backup("Primary".to_owned(), mainnet_list[0]["address"].as_str().unwrap().to_owned()).unwrap();
        let hidden: serde_json::Value = serde_json::from_str(
            &b.set_wallet_hidden("Primary".to_owned(), true).unwrap(),
        )
        .unwrap();
        assert_eq!(hidden["hidden"].as_bool().unwrap(), true);

        let testnet_after: Vec<serde_json::Value> =
            serde_json::from_str(&b.list_wallets("testnet".to_owned()).unwrap()).unwrap();
        let primary=testnet_after.iter().find(|row|row["name"]=="Primary").unwrap();
        assert_eq!(primary["label"].as_str().unwrap(), "Daily Spending");
        assert_eq!(primary["hidden"].as_bool().unwrap(), true);

        // Contact update
        b.add_contact("Alice".to_owned(), WATCH_ADDR.to_owned(), "hello".to_owned()).unwrap();
        let updated: serde_json::Value = serde_json::from_str(
            &b.update_contact(
                "Alice".to_owned(),
                "Alice Work".to_owned(),
                WATCH_ADDR.to_owned(),
                "42".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(updated["name"].as_str().unwrap(), "Alice Work");
        assert_eq!(updated["memo"].as_str().unwrap(), "42");
    }

    #[test]
    fn horizon_nodes_validation_and_lifecycle() {
        assert_eq!(
            ops::normalize_horizon_endpoint("https://Horizon.Stellar.org///").unwrap(),
            "https://horizon.stellar.org"
        );
        assert!(ops::normalize_horizon_endpoint("http://horizon.stellar.org").is_err());
        assert!(ops::normalize_horizon_endpoint("https://user:pass@horizon.stellar.org").is_err());
        assert!(ops::normalize_horizon_endpoint("https://horizon.stellar.org?foo=1").is_err());
        assert!(ops::normalize_horizon_endpoint("https://horizon.stellar.org#frag").is_err());
        assert!(ops::normalize_horizon_endpoint("https://localhost").is_err());

        let mut cfg = ops::NetworkNodesConfig::default();
        assert!(cfg.add_custom_node("mainnet", ops::DEFAULT_MAINNET_HORIZON).is_err());
        let added = cfg.add_custom_node("mainnet", "https://h1.example.org/").unwrap();
        assert_eq!(added, "https://h1.example.org");
        assert_eq!(cfg.add_custom_node("mainnet", "https://h1.example.org").unwrap_err(), "duplicate-node");
        assert_eq!(cfg.remove_custom_node("mainnet", ops::DEFAULT_MAINNET_HORIZON).unwrap_err(), "built-in-node");
        cfg.select_node("mainnet", &added).unwrap();
        assert_eq!(cfg.active_horizon("mainnet").unwrap(), "https://h1.example.org");
        cfg.remove_custom_node("mainnet", &added).unwrap();
        assert_eq!(cfg.active_horizon("mainnet").unwrap(), ops::DEFAULT_MAINNET_HORIZON);
    }

    #[test]
    fn horizon_custom_edit_preserves_order_network_and_active_node() {
        let mut nodes = ops::NetworkNodesConfig::default();
        let first = nodes.add_custom_node("mainnet", "https://first.example.org").unwrap();
        let active = nodes.add_custom_node("mainnet", "https://active.example.org").unwrap();
        let test = nodes.add_custom_node("testnet", "https://test.example.org").unwrap();
        nodes.select_node("mainnet", &active).unwrap();
        let before = nodes.mainnet_custom.clone();
        assert_eq!(
            nodes.replace_custom_node("mainnet", &active, "https://new.example.org").unwrap_err(),
            "selected-node-protected"
        );
        assert_eq!(
            nodes.replace_custom_node("mainnet", ops::DEFAULT_MAINNET_HORIZON, "https://new.example.org").unwrap_err(),
            "built-in-node"
        );
        assert_eq!(nodes.replace_custom_node("mainnet", &first, &active).unwrap_err(), "duplicate-node");
        assert_eq!(nodes.replace_custom_node("mainnet", &first, &first).unwrap_err(), "duplicate-node");
        assert_eq!(nodes.replace_custom_node("testnet", &first, &test).unwrap_err(), "unknown-node");
        assert!(nodes.replace_custom_node("mainnet", &first, "http://insecure.example.org").is_err());
        assert_eq!(nodes.mainnet_custom, before);

        let replacement = nodes.replace_custom_node("mainnet", &first, "https://new.example.org/").unwrap();
        assert_eq!(replacement, "https://new.example.org");
        assert_eq!(nodes.mainnet_custom, vec![replacement, active.clone()]);
        assert_eq!(nodes.active_horizon("mainnet").unwrap(), active);
        assert_eq!(nodes.testnet_custom, vec![test]);
    }

    #[test]
    fn payment_memo_user_fields_validation() {
        assert_eq!(PaymentMemo::from_user_fields("none", "ignored").unwrap(), PaymentMemo::None);
        assert_eq!(PaymentMemo::from_user_fields("text", "hi").unwrap(), PaymentMemo::Text("hi".to_owned()));
        assert!(PaymentMemo::from_user_fields("text", &"a".repeat(29)).is_err());
        assert_eq!(PaymentMemo::from_user_fields("id", "98765").unwrap(), PaymentMemo::Id(98765));
        assert!(PaymentMemo::from_user_fields("id", "abc").is_err());
        let hex64 = "01".repeat(32);
        assert!(matches!(PaymentMemo::from_user_fields("hash", &hex64).unwrap(), PaymentMemo::Hash(_)));
        assert!(matches!(PaymentMemo::from_user_fields("return", &hex64).unwrap(), PaymentMemo::Return(_)));
        assert!(PaymentMemo::from_user_fields("hash", "1234").is_err());
        assert!(PaymentMemo::from_user_fields("return", "zz".repeat(32).as_str()).is_err());
    }

    #[test]
    fn history_entry_matches_ref_mobile_schema() {
        let me = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
        let other = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";

        let dust_op = HistoryOperation {
            operation_id: Some("100".to_owned()),
            paging_token: Some("100".to_owned()),
            transaction_hash: Some("abc".to_owned()),
            created_at: Some("2026-01-01T00:00:00Z".to_owned()),
            source_account: Some(other.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::Payment {
                from: Some(other.to_owned()),
                to: Some(me.to_owned()),
                amount: Some("0.0000100".to_owned()),
                asset: Some(fresnica_client::HistoryAsset::Native),
            },
        };
        let dust_json = format_history_op(&dust_op, me);
        assert_eq!(dust_json["entry"]["kind"], "payment");
        assert_eq!(dust_json["entry"]["direction"], "incoming");
        assert_eq!(dust_json["entry"]["asset"]["kind"], "native");
        assert_eq!(dust_json["entry"]["amount"], "0.0000100");
        assert_eq!(dust_json["entry"]["successful"], true);

        let btc_op = HistoryOperation {
            operation_id: Some("101".to_owned()),
            paging_token: Some("101".to_owned()),
            transaction_hash: Some("def".to_owned()),
            created_at: Some("2026-01-01T00:01:00Z".to_owned()),
            source_account: Some(other.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::Payment {
                from: Some(other.to_owned()),
                to: Some(me.to_owned()),
                amount: Some("0.0005000".to_owned()),
                asset: Some(fresnica_client::HistoryAsset::Issued {
                    code: "BTC".to_owned(),
                    issuer: other.to_owned(),
                }),
            },
        };
        let btc_json = format_history_op(&btc_op, me);
        assert_eq!(btc_json["entry"]["kind"], "payment");
        assert_eq!(btc_json["entry"]["asset"]["kind"], "credit");
        assert_eq!(btc_json["entry"]["asset"]["code"], "BTC");
        assert_eq!(btc_json["entry"]["direction"], "incoming");

        let out_op = HistoryOperation {
            operation_id: Some("102".to_owned()),
            paging_token: Some("102".to_owned()),
            transaction_hash: Some("ghi".to_owned()),
            created_at: Some("2026-01-01T00:02:00Z".to_owned()),
            source_account: Some(me.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::Payment {
                from: Some(me.to_owned()),
                to: Some(other.to_owned()),
                amount: Some("0.0500000".to_owned()),
                asset: Some(fresnica_client::HistoryAsset::Native),
            },
        };
        let out_json = format_history_op(&out_op, me);
        assert_eq!(out_json["entry"]["direction"], "outgoing");

        let ca_op = HistoryOperation {
            operation_id: Some("103".to_owned()),
            paging_token: Some("103".to_owned()),
            transaction_hash: Some("jkl".to_owned()),
            created_at: Some("2026-01-01T00:03:00Z".to_owned()),
            source_account: Some(other.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::CreateAccount {
                funder: Some(other.to_owned()),
                account: Some(me.to_owned()),
                starting_balance: Some("10.0000000".to_owned()),
            },
        };
        let ca_json = format_history_op(&ca_op, me);
        assert_eq!(ca_json["entry"]["kind"], "create-account");
        assert_eq!(ca_json["entry"]["startingBalance"], "10.0000000");

        let md_op = HistoryOperation {
            operation_id: Some("104".to_owned()),
            paging_token: Some("104".to_owned()),
            transaction_hash: Some("mno".to_owned()),
            created_at: Some("2026-01-01T00:04:00Z".to_owned()),
            source_account: Some(me.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::ManageData {
                name: Some("cfg".to_owned()),
            },
        };
        let md_json = format_history_op(&md_op, me);
        assert_eq!(md_json["entry"]["kind"], "maintenance");
        assert_eq!(md_json["entry"]["operationType"], "manage_data");
    }

    #[test]
    fn feebump_soroban_inspect_and_extended_history_variants() {
        use stellar_xdr::{
            FeeBumpTransaction, FeeBumpTransactionEnvelope, FeeBumpTransactionExt,
            FeeBumpTransactionInnerTx, Memo, MuxedAccount, Operation, OperationBody,
            Preconditions, SequenceNumber, Transaction, TransactionEnvelope, TransactionExt,
            TransactionV1Envelope, Uint256, VecM,
        };

        let me = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
        let other = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";

        // Test PathPayment, Claimable, Clawback, and Failed history mappings
        let pp = HistoryOperation {
            operation_id: Some("200".to_owned()),
            paging_token: Some("200".to_owned()),
            transaction_hash: Some("h1".to_owned()),
            created_at: Some("2026-01-02T00:00:00Z".to_owned()),
            source_account: Some(me.to_owned()),
            successful: Some(true),
            kind: HistoryOperationKind::PathPaymentStrictSend {
                from: Some(me.to_owned()),
                to: Some(me.to_owned()),
                amount: Some("10.0000000".to_owned()),
                asset: Some(fresnica_client::HistoryAsset::Issued {
                    code: "USDC".to_owned(),
                    issuer: other.to_owned(),
                }),
                source_amount: Some("100.0000000".to_owned()),
                source_asset: Some(fresnica_client::HistoryAsset::Native),
            },
        };
        let pp_json = format_history_op(&pp, me);
        assert_eq!(pp_json["entry"]["kind"], "path-payment");
        assert_eq!(pp_json["entry"]["direction"], "self");

        let failed = HistoryOperation {
            operation_id: Some("201".to_owned()),
            paging_token: Some("201".to_owned()),
            transaction_hash: Some("h2".to_owned()),
            created_at: Some("2026-01-02T00:01:00Z".to_owned()),
            source_account: Some(me.to_owned()),
            successful: Some(false),
            kind: HistoryOperationKind::Payment {
                from: Some(me.to_owned()),
                to: Some(other.to_owned()),
                amount: Some("5.0000000".to_owned()),
                asset: Some(fresnica_client::HistoryAsset::Native),
            },
        };
        assert_eq!(format_history_op(&failed, me)["entry"]["kind"], "failed");

        // Test FeeBump TransactionEnvelope inspection
        let inner_tx = Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([0u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(42),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: VecM::try_from(vec![Operation {
                source_account: None,
                body: OperationBody::BumpSequence(stellar_xdr::BumpSequenceOp {
                    bump_to: SequenceNumber(50),
                }),
            }])
            .unwrap(),
            ext: TransactionExt::V0,
        };
        let fb_env = TransactionEnvelope::TxFeeBump(FeeBumpTransactionEnvelope {
            tx: FeeBumpTransaction {
                fee_source: MuxedAccount::Ed25519(Uint256([1u8; 32])),
                fee: 500,
                inner_tx: FeeBumpTransactionInnerTx::Tx(TransactionV1Envelope {
                    tx: inner_tx,
                    signatures: VecM::default(),
                }),
                ext: FeeBumpTransactionExt::V0,
            },
            signatures: VecM::default(),
        });
        let b64 = STANDARD.encode(fb_env.to_xdr(Limits::none()).unwrap());
        let inspected = inspect_external_xdr(&b64, "testnet").unwrap();
        assert_eq!(inspected["isFeeBump"], true);
        assert_eq!(inspected["outerMaxFeeStroops"], 500);
        assert_eq!(inspected["innerFeeStroops"], 100);
        assert_eq!(inspected["sequence"], 42);
        assert_eq!(inspected["operationDetails"][0]["kind"], "BumpSequence");
    }

    #[test]
    fn bridge_contract_tokens_store_list_remove_and_validate() {
        let store = DappStore::open_in_memory().unwrap();
        let acct = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
        let cid = stellar_strkey::Contract([9u8; 32]).to_string().as_str().to_owned();
        let rec = crate::store::ContractTokenRecord {
            network_id: "stellar-testnet".to_owned(),
            account_address: acct.to_owned(),
            contract_id: cid.clone(),
            metadata: crate::store::ContractTokenMetadata {
                name: "Test Token".to_owned(),
                symbol: "TST".to_owned(),
                decimals: 7,
            },
            tracked_at: 10,
            attempted_at: 10,
            balance: Some(crate::store::ContractBalanceObservation {
                base_units: "50000000".to_owned(),
                ledger: 123,
                observed_at: 10,
            }),
            balance_unavailable: false,
        };
        store.upsert_contract_asset("testnet", &rec).unwrap();
        let list = store.list_contract_assets("testnet", acct).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].metadata.symbol, "TST");
        assert!(store.remove_contract_asset("testnet", acct, &cid).unwrap());
        assert!(store.list_contract_assets("testnet", acct).unwrap().is_empty());
        assert!(ops::default_soroban_rpc_url("testnet").starts_with("https://"));
        assert!(ops::default_soroban_rpc_url("mainnet").starts_with("https://"));
    }

    #[test]
    fn rust_session_lock_gate_blocks_signing_and_reveal() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        create_test_mnemonic_wallet(&b, "testnet".to_owned(), "LockW".to_owned(), "pass12345".to_owned(), 24)
            .unwrap();
        assert!(!b.is_session_locked());
        b.set_app_lock_enabled(true);
        assert!(b.lock_session());
        assert!(b.is_session_locked());
        assert!(b
            .reveal_wallet_backup("testnet".to_owned(), "LockW".to_owned(), "pass12345".to_owned())
            .unwrap_err()
            .starts_with("ERR_SESSION_LOCKED"));
        assert!(b
            .sign_sep53_message("testnet".to_owned(), "LockW".to_owned(), "pass12345".to_owned(), "hi".to_owned())
            .unwrap_err()
            .starts_with("ERR_SESSION_LOCKED"));
        assert!(!b
            .unlock_session_with_passcode("testnet".to_owned(), "LockW".to_owned(), "wrong".to_owned())
            .unwrap());
        assert!(b.is_session_locked());
        assert!(b
            .unlock_session_with_passcode("testnet".to_owned(), "LockW".to_owned(), "pass12345".to_owned())
            .unwrap());
        assert!(!b.is_session_locked());
        assert!(b
            .reveal_wallet_backup("testnet".to_owned(), "LockW".to_owned(), "pass12345".to_owned())
            .is_ok());
    }

    #[test]
    fn verify_app_passphrase_never_unlocks_session_and_reveal_includes_mnemonic_passphrase() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        let storage = WalletStorage::new(&b.inner.home).unwrap();
        let rec = import_mnemonic_record(
            "PassMnemonic",
            "testnet",
            phrase,
            "bip39-extra-pass",
            0,
            None,
            "strong-passphrase-123",
        )
        .unwrap();
        storage.save(&rec, false).unwrap();
        let revealed: serde_json::Value = serde_json::from_str(
            &b.reveal_wallet_backup(
                "testnet".to_owned(),
                "PassMnemonic".to_owned(),
                "strong-passphrase-123".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(revealed["kind"], "mnemonic");
        assert_eq!(revealed["mnemonicPassphrase"], "bip39-extra-pass");

        b.set_app_lock_enabled(true);
        b.lock_session();
        assert!(b.is_session_locked());
        assert!(!b.verify_app_passphrase("wrong-pass".to_owned()).unwrap());
        assert!(b.verify_app_passphrase("strong-passphrase-123".to_owned()).unwrap());
        // Critical invariant: read-only verification MUST NOT unlock the session lock gate.
        assert!(b.is_session_locked());
    }

    #[test]
    fn blind_sign_review_ticket_and_auth_entry_enforcement() {
        use stellar_xdr::{
            Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
            ScAddress, ScSymbol, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
            VecM, WriteXdr,
        };
        use sha2::{Digest, Sha256};

        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        create_test_mnemonic_wallet(&b, "testnet".to_owned(), "BSW".to_owned(), "pass12345".to_owned(), 24)
            .unwrap();
        let net_id: [u8; 32] = Sha256::digest(b"Test SDF Network ; September 2015").into();
        let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: Hash(net_id),
            nonce: 42,
            signature_expiration_ledger: 999_999,
            invocation: SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                    contract_address: ScAddress::Contract(stellar_xdr::ContractId(Hash([1u8; 32]))),
                    function_name: ScSymbol("transfer".try_into().unwrap()),
                    args: VecM::default(),
                }),
                sub_invocations: VecM::<SorobanAuthorizedInvocation>::default(),
            },
        });
        let entry_b64 = STANDARD.encode(pre.to_xdr(Limits::none()).unwrap());
        let rev_json: serde_json::Value = serde_json::from_str(
            &b.prepare_auth_entry_review("testnet".to_owned(), "BSW".to_owned(), entry_b64.clone(), "https://app.example".to_owned()).unwrap(),
        )
        .unwrap();
        let rev_id = rev_json["reviewId"].as_str().unwrap().to_owned();
        // Wrong ticket fails
        assert!(b
            .sign_reviewed_auth_entry("rev-bad".to_owned(), "testnet".to_owned(), "BSW".to_owned(), "pass12345".to_owned(), entry_b64.clone())
            .is_err());
        // Correct ticket succeeds once, replay fails
        let first_err = b
            .sign_reviewed_auth_entry(rev_id.clone(), "testnet".to_owned(), "BSW".to_owned(), "pass12345".to_owned(), entry_b64.clone())
            .unwrap_err();
        assert!(!first_err.starts_with("ERR_REVIEW_"), "unexpected review error: {first_err}");
        assert!(b
            .sign_reviewed_auth_entry(rev_id, "testnet".to_owned(), "BSW".to_owned(), "pass12345".to_owned(), entry_b64)
            .unwrap_err()
            .starts_with("ERR_REVIEW_REQUIRED"));
    }

    #[test]
    fn sep7_tx_uri_unsupported_and_fee_bump_envelope() {
        use stellar_xdr::{
            Memo, MuxedAccount, Operation, OperationBody, PaymentOp, Preconditions,
            SequenceNumber, Transaction, TransactionEnvelope, TransactionExt,
            TransactionV1Envelope, Uint256, VecM, WriteXdr,
        };
        let pk = stellar_strkey::ed25519::PublicKey::from_string(WATCH_ADDR).unwrap();
        let dst = stellar_strkey::ed25519::PublicKey::from_string(CONTACT_ADDR).unwrap();
        let env = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: Transaction {
                source_account: MuxedAccount::Ed25519(Uint256(pk.0)),
                fee: 100,
                seq_num: SequenceNumber(10),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: vec![Operation {
                    source_account: None,
                    body: OperationBody::Payment(PaymentOp {
                        destination: MuxedAccount::Ed25519(Uint256(dst.0)),
                        asset: stellar_xdr::Asset::Native,
                        amount: 10_000_000,
                    }),
                }]
                .try_into()
                .unwrap(),
                ext: TransactionExt::V0,
            },
            signatures: VecM::default(),
        });
        let raw = env.to_xdr(Limits::none()).unwrap();
        let b64 = STANDARD.encode(&raw);
        let uri = format!("web+stellar:tx?xdr={}", b64.replace('+', "%2B").replace('/', "%2F").replace('=', "%3D"));
        assert_eq!(parse_sep7_uri(&uri).unwrap_err(), "request-unsupported-sep7-tx");
        assert_eq!(parse_sep7_uri("web+stellar:tx").unwrap_err(), "request-unsupported-sep7-tx");
        assert_eq!(parse_sep7_uri(&format!("{uri}&callback=https://evil.example")).unwrap_err(), "request-unsupported-sep7-tx");
        assert_eq!(parse_sep7_uri(&format!("{uri}&xdr=duplicate")).unwrap_err(), "request-unsupported-sep7-tx");
        assert_eq!(parse_sep7_uri(&format!("{uri}#fragment")).unwrap_err(), "request-malformed-uri");

        // Fee-bump wrapper & sequence bump
        let fb_raw = ops::build_fee_bump_envelope(&b64, WATCH_ADDR, 5000).unwrap();
        let fb_info = inspect_external_xdr(&STANDARD.encode(&fb_raw), "testnet").unwrap();
        assert_eq!(fb_info["isFeeBump"], true);
        assert_eq!(fb_info["feeStroops"], 5000);
        assert_eq!(fb_info["innerFeeStroops"], 100);

        let bumped = ops::bump_envelope_sequence(&raw, 99).unwrap();
        let bumped_info = inspect_external_xdr(&STANDARD.encode(&bumped), "testnet").unwrap();
        assert_eq!(bumped_info["sequence"], 100);
    }

    #[test]
    fn wc_session_redb_persistence_and_swr_cache_read() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        let topic = "c".repeat(64);
        let sess = json!({
            "topic": topic,
            "peerName": "Test Dapp",
            "peerUrl": "https://dapp.example",
            "walletName": "W1",
            "walletAddress": WATCH_ADDR,
            "network": "testnet",
            "symKeyHex": "d".repeat(64),
            "createdAtMs": 1000,
            "expiresAtSecs": 1900000000
        })
        .to_string();
        b.wc_save_session(topic.clone(), sess).unwrap();
        let list: Vec<serde_json::Value> = serde_json::from_str(&b.wc_list_sessions().unwrap()).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["peerName"], "Test Dapp");
        assert!(b.wc_remove_session(topic).unwrap());
        assert_eq!(b.wc_list_sessions().unwrap(), "[]");

        // SWR synchronous cache read
        b.inner.dapp_store.set_cache("cache:testnet:W1:balances", r#"{"xlmBalance":"42"}"#).unwrap();
        let swr: serde_json::Value = serde_json::from_str(&b.get_cached_wallet_state("testnet".to_owned(), "W1".to_owned()).unwrap()).unwrap();
        assert!(swr["balances"].is_null());
        assert!(swr["cachedAtMs"].is_null());
    }

    #[test]
    fn persists_and_reads_token_icons_and_prefs_in_redb() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner };
        assert_eq!(b.get_app_prefs().unwrap(), "");
        b.set_app_prefs(r#"{"locale":"zh"}"#.to_owned()).unwrap();
        assert_eq!(b.get_app_prefs().unwrap(), r#"{"locale":"zh"}"#);

        let url = "https://example.com/usdc.png";
        let key = ops::token_icon_cache_key(url);
        assert!(b.get_cached_token_icon(url.to_owned()).unwrap().is_empty());
        b.inner
            .dapp_store
            .set_cache(&key, r#"{"uri":"data:image/png;base64,AA=="}"#)
            .unwrap();
        assert_eq!(
            b.get_cached_token_icon(url.to_owned()).unwrap(),
            "data:image/png;base64,AA=="
        );
    }

    #[test]
    fn inspects_manage_offer_cancellation_and_memo_type() {
        use stellar_xdr::{
            AccountId, AlphaNum4, Asset, AssetCode4, ManageSellOfferOp, Memo, MuxedAccount, Operation, OperationBody, PublicKey,
            Preconditions, Price, SequenceNumber, StringM, Transaction, TransactionEnvelope,
            TransactionExt, TransactionV1Envelope, Uint256, VecM, WriteXdr,
        };
        let tx = Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([2u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(77),
            cond: Preconditions::None,
            memo: Memo::Text(StringM::try_from(b"hi".to_vec()).unwrap()),
            operations: VecM::try_from(vec![Operation {
                source_account: None,
                body: OperationBody::ManageSellOffer(ManageSellOfferOp {
                    selling: Asset::Native,
                    buying: Asset::CreditAlphanum4(AlphaNum4 {
                        asset_code: AssetCode4(*b"USDC"),
                        issuer: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([3u8; 32]))),
                    }),
                    amount: 0,
                    price: Price { n: 1, d: 1 },
                    offer_id: 987654,
                }),
            }])
            .unwrap(),
            ext: TransactionExt::V0,
        };
        let env = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx,
            signatures: VecM::default(),
        });
        let b64 = STANDARD.encode(env.to_xdr(Limits::none()).unwrap());
        let inspected = inspect_external_xdr(&b64, "testnet").unwrap();
        assert_eq!(inspected["memoType"], "text");
        assert_eq!(inspected["operationDetails"][0]["isCancellation"], true);
        assert_eq!(inspected["operationDetails"][0]["offerId"], "987654");
    }

    #[test]
    fn batch2_mnemonic_options_watch_upgrade_detach_and_hd_guards() {
        let inner = Arc::new(BridgeInner::open(None).unwrap());
        let b = FresnicaBridge { inner: inner.clone() };
        let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        let pass = "batch2-rust-unified-pass";

        // Contract C... watch-only rejected cleanly at vendor validate_record boundary
        assert!(b
            .add_watch_wallet(
                "mainnet".to_owned(),
                "ContractWatch".to_owned(),
                "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4".to_owned(),
            )
            .is_err());

        // Mnemonic passphrase, index 0 vs 1, and language produce distinct Classic addresses
        let w0: serde_json::Value = serde_json::from_str(
            &b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "Opt0".to_owned(),
                phrase.to_owned(),
                String::new(),
                0,
                "english".to_owned(),
                pass.to_owned(),
                pass.to_owned(),
                false,
            )
            .unwrap(),
        )
        .unwrap();
        let w1: serde_json::Value = serde_json::from_str(
            &b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                phrase.to_owned(),
                String::new(),
                1,
                "english".to_owned(),
                pass.to_owned(),
                pass.to_owned(),
                false,
            )
            .unwrap(),
        )
        .unwrap();
        let wp: serde_json::Value = serde_json::from_str(
            &b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "OptPass".to_owned(),
                phrase.to_owned(),
                "bip39-extra-salt".to_owned(),
                0,
                "english".to_owned(),
                pass.to_owned(),
                String::new(),
                false,
            )
            .unwrap(),
        )
        .unwrap();
        assert_ne!(w0["address"], w1["address"]);
        assert_ne!(w0["address"], wp["address"]);

        // Invalid derivation index > 0x7fff_ffff and unsupported language rejected
        assert_eq!(
            b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "BadIdx".to_owned(),
                phrase.to_owned(),
                String::new(),
                0x8000_0000,
                "english".to_owned(),
                pass.to_owned(),
                String::new(),
                false,
            )
            .unwrap_err(),
            "invalid-derivation-index"
        );
        assert_eq!(
            b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "BadLang".to_owned(),
                phrase.to_owned(),
                String::new(),
                0,
                "klingon".to_owned(),
                pass.to_owned(),
                String::new(),
                false,
            )
            .unwrap_err(),
            "invalid-mnemonic-language"
        );

        // Detach preserves label, clears dual-network dApp grants, enforces lock/slot/hidden/pending guards
        b.rename_wallet("Opt1".to_owned(), "KeepMyLabel".to_owned()).unwrap();
        b.inner
            .dapp_store
            .grant_dapp_origin_bound("mainnet", "Opt1", Some(w1["address"].as_str().unwrap()), "https://app.example", vec!["sign".to_owned()])
            .unwrap();
        b.inner
            .dapp_store
            .grant_dapp_origin_bound("testnet", "Opt1", Some(w1["address"].as_str().unwrap()), "https://app.example", vec!["sign".to_owned()])
            .unwrap();

        let slot1 = b.system_auth_slot_id("testnet".to_owned(), "Opt1".to_owned()).unwrap();
        // Wrong slot rejected
        assert_eq!(
            b.detach_wallet_signer_checked(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                w1["address"].as_str().unwrap().to_owned(),
                "wrong-slot".to_owned(),
                pass.to_owned(),
            )
            .unwrap_err(),
            "watch-only-conversion-retired"
        );
        // Hidden wallet rejected for detach
        b.set_wallet_hidden("Opt1".to_owned(), true).unwrap();
        assert_eq!(
            b.detach_wallet_signer_checked(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                w1["address"].as_str().unwrap().to_owned(),
                slot1.clone(),
                pass.to_owned(),
            )
            .unwrap_err(),
            "watch-only-conversion-unavailable"
        );
        b.set_wallet_hidden("Opt1".to_owned(), false).unwrap();

        // Locked session rejected for detach
        b.set_app_lock_enabled(true);
        b.lock_session();
        assert!(b
            .detach_wallet_signer_checked(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                w1["address"].as_str().unwrap().to_owned(),
                slot1.clone(),
                pass.to_owned(),
            )
            .is_err());
        assert!(b.unlock_session_with_passcode("testnet".to_owned(), "Opt1".to_owned(), pass.to_owned()).unwrap());

        // Pending submission rejected for detach
        b.inner
            .active_submits
            .lock()
            .unwrap()
            .insert(w1["address"].as_str().unwrap().to_owned(), 1);
        assert_eq!(
            b.detach_wallet_signer_checked(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                w1["address"].as_str().unwrap().to_owned(),
                slot1.clone(),
                pass.to_owned(),
            )
            .unwrap_err(),
            "watch-only-conversion-pending"
        );
        b.inner
            .active_submits
            .lock()
            .unwrap()
            .remove(w1["address"].as_str().unwrap());

        let detached: serde_json::Value = serde_json::from_str(
            &b.detach_wallet_signer_checked(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                w1["address"].as_str().unwrap().to_owned(),
                slot1,
                pass.to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(detached["detached"], true);
        assert_eq!(detached["cleanupPending"], false);
        assert_eq!(detached["wallet"]["protected"], false);
        assert_eq!(detached["wallet"]["label"], "KeepMyLabel");
        assert!(b.list_dapp_grants("mainnet".to_owned(), "Opt1".to_owned()).unwrap() == "[]");
        assert!(b.list_dapp_grants("testnet".to_owned(), "Opt1".to_owned()).unwrap() == "[]");

        // Importing the same mnemonic with index 1 now atomically upgrades visible watch-only "Opt1" in place!
        let upgraded: serde_json::Value = serde_json::from_str(
            &b.import_mnemonic_wallet_with_options(
                "testnet".to_owned(),
                "DifferentName".to_owned(),
                phrase.to_owned(),
                String::new(),
                1,
                "english".to_owned(),
                pass.to_owned(),
                String::new(),
                false,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(upgraded["name"], "Opt1");
        assert_eq!(upgraded["label"], "KeepMyLabel");
        assert_eq!(upgraded["protected"], true);
        assert_eq!(upgraded["address"], w1["address"]);

        // Re-detach & attach with explicit index 1 and language (preserves KeepMyLabel)
        let slot1_new = b.system_auth_slot_id("testnet".to_owned(), "Opt1".to_owned()).unwrap();
        b.detach_wallet_signer_checked(
            "testnet".to_owned(),
            "Opt1".to_owned(),
            w1["address"].as_str().unwrap().to_owned(),
            slot1_new,
            pass.to_owned(),
        )
        .unwrap();
        let attached: serde_json::Value = serde_json::from_str(
            &b.attach_wallet_mnemonic_with_options(
                "testnet".to_owned(),
                "Opt1".to_owned(),
                phrase.to_owned(),
                String::new(),
                1,
                "english".to_owned(),
                pass.to_owned(),
                String::new(),
                false,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(attached["protected"], true);
        assert_eq!(attached["label"], "KeepMyLabel");

        // HD derive checked: index 0 valid, > 0x7fff_ffff rejected, wrong slot rejected
        let slot0 = b.system_auth_slot_id("testnet".to_owned(), "Opt0".to_owned()).unwrap();
        assert_eq!(
            b.derive_hd_wallet_checked(
                "testnet".to_owned(),
                "Opt0".to_owned(),
                w0["address"].as_str().unwrap().to_owned(),
                "bad-slot".to_owned(),
                "Child".to_owned(),
                2,
                pass.to_owned(),
            )
            .unwrap_err(),
            "hd-source-not-eligible"
        );
        assert_eq!(
            b.derive_hd_wallet_checked(
                "testnet".to_owned(),
                "Opt0".to_owned(),
                w0["address"].as_str().unwrap().to_owned(),
                slot0.clone(),
                "Child0".to_owned(),
                0x8000_0000,
                pass.to_owned(),
            )
            .unwrap_err(),
            "invalid-derivation-index"
        );
        // Deriving index 0 from Opt0 matches w0["address"] (duplicate protected rejected)
        assert_eq!(
            b.derive_hd_wallet_checked(
                "testnet".to_owned(),
                "Opt0".to_owned(),
                w0["address"].as_str().unwrap().to_owned(),
                slot0.clone(),
                "Dup0".to_owned(),
                0,
                pass.to_owned(),
            )
            .unwrap_err(),
            "duplicate-account-identity"
        );
        // Deriving index 2 succeeds
        let child2: serde_json::Value = serde_json::from_str(
            &b.derive_hd_wallet_checked(
                "testnet".to_owned(),
                "Opt0".to_owned(),
                w0["address"].as_str().unwrap().to_owned(),
                slot0,
                "Child2".to_owned(),
                2,
                pass.to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(child2["protected"], true);
        assert_ne!(child2["address"], w0["address"]);
        assert_ne!(child2["address"], w1["address"]);

        // Checked delete rejects wrong slot and succeeds with exact slot
        assert_eq!(
            b.remove_wallet_checked(
                "testnet".to_owned(),
                "Child2".to_owned(),
                child2["address"].as_str().unwrap().to_owned(),
                "wrong-slot".to_owned(),
            )
            .unwrap_err(),
            "account-removal-target-changed"
        );
        let slot_c2 = b.system_auth_slot_id("testnet".to_owned(), "Child2".to_owned()).unwrap();
        let removed: serde_json::Value = serde_json::from_str(
            &b.remove_wallet_checked(
                "testnet".to_owned(),
                "Child2".to_owned(),
                child2["address"].as_str().unwrap().to_owned(),
                slot_c2,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(removed["deleted"], true);
        assert_eq!(removed["cleanupPending"], false);
    }

    #[test]
    fn batch2_r2_identity_uniqueness_hd_eligibility_and_backup_guards() {
        let b = FresnicaBridge { inner: Arc::new(BridgeInner::open(None).unwrap()) };
        let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        let pass = "batch2-r2-rust-guard-pass";
        let sec_str = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";

        // 1. Create watch-only wallet with NO custom label on mainnet
        let watch_json: serde_json::Value = serde_json::from_str(
            &b.add_watch_wallet("mainnet".to_owned(), "OrigWatch".to_owned(), WATCH_ADDR.to_owned()).unwrap(),
        ).unwrap();
        assert_eq!(watch_json["network"], "mainnet");

        // Duplicate watch-only rejected on BOTH networks
        assert_eq!(
            b.add_watch_wallet("mainnet".to_owned(), "DupWatch".to_owned(), WATCH_ADDR.to_owned()).unwrap_err(),
            "duplicate-account-identity"
        );
        assert_eq!(
            b.add_watch_wallet("testnet".to_owned(), "DupWatchTestnet".to_owned(), WATCH_ADDR.to_owned()).unwrap_err(),
            "duplicate-account-identity"
        );

        // Lock rejects watch-only add & rename
        b.inner.lock_gate.set_enabled(true);
        b.inner.lock_gate.lock();
        assert!(b.add_watch_wallet("mainnet".to_owned(), "LockedWatch".to_owned(), CONTACT_ADDR.to_owned()).is_err());
        assert!(b.rename_wallet_for_account("mainnet".to_owned(), "OrigWatch".to_owned(), WATCH_ADDR.to_owned(), "X".to_owned()).is_err());
        b.inner.lock_gate.unlock();
        b.inner.lock_gate.set_enabled(false);

        // Rename rejects wrong address & empty address; succeeds on testnet and returns network="testnet"
        assert_eq!(
            b.rename_wallet_for_account("mainnet".to_owned(), "OrigWatch".to_owned(), CONTACT_ADDR.to_owned(), "Bad".to_owned()).unwrap_err(),
            "account-rename-target-changed"
        );
        assert_eq!(
            b.rename_wallet_for_account("mainnet".to_owned(), "OrigWatch".to_owned(), "".to_owned(), "Bad".to_owned()).unwrap_err(),
            "account-rename-target-changed"
        );
        let ren: serde_json::Value = serde_json::from_str(
            &b.rename_wallet_for_account("testnet".to_owned(), "OrigWatch".to_owned(), WATCH_ADDR.to_owned(), "SharedLabel".to_owned()).unwrap(),
        ).unwrap();
        assert_eq!(ren["network"], "testnet");
        assert_eq!(ren["label"], "SharedLabel");

        // remove_wallet_checked rejects non-empty slot on watch-only
        assert_eq!(
            b.remove_wallet_checked("mainnet".to_owned(), "OrigWatch".to_owned(), WATCH_ADDR.to_owned(), "unexpected-slot".to_owned()).unwrap_err(),
            "account-removal-target-changed"
        );

        // 2. Import secret wallet on mainnet, then duplicate watch-only rejected
        let sec_w: serde_json::Value = serde_json::from_str(
            &b.import_secret_wallet("mainnet".to_owned(), "SecRoot".to_owned(), sec_str.to_owned(), pass.to_owned(), pass.to_owned(), false).unwrap(),
        ).unwrap();
        let sec_addr = sec_w["address"].as_str().unwrap().to_owned();
        let sec_slot = b.system_auth_slot_id("mainnet".to_owned(), "SecRoot".to_owned()).unwrap();
        assert_eq!(
            b.add_watch_wallet("mainnet".to_owned(), "DupSecWatch".to_owned(), sec_addr.clone()).unwrap_err(),
            "duplicate-account-identity"
        );

        // remove_wallet_checked rejects EMPTY slot on protected wallet
        assert_eq!(
            b.remove_wallet_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), "".to_owned()).unwrap_err(),
            "account-removal-target-changed"
        );
        // detach_wallet_signer_checked rejects EMPTY slot
        assert_eq!(
            b.detach_wallet_signer_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), "".to_owned(), pass.to_owned()).unwrap_err(),
            "watch-only-conversion-retired"
        );

        // Detach secret wallet on testnet -> returns network="testnet"
        let det: serde_json::Value = serde_json::from_str(
            &b.detach_wallet_signer_checked("testnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), sec_slot, pass.to_owned()).unwrap(),
        ).unwrap();
        assert_eq!(det["wallet"]["network"], "testnet");
        assert_eq!(det["wallet"]["protected"], false);

        // Upgrading a watch-only wallet with NO custom label MUST NOT overwrite label with incoming name
        let upgraded: serde_json::Value = serde_json::from_str(
            &b.import_secret_wallet("mainnet".to_owned(), "IncomingNameShouldNotOverwrite".to_owned(), sec_str.to_owned(), pass.to_owned(), pass.to_owned(), false).unwrap(),
        ).unwrap();
        assert_eq!(upgraded["name"], "SecRoot");
        assert!(upgraded["label"].is_null());

        // Attach checked rejects wrong address and hidden watch-only
        let sec_slot2 = b.system_auth_slot_id("mainnet".to_owned(), "SecRoot".to_owned()).unwrap();
        b.detach_wallet_signer_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), sec_slot2, pass.to_owned()).unwrap();
        assert_eq!(
            b.attach_wallet_secret_checked("mainnet".to_owned(), "SecRoot".to_owned(), CONTACT_ADDR.to_owned(), sec_str.to_owned(), pass.to_owned(), String::new(), false).unwrap_err(),
            "watch-only-upgrade-unavailable"
        );
        b.set_wallet_hidden_for_account("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), true).unwrap();
        assert_eq!(
            b.attach_wallet_secret_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), sec_str.to_owned(), pass.to_owned(), String::new(), false).unwrap_err(),
            "watch-only-upgrade-unavailable"
        );
        b.set_wallet_hidden_for_account("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), false).unwrap();
        b.attach_wallet_secret_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), sec_str.to_owned(), pass.to_owned(), pass.to_owned(), false).unwrap();

        // 3. HD source eligibility checked BEFORE passphrase verification
        let sec_slot3 = b.system_auth_slot_id("mainnet".to_owned(), "SecRoot".to_owned()).unwrap();
        // Secret wallet rejected as HD source even with WRONG passphrase
        assert_eq!(
            b.derive_hd_wallet_checked("mainnet".to_owned(), "SecRoot".to_owned(), sec_addr.clone(), sec_slot3, "Bad".to_owned(), 1, "wrong-pass".to_owned()).unwrap_err(),
            "hd-source-not-eligible"
        );
        // Empty source_name rejected even with WRONG passphrase
        assert_eq!(
            b.derive_hd_wallet_checked("mainnet".to_owned(), "".to_owned(), sec_addr, "s".to_owned(), "Bad".to_owned(), 1, "wrong-pass".to_owned()).unwrap_err(),
            "hd-source-not-eligible"
        );

        // Verified mnemonic source hidden -> rejected as HD source even with WRONG passphrase
        let mnem: serde_json::Value = serde_json::from_str(
            &b.import_mnemonic_wallet_with_options("mainnet".to_owned(), "MnemSrc".to_owned(), phrase.to_owned(), String::new(), 0, "english".to_owned(), pass.to_owned(), String::new(), false).unwrap(),
        ).unwrap();
        let mnem_addr = mnem["address"].as_str().unwrap().to_owned();
        let mnem_slot = b.system_auth_slot_id("mainnet".to_owned(), "MnemSrc".to_owned()).unwrap();
        b.set_wallet_hidden_for_account("mainnet".to_owned(), "MnemSrc".to_owned(), mnem_addr.clone(), true).unwrap();
        assert_eq!(
            b.derive_hd_wallet_checked("mainnet".to_owned(), "MnemSrc".to_owned(), mnem_addr.clone(), mnem_slot.clone(), "Bad".to_owned(), 1, "wrong-pass".to_owned()).unwrap_err(),
            "hd-source-not-eligible"
        );
        b.set_wallet_hidden_for_account("mainnet".to_owned(), "MnemSrc".to_owned(), mnem_addr.clone(), false).unwrap();

        // 4. Pending-backup guard on hide, detach, delete, HD derive, plus unknown wallet_type
        let draft_raw: serde_json::Value = serde_json::from_str(
            &b.begin_mnemonic_wallet_draft("mainnet".to_owned(), "DeferredMnem".to_owned(), pass.to_owned(), 12, String::new(), false).unwrap(),
        ).unwrap();
        let def_w: serde_json::Value = serde_json::from_str(
            &b.save_mnemonic_wallet_draft(draft_raw["draftId"].as_str().unwrap().to_owned(), "mainnet".to_owned(), "null".to_owned()).unwrap(),
        ).unwrap();
        let def_addr = def_w["address"].as_str().unwrap().to_owned();
        let def_slot = b.system_auth_slot_id("mainnet".to_owned(), "DeferredMnem".to_owned()).unwrap();
        assert_eq!(
            b.set_wallet_hidden_for_account("mainnet".to_owned(), "DeferredMnem".to_owned(), def_addr.clone(), true).unwrap_err(),
            "account-hide-requires-verified-backup"
        );
        assert_eq!(
            b.derive_hd_wallet_checked("mainnet".to_owned(), "DeferredMnem".to_owned(), def_addr.clone(), def_slot.clone(), "Bad".to_owned(), 1, "wrong-pass".to_owned()).unwrap_err(),
            "hd-source-not-eligible"
        );
        assert_eq!(
            b.detach_wallet_signer_checked("mainnet".to_owned(), "DeferredMnem".to_owned(), def_addr.clone(), def_slot.clone(), pass.to_owned()).unwrap_err(),
            "account-delete-requires-verified-backup"
        );
        assert_eq!(
            b.remove_wallet_checked("mainnet".to_owned(), "DeferredMnem".to_owned(), def_addr.clone(), def_slot).unwrap_err(),
            "account-delete-requires-verified-backup"
        );
        // Unknown protected wallet_type fails closed in needs_backup()
        let mut unknown = import_watch_record("UnknownKind", "mainnet", CONTACT_ADDR).unwrap();
        unknown.wallet_type = "future-hardware".to_owned();
        assert!(needs_backup(&unknown));
    }

    #[test]
    fn batch2_r5_wrong_proof_preserves_staged_handle_and_cleanups_persist() {
        let b = FresnicaBridge::new().unwrap();
        let pass = "batch2-r5-strong-passphrase".to_owned();
        let generated: serde_json::Value = serde_json::from_str(
            &b.prepare_generated_mnemonic(
                "testnet".to_owned(),
                "english".to_owned(),
                128,
                String::new(),
                0,
                pass,
            )
            .unwrap(),
        )
        .unwrap();
        let handle = generated["signer"]["envelopeJson"].as_str().unwrap().to_owned();
        let addr = generated["signer"]["signerPublicKey"].as_str().unwrap().to_owned();
        let words: Vec<&str> = generated["mnemonic"].as_str().unwrap().split_whitespace().collect();

        // Wrong 3-word proof fails WITHOUT consuming staged_handle
        let bad_proof = serde_json::json!([[0, "wrongword"], [4, words[4]], [11, words[11]]]).to_string();
        assert_eq!(
            b.commit_staged_wallet_provision(
                "testnet".to_owned(),
                handle.clone(),
                addr.clone(),
                "RetryMe".to_owned(),
                "confirmed".to_owned(),
                String::new(),
                String::new(),
                bad_proof,
            )
            .unwrap_err(),
            "mnemonic-backup-mismatch"
        );

        // Retry with right 3-word proof succeeds atomically using the SAME staged_handle
        let good_proof = serde_json::json!([[0, words[0]], [4, words[4]], [11, words[11]]]).to_string();
        let saved: serde_json::Value = serde_json::from_str(
            &b.commit_staged_wallet_provision(
                "testnet".to_owned(),
                handle.clone(),
                addr.clone(),
                "RetryMe".to_owned(),
                "confirmed".to_owned(),
                String::new(),
                String::new(),
                good_proof,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(saved["address"].as_str().unwrap(), addr);

        // Second commit with same handle now fails because it WAS consumed on success
        assert_eq!(
            b.commit_staged_wallet_provision(
                "testnet".to_owned(),
                handle,
                addr,
                "RetryMe2".to_owned(),
                "deferred".to_owned(),
                String::new(),
                String::new(),
                String::new(),
            )
            .unwrap_err(),
            "staged-provision-not-found"
        );

        // Durable pending account cleanups roundtrip in redb
        assert_eq!(b.get_pending_account_cleanups().unwrap(), "[]");
        b.set_pending_account_cleanups(r#"["delete:W1:contract-assets:mainnet"]"#.to_owned()).unwrap();
        assert_eq!(
            b.get_pending_account_cleanups().unwrap(),
            r#"["delete:W1:contract-assets:mainnet"]"#
        );
        assert_eq!(
            b.set_pending_account_cleanups("{not-an-array".to_owned()).unwrap_err(),
            "invalid-pending-cleanups"
        );
    }

    #[test]
    fn batch2_r3_staged_provision_3lang_verify_upgrade_and_lock_guards() {
        let b = FresnicaBridge::new().unwrap();
        let pass = "batch2-r3-strong-passphrase".to_owned();

        // 1. 3-language x 12/24 mnemonic generation
        for (lang, strength, expected_words) in [
            ("english", 128u32, 12usize),
            ("english", 256u32, 24usize),
            ("chinese_simplified", 128u32, 12usize),
            ("chinese_simplified", 256u32, 24usize),
            ("chinese_traditional", 128u32, 12usize),
            ("chinese_traditional", 256u32, 24usize),
        ] {
            let generated: serde_json::Value = serde_json::from_str(
                &b.prepare_generated_mnemonic(
                    "mainnet".to_owned(),
                    lang.to_owned(),
                    strength,
                    "".to_owned(),
                    0,
                    pass.clone(),
                )
                .unwrap(),
            )
            .unwrap();
            assert_eq!(generated["language"].as_str().unwrap(), lang);
            assert_eq!(generated["index"].as_u64().unwrap(), 0);
            let words: Vec<_> = generated["mnemonic"].as_str().unwrap().split_whitespace().collect();
            assert_eq!(words.len(), expected_words);
            let pk = generated["signer"]["signerPublicKey"].as_str().unwrap().to_owned();
            let handle = generated["signer"]["envelopeJson"].as_str().unwrap().to_owned();
            assert!(handle.starts_with("nsh-staged:"));
            assert!(!b.verify_protected_signer_passphrase("mainnet".to_owned(), handle.clone(), pk.clone(), "wrong".to_owned()).unwrap());
            assert!(b.verify_protected_signer_passphrase("mainnet".to_owned(), handle, pk, pass.clone()).unwrap());
        }
        assert_eq!(
            b.prepare_generated_mnemonic("mainnet".to_owned(), "french".to_owned(), 128, "".to_owned(), 0, pass.clone()).unwrap_err(),
            "invalid-mnemonic-language"
        );
        assert_eq!(
            b.prepare_generated_mnemonic("mainnet".to_owned(), "english".to_owned(), 160, "".to_owned(), 0, pass.clone()).unwrap_err(),
            "invalid-mnemonic-word-count"
        );

        // 2. Commit confirmed Chinese mnemonic & verify single-use handle
        let zh_gen: serde_json::Value = serde_json::from_str(
            &b.prepare_generated_mnemonic(
                "mainnet".to_owned(),
                "chinese_simplified".to_owned(),
                128,
                "".to_owned(),
                0,
                pass.clone(),
            )
            .unwrap(),
        )
        .unwrap();
        let zh_pk = zh_gen["signer"]["signerPublicKey"].as_str().unwrap().to_owned();
        let zh_handle = zh_gen["signer"]["envelopeJson"].as_str().unwrap().to_owned();
        let zh_words: Vec<_> = zh_gen["mnemonic"].as_str().unwrap().split_whitespace().collect();
        let zh_proof = serde_json::to_string(&vec![
            (0usize, zh_words[0]),
            (5usize, zh_words[5]),
            (11usize, zh_words[11]),
        ]).unwrap();
        // Missing/wrong proof on generated "confirmed" MUST fail closed in Rust without writing!
        let bad_gen: serde_json::Value = serde_json::from_str(
            &b.prepare_generated_mnemonic("mainnet".to_owned(), "english".to_owned(), 128, "".to_owned(), 0, pass.clone()).unwrap()
        ).unwrap();
        assert_eq!(
            b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                bad_gen["signer"]["envelopeJson"].as_str().unwrap().to_owned(),
                bad_gen["signer"]["signerPublicKey"].as_str().unwrap().to_owned(),
                "ShouldFailProof".to_owned(),
                "confirmed".to_owned(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
            ).unwrap_err(),
            "mnemonic-backup-mismatch"
        );
        // "not-required" on generated draft MUST be rejected!
        let bad_gen2: serde_json::Value = serde_json::from_str(
            &b.prepare_generated_mnemonic("mainnet".to_owned(), "english".to_owned(), 128, "".to_owned(), 0, pass.clone()).unwrap()
        ).unwrap();
        assert_eq!(
            b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                bad_gen2["signer"]["envelopeJson"].as_str().unwrap().to_owned(),
                bad_gen2["signer"]["signerPublicKey"].as_str().unwrap().to_owned(),
                "ShouldFailState".to_owned(),
                "not-required".to_owned(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
            ).unwrap_err(),
            "invalid-backup-state"
        );
        let committed: serde_json::Value = serde_json::from_str(
            &b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                zh_handle.clone(),
                zh_pk.clone(),
                "Primary ZH".to_owned(),
                "confirmed".to_owned(),
                "".to_owned(),
                "".to_owned(),
                zh_proof,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(committed["address"].as_str().unwrap(), zh_pk);
        assert_eq!(committed["backupPending"].as_bool().unwrap(), false);
        assert_eq!(
            b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                zh_handle,
                zh_pk.clone(),
                "Replay".to_owned(),
                "confirmed".to_owned(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
            )
            .unwrap_err(),
            "staged-provision-not-found"
        );

        // 3. Stored envelope identity verification (valid, wrong pass, tampered slot)
        let zh_name = committed["name"].as_str().unwrap().to_owned();
        let zh_slot = b.system_auth_slot_id("mainnet".to_owned(), zh_name.clone()).unwrap();
        let zh_env = format!("{zh_name}:{zh_pk}:mainnet:{zh_slot}");
        assert!(b.verify_protected_signer_passphrase("mainnet".to_owned(), zh_env.clone(), zh_pk.clone(), pass.clone()).unwrap());
        assert!(!b.verify_protected_signer_passphrase("mainnet".to_owned(), zh_env.clone(), zh_pk.clone(), "bad-pass".to_owned()).unwrap());
        assert!(!b.verify_protected_signer_passphrase("mainnet".to_owned(), format!("{zh_name}:{zh_pk}:mainnet:tampered"), zh_pk.clone(), pass.clone()).unwrap());

        // 4. HD derive from confirmed mnemonic (index 0 valid, index > max rejected)
        assert_eq!(
            b.prepare_derived_mnemonic_signer("mainnet".to_owned(), zh_env.clone(), zh_pk.clone(), 0x8000_0000, pass.clone()).unwrap_err(),
            "invalid-derivation-index"
        );
        let d0: serde_json::Value = serde_json::from_str(
            &b.prepare_derived_mnemonic_signer("mainnet".to_owned(), zh_env.clone(), zh_pk.clone(), 0, pass.clone()).unwrap(),
        )
        .unwrap();
        assert_eq!(d0["signerPublicKey"].as_str().unwrap(), zh_pk);
        let d1: serde_json::Value = serde_json::from_str(
            &b.prepare_derived_mnemonic_signer("mainnet".to_owned(), zh_env.clone(), zh_pk.clone(), 1, pass.clone()).unwrap(),
        )
        .unwrap();
        let d1_pk = d1["signerPublicKey"].as_str().unwrap().to_owned();
        let d1_handle = d1["envelopeJson"].as_str().unwrap().to_owned();
        assert_ne!(d1_pk, zh_pk);
        let d1_saved: serde_json::Value = serde_json::from_str(
            &b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                d1_handle,
                d1_pk.clone(),
                "HD Child 1".to_owned(),
                "not-required".to_owned(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(d1_saved["address"].as_str().unwrap(), d1_pk);

        // 5. Watch-only upgrade via staged mnemonic preserving metadata
        const TEST_MNEM: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        let staged_mnem: serde_json::Value = serde_json::from_str(
            &b.prepare_protected_mnemonic(
                "mainnet".to_owned(),
                TEST_MNEM.to_owned(),
                "extra-pass".to_owned(),
                2,
                "english".to_owned(),
                pass.clone(),
            )
            .unwrap(),
        )
        .unwrap();
        let mnem_pk = staged_mnem["signerPublicKey"].as_str().unwrap().to_owned();
        let mnem_handle = staged_mnem["envelopeJson"].as_str().unwrap().to_owned();
        b.add_watch_wallet("mainnet".to_owned(), "KeepLabel".to_owned(), mnem_pk.clone()).unwrap();
        // Watch-only addition changes storage inventory, so stale handle is rejected!
        assert_eq!(
            b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                mnem_handle,
                mnem_pk.clone(),
                "NewLabel".to_owned(),
                "not-required".to_owned(),
                "KeepLabel".to_owned(),
                mnem_pk.clone(),
                "".to_owned(),
            )
            .unwrap_err(),
            "protection-context-changed"
        );
        let fresh_mnem: serde_json::Value = serde_json::from_str(
            &b.prepare_protected_mnemonic(
                "mainnet".to_owned(),
                TEST_MNEM.to_owned(),
                "extra-pass".to_owned(),
                2,
                "english".to_owned(),
                pass.clone(),
            )
            .unwrap(),
        )
        .unwrap();
        let fresh_handle = fresh_mnem["envelopeJson"].as_str().unwrap().to_owned();
        let upgraded: serde_json::Value = serde_json::from_str(
            &b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                fresh_handle,
                mnem_pk.clone(),
                "IgnoredLabel".to_owned(),
                "not-required".to_owned(),
                "KeepLabel".to_owned(),
                mnem_pk.clone(),
                "".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(upgraded["name"].as_str().unwrap(), "KeepLabel");
        assert_eq!(upgraded["protected"].as_bool().unwrap(), true);
        assert_eq!(upgraded["address"].as_str().unwrap(), mnem_pk);

        // 6. Lock session clears all in-memory staged provisions
        let sec = b.prepare_protected_secret(
            "mainnet".to_owned(),
            stellar_strkey::Unredacted(&stellar_strkey::ed25519::PrivateKey([42u8; 32])).to_string().as_str().to_owned(),
            pass.clone(),
        );
        let sec_val: serde_json::Value = serde_json::from_str(&sec.unwrap()).unwrap();
        let sec_pk = sec_val["signerPublicKey"].as_str().unwrap().to_owned();
        let sec_handle = sec_val["envelopeJson"].as_str().unwrap().to_owned();
        b.lock_session();
        let _ = b.unlock_session_with_passcode("mainnet".to_owned(), zh_name, pass.clone());
        // Test discard_staged_provisions drops staged entries immediately
        let disp: serde_json::Value = serde_json::from_str(
            &b.prepare_generated_mnemonic("testnet".to_owned(), "english".to_owned(), 128, "".to_owned(), 0, pass.clone()).unwrap()
        ).unwrap();
        assert!(b.discard_staged_provisions("testnet".to_owned()).unwrap() >= 1);
        assert_eq!(b.commit_staged_wallet_provision("testnet".to_owned(), disp["signer"]["envelopeJson"].as_str().unwrap().to_owned(), disp["signer"]["signerPublicKey"].as_str().unwrap().to_owned(), "X".to_owned(), "deferred".to_owned(), "".to_owned(), "".to_owned(), "".to_owned()).unwrap_err(), "staged-provision-not-found");
        assert_eq!(b.clear_contract_assets_partition("testnet".to_owned(), "G".to_owned() + &"A".repeat(55)).unwrap(), 0);
        assert_eq!(
            b.commit_staged_wallet_provision(
                "mainnet".to_owned(),
                sec_handle,
                sec_pk,
                "AfterLock".to_owned(),
                "not-required".to_owned(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
            )
            .unwrap_err(),
            "staged-provision-not-found"
        );
    }
}
