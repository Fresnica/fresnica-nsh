use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use redb::{Database, ReadableTable, TableDefinition, backends::InMemoryBackend};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const DAPP_GRANTS: TableDefinition<&str, &str> = TableDefinition::new("dapp_grants");
const CACHE: TableDefinition<&str, &str> = TableDefinition::new("cache");
const CONTRACT_ASSETS: TableDefinition<&str, &str> = TableDefinition::new("contract_assets");
const APP_PREFS: TableDefinition<&str, &str> = TableDefinition::new("app_prefs");
const WC_SESSIONS: TableDefinition<&str, &str> = TableDefinition::new("wc_sessions");
const MAX_CONTRACT_ASSETS: usize = 50;

static DB_POOL: OnceLock<Mutex<HashMap<PathBuf, Arc<Database>>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContractTokenMetadata {
    pub name: String,
    pub symbol: String,
    pub decimals: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContractBalanceObservation {
    pub base_units: String,
    pub ledger: u64,
    pub observed_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContractTokenRecord {
    pub network_id: String,
    pub account_address: String,
    pub contract_id: String,
    pub metadata: ContractTokenMetadata,
    pub tracked_at: u64,
    pub attempted_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub balance: Option<ContractBalanceObservation>,
    pub balance_unavailable: bool,
}

pub fn now_unix_ms() -> u64 {
    now_ms()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DappGrantRecord {
    pub network: String,
    pub wallet_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wallet_address: Option<String>,
    pub origin: String,
    pub scopes: Vec<String>,
    pub granted_at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_network(raw: &str) -> Result<String, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "testnet" => Ok("testnet".to_owned()),
        "mainnet" => Ok("mainnet".to_owned()),
        _ => Err(format!("unsupported network: {raw}")),
    }
}

/// Normalizes a strict HTTPS origin (`https://host[:port]`) with no userinfo, path, query, or fragment.
pub fn normalize_https_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| "origin must use https://".to_owned())?;
    if !scheme.eq_ignore_ascii_case("https") {
        return Err("origin must use https://".to_owned());
    }
    if rest.is_empty() || rest.contains('@') {
        return Err("invalid https origin".to_owned());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let suffix = &rest[authority.len()..];
    if !suffix.is_empty() && suffix != "/" {
        return Err("origin must not contain path, query, or fragment".to_owned());
    }
    let (host, port_opt) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port: u16 = p.parse().map_err(|_| "invalid port in origin".to_owned())?;
        if port == 0 {
            return Err("invalid port 0 in origin".to_owned());
        }
        (h, if port == 443 { None } else { Some(port) })
    } else {
        (authority, None)
    };
    let host_lc = host.to_ascii_lowercase();
    if host_lc.is_empty()
        || host_lc.chars().any(|c| c.is_whitespace() || c == '[' || c == ']')
        || !host_lc.contains('.')
    {
        return Err("invalid host in https origin".to_owned());
    }
    Ok(match port_opt {
        Some(port) => format!("https://{host_lc}:{port}"),
        None => format!("https://{host_lc}"),
    })
}

#[derive(Clone)]
pub struct DappStore {
    db: Arc<Database>,
}

impl DappStore {
    fn init_tables(db: &Database) -> Result<(), String> {
        let write_txn = db.begin_write().map_err(|e| format!("init write txn: {e}"))?;
        {
            write_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
            write_txn.open_table(CACHE).map_err(|e| e.to_string())?;
            write_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
            write_txn.open_table(APP_PREFS).map_err(|e| e.to_string())?;
            write_txn.open_table(WC_SESSIONS).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| format!("init commit: {e}"))?;
        Ok(())
    }

    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create store dir: {e}"))?;
        }
        let canon_dir = db_path
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .unwrap_or_else(|| db_path.parent().map(Path::to_path_buf).unwrap_or_default());
        let key = match db_path.file_name() {
            Some(name) => canon_dir.join(name),
            None => return Err("invalid database file path".to_owned()),
        };

        let pool = DB_POOL.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = pool.lock().map_err(|_| "db pool poisoned".to_owned())?;
        if let Some(existing) = guard.get(&key) {
            return Ok(Self {
                db: Arc::clone(existing),
            });
        }
        let db = Arc::new(Database::create(&key).map_err(|e| format!("open redb: {e}"))?);
        Self::init_tables(&db)?;
        guard.insert(key, Arc::clone(&db));
        Ok(Self { db })
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let db = Arc::new(
            Database::builder()
                .create_with_backend(InMemoryBackend::new())
                .map_err(|e| format!("open in-memory redb: {e}"))?,
        );
        Self::init_tables(&db)?;
        Ok(Self { db })
    }

    pub fn list_dapp_grants(
        &self,
        network: &str,
        wallet_name: &str,
    ) -> Result<Vec<DappGrantRecord>, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}:{wallet_name}:");
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (k, v) = item.map_err(|e| e.to_string())?;
            if k.value().starts_with(&prefix) {
                let rec: DappGrantRecord =
                    serde_json::from_str(v.value()).map_err(|e| e.to_string())?;
                out.push(rec);
            }
        }
        out.sort_by(|a, b| b.granted_at.cmp(&a.granted_at).then(a.origin.cmp(&b.origin)));
        Ok(out)
    }

    pub fn grant_dapp_origin(
        &self,
        network: &str,
        wallet_name: &str,
        raw_origin: &str,
        scopes: Vec<String>,
    ) -> Result<DappGrantRecord, String> {
        self.grant_dapp_origin_bound(network,wallet_name,None,raw_origin,scopes)
    }

    pub fn grant_dapp_origin_bound(&self,network:&str,wallet_name:&str,wallet_address:Option<&str>,raw_origin:&str,scopes:Vec<String>)->Result<DappGrantRecord,String>{

        let net = normalize_network(network)?;
        if wallet_name.trim().is_empty() {
            return Err("wallet name required".to_owned());
        }
        let origin = normalize_https_origin(raw_origin)?;
        let record = DappGrantRecord {
            network: net.clone(),
            wallet_name: wallet_name.to_owned(),
            wallet_address: wallet_address.map(str::to_owned),
            origin: origin.clone(),
            scopes,
            granted_at: now_ms(),
        };
        let key = format!("{net}:{wallet_name}:{origin}");
        let serialized = serde_json::to_string(&record).map_err(|e| e.to_string())?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
            table
                .insert(key.as_str(), serialized.as_str())
                .map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(record)
    }

    pub fn revoke_dapp_origin(
        &self,
        network: &str,
        wallet_name: &str,
        raw_origin: &str,
    ) -> Result<bool, String> {
        let net = normalize_network(network)?;
        let origin = normalize_https_origin(raw_origin)?;
        let key = format!("{net}:{wallet_name}:{origin}");
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let existed = {
            let mut table = write_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
            table
                .remove(key.as_str())
                .map_err(|e| e.to_string())?
                .is_some()
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(existed)
    }

    /// Atomically removes all dApp grants and UI cache rows scoped to `(network, wallet_name)`.
    pub fn clear_wallet_scope(&self, network: &str, wallet_name: &str) -> Result<(), String> {
        let net = normalize_network(network)?;
        let scoped_prefix = format!("{net}:{wallet_name}:");
        let cache_prefix = format!("cache:{net}:{wallet_name}:");
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        delete_by_prefix(&write_txn, DAPP_GRANTS, &scoped_prefix)?;
        delete_by_prefix(&write_txn, CACHE, &cache_prefix)?;
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // Remove ledger-v2 observations before wallet identity can be deleted/reused.
    pub fn clear_ledger_wallet(&self, network:&str, wallet_name:&str)->Result<(),String>{
        let net=normalize_network(network)?;
        use sha2::Digest;
        let prefix=format!("ledger-v2:{net}:{}:",hex::encode(sha2::Sha256::digest(wallet_name.as_bytes())));
        let txn=self.db.begin_write().map_err(|e|e.to_string())?;
        delete_by_prefix(&txn,CACHE,&prefix)?;
        txn.commit().map_err(|e|e.to_string())
    }

    pub fn get_cache(&self, key: &str) -> Result<Option<String>, String> {
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(CACHE).map_err(|e| e.to_string())?;
        let val = table
            .get(key)
            .map_err(|e| e.to_string())?
            .map(|g| g.value().to_owned());
        Ok(val)
    }

    pub fn set_cache(&self, key: &str, value_json: &str) -> Result<(), String> {
        let _: Value =
            serde_json::from_str(value_json).map_err(|e| format!("invalid cache json: {e}"))?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(CACHE).map_err(|e| e.to_string())?;
            table.insert(key, value_json).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // Bound the new public-media records independently of ledger/UI cache.
    // Evict oldest entries in the same atomic write; unrelated keys untouched.
    pub fn set_bounded_public_media_cache(&self,key:&str,value:&str,prefix:&str,marker:&str,max_count:usize,max_bytes:usize)->Result<(),String>{
        let _:Value=serde_json::from_str(value).map_err(|_|"invalid cache json")?;
        if !key.starts_with(prefix)||!key.contains(marker)||value.len()>max_bytes{return Err("public-media-cache-limit".into())}
        let txn=self.db.begin_write().map_err(|e|e.to_string())?;
        {
            let mut table=txn.open_table(CACHE).map_err(|e|e.to_string())?;
            table.insert(key,value).map_err(|e|e.to_string())?;
            let mut rows=Vec::new();
            for item in table.iter().map_err(|e|e.to_string())?{
                let (k,v)=item.map_err(|e|e.to_string())?;
                if k.value().starts_with(prefix)&&k.value().contains(marker){
                    let raw=v.value();
                    let at=serde_json::from_str::<Value>(raw).ok().and_then(|v|v["savedAt"].as_u64().or_else(||v["fetchedAtMs"].as_u64()).or_else(||v.as_u64())).unwrap_or(0);
                    rows.push((k.value().to_owned(),at,raw.len()));
                }
            }
            rows.sort_by_key(|(k,at,_)|(k==key,*at));
            let mut count=rows.len();let mut bytes=rows.iter().map(|r|r.2).sum::<usize>();
            for (k,_,size) in rows{
                if count<=max_count&&bytes<=max_bytes{break}
                table.remove(k.as_str()).map_err(|e|e.to_string())?;
                count-=1;bytes=bytes.saturating_sub(size);
            }
        }
        txn.commit().map_err(|e|e.to_string())?;
        Ok(())
    }

    /// Deletes all tracked contract-asset records for `(network, account_address)`.
    pub fn clear_contract_assets_for_account(
        &self,
        network: &str,
        account_address: &str,
    ) -> Result<usize, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}|{}|", account_address.trim());
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let removed = {
            let mut table = write_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
            let keys: Vec<String> = table
                .iter()
                .map_err(|e| e.to_string())?
                .filter_map(|item| {
                    item.ok().and_then(|(k, _)| {
                        let key = k.value();
                        key.starts_with(&prefix).then(|| key.to_owned())
                    })
                })
                .collect();
            let count = keys.len();
            for key in keys {
                table.remove(key.as_str()).map_err(|e| e.to_string())?;
            }
            count
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn list_contract_assets(
        &self,
        network: &str,
        account_address: &str,
    ) -> Result<Vec<ContractTokenRecord>, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}|{}|", account_address.trim());
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (k, v) = item.map_err(|e| e.to_string())?;
            if k.value().starts_with(&prefix) {
                let rec: ContractTokenRecord =
                    serde_json::from_str(v.value()).map_err(|e| e.to_string())?;
                out.push(rec);
            }
        }
        out.sort_by(|a, b| a.metadata.symbol.cmp(&b.metadata.symbol).then(a.contract_id.cmp(&b.contract_id)));
        Ok(out)
    }

    pub fn get_contract_asset(
        &self,
        network: &str,
        account_address: &str,
        contract_id: &str,
    ) -> Result<Option<ContractTokenRecord>, String> {
        let net = normalize_network(network)?;
        let key = format!("{net}|{}|{}", account_address.trim(), contract_id.trim());
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
        match table.get(key.as_str()).map_err(|e| e.to_string())? {
            Some(v) => Ok(Some(serde_json::from_str(v.value()).map_err(|e| e.to_string())?)),
            None => Ok(None),
        }
    }

    pub fn upsert_contract_asset(
        &self,
        network: &str,
        record: &ContractTokenRecord,
    ) -> Result<(), String> {
        let net = normalize_network(network)?;
        let acct = record.account_address.trim();
        let cid = record.contract_id.trim();
        let key = format!("{net}|{acct}|{cid}");
        let prefix = format!("{net}|{acct}|");
        let serialized = serde_json::to_string(record).map_err(|e| e.to_string())?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
            let exists = table.get(key.as_str()).map_err(|e| e.to_string())?.is_some();
            if !exists {
                let mut count = 0usize;
                for item in table.iter().map_err(|e| e.to_string())? {
                    let (k, _) = item.map_err(|e| e.to_string())?;
                    if k.value().starts_with(&prefix) {
                        count += 1;
                    }
                }
                if count >= MAX_CONTRACT_ASSETS {
                    return Err(format!("maximum of {MAX_CONTRACT_ASSETS} tracked contract tokens reached"));
                }
            }
            table.insert(key.as_str(), serialized.as_str()).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_contract_asset(
        &self,
        network: &str,
        account_address: &str,
        contract_id: &str,
    ) -> Result<bool, String> {
        let net = normalize_network(network)?;
        let key = format!("{net}|{}|{}", account_address.trim(), contract_id.trim());
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let existed = {
            let mut table = write_txn.open_table(CONTRACT_ASSETS).map_err(|e| e.to_string())?;
            table.remove(key.as_str()).map_err(|e| e.to_string())?.is_some()
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(existed)
    }

    pub fn get_pref(&self, key: &str) -> Result<Option<String>, String> {
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(APP_PREFS).map_err(|e| e.to_string())?;
        let val = table
            .get(key)
            .map_err(|e| e.to_string())?
            .map(|g| g.value().to_owned());
        Ok(val)
    }

    pub fn set_pref(&self, key: &str, value_json: &str) -> Result<(), String> {
        let _: Value =
            serde_json::from_str(value_json).map_err(|e| format!("invalid pref json: {e}"))?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(APP_PREFS).map_err(|e| e.to_string())?;
            table.insert(key, value_json).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_wc_sessions(&self) -> Result<Vec<String>, String> {
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(WC_SESSIONS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for entry in table.iter().map_err(|e| e.to_string())? {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            out.push(v.value().to_owned());
        }
        Ok(out)
    }

    pub fn upsert_wc_session(&self, topic: &str, value_json: &str) -> Result<(), String> {
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(WC_SESSIONS).map_err(|e| e.to_string())?;
            table.insert(topic, value_json).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Claim a wallet request ID before letting it become an approval prompt.
    /// Existing WC_SESSIONS JSON is extended in place, under one redb writer.
    pub fn claim_wc_session_request(
        &self, topic: &str, id: u64, until: u64, now: u64,
    ) -> Result<&'static str, String> {
        const MAX_REQUESTS: usize = 512;
        let txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = txn.open_table(WC_SESSIONS).map_err(|e| e.to_string())?;
            let raw = table.get(topic).map_err(|e| e.to_string())?
                .ok_or_else(|| "WalletConnect session not found".to_owned())?
                .value().to_owned();
            let mut session: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            let expiry = session["expiresAtSecs"].as_u64()
                .filter(|expiry| *expiry > now && session["topic"].as_str() == Some(topic))
                .ok_or_else(|| "Invalid or expired WalletConnect session".to_owned())?;
            let map = session.as_object_mut()
                .ok_or_else(|| "Invalid WalletConnect session".to_owned())?;
            let mut seen: std::collections::BTreeMap<u64, u64> = match map.get("requestReplay") {
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|_| "Invalid WalletConnect request journal".to_owned())?,
                None => std::collections::BTreeMap::new(),
            };
            if seen.len() > MAX_REQUESTS || seen.values().any(|deadline| *deadline > expiry) {
                return Err("Invalid WalletConnect request journal".to_owned());
            }
            seen.retain(|_, deadline| *deadline > now);
            if seen.contains_key(&id) {
                return Ok("duplicate");
            }
            if seen.len() >= MAX_REQUESTS {
                return Ok("full");
            }
            let retain_until = until.min(expiry);
            if retain_until <= now {
                return Err("WalletConnect request is already expired".to_owned());
            }
            seen.insert(id, retain_until);
            map.insert("requestReplay".to_owned(), serde_json::to_value(seen).map_err(|e| e.to_string())?);
            let encoded = session.to_string();
            table.insert(topic, encoded.as_str()).map_err(|e| e.to_string())?;
        }
        txn.commit().map_err(|e| e.to_string())?;
        Ok("recorded")
    }

    pub fn remove_wc_session(&self, topic: &str) -> Result<bool, String> {
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let existed = {
            let mut table = write_txn.open_table(WC_SESSIONS).map_err(|e| e.to_string())?;
            table.remove(topic).map_err(|e| e.to_string())?.is_some()
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(existed)
    }
}

fn delete_by_prefix(
    write_txn: &redb::WriteTransaction,
    def: TableDefinition<&str, &str>,
    prefix: &str,
) -> Result<(), String> {
    let mut table = write_txn.open_table(def).map_err(|e| e.to_string())?;
    let keys: Vec<String> = {
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (k, _) = item.map_err(|e| e.to_string())?;
            if k.value().starts_with(prefix) {
                out.push(k.value().to_owned());
            }
        }
        out
    };
    for k in keys {
        table.remove(k.as_str()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn wc_request_journal_is_durable_bounded_and_uses_safe_expiry() {
        let store = DappStore::open_in_memory().unwrap();
        store.upsert_wc_session("topic", r#"{"topic":"topic","expiresAtSecs":1000}"#).unwrap();
        assert_eq!(store.claim_wc_session_request("topic", 1, 120, 100).unwrap(), "recorded");
        assert_eq!(store.claim_wc_session_request("topic", 1, 800, 119).unwrap(), "duplicate");
        let stored = store.list_wc_sessions().unwrap().pop().unwrap();
        let value: serde_json::Value = serde_json::from_str(&stored).unwrap();
        assert_eq!(value["requestReplay"]["1"], 120);
        assert_eq!(store.claim_wc_session_request("topic", 1, 800, 120).unwrap(), "recorded");
        for id in 2..=512 {
            assert_eq!(store.claim_wc_session_request("topic", id, 800, 121).unwrap(), "recorded");
        }
        assert_eq!(store.claim_wc_session_request("topic", 513, 900, 799).unwrap(), "full");
        assert_eq!(store.claim_wc_session_request("topic", 513, 900, 800).unwrap(), "recorded");
        assert!(store.claim_wc_session_request("topic", 1, 2000, 1000).is_err());
        assert!(store.remove_wc_session("topic").unwrap());
        assert!(store.claim_wc_session_request("topic", 1, 800, 100).is_err());
    }


    use super::*;

    #[test]
    fn https_origin_normalization_rejects_unsafe_inputs() {
        assert_eq!(
            normalize_https_origin("HTTPS://Example.COM:443/").unwrap(),
            "https://example.com"
        );
        assert!(normalize_https_origin("http://example.com").is_err());
        assert!(normalize_https_origin("https://user@example.com").is_err());
        assert!(normalize_https_origin("https://example.com/path").is_err());
    }

    #[test]
    fn in_memory_dapp_store_grants_and_cascades_clear() {
        let store = DappStore::open_in_memory().unwrap();
        store
            .grant_dapp_origin(
                "testnet",
                "w1",
                "https://DApp.Example.com/",
                vec!["signMessage".to_owned()],
            )
            .unwrap();
        store
            .grant_dapp_origin("testnet", "w2", "https://other.example.com", vec![])
            .unwrap();
        assert_eq!(store.list_dapp_grants("testnet", "w1").unwrap().len(), 1);
        store.clear_wallet_scope("testnet", "w1").unwrap();
        assert_eq!(store.list_dapp_grants("testnet", "w1").unwrap().len(), 0);
        assert_eq!(store.list_dapp_grants("testnet", "w2").unwrap().len(), 1);
    }

    #[test]
    fn in_memory_contract_assets_crud_and_limit() {
        let store = DappStore::open_in_memory().unwrap();
        let acct = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
        for i in 0..MAX_CONTRACT_ASSETS {
            let cid = format!("C{:055}", i);
            let rec = ContractTokenRecord {
                network_id: "stellar-testnet".to_owned(),
                account_address: acct.to_owned(),
                contract_id: cid,
                metadata: ContractTokenMetadata {
                    name: format!("Token {i}"),
                    symbol: format!("T{i}"),
                    decimals: 7,
                },
                tracked_at: 1000,
                attempted_at: 1000,
                balance: Some(ContractBalanceObservation {
                    base_units: "1234567".to_owned(),
                    ledger: 42,
                    observed_at: 1000,
                }),
                balance_unavailable: false,
            };
            store.upsert_contract_asset("testnet", &rec).unwrap();
        }
        assert_eq!(store.list_contract_assets("testnet", acct).unwrap().len(), MAX_CONTRACT_ASSETS);
        let overflow = ContractTokenRecord {
            network_id: "stellar-testnet".to_owned(),
            account_address: acct.to_owned(),
            contract_id: format!("C{:055}", 999),
            metadata: ContractTokenMetadata {
                name: "Overflow".to_owned(),
                symbol: "OVF".to_owned(),
                decimals: 7,
            },
            tracked_at: 1000,
            attempted_at: 1000,
            balance: None,
            balance_unavailable: true,
        };
        assert!(store.upsert_contract_asset("testnet", &overflow).is_err());
        let first_id = format!("C{:055}", 0);
        assert!(store.get_contract_asset("testnet", acct, &first_id).unwrap().is_some());
        assert!(store.remove_contract_asset("testnet", acct, &first_id).unwrap());
        assert_eq!(store.list_contract_assets("testnet", acct).unwrap().len(), MAX_CONTRACT_ASSETS - 1);
    }

    #[test]
    fn in_memory_app_prefs_roundtrip() {
        let store = DappStore::open_in_memory().unwrap();
        assert_eq!(store.get_pref("prefs_v1").unwrap(), None);
        store.set_pref("prefs_v1", r#"{"themeMode":"dark"}"#).unwrap();
        assert_eq!(store.get_pref("prefs_v1").unwrap().as_deref(), Some(r#"{"themeMode":"dark"}"#));
        assert!(store.set_pref("prefs_v1", "not json").is_err());
    }
}
