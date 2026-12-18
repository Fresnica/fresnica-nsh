use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use redb::{Database, ReadableTable, TableDefinition, backends::InMemoryBackend};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const ACCOUNTS: TableDefinition<&str, &str> = TableDefinition::new("accounts");
const DAPP_GRANTS: TableDefinition<&str, &str> = TableDefinition::new("dapp_grants");
const SUBMISSION_JOURNAL: TableDefinition<&str, &str> = TableDefinition::new("submission_journal");
const CONTACTS: TableDefinition<&str, &str> = TableDefinition::new("contacts");
const CACHE: TableDefinition<&str, &str> = TableDefinition::new("cache");

static DB_POOL: OnceLock<Mutex<HashMap<PathBuf, Arc<Database>>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WalletAccountRecord {
    pub id: String,
    pub network: String,
    pub label: String,
    pub address: String,
    pub kind: String,
    pub protected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub envelope_json: Option<String>,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DappGrantRecord {
    pub network: String,
    pub account_id: String,
    pub origin: String,
    pub scopes: Vec<String>,
    pub granted_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContactRecord {
    pub id: String,
    pub name: String,
    pub address: String,
    #[serde(default)]
    pub memo_type: Option<String>,
    #[serde(default)]
    pub memo_value: Option<String>,
    pub network: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubmissionRecord {
    pub tx_hash: String,
    pub network: String,
    pub account_id: String,
    pub kind: String,
    pub status: String,
    pub summary: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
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

pub struct StoreBackend {
    db: Arc<Database>,
}

impl StoreBackend {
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

    fn init_tables(db: &Database) -> Result<(), String> {
        let write_txn = db.begin_write().map_err(|e| format!("init write txn: {e}"))?;
        {
            write_txn.open_table(ACCOUNTS).map_err(|e| e.to_string())?;
            write_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
            write_txn
                .open_table(SUBMISSION_JOURNAL)
                .map_err(|e| e.to_string())?;
            write_txn.open_table(CONTACTS).map_err(|e| e.to_string())?;
            write_txn.open_table(CACHE).map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| format!("init commit: {e}"))?;
        Ok(())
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


    /// Lists all wallet accounts stored for `network`.
    pub fn list_accounts(&self, network: &str) -> Result<Vec<WalletAccountRecord>, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}:");
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(ACCOUNTS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (k, v) = item.map_err(|e| e.to_string())?;
            if k.value().starts_with(&prefix) {
                let rec: WalletAccountRecord =
                    serde_json::from_str(v.value()).map_err(|e| e.to_string())?;
                out.push(rec);
            }
        }
        out.sort_by_key(|r| (r.created_at, r.id.clone()));
        Ok(out)
    }

    /// Inserts or updates a wallet account JSON record.
    pub fn upsert_account(&self, mut record: WalletAccountRecord) -> Result<WalletAccountRecord, String> {
        record.network = normalize_network(&record.network)?;
        if record.id.trim().is_empty() || record.address.trim().is_empty() {
            return Err("account id and address are required".to_owned());
        }
        if record.created_at == 0 {
            record.created_at = now_ms();
        }
        let key = format!("{}:{}", record.network, record.id);
        let serialized = serde_json::to_string(&record).map_err(|e| e.to_string())?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(ACCOUNTS).map_err(|e| e.to_string())?;
            table
                .insert(key.as_str(), serialized.as_str())
                .map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(record)
    }

    /// Atomically removes an account together with all its dApp grants, submission journal entries,
    /// and account-scoped cache rows in a single ACID redb write transaction.
    /// Atomically removes an account and all its grants, journal entries, and cache.
    pub fn remove_account(&self, network: &str, account_id: &str) -> Result<bool, String> {
        let net = normalize_network(network)?;
        let acct_key = format!("{net}:{account_id}");
        let scoped_prefix = format!("{net}:{account_id}:");
        let cache_prefix_a = format!("account:{net}:{account_id}:");
        let cache_prefix_b = format!("horizon:{net}:{account_id}:");

        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let removed = {
            let mut accounts = write_txn.open_table(ACCOUNTS).map_err(|e| e.to_string())?;
            let existed = accounts
                .remove(acct_key.as_str())
                .map_err(|e| e.to_string())?
                .is_some();

            delete_by_prefix(&write_txn, DAPP_GRANTS, &scoped_prefix)?;
            delete_by_prefix(&write_txn, SUBMISSION_JOURNAL, &scoped_prefix)?;
            delete_by_prefix(&write_txn, CACHE, &scoped_prefix)?;
            delete_by_prefix(&write_txn, CACHE, &cache_prefix_a)?;
            delete_by_prefix(&write_txn, CACHE, &cache_prefix_b)?;
            existed
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// Lists granted dApp origins for `(network, account_id)`.
    pub fn list_dapp_grants(
        &self,
        network: &str,
        account_id: &str,
    ) -> Result<Vec<DappGrantRecord>, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}:{account_id}:");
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

    /// Normalizes an `https://` origin and persists its grant for `(network, account_id)`.
    pub fn grant_dapp_origin(
        &self,
        network: &str,
        account_id: &str,
        raw_origin: &str,
        scopes: Vec<String>,
    ) -> Result<DappGrantRecord, String> {
        let net = normalize_network(network)?;
        if account_id.trim().is_empty() {
            return Err("account_id required".to_owned());
        }
        let origin = normalize_https_origin(raw_origin)?;
        let record = DappGrantRecord {
            network: net.clone(),
            account_id: account_id.to_owned(),
            origin: origin.clone(),
            scopes,
            granted_at: now_ms(),
        };
        let key = format!("{net}:{account_id}:{origin}");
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

    /// Revokes a granted `https://` origin for `(network, account_id)`.
    pub fn revoke_dapp_origin(
        &self,
        network: &str,
        account_id: &str,
        raw_origin: &str,
    ) -> Result<bool, String> {
        let net = normalize_network(network)?;
        let origin = normalize_https_origin(raw_origin)?;
        let key = format!("{net}:{account_id}:{origin}");
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let existed = {
            let mut table = write_txn.open_table(DAPP_GRANTS).map_err(|e| e.to_string())?;
            table.remove(key.as_str()).map_err(|e| e.to_string())?.is_some()
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(existed)
    }

    /// Lists all saved address book contacts.
    pub fn list_contacts(&self) -> Result<Vec<ContactRecord>, String> {
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(CONTACTS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (_, v) = item.map_err(|e| e.to_string())?;
            let rec: ContactRecord = serde_json::from_str(v.value()).map_err(|e| e.to_string())?;
            out.push(rec);
        }
        out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(out)
    }

    /// Inserts or updates an address book contact.
    pub fn upsert_contact(&self, mut contact: ContactRecord) -> Result<ContactRecord, String> {
        contact.network = normalize_network(&contact.network)?;
        if contact.id.trim().is_empty()
            || contact.name.trim().is_empty()
            || contact.address.trim().is_empty()
        {
            return Err("contact id, name, and address are required".to_owned());
        }
        let serialized = serde_json::to_string(&contact).map_err(|e| e.to_string())?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(CONTACTS).map_err(|e| e.to_string())?;
            table
                .insert(contact.id.as_str(), serialized.as_str())
                .map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(contact)
    }

    /// Removes an address book contact by ID.
    pub fn remove_contact(&self, contact_id: &str) -> Result<bool, String> {
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        let existed = {
            let mut table = write_txn.open_table(CONTACTS).map_err(|e| e.to_string())?;
            table.remove(contact_id).map_err(|e| e.to_string())?.is_some()
        };
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(existed)
    }

    /// Records a local transaction/message signing or submission journal entry.
    pub fn record_submission(&self, mut entry: SubmissionRecord) -> Result<SubmissionRecord, String> {
        entry.network = normalize_network(&entry.network)?;
        if entry.tx_hash.trim().is_empty() || entry.account_id.trim().is_empty() {
            return Err("txHash and accountId are required".to_owned());
        }
        let now = now_ms();
        if entry.created_at == 0 {
            entry.created_at = now;
        }
        entry.updated_at = now;
        let key = format!("{}:{}:{}", entry.network, entry.account_id, entry.tx_hash);
        let serialized = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn
                .open_table(SUBMISSION_JOURNAL)
                .map_err(|e| e.to_string())?;
            table
                .insert(key.as_str(), serialized.as_str())
                .map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(entry)
    }

    /// Lists local submission journal entries for `(network, account_id)`.
    pub fn list_submissions(
        &self,
        network: &str,
        account_id: &str,
    ) -> Result<Vec<SubmissionRecord>, String> {
        let net = normalize_network(network)?;
        let prefix = format!("{net}:{account_id}:");
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn
            .open_table(SUBMISSION_JOURNAL)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (k, v) = item.map_err(|e| e.to_string())?;
            if k.value().starts_with(&prefix) {
                let rec: SubmissionRecord =
                    serde_json::from_str(v.value()).map_err(|e| e.to_string())?;
                out.push(rec);
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    /// Reads a cached JSON string by key from `redb`.
    pub fn get_cache(&self, key: &str) -> Result<Option<String>, String> {
        let read_txn = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = read_txn.open_table(CACHE).map_err(|e| e.to_string())?;
        let val = table
            .get(key)
            .map_err(|e| e.to_string())?
            .map(|g| g.value().to_owned());
        Ok(val)
    }

    /// Writes a cached JSON string by key into `redb`.
    pub fn set_cache(&self, key: &str, value_json: &str) -> Result<bool, String> {
        if key.trim().is_empty() {
            return Err("cache key must not be empty".to_owned());
        }
        let _: Value =
            serde_json::from_str(value_json).map_err(|e| format!("invalid cache json: {e}"))?;
        let write_txn = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = write_txn.open_table(CACHE).map_err(|e| e.to_string())?;
            table
                .insert(key, value_json)
                .map_err(|e| e.to_string())?;
        }
        write_txn.commit().map_err(|e| e.to_string())?;
        Ok(true)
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

/// Embedded ACID persistence powered by `redb` (`dataDir/fresnica.redb` on device, isolated `InMemoryBackend` in headless tests).
#[class]
pub struct FresnicaStore {
    backend: StoreBackend,
    persistent: bool,
}

#[class]
impl FresnicaStore {
    /// Opens the wallet's `redb` store (or an isolated in-memory `redb` database in headless tests).
    pub fn new() -> Result<Self, String> {
        match nsh_core::data_dir() {
            Some(dir) => Ok(Self {
                backend: StoreBackend::open(&dir.join("fresnica.redb"))?,
                persistent: true,
            }),
            None => Ok(Self {
                backend: StoreBackend::open_in_memory()?,
                persistent: false,
            }),
        }
    }

    /// Whether this store is backed by on-disk persistence (`true`) or an in-memory test database (`false`).
    #[getter]
    pub fn persistent(&self) -> bool {
        self.persistent
    }

    /// Lists all wallet accounts stored for `network`.
    pub fn list_accounts(&self, network: String) -> Result<String, String> {
        let rows = self.backend.list_accounts(&network)?;
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Inserts or updates a wallet account JSON record.
    pub fn upsert_account(&self, account_json: String) -> Result<String, String> {
        let record: WalletAccountRecord =
            serde_json::from_str(&account_json).map_err(|e| format!("invalid account json: {e}"))?;
        let saved = self.backend.upsert_account(record)?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Atomically removes an account and all its grants, journal entries, and cache.
    pub fn remove_account(&self, network: String, account_id: String) -> Result<bool, String> {
        self.backend.remove_account(&network, &account_id)
    }

    /// Lists granted dApp origins for `(network, account_id)`.
    pub fn list_dapp_grants(&self, network: String, account_id: String) -> Result<String, String> {
        let rows = self.backend.list_dapp_grants(&network, &account_id)?;
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Normalizes an `https://` origin and persists its grant for `(network, account_id)`.
    pub fn grant_dapp_origin(
        &self,
        network: String,
        account_id: String,
        origin: String,
        scopes_json: String,
    ) -> Result<String, String> {
        let scopes: Vec<String> =
            serde_json::from_str(&scopes_json).map_err(|e| format!("invalid scopes json: {e}"))?;
        let saved = self
            .backend
            .grant_dapp_origin(&network, &account_id, &origin, scopes)?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Revokes a granted `https://` origin for `(network, account_id)`.
    pub fn revoke_dapp_origin(
        &self,
        network: String,
        account_id: String,
        origin: String,
    ) -> Result<bool, String> {
        self.backend
            .revoke_dapp_origin(&network, &account_id, &origin)
    }

    /// Lists all saved address book contacts.
    pub fn list_contacts(&self) -> Result<String, String> {
        let rows = self.backend.list_contacts()?;
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Inserts or updates an address book contact.
    pub fn upsert_contact(&self, contact_json: String) -> Result<String, String> {
        let contact: ContactRecord =
            serde_json::from_str(&contact_json).map_err(|e| format!("invalid contact json: {e}"))?;
        let saved = self.backend.upsert_contact(contact)?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Removes an address book contact by ID.
    pub fn remove_contact(&self, contact_id: String) -> Result<bool, String> {
        self.backend.remove_contact(&contact_id)
    }

    /// Records a local submission journal entry.
    pub fn record_submission(&self, entry_json: String) -> Result<String, String> {
        let entry: SubmissionRecord =
            serde_json::from_str(&entry_json).map_err(|e| format!("invalid submission json: {e}"))?;
        let saved = self.backend.record_submission(entry)?;
        serde_json::to_string(&saved).map_err(|e| e.to_string())
    }

    /// Lists submission journal entries for `(network, account_id)`.
    pub fn list_submissions(&self, network: String, account_id: String) -> Result<String, String> {
        let rows = self.backend.list_submissions(&network, &account_id)?;
        serde_json::to_string(&rows).map_err(|e| e.to_string())
    }

    /// Reads a cached JSON string by key from `redb`.
    pub fn get_cache(&self, key: String) -> Result<Option<String>, String> {
        self.backend.get_cache(&key)
    }

    /// Writes a cached JSON string by key into `redb`.
    pub fn set_cache(&self, key: String, value_json: String) -> Result<bool, String> {
        self.backend.set_cache(&key, &value_json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_db_path(label: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "fresnica-store-test-{}-{}-{}",
            label,
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        dir.join("fresnica.redb")
    }

    #[test]
    fn https_origin_normalization_rejects_unsafe_inputs() {
        assert_eq!(
            normalize_https_origin("HTTPS://Example.COM:443/").unwrap(),
            "https://example.com"
        );
        assert_eq!(
            normalize_https_origin("https://App.Stellar.Org:8443").unwrap(),
            "https://app.stellar.org:8443"
        );
        assert!(normalize_https_origin("http://example.com").is_err());
        assert!(normalize_https_origin("https://user@example.com").is_err());
        assert!(normalize_https_origin("https://example.com/path").is_err());
        assert!(normalize_https_origin("https://example.com?a=1").is_err());
    }

    #[test]
    fn redb_persists_across_reopen_and_cascades_account_removal() {
        let path = temp_db_path("cascade");
        let store = StoreBackend::open(&path).unwrap();

        let acct = WalletAccountRecord {
            id: "acc-1".to_owned(),
            network: "testnet".to_owned(),
            label: "Primary".to_owned(),
            address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR".to_owned(),
            kind: "classic".to_owned(),
            protected: true,
            envelope_json: Some("{\"v\":1}".to_owned()),
            created_at: 100,
        };
        store.upsert_account(acct).unwrap();

        store
            .grant_dapp_origin(
                "testnet",
                "acc-1",
                "https://DApp.Example.com/",
                vec!["signMessage".to_owned()],
            )
            .unwrap();
        store
            .grant_dapp_origin("testnet", "acc-2", "https://other.example.com", vec![])
            .unwrap();
        store
            .record_submission(SubmissionRecord {
                tx_hash: "abc123".to_owned(),
                network: "testnet".to_owned(),
                account_id: "acc-1".to_owned(),
                kind: "payment".to_owned(),
                status: "signed".to_owned(),
                summary: "10 XLM".to_owned(),
                created_at: 1,
                updated_at: 1,
            })
            .unwrap();
        store
            .set_cache("horizon:testnet:acc-1:balances", "{\"xlm\":\"100\"}")
            .unwrap();
        store
            .upsert_contact(ContactRecord {
                id: "c-1".to_owned(),
                name: "Alice".to_owned(),
                address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR".to_owned(),
                memo_type: Some("text".to_owned()),
                memo_value: Some("hi".to_owned()),
                network: "testnet".to_owned(),
            })
            .unwrap();

        let store2 = StoreBackend::open(&path).unwrap();
        assert_eq!(store2.list_accounts("testnet").unwrap().len(), 1);
        assert_eq!(store2.list_dapp_grants("testnet", "acc-1").unwrap().len(), 1);
        assert_eq!(store2.list_contacts().unwrap().len(), 1);
        assert_eq!(store2.list_submissions("testnet", "acc-1").unwrap().len(), 1);
        assert!(store2
            .get_cache("horizon:testnet:acc-1:balances")
            .unwrap()
            .is_some());

        assert!(store2.remove_account("testnet", "acc-1").unwrap());
        assert_eq!(store2.list_accounts("testnet").unwrap().len(), 0);
        assert_eq!(store2.list_dapp_grants("testnet", "acc-1").unwrap().len(), 0);
        assert_eq!(store2.list_dapp_grants("testnet", "acc-2").unwrap().len(), 1);
        assert_eq!(store2.list_submissions("testnet", "acc-1").unwrap().len(), 0);
        assert!(store2
            .get_cache("horizon:testnet:acc-1:balances")
            .unwrap()
            .is_none());
        assert!(store2.remove_contact("c-1").unwrap());
        assert_eq!(store2.list_contacts().unwrap().len(), 0);

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
