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

static DB_POOL: OnceLock<Mutex<HashMap<PathBuf, Arc<Database>>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DappGrantRecord {
    pub network: String,
    pub wallet_name: String,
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
        let net = normalize_network(network)?;
        if wallet_name.trim().is_empty() {
            return Err("wallet name required".to_owned());
        }
        let origin = normalize_https_origin(raw_origin)?;
        let record = DappGrantRecord {
            network: net.clone(),
            wallet_name: wallet_name.to_owned(),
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
}
