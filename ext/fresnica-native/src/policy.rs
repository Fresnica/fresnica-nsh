//! Security-critical state machines migrated from `src/core/ref/` into Rust (Phase 2 P2-5).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

pub const QUOTE_TTL_MS: u64 = 30_000;
pub const MAX_SLIPPAGE_BPS: u32 = 1_000; // 10.00%
pub const MAX_FEE_STROOPS: u32 = 100_000;
pub const MIN_FEE_STROOPS: u32 = 100;

/// Hard session-lock gate enforced inside Rust before signing, revealing, or deriving keys.
pub struct SessionLockGate {
    enabled: AtomicBool,
    locked: AtomicBool,
}

impl SessionLockGate {
    pub fn new() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            locked: AtomicBool::new(false),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        if !enabled {
            self.locked.store(false, Ordering::SeqCst);
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    pub fn lock(&self) {
        if self.enabled.load(Ordering::SeqCst) {
            self.locked.store(true, Ordering::SeqCst);
        }
    }

    pub fn unlock(&self) {
        self.locked.store(false, Ordering::SeqCst);
    }

    pub fn is_locked(&self) -> bool {
        self.enabled.load(Ordering::SeqCst) && self.locked.load(Ordering::SeqCst)
    }

    pub fn ensure_unlocked(&self) -> Result<(), String> {
        if self.is_locked() {
            return Err("ERR_SESSION_LOCKED: unlock Fresnica before performing this action".to_owned());
        }
        Ok(())
    }
}

/// Validates integer slippage in basis points (`0..=1000`).
pub fn validate_slippage_bps(bps: u32) -> Result<u32, String> {
    if bps > MAX_SLIPPAGE_BPS {
        return Err(format!(
            "invalid slippage {bps} bps (allowed 0..={MAX_SLIPPAGE_BPS})"
        ));
    }
    Ok(bps)
}

/// Parses a decimal Stellar amount string (up to 7 fractional digits) into exact signed-i64 stroops.
pub fn parse_stroops_i64(raw: &str) -> Result<i64, String> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with('-') {
        return Err(format!("invalid positive amount: {raw}"));
    }
    let (whole, frac) = match s.split_once('.') {
        Some((w, f)) => (w, f),
        None => (s, ""),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("invalid amount integer part: {raw}"));
    }
    if frac.len() > 7 || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("invalid amount fractional part: {raw}"));
    }
    let whole_i: i64 = whole
        .parse()
        .map_err(|_| format!("amount overflows i64: {raw}"))?;
    let mut padded = frac.to_owned();
    while padded.len() < 7 {
        padded.push('0');
    }
    let frac_i: i64 = if padded.is_empty() {
        0
    } else {
        padded
            .parse()
            .map_err(|_| format!("amount fraction invalid: {raw}"))?
    };
    whole_i
        .checked_mul(10_000_000)
        .and_then(|w| w.checked_add(frac_i))
        .filter(|&v| v > 0)
        .ok_or_else(|| format!("amount out of range: {raw}"))
}

/// Computes `dest_min` in exact `i128` stroops floor math (no floating point rounding).
pub fn compute_dest_min_stroops(dest_stroops: i64, slippage_bps: u32) -> Result<i64, String> {
    validate_slippage_bps(slippage_bps)?;
    if dest_stroops <= 0 {
        return Err("destination quote amount must be positive".to_owned());
    }
    let keep = (10_000 - slippage_bps) as i128;
    let min_val = (dest_stroops as i128) * keep / 10_000;
    if min_val <= 0 || min_val > i64::MAX as i128 {
        return Err("minimum received amount underflows or overflows i64".to_owned());
    }
    Ok(min_val as i64)
}

/// Checks monotonic + wall-clock expiry bound for swap quotes (`30s` max).
pub fn is_quote_expired(
    recorded_wall_ms: u64,
    recorded_mono_ms: u64,
    now_wall_ms: u64,
    now_mono_ms: u64,
) -> bool {
    if now_wall_ms < recorded_wall_ms || now_mono_ms < recorded_mono_ms {
        return true; // Fail closed on clock rollback / reset
    }
    let wall_elapsed = now_wall_ms.saturating_sub(recorded_wall_ms);
    let mono_elapsed = now_mono_ms.saturating_sub(recorded_mono_ms);
    wall_elapsed >= QUOTE_TTL_MS || mono_elapsed >= QUOTE_TTL_MS
}

/// Selects the highest-output swap quote deterministically by exact `i64` stroops.
pub fn select_best_quote_index(dest_amounts: &[&str]) -> Result<usize, String> {
    if dest_amounts.is_empty() {
        return Err("no swap quote candidates returned".to_owned());
    }
    let mut best_idx = 0usize;
    let mut best_stroops = parse_stroops_i64(dest_amounts[0])?;
    for (idx, amt) in dest_amounts.iter().enumerate().skip(1) {
        let s = parse_stroops_i64(amt)?;
        if s > best_stroops {
            best_stroops = s;
            best_idx = idx;
        }
    }
    Ok(best_idx)
}

/// Clamps dynamic `/fee_stats` recommended fee into safe operational bounds (`100..=100_000`).
pub fn clamp_dynamic_fee_stroops(raw_fee: u64) -> u32 {
    raw_fee.clamp(MIN_FEE_STROOPS as u64, MAX_FEE_STROOPS as u64) as u32
}

/// Evaluates a claimable balance predicate against ledger close time (UNIX seconds).
/// Returns `Ok("available")`, `Err("locked")` or `Err("expired")`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimableWindow {
    Available,
    Locked,
    Expired,
    Unknown,
}

fn parse_rfc3339_secs(ts: &str) -> Option<i64> {
    // Handles Horizon ISO-8601 UTC timestamps like "2026-12-20T12:00:00Z"
    let s = ts.trim().strip_suffix('Z')?;
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-');
    let year: i64 = d.next()?.parse().ok()?;
    let month: u32 = d.next()?.parse().ok()?;
    let day: u32 = d.next()?.parse().ok()?;
    let mut t = time.split(':');
    let hour: i64 = t.next()?.parse().ok()?;
    let min: i64 = t.next()?.parse().ok()?;
    let sec_str = t.next()?;
    let sec: i64 = sec_str.split('.').next()?.parse().ok()?;
    let days = days_from_civil(year, month, day)?;
    Some(days * 86_400 + hour * 3_600 + min * 60 + sec)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_i = m as i64;
    let doy = (153 * (m_i + if m_i > 2 { -3 } else { 9 }) + 2) / 5 + (d as i64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

fn eval_predicate(pred: &Value, ledger_secs: i64, last_modified_secs: Option<i64>) -> Option<bool> {
    let obj = pred.as_object()?;
    if obj.get("unconditional").and_then(Value::as_bool) == Some(true) {
        return Some(true);
    }
    if let Some(abs) = obj.get("abs_before").and_then(Value::as_str) {
        let cutoff = parse_rfc3339_secs(abs)?;
        return Some(ledger_secs < cutoff);
    }
    if let Some(epoch_str) = obj.get("abs_before_epoch").and_then(Value::as_str) {
        let cutoff: i64 = epoch_str.parse().ok()?;
        return Some(ledger_secs < cutoff);
    }
    if let Some(rel_str) = obj.get("rel_before").and_then(Value::as_str) {
        let rel: i64 = rel_str.parse().ok()?;
        let base = last_modified_secs?;
        return Some(ledger_secs < base.saturating_add(rel));
    }
    if let Some(not_val) = obj.get("not") {
        return eval_predicate(not_val, ledger_secs, last_modified_secs).map(|b| !b);
    }
    if let Some(and_arr) = obj.get("and").and_then(Value::as_array) {
        let mut all_true = true;
        for item in and_arr {
            match eval_predicate(item, ledger_secs, last_modified_secs) {
                Some(false) => return Some(false),
                Some(true) => {}
                None => all_true = false,
            }
        }
        return if all_true { Some(true) } else { None };
    }
    if let Some(or_arr) = obj.get("or").and_then(Value::as_array) {
        let mut any_unknown = false;
        for item in or_arr {
            match eval_predicate(item, ledger_secs, last_modified_secs) {
                Some(true) => return Some(true),
                Some(false) => {}
                None => any_unknown = true,
            }
        }
        return if any_unknown { None } else { Some(false) };
    }
    None
}

/// Evaluates whether a claimant's predicate allows claiming at `ledger_close_time`.
pub fn evaluate_claimable_window(
    predicate: &Value,
    _last_modified_time: Option<&str>,
    ledger_close_secs: i64,
) -> ClaimableWindow {
    // Horizon last_modified_time is NOT the creation epoch. Relative
    // conditions without explicit creation evidence fail closed.
    match eval_predicate(predicate, ledger_close_secs, None) {
        Some(true) => ClaimableWindow::Available,
        Some(false) => {
            // Distinguish locked (`not(before)` whose inner is still true) from expired
            if predicate.get("not").is_some() {
                ClaimableWindow::Locked
            } else {
                ClaimableWindow::Expired
            }
        }
        None => ClaimableWindow::Unknown,
    }
}

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn session_lock_gate_enforces_lock_when_enabled() {
        let gate = SessionLockGate::new();
        gate.lock(); // disabled -> no-op
        assert!(!gate.is_locked());
        assert!(gate.ensure_unlocked().is_ok());

        gate.set_enabled(true);
        gate.lock();
        assert!(gate.is_locked());
        assert!(gate.ensure_unlocked().unwrap_err().starts_with("ERR_SESSION_LOCKED"));

        gate.unlock();
        assert!(gate.ensure_unlocked().is_ok());
    }

    #[test]
    fn exact_stroops_and_slippage_floor_math() {
        assert_eq!(parse_stroops_i64("1.2345678").unwrap(), 12_345_678);
        assert_eq!(compute_dest_min_stroops(10_000_000, 50).unwrap(), 9_950_000);
        assert!(validate_slippage_bps(1001).is_err());
        assert_eq!(select_best_quote_index(&["10.0", "10.0000001", "9.99"]).unwrap(), 1);
    }

    #[test]
    fn claimable_window_uses_ledger_clock() {
        let p = json!({ "abs_before": "2026-12-21T00:00:00Z" });
        let before = parse_rfc3339_secs("2026-12-20T12:00:00Z").unwrap();
        let after = parse_rfc3339_secs("2026-12-22T00:00:00Z").unwrap();
        assert_eq!(evaluate_claimable_window(&p, None, before), ClaimableWindow::Available);
        assert_eq!(evaluate_claimable_window(&p, None, after), ClaimableWindow::Expired);

        let locked_pred = json!({ "not": { "abs_before": "2026-12-21T00:00:00Z" } });
        assert_eq!(evaluate_claimable_window(&locked_pred, None, before), ClaimableWindow::Locked);
        assert_eq!(evaluate_claimable_window(&locked_pred, None, after), ClaimableWindow::Available);
        assert_eq!(evaluate_claimable_window(&json!({"rel_before":"300"}),Some("2026-12-22T00:00:00Z"),after),ClaimableWindow::Unknown);
    }

    #[test]
    fn quote_expiry_fails_closed_on_rollback() {
        assert!(is_quote_expired(1000, 500, 999, 501));
        assert!(is_quote_expired(1000, 500, 1001, 499));
        assert!(is_quote_expired(1000, 500, 31_000, 500));
        assert!(!is_quote_expired(1000, 500, 29_000, 28_500));
    }
}
