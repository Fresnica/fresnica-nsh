use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use stellar_xdr::MuxedAccount;

use fresnica_sdk::{FresnicaSdk, SdkAccountKind};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Contact {
    pub name: String,
    pub address: String,
    #[serde(default)]
    pub memo: Option<String>,
    /// Old Python/NSH rows omit this field; an untyped existing value is text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memo_type: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedDestination {
    pub address: String,
    pub memo: Option<String>,
    pub memo_type: Option<String>,
    pub contact_name: Option<String>,
}

pub struct ContactStore {
    path: PathBuf,
}

impl ContactStore {
    pub fn for_home(home: &Path) -> Self {
        Self {
            path: home.join("contacts.json"),
        }
    }

    pub fn list(&self) -> Result<Vec<Contact>, String> {
        let mut contacts = self.load()?;
        contacts.sort_by_key(|contact| name_key(&contact.name));
        Ok(contacts)
    }

    pub fn find(&self, name: &str) -> Result<Option<Contact>, String> {
        let key = name_key_checked(name)?;
        Ok(self
            .load()?
            .into_iter()
            .find(|contact| name_key(&contact.name) == key))
    }

    pub fn add(&self, name: &str, address: &str, memo: Option<&str>) -> Result<Contact, String> {
        // Retain the legacy text-only API and historical trimming behavior.
        let contact = normalize_legacy_contact(name, address, memo)?;
        // Old records remain readable, but a newly stored text default must
        // be safe to use in a Stellar payment.
        if contact.memo.as_ref().is_some_and(|value| value.len() > 28) {
            return Err("Text memo must be at most 28 UTF-8 bytes".to_owned());
        }
        self.insert(contact)
    }

    pub fn add_typed(
        &self, name: &str, address: &str, memo: Option<&str>, memo_type: Option<&str>,
    ) -> Result<Contact, String> {
        self.insert(normalize_typed_contact(name, address, memo, memo_type)?)
    }

    fn insert(&self, contact: Contact) -> Result<Contact, String> {
        let mut contacts = self.load()?;
        let key = name_key(&contact.name);
        if contacts
            .iter()
            .any(|existing| name_key(&existing.name) == key)
        {
            return Err(format!("Contact already exists: {}", contact.name));
        }
        contacts.push(contact.clone());
        self.save(&contacts)?;
        Ok(contact)
    }

    /// Validate replacement before a single durable write. A failed edit
    /// never removes the old record (or restores its memo as implicit text).
    pub fn update_typed(
        &self, old_name: &str, new_name: &str, address: &str,
        memo: Option<&str>, memo_type: Option<&str>,
    ) -> Result<Contact, String> {
        let old_key = name_key_checked(old_name)?;
        let mut contacts = self.load()?;
        let index = contacts.iter().position(|row| name_key(&row.name) == old_key)
            .ok_or_else(|| format!("Contact not found: {old_name}"))?;
        if memo_type.is_none() && contacts[index].memo_type.as_deref().is_some_and(|kind| kind != "text") {
            return Err("Contact memo type must be specified when editing a typed memo".to_owned());
        }
        let contact = normalize_typed_contact(new_name, address, memo, memo_type)?;
        let key = name_key(&contact.name);
        if contacts.iter().enumerate().any(|(i, existing)| i != index && name_key(&existing.name) == key) {
            return Err(format!("Contact already exists: {}", contact.name));
        }
        contacts[index] = contact.clone();
        self.save(&contacts)?;
        Ok(contact)
    }

    pub fn remove(&self, name: &str) -> Result<Contact, String> {
        let key = name_key_checked(name)?;
        let mut contacts = self.load()?;
        let index = contacts
            .iter()
            .position(|contact| name_key(&contact.name) == key)
            .ok_or_else(|| format!("Contact not found: {name}"))?;
        let removed = contacts.remove(index);
        self.save(&contacts)?;
        Ok(removed)
    }

    fn load(&self) -> Result<Vec<Contact>, String> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let text = fs::read_to_string(&self.path)
            .map_err(|_| format!("Unable to read contacts: {}", self.path.display()))?;
        let raw: Vec<Contact> = serde_json::from_str(&text)
            .map_err(|_| format!("Unable to read contacts: {}", self.path.display()))?;
        let mut contacts = Vec::with_capacity(raw.len());
        let mut seen = Vec::with_capacity(raw.len());
        for value in raw {
            let contact = if value.memo_type.is_none() {
                // Do not reject otherwise-readable old contact books because
                // a historical free-form text value is too long to send.
                normalize_legacy_contact(&value.name, &value.address, value.memo.as_deref())
            } else {
                normalize_typed_contact(&value.name, &value.address,
                    value.memo.as_deref(), value.memo_type.as_deref())
            }.map_err(|_| "Contact address book is malformed".to_owned())?;
            let key = name_key(&contact.name);
            if seen.iter().any(|item| item == &key) {
                return Err("Contact address book contains duplicate names".to_owned());
            }
            seen.push(key);
            contacts.push(contact);
        }
        Ok(contacts)
    }

    fn save(&self, contacts: &[Contact]) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| format!("Unable to write contacts: {}", self.path.display()))?;
        }
        let text = serde_json::to_string_pretty(contacts)
            .map_err(|_| format!("Unable to write contacts: {}", self.path.display()))?
            + "\n";
        let mut temporary_name: OsString = self.path.as_os_str().to_owned();
        temporary_name.push(".tmp");
        let temporary = PathBuf::from(temporary_name);
        let result = (|| {
            fs::write(&temporary, text)
                .map_err(|_| format!("Unable to write contacts: {}", self.path.display()))?;
            restrict_file(&temporary)?;
            #[cfg(windows)]
            if self.path.exists() {
                fs::remove_file(&self.path)
                    .map_err(|_| format!("Unable to write contacts: {}", self.path.display()))?;
            }
            fs::rename(&temporary, &self.path)
                .map_err(|_| format!("Unable to write contacts: {}", self.path.display()))?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }
}

pub fn resolve_destination(
    store: &ContactStore,
    destination: &str,
    explicit_memo: Option<&str>,
) -> Result<ResolvedDestination, String> {
    let (explicit_memo, memo_type) = match explicit_memo {
        Some("") => (None, Some("none")),
        Some(value) => (Some(value), Some("text")),
        None => (None, None),
    };
    let resolved = resolve_destination_typed(store, destination, explicit_memo, memo_type)?;
    // Legacy callers only know PaymentMemo::Text. Never give them a
    // hash/id/return in the text slot to be reinterpreted.
    if resolved.memo_type.as_deref().is_some_and(|kind| kind != "text") {
        return Err("Contact requires its explicit typed memo".to_owned());
    }
    Ok(resolved)
}

/// Resolves an alias without discarding its memo type. Explicit values take
/// precedence over the alias; an explicit "none" suppresses its default.
pub fn resolve_destination_typed(
    store: &ContactStore,
    destination: &str,
    explicit_memo: Option<&str>,
    explicit_memo_type: Option<&str>,
) -> Result<ResolvedDestination, String> {
    let destination = destination.trim();
    let contact = if MuxedAccount::from_str(destination)
        .is_ok_and(|address| address.to_string() == destination) {
        None
    } else {
        store.find(destination)?
    };
    let (memo, memo_type) = if explicit_memo.is_some() || explicit_memo_type.is_some() {
        normalize_typed_memo(explicit_memo, explicit_memo_type)?
    } else if let Some(row) = contact.as_ref() {
        normalize_typed_memo(row.memo.as_deref(), row.memo_type.as_deref())?
    } else {
        (None, None)
    };
    Ok(ResolvedDestination {
        address: contact.as_ref().map(|row| row.address.clone())
            .unwrap_or_else(|| destination.to_owned()),
        memo,
        memo_type,
        contact_name: contact.map(|row| row.name),
    })
}

fn normalize_identity(name: &str, address: &str, strict_name: bool) -> Result<(String,String),String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Contact name cannot be empty".to_owned());
    }
    if strict_name && (name.encode_utf16().count() > 30 ||
        name.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')) {
        return Err("Contact name is invalid".to_owned());
    }
    let address = address.trim();
    let identity = FresnicaSdk::new()
        .parse_account(address.to_owned())
        .map_err(|_| "Contact address is not a valid Stellar G... account".to_owned())?;
    if identity.kind != SdkAccountKind::Classic || identity.address != address {
        return Err("Contact address is not a valid Stellar G... account".to_owned());
    }
    Ok((name.to_owned(), address.to_owned()))
}

fn normalize_legacy_contact(name: &str, address: &str, memo: Option<&str>) -> Result<Contact, String> {
    let (name, address) = normalize_identity(name, address, false)?;
    let memo = memo.map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned);
    Ok(Contact { name, address, memo, memo_type: None })
}

fn normalize_typed_contact(
    name: &str, address: &str, memo: Option<&str>, memo_type: Option<&str>,
) -> Result<Contact, String> {
    let (name, address) = normalize_identity(name, address, true)?;
    let (memo, memo_type) = normalize_typed_memo(memo, memo_type)?;
    Ok(Contact { name, address, memo, memo_type })
}

/// Mirrors dd4227b7 validateContactMemo/validatePaymentMemo. Text retains
/// exact spaces and is limited to 28 UTF-8 bytes; ID is canonical u64 decimal;
/// hash/return are exactly 32 bytes of case-normalized hexadecimal.
fn normalize_typed_memo(
    memo: Option<&str>, memo_type: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    let kind = memo_type.unwrap_or(if memo.is_some() { "text" } else { "none" });
    if kind == "none" {
        if memo.is_some_and(|v| !v.is_empty()) {
            return Err("Contact memo type/value mismatch".to_owned());
        }
        return Ok((None, None));
    }
    let value = memo.filter(|value| !value.is_empty())
        .ok_or_else(|| "Contact memo cannot be empty".to_owned())?;
    let canonical = match kind {
        "text" => {
            if value.len() > 28 {
                return Err("Text memo must be at most 28 UTF-8 bytes".to_owned());
            }
            value.to_owned()
        }
        "id" => {
            let value = value.trim();
            if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err("ID memo must be an unsigned 64-bit integer".to_owned());
            }
            value.parse::<u64>().map_err(|_| "ID memo must be an unsigned 64-bit integer".to_owned())?.to_string()
        }
        "hash" | "return" => {
            let value = value.trim();
            if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(format!("{kind} memo must be a valid 64-character hexadecimal string"));
            }
            value.to_ascii_lowercase()
        }
        _ => return Err("Contact memo type is invalid".to_owned()),
    };
    Ok((Some(canonical), Some(kind.to_owned())))
}

fn name_key_checked(name: &str) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("Contact name cannot be empty".to_owned());
    }
    Ok(name_key(name))
}

fn name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

#[cfg(unix)]
fn restrict_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|_| "Unable to protect contacts file".to_owned())
}

#[cfg(not(unix))]
fn restrict_file(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    const ALICE: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const BOB: &str = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    const MUXED_ALICE: &str =
        "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAABUTGI4";

    fn store(label: &str) -> ContactStore {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        ContactStore::for_home(&std::env::temp_dir().join(format!(
            "fresnica-contacts-{label}-{}-{nonce}",
            std::process::id()
        )))
    }

    #[test]
    fn persists_python_compatible_contacts_and_case_insensitive_names() {
        let store = store("roundtrip");
        let contact = store.add(" Alice ", ALICE, Some(" 12345 ")).unwrap();
        assert_eq!(contact.name, "Alice");
        assert_eq!(contact.memo.as_deref(), Some("12345"));
        assert_eq!(store.find("alice").unwrap(), Some(contact.clone()));
        assert!(store.add("ALICE", BOB, None).is_err());

        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&store.path).unwrap()).unwrap();
        assert_eq!(raw[0]["name"], "Alice");
        assert_eq!(raw[0]["address"], ALICE);
        assert_eq!(raw[0]["memo"], "12345");
    }

    #[test]
    fn accepts_python_contact_without_memo_field() {
        let store = store("missing-memo");
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(
            &store.path,
            format!(r#"[{{"name":"Alice","address":"{ALICE}"}}]"#),
        )
        .unwrap();
        let contact = store.find("alice").unwrap().unwrap();
        assert_eq!(contact.address, ALICE);
        assert_eq!(contact.memo, None);
    }

    #[test]
    fn removes_contacts_and_rejects_invalid_addresses() {
        let store = store("remove");
        store.add("Bob", BOB, None).unwrap();
        assert_eq!(store.remove("bob").unwrap().name, "Bob");
        assert!(store.list().unwrap().is_empty());
        assert!(store.add("bad", "not-an-address", None).is_err());
    }

    #[test]
    fn destination_resolution_prefers_explicit_memo() {
        let store = store("resolve");
        store.add("Alice", ALICE, Some("default-memo")).unwrap();

        let resolved = resolve_destination(&store, "ALICE", None).unwrap();
        assert_eq!(resolved.address, ALICE);
        assert_eq!(resolved.memo.as_deref(), Some("default-memo"));
        assert_eq!(resolved.contact_name.as_deref(), Some("Alice"));

        let explicit = resolve_destination(&store, "alice", Some("explicit")).unwrap();
        assert_eq!(explicit.memo.as_deref(), Some("explicit"));
    }

    #[test]
    fn destination_resolution_does_not_allow_alias_to_shadow_direct_address() {
        let store = store("direct-address");
        store.add(ALICE, BOB, Some("shadowed-memo")).unwrap();

        let resolved = resolve_destination(&store, ALICE, Some("direct-memo")).unwrap();
        assert_eq!(resolved.address, ALICE);
        assert_eq!(resolved.memo.as_deref(), Some("direct-memo"));
        assert_eq!(resolved.contact_name, None);
    }

    #[test]
    fn destination_resolution_does_not_allow_alias_to_shadow_direct_muxed_address() {
        let store = store("direct-muxed-address");
        store.add(MUXED_ALICE, BOB, Some("shadowed-memo")).unwrap();

        let resolved = resolve_destination(&store, MUXED_ALICE, Some("direct-memo")).unwrap();
        assert_eq!(resolved.address, MUXED_ALICE);
        assert_eq!(resolved.memo.as_deref(), Some("direct-memo"));
        assert_eq!(resolved.contact_name, None);
    }

    #[test]
    fn typed_memos_round_trip_and_match_original_canonical_rules() {
        let store = store("typed-canonical");
        let text = store.add_typed("Text", ALICE, Some("  exact text  "), Some("text")).unwrap();
        assert_eq!(text.memo.as_deref(), Some("  exact text  "));
        let id = store.add_typed("Id", ALICE, Some(" 00018446744073709551615 "), Some("id")).unwrap();
        assert_eq!(id.memo.as_deref(), Some("18446744073709551615"));
        let hash = "AB".repeat(32);
        let hash_contact = store.add_typed("Hash", ALICE, Some(&hash), Some("hash")).unwrap();
        let return_contact = store.add_typed("Return", ALICE, Some(&hash), Some("return")).unwrap();
        assert_eq!(hash_contact.memo, Some("ab".repeat(32)));
        assert_eq!(return_contact.memo_type.as_deref(), Some("return"));
        assert_ne!(hash_contact.memo_type, return_contact.memo_type);
        for item in [text, id, hash_contact, return_contact] {
            assert_eq!(store.find(&item.name).unwrap().unwrap(), item);
        }
        assert!(store.add_typed("UTF8 exact", ALICE, Some(&"界".repeat(9)), Some("text")).is_ok());
        assert!(store.add_typed("UTF8 too long", ALICE, Some(&"界".repeat(10)), Some("text")).is_err());
        assert!(store.add_typed("ID overflow", ALICE, Some("18446744073709551616"), Some("id")).is_err());
        assert!(store.add_typed("ID plus", ALICE, Some("+1"), Some("id")).is_err());
        assert!(store.add_typed("Short hash", ALICE, Some("ffff"), Some("hash")).is_err());
        assert!(store.add_typed("Invalid return", ALICE, Some(&"gg".repeat(32)), Some("return")).is_err());
        assert!(store.add_typed("Invalid kind", ALICE, Some("1"), Some("hex")).is_err());
        assert!(store.add_typed("Missing value", ALICE, None, Some("id")).is_err());
        assert!(store.add_typed("Empty text", ALICE, Some(""), Some("text")).is_err());
        assert!(store.add_typed("Type mismatch", ALICE, Some("text"), Some("none")).is_err());
    }

    #[test]
    fn typed_alias_never_becomes_plain_text_and_explicit_none_clears_default() {
        let store = store("typed-resolution");
        store.add_typed("Exchange", BOB, Some("0007"), Some("id")).unwrap();
        // Legacy APIs cannot convert a nontext default into PaymentMemo::Text.
        assert!(resolve_destination(&store, "exchange", None).is_err());
        let resolved = resolve_destination_typed(&store, "exchange", None, None).unwrap();
        assert_eq!(resolved.address, BOB);
        assert_eq!(resolved.memo.as_deref(), Some("7"));
        assert_eq!(resolved.memo_type.as_deref(), Some("id"));
        assert_eq!(resolved.contact_name.as_deref(), Some("Exchange"));
        let explicit = resolve_destination_typed(&store, "exchange", Some("  literal "), Some("text")).unwrap();
        assert_eq!(explicit.memo.as_deref(), Some("  literal "));
        assert_eq!(explicit.memo_type.as_deref(), Some("text"));
        let cleared = resolve_destination_typed(&store, "exchange", None, Some("none")).unwrap();
        assert_eq!(cleared.memo, None);
        assert_eq!(cleared.memo_type, None);
        let legacy_override = resolve_destination(&store, "exchange", Some("explicit")).unwrap();
        assert_eq!(legacy_override.memo_type.as_deref(), Some("text"));
        // Direct public address does not infer an exchange alias memo.
        let direct = resolve_destination_typed(&store, BOB, None, None).unwrap();
        assert_eq!(direct.memo, None);
        assert_eq!(direct.contact_name, None);
    }

    #[test]
    fn legacy_rows_remain_readable_and_do_not_reinterpret_numeric_text() {
        let store = store("typed-legacy");
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(&store.path, format!(r#"[{{"name":"Legacy","address":"{ALICE}","memo":" 123 "}},{{"name":"Long","address":"{BOB}","memo":"{}"}}]"#, "x".repeat(29))).unwrap();
        let legacy = store.find("Legacy").unwrap().unwrap();
        assert_eq!(legacy.memo.as_deref(), Some("123"));
        assert_eq!(legacy.memo_type, None);
        let resolved = resolve_destination_typed(&store, "legacy", None, None).unwrap();
        assert_eq!(resolved.memo_type.as_deref(), Some("text"));
        assert_eq!(resolved.memo.as_deref(), Some("123"));
        assert_eq!(store.find("Long").unwrap().unwrap().memo.unwrap().len(), 29);
        assert!(resolve_destination_typed(&store, "Long", None, None).is_err());
        store.add_typed("Id", BOB, Some("123"), Some("id")).unwrap();
        let raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(&store.path).unwrap()).unwrap();
        let old = raw.as_array().unwrap().iter().find(|row| row["name"] == "Legacy").unwrap();
        assert!(old.get("memo_type").is_none());
        let new = raw.as_array().unwrap().iter().find(|row| row["name"] == "Id").unwrap();
        assert_eq!(new["memo_type"], "id");
    }

    #[test]
    fn typed_edit_validates_before_mutating_and_legacy_edit_cannot_downgrade() {
        let store = store("typed-atomic-edit");
        let original = store.add_typed("Account", ALICE, Some("007"), Some("id")).unwrap();
        store.add("Other", BOB, None).unwrap();
        let before = fs::read(&store.path).unwrap();
        assert!(store.update_typed("Account", "Account", ALICE, Some("7"), None).is_err());
        assert!(store.update_typed("Account", "OTHER", ALICE, Some("7"), Some("id")).is_err());
        assert!(store.update_typed("Account", "Renamed", ALICE, Some("-7"), Some("id")).is_err());
        assert_eq!(fs::read(&store.path).unwrap(), before);
        assert_eq!(store.find("Account").unwrap().unwrap(), original);
        let updated = store.update_typed("account", "Renamed", BOB, Some(" 0008 "), Some("id")).unwrap();
        assert_eq!(updated.memo.as_deref(), Some("8"));
        assert_eq!(updated.memo_type.as_deref(), Some("id"));
        assert!(store.find("Account").unwrap().is_none());
        assert_eq!(store.find("renamed").unwrap(), Some(updated));
    }

}
