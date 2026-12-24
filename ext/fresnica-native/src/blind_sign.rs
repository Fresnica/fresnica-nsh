//! Rust anti-blind-signing review ticket gate & risk classifier (Phase 2 P2-4).
//!
//! Every external dApp / WalletConnect / `web+stellar:tx:` signing request MUST first
//! obtain a single-use `review_id` bound to `(kind, network, wallet, xdr_b64, tx_hash)`.
//! Signing calls verify & consume the ticket inside Rust so JS cannot bypass review.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::ops;
use crate::sep7::{inspect_auth_entry_xdr, inspect_external_xdr};

pub const REVIEW_TTL: Duration = Duration::from_secs(120);
pub const HIGH_FEE_WARN_STROOPS: u64 = 5_000_000; // 0.5 XLM

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewKind {
    Transaction,
    AuthEntry,
}

#[derive(Debug, Clone)]
struct ReviewTicket {
    kind: ReviewKind,
    network: String,
    wallet_name: String,
    xdr_b64: String,
    hash_hex: String,
    expires_at: Instant,
}

pub struct BlindSignGate {
    seq: AtomicU64,
    tickets: std::sync::Mutex<HashMap<String, ReviewTicket>>,
}

impl BlindSignGate {
    pub fn new() -> Self {
        Self {
            seq: AtomicU64::new(1),
            tickets: std::sync::Mutex::new(HashMap::new()),
        }
    }

    pub fn clear(&self) {
        if let Ok(mut tickets) = self.tickets.lock() { tickets.clear(); }
    }

    pub fn issue(
        &self,
        kind: ReviewKind,
        network: &str,
        wallet_name: &str,
        xdr_b64: &str,
        hash_hex: &str,
    ) -> Result<String, String> {
        let now = Instant::now();
        let n = self.seq.fetch_add(1, Ordering::Relaxed);
        let id = format!("rev-{n}-{}", &hash_hex.chars().take(12).collect::<String>());
        let mut map = self
            .tickets
            .lock()
            .map_err(|_| "review ticket store poisoned".to_owned())?;
        // Prune expired entries opportunistically
        map.retain(|_, v| v.expires_at > now);
        map.insert(
            id.clone(),
            ReviewTicket {
                kind,
                network: network.to_owned(),
                wallet_name: wallet_name.to_owned(),
                xdr_b64: xdr_b64.trim().to_owned(),
                hash_hex: hash_hex.to_owned(),
                expires_at: now + REVIEW_TTL,
            },
        );
        Ok(id)
    }

    /// Verifies and consumes a review ticket atomically (single-use anti-TOCTOU gate).
    pub fn consume(
        &self,
        review_id: &str,
        expected_kind: ReviewKind,
        expected_network: &str,
        expected_wallet: &str,
        expected_xdr_b64: &str,
    ) -> Result<(), String> {
        let mut map = self
            .tickets
            .lock()
            .map_err(|_| "review ticket store poisoned".to_owned())?;
        let ticket = map
            .remove(review_id.trim())
            .ok_or_else(|| "ERR_REVIEW_REQUIRED: missing or already-used review ticket".to_owned())?;
        if ticket.expires_at <= Instant::now() {
            return Err("ERR_REVIEW_EXPIRED: transaction review expired; review again".to_owned());
        }
        if ticket.kind != expected_kind {
            return Err("ERR_REVIEW_MISMATCH: review kind mismatch".to_owned());
        }
        if ticket.network != expected_network || ticket.wallet_name != expected_wallet {
            return Err("ERR_REVIEW_MISMATCH: wallet or network changed since review".to_owned());
        }
        if ticket.xdr_b64 != expected_xdr_b64.trim() {
            return Err("ERR_REVIEW_MISMATCH: XDR payload tampered after review".to_owned());
        }
        Ok(())
    }
}

/// Classifies structured risks from an inspected transaction envelope.
pub fn classify_tx_risks(inspected: &Value, memo_missing_required: bool) -> (String, Vec<String>) {
    let mut codes: Vec<String> = Vec::new();
    let mut level_rank = 0u8; // 0=low, 1=medium, 2=high, 3=critical

    let fee = inspected
        .get("feeStroops")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if fee >= HIGH_FEE_WARN_STROOPS {
        codes.push("RISK_HIGH_FEE".to_owned());
        level_rank = level_rank.max(2);
    }

    if memo_missing_required {
        codes.push("RISK_MISSING_REQUIRED_MEMO".to_owned());
        level_rank = level_rank.max(2);
    }

    if inspected.get("isFeeBump").and_then(Value::as_bool) == Some(true) {
        codes.push("RISK_FEE_BUMP_WRAPPER".to_owned());
        level_rank = level_rank.max(1);
    }

    let ops = inspected
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut has_soroban = false;
    for op in ops {
        let name = op.as_str().unwrap_or("");
        match name {
            "AccountMerge" => {
                codes.push("RISK_ACCOUNT_MERGE".to_owned());
                level_rank = level_rank.max(3);
            }
            "SetOptions" => {
                codes.push("RISK_SET_OPTIONS".to_owned());
                level_rank = level_rank.max(3);
            }
            "ChangeTrust" => {
                codes.push("RISK_CHANGE_TRUST".to_owned());
                level_rank = level_rank.max(1);
            }
            "InvokeHostFunction" | "ExtendFootprintTtl" | "RestoreFootprint" => {
                has_soroban = true;
            }
            _ => {}
        }
    }

    if has_soroban {
        level_rank = level_rank.max(1);
    }

    codes.sort();
    codes.dedup();
    let level = match level_rank {
        3 => "critical",
        2 => "high",
        1 => "medium",
        _ => "low",
    };
    (level.to_owned(), codes)
}

/// Calls Soroban RPC `simulateTransaction` to surface balance/event deltas before signing.
/// Never panics or silently hides failure: returns explicit `simulationStatus`.
pub fn simulate_soroban_tx(rpc_url: &str, tx_xdr_b64: &str) -> Value {
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "simulateTransaction",
        "params": { "transaction": tx_xdr_b64.trim() }
    });
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(6)))
        .build()
        .new_agent();
    let resp = match agent
        .post(rpc_url)
        .header("Content-Type", "application/json")
        .send_json(&body)
    {
        Ok(r) => r,
        Err(e) => {
            return json!({
                "status": "unavailable",
                "error": format!("simulation RPC unreachable: {e}"),
                "events": [],
                "authCount": 0,
            });
        }
    };
    let parsed: Value = match resp.into_body().read_json() {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "status": "unavailable",
                "error": format!("simulation response unreadable: {e}"),
                "events": [],
                "authCount": 0,
            });
        }
    };
    let result = &parsed["result"];
    if let Some(err) = result.get("error").and_then(Value::as_str) {
        return json!({
            "status": "failed",
            "error": err,
            "events": [],
            "authCount": 0,
        });
    }
    let min_resource_fee = result
        .get("minResourceFee")
        .and_then(Value::as_str)
        .unwrap_or("0");
    let events_count = result
        .get("events")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);
    let auth_count = result
        .get("results")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|r| r.get("auth"))
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);
    json!({
        "status": "ok",
        "minResourceFee": min_resource_fee,
        "eventsCount": events_count,
        "authCount": auth_count,
    })
}

/// Full blind-sign transaction review packet (XDR inspect + risk codes + optional Soroban sim + `reviewId`).
pub fn build_tx_review_packet(
    issue: impl FnOnce(&str) -> Result<String, String>,
    network: &str,
    wallet_name: &str,
    xdr_b64: &str,
    origin: &str,
    memo_missing_required: bool,
    verified_cancel_ids: Vec<String>,
    cancel_offer_count: usize,
    rpc_url: Option<&str>,
) -> Result<Value, String> {
    let inspected = inspect_external_xdr(xdr_b64, network)?;
    let hash_hex = inspected
        .get("txHashHex")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let has_invoke = inspected
        .get("operations")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some("InvokeHostFunction")))
        .unwrap_or(false);

    let (mut risk_level, mut risk_codes) = classify_tx_risks(&inspected, memo_missing_required);
    let simulation = if has_invoke {
        let url = rpc_url.unwrap_or_else(|| ops::default_soroban_rpc_url(network));
        let sim = simulate_soroban_tx(url, xdr_b64);
        if sim.get("status").and_then(Value::as_str) != Some("ok") {
            risk_codes.push("RISK_UNSIMULATED_CONTRACT".to_owned());
            if risk_level == "low" || risk_level == "medium" {
                risk_level = "high".to_owned();
            }
        }
        Some(sim)
    } else {
        None
    };

    risk_codes.sort();
    risk_codes.dedup();
    let review_id = issue(&hash_hex)?;
    Ok(json!({
        "reviewId": review_id,
        "origin": origin,
        "network": network,
        "wallet": wallet_name,
        "riskLevel": risk_level,
        "riskCodes": risk_codes,
        "memoMissingRequired": memo_missing_required,
        "cancelOfferCount": cancel_offer_count,
        "verifiedCancelOfferIds": verified_cancel_ids,
        "simulation": simulation,
        "inspected": inspected,
    }))
}

/// Full blind-sign review packet for Soroban `SUBMIT_AUTH_ENTRY`.
pub fn build_auth_review_packet(
    gate: &BlindSignGate,
    network: &str,
    wallet_name: &str,
    entry_xdr_b64: &str,
    origin: &str,
) -> Result<Value, String> {
    let inspected = inspect_auth_entry_xdr(entry_xdr_b64, network)?;
    let mut risk_codes: Vec<String> = Vec::new();
    let mut risk_level = "medium".to_owned();
    if inspected.get("networkMatches").and_then(Value::as_bool) == Some(false) {
        risk_codes.push("RISK_NETWORK_MISMATCH".to_owned());
        risk_level = "critical".to_owned();
    }
    let hash_hex = inspected
        .get("networkIdHex")
        .and_then(Value::as_str)
        .unwrap_or("auth")
        .to_owned();
    let review_id = gate.issue(ReviewKind::AuthEntry, network, wallet_name, entry_xdr_b64, &hash_hex)?;
    Ok(json!({
        "reviewId": review_id,
        "origin": origin,
        "network": network,
        "wallet": wallet_name,
        "riskLevel": risk_level,
        "riskCodes": risk_codes,
        "inspected": inspected,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_ticket_is_single_use_and_detects_tampering() {
        let gate = BlindSignGate::new();
        let id = gate
            .issue(ReviewKind::Transaction, "testnet", "W1", "AAA=", "deadbeef")
            .unwrap();
        // Tampered XDR must fail and destroy ticket
        assert!(gate
            .consume(&id, ReviewKind::Transaction, "testnet", "W1", "BBB=")
            .unwrap_err()
            .starts_with("ERR_REVIEW_MISMATCH"));
        // Replaying the same ID must fail
        assert!(gate
            .consume(&id, ReviewKind::Transaction, "testnet", "W1", "AAA=")
            .unwrap_err()
            .starts_with("ERR_REVIEW_REQUIRED"));

        let id2 = gate
            .issue(ReviewKind::Transaction, "testnet", "W1", "AAA=", "cafebabe")
            .unwrap();
        assert!(gate
            .consume(&id2, ReviewKind::Transaction, "testnet", "W1", "AAA=")
            .is_ok());
        assert!(gate
            .consume(&id2, ReviewKind::Transaction, "testnet", "W1", "AAA=")
            .is_err());
    }

    #[test]
    fn risk_classifier_flags_critical_and_high_ops() {
        let tx = json!({
            "feeStroops": 6_000_000,
            "isFeeBump": true,
            "operations": ["SetOptions", "AccountMerge"]
        });
        let (lvl, codes) = classify_tx_risks(&tx, true);
        assert_eq!(lvl, "critical");
        assert!(codes.contains(&"RISK_ACCOUNT_MERGE".to_owned()));
        assert!(codes.contains(&"RISK_SET_OPTIONS".to_owned()));
        assert!(codes.contains(&"RISK_HIGH_FEE".to_owned()));
        assert!(codes.contains(&"RISK_MISSING_REQUIRED_MEMO".to_owned()));
        assert!(codes.contains(&"RISK_FEE_BUMP_WRAPPER".to_owned()));
    }
}
