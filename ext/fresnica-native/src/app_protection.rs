//! Rust enforcement of ref-mobile newPassphrasePolicy.ts (dd4227b7).
use regex::Regex;
use std::sync::OnceLock;
use fresnica_client::{WalletRecord, WalletStorage};
use fresnica_client::wallet::verify_passcode;

pub fn assert_new_passphrase(value: &str, short_risk_accepted: bool) -> Result<(), String> {
    static WS: OnceLock<Regex> = OnceLock::new();
    static NUMERIC: OnceLock<Regex> = OnceLock::new();
    static AFFIX: OnceLock<Regex> = OnceLock::new();
    let lowered = value.to_ascii_lowercase();
    let text = WS.get_or_init(|| Regex::new(r"[\p{White_Space}\u{FEFF}]").unwrap()).replace_all(&lowered, "");
    let characters: Vec<char> = text.chars().collect();
    let common = ["password","password123","password123!","letmein","qwerty","qwerty123","changeme","iloveyou","admin","welcome","correcthorsebatterystaple"];
    let sequences = ["abcdefghijklmnopqrstuvwxyz","zyxwvutsrqponmlkjihgfedcba","qwertyuiopasdfghjklzxcvbnm","mnbvcxzlkjhgfdsapoiuytrewq"];
    let stripped = AFFIX.get_or_init(|| Regex::new(r"^[\p{N}\p{P}\p{S}]+|[\p{N}\p{P}\p{S}]+$").unwrap()).replace_all(&text, "");
    let repeated = (1..=characters.len()/2).any(|w| characters.len()%w == 0 && characters.iter().enumerate().all(|(i,c)| *c == characters[i%w]));
    if value.is_empty() { return Err("app-passphrase-empty".to_owned()); }
    if characters.len() < 2 { return Err("app-passphrase-predictable".to_owned()); }
    if NUMERIC.get_or_init(|| Regex::new(r"^\p{N}+$").unwrap()).is_match(&text) { return Err("app-passphrase-numeric-only".to_owned()); }
    if common.contains(&text.as_ref()) || common.contains(&stripped.as_ref()) || repeated ||
        (text.encode_utf16().count() >= 4 && sequences.iter().any(|s| s.contains(text.as_ref()))) {
        return Err("app-passphrase-predictable".to_owned());
    }
    if value.chars().count() < 15 && !short_risk_accepted { return Err("app-passphrase-short-risk-required".to_owned()); }
    Ok(())
}

/// Verify every protected record, not the first wallet whose credential works.
/// Never normalize the passphrase bytes.
pub fn verify_all(records: &[WalletRecord], passphrase: &str) -> Result<bool, String> {
    let mut count = 0;
    let mut verified = true;
    for record in records.iter().filter(|r| !r.watch_only()) {
        count += 1;
        verified &= verify_passcode(record, passphrase).is_ok();
    }
    Ok(count > 0 && verified)
}

pub fn authorize_provision(storage: &WalletStorage, passphrase: &str, confirmation: &str, short_risk: bool) -> Result<Vec<WalletRecord>, String> {
    let inventory = storage.list()?;
    if inventory.iter().any(|r| !r.watch_only()) {
        if !verify_all(&inventory, passphrase)? { return Err("invalid-passcode".to_owned()); }
    } else {
        assert_new_passphrase(passphrase, short_risk)?;
        if passphrase != confirmation { return Err("app-passphrase-confirmation-mismatch".to_owned()); }
    }
    Ok(inventory)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn original_policy_vectors() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../../../src/core/ref/new-passphrase-vectors.json")).unwrap();
        for row in vectors.as_array().unwrap() {
            let value = row["value"].as_str().unwrap();
            assert_eq!(assert_new_passphrase(value, true).is_ok(), row["allowed"].as_bool().unwrap());
        }
        assert!(assert_new_passphrase("river sky", false).is_err());
    }
}
