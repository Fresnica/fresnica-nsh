//! Pure-Rust Stellar operations & directory helpers complementing `fresnica-client`:
//! strict-send Swap quoting/building, Claimable Balances, Liquidity Pool Withdraw, and fchain dApp catalog.

use std::time::Duration;

use fresnica_client::{
    parse_positive_stroops, parse_stroops, BalanceAsset, FresnicaClient, HorizonGateway,
};
use serde_json::{json, Value};
use stellar_strkey::ed25519::PublicKey as StrkeyPublicKey;
use stellar_xdr::{
    AccountId, AlphaNum12, AlphaNum4, Asset, AssetCode12, AssetCode4, ClaimClaimableBalanceOp,
    ClaimableBalanceId, Hash, LiquidityPoolWithdrawOp, MuxedAccount, OperationBody,
    PathPaymentStrictSendOp, PoolId, PublicKey, Uint256,
};

use crate::store::normalize_https_origin;

fn parse_ed25519_bytes(address: &str) -> Result<[u8; 32], String> {
    StrkeyPublicKey::from_string(address.trim())
        .map(|k| k.0)
        .map_err(|_| format!("invalid Stellar G... public key: {address}"))
}

fn parse_account_id(address: &str) -> Result<AccountId, String> {
    Ok(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
        parse_ed25519_bytes(address)?,
    ))))
}

fn parse_muxed(address: &str) -> Result<MuxedAccount, String> {
    Ok(MuxedAccount::Ed25519(Uint256(parse_ed25519_bytes(address)?)))
}

/// Parses `"XLM"` / `"native"` or `"CODE:ISSUER"` into a `stellar_xdr::Asset`.
pub fn parse_stellar_asset(text: &str) -> Result<Asset, String> {
    let trimmed = text.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("XLM")
        || trimmed.eq_ignore_ascii_case("native")
    {
        return Ok(Asset::Native);
    }
    let (code, issuer_str) = trimmed
        .split_once(':')
        .ok_or_else(|| format!("expected XLM or CODE:ISSUER, got: {trimmed}"))?;
    let code = code.trim();
    if code.is_empty() || !code.is_ascii() {
        return Err(format!("invalid asset code: {code}"));
    }
    let issuer = parse_account_id(issuer_str)?;
    if code.len() <= 4 {
        let mut buf = [0u8; 4];
        buf[..code.len()].copy_from_slice(code.as_bytes());
        Ok(Asset::CreditAlphanum4(AlphaNum4 {
            asset_code: AssetCode4(buf),
            issuer,
        }))
    } else if code.len() <= 12 {
        let mut buf = [0u8; 12];
        buf[..code.len()].copy_from_slice(code.as_bytes());
        Ok(Asset::CreditAlphanum12(AlphaNum12 {
            asset_code: AssetCode12(buf),
            issuer,
        }))
    } else {
        Err(format!("asset code too long (>12): {code}"))
    }
}

pub fn format_asset_label(asset: &Asset) -> String {
    match asset {
        Asset::Native => "XLM".to_owned(),
        Asset::CreditAlphanum4(a4) => {
            let code = std::str::from_utf8(&a4.asset_code.0)
                .unwrap_or("")
                .trim_end_matches('\0');
            let AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(k))) = &a4.issuer;
            format!("{code}:{}", StrkeyPublicKey(*k))
        }
        Asset::CreditAlphanum12(a12) => {
            let code = std::str::from_utf8(&a12.asset_code.0)
                .unwrap_or("")
                .trim_end_matches('\0');
            let AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(k))) = &a12.issuer;
            format!("{code}:{}", StrkeyPublicKey(*k))
        }
    }
}

fn horizon_asset_query(prefix: &str, asset: &Asset) -> String {
    match asset {
        Asset::Native => format!("{prefix}_asset_type=native"),
        Asset::CreditAlphanum4(a4) => {
            let code = std::str::from_utf8(&a4.asset_code.0)
                .unwrap_or("")
                .trim_end_matches('\0');
            let AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(k))) = &a4.issuer;
            format!(
                "{prefix}_asset_type=credit_alphanum4&{prefix}_asset_code={code}&{prefix}_asset_issuer={}",
                StrkeyPublicKey(*k)
            )
        }
        Asset::CreditAlphanum12(a12) => {
            let code = std::str::from_utf8(&a12.asset_code.0)
                .unwrap_or("")
                .trim_end_matches('\0');
            let AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(k))) = &a12.issuer;
            format!(
                "{prefix}_asset_type=credit_alphanum12&{prefix}_asset_code={code}&{prefix}_asset_issuer={}",
                StrkeyPublicKey(*k)
            )
        }
    }
}

fn format_path_hop_value(v: &Value) -> String {
    match v.get("asset_type").and_then(Value::as_str) {
        Some("native") => "XLM".to_owned(),
        _ => {
            let code = v.get("asset_code").and_then(Value::as_str).unwrap_or("?");
            let issuer = v.get("asset_issuer").and_then(Value::as_str).unwrap_or("?");
            format!("{code}:{issuer}")
        }
    }
}

/// Queries Horizon `/paths/strict-send` and computes slippage-adjusted integer `destMin`.
pub fn quote_strict_send_swap(
    horizon_url: &str,
    source_asset_text: &str,
    source_amount: &str,
    dest_asset_text: &str,
    slippage_bps: u32,
) -> Result<Value, String> {
    let src_asset = parse_stellar_asset(source_asset_text)?;
    let dst_asset = parse_stellar_asset(dest_asset_text)?;
    let _ = parse_positive_stroops(source_amount.trim())?;
    let clamped_bps = slippage_bps.clamp(10, 2000);

    let base = horizon_url.trim_end_matches('/');
    let src_q = horizon_asset_query("source", &src_asset);
    let dst_q = horizon_asset_query("destination", &dst_asset);
    let dst_filter = match &dst_asset {
        Asset::Native => "native".to_owned(),
        _ => format_asset_label(&dst_asset),
    };
    let url = format!(
        "{base}/paths/strict-send?{src_q}&source_amount={}&destination_assets={dst_filter}&{dst_q}",
        source_amount.trim()
    );

    let mut resp = ureq::get(&url)
        .config()
        .timeout_global(Some(Duration::from_secs(12)))
        .build()
        .call()
        .map_err(|e| format!("Horizon swap quote error: {e}"))?;
    let body: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("invalid swap quote JSON: {e}"))?;
    let records = body
        .get("_embedded")
        .and_then(|e| e.get("records"))
        .and_then(Value::as_array)
        .ok_or_else(|| "Horizon quote missing _embedded.records".to_owned())?;

    let mut quotes = Vec::new();
    for rec in records.iter().take(5) {
        let Some(dst_amt_str) = rec.get("destination_amount").and_then(Value::as_str) else {
            continue;
        };
        let Ok(dst_stroops) = parse_positive_stroops(dst_amt_str) else {
            continue;
        };
        let min_stroops = ((dst_stroops as i128) * ((10_000 - clamped_bps) as i128) / 10_000)
            .max(1) as i64;
        let path: Vec<String> = rec
            .get("path")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().map(format_path_hop_value).collect())
            .unwrap_or_default();
        quotes.push(json!({
            "destinationAmount": dst_amt_str,
            "destMin": fresnica_client::format_stroops(min_stroops),
            "path": path,
        }));
    }

    Ok(json!({
        "sourceAsset": format_asset_label(&src_asset),
        "sourceAmount": source_amount.trim(),
        "destAsset": format_asset_label(&dst_asset),
        "slippageBps": clamped_bps,
        "quotes": quotes,
    }))
}

pub fn build_swap_operation(
    dest_address: &str,
    send_asset_text: &str,
    send_amount: &str,
    dest_asset_text: &str,
    dest_min: &str,
    path_assets: &[String],
) -> Result<OperationBody, String> {
    if path_assets.len() > 5 {
        return Err("swap path exceeds Stellar 5-hop maximum".to_owned());
    }
    let send_asset = parse_stellar_asset(send_asset_text)?;
    let dest_asset = parse_stellar_asset(dest_asset_text)?;
    let send_stroops = parse_positive_stroops(send_amount.trim())?;
    let dest_min_stroops = parse_positive_stroops(dest_min.trim())?;
    let destination = parse_muxed(dest_address)?;
    let mut parsed_path = Vec::with_capacity(path_assets.len());
    for hop in path_assets {
        parsed_path.push(parse_stellar_asset(hop)?);
    }
    let path_vecm = parsed_path
        .try_into()
        .map_err(|_| "invalid swap path vector length".to_owned())?;
    Ok(OperationBody::PathPaymentStrictSend(PathPaymentStrictSendOp {
        send_asset,
        send_amount: send_stroops,
        destination,
        dest_asset,
        dest_min: dest_min_stroops,
        path: path_vecm,
    }))
}

/// Fetches claimable balances for `address` from Horizon.
pub fn fetch_claimable_balances(
    horizon_url: &str,
    address: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let base = horizon_url.trim_end_matches('/');
    let url = format!(
        "{base}/claimable_balances?claimant={}&limit={}",
        address.trim(),
        limit.clamp(1, 50)
    );
    let mut resp = ureq::get(&url)
        .config()
        .timeout_global(Some(Duration::from_secs(12)))
        .build()
        .call()
        .map_err(|e| format!("Horizon claimable_balances error: {e}"))?;
    let body: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("invalid claimable_balances JSON: {e}"))?;
    let records = body
        .get("_embedded")
        .and_then(|e| e.get("records"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let rows = records
        .iter()
        .filter_map(|r| {
            let id = r.get("id")?.as_str()?;
            let asset = r.get("asset").and_then(Value::as_str).unwrap_or("native");
            let amount = r.get("amount").and_then(Value::as_str).unwrap_or("0");
            let sponsor = r.get("sponsor").and_then(Value::as_str);
            let claimants_count = r
                .get("claimants")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            Some(json!({
                "id": id,
                "asset": if asset == "native" { "XLM" } else { asset },
                "amount": amount,
                "sponsor": sponsor,
                "claimantsCount": claimants_count,
            }))
        })
        .collect();
    Ok(rows)
}

fn decode_hash32(hex_str: &str, allow_cb_prefix: bool) -> Result<Hash, String> {
    let cleaned = hex_str.trim().to_ascii_lowercase();
    let raw_hex = if allow_cb_prefix && cleaned.len() == 72 && cleaned.starts_with("00000000") {
        &cleaned[8..]
    } else {
        cleaned.as_str()
    };
    let bytes = hex::decode(raw_hex).map_err(|_| format!("invalid hex id: {hex_str}"))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| format!("expected 32-byte hash id, got: {hex_str}"))?;
    Ok(Hash(arr))
}

pub fn build_claim_balance_operation(balance_id_hex: &str) -> Result<OperationBody, String> {
    let hash = decode_hash32(balance_id_hex, true)?;
    Ok(OperationBody::ClaimClaimableBalance(ClaimClaimableBalanceOp {
        balance_id: ClaimableBalanceId::ClaimableBalanceIdTypeV0(hash),
    }))
}

/// Loads liquidity pool shares owned by `wallet_name` and resolves pool reserves via HorizonGateway.
pub fn fetch_liquidity_pools(client: &FresnicaClient, wallet_name: &str) -> Result<Vec<Value>, String> {
    let bal_snap = client.balances(Some(wallet_name.trim()))?;
    let gw = HorizonGateway::new(client.network_profile().horizon_url());
    let mut rows = Vec::new();
    for bal in &bal_snap.balances {
        if let BalanceAsset::LiquidityPoolShare { liquidity_pool_id } = &bal.asset {
            let pool = gw.get_liquidity_pool(liquidity_pool_id)?;
            let reserves: Vec<Value> = pool
                .get("reserves")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|r| {
                            let asset = r.get("asset").and_then(Value::as_str).unwrap_or("native");
                            json!({
                                "asset": if asset == "native" { "XLM" } else { asset },
                                "amount": r.get("amount").and_then(Value::as_str).unwrap_or("0"),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            rows.push(json!({
                "poolId": liquidity_pool_id,
                "shares": bal.balance,
                "totalShares": pool.get("total_shares").and_then(Value::as_str).unwrap_or("0"),
                "reserves": reserves,
            }));
        }
    }
    Ok(rows)
}

pub fn build_lp_withdraw_operation(
    pool_id_hex: &str,
    amount: &str,
    min_a: &str,
    min_b: &str,
) -> Result<OperationBody, String> {
    let pool_hash = decode_hash32(pool_id_hex, false)?;
    let amt_stroops = parse_positive_stroops(amount.trim())?;
    let min_a_stroops = if min_a.trim().is_empty() {
        0
    } else {
        parse_stroops(min_a.trim(), false).map_err(|_| "invalid min_a amount".to_owned())?
    };
    let min_b_stroops = if min_b.trim().is_empty() {
        0
    } else {
        parse_stroops(min_b.trim(), false).map_err(|_| "invalid min_b amount".to_owned())?
    };
    if min_a_stroops < 0 || min_b_stroops < 0 {
        return Err("minimum withdrawal amounts cannot be negative".to_owned());
    }
    Ok(OperationBody::LiquidityPoolWithdraw(LiquidityPoolWithdrawOp {
        liquidity_pool_id: PoolId(pool_hash),
        amount: amt_stroops,
        min_amount_a: min_a_stroops,
        min_amount_b: min_b_stroops,
    }))
}

/// Fetches the live `dapp.fchain.io/v1` directory and normalizes strict HTTPS entries.
pub fn fetch_fchain_dapp_catalog(network: &str) -> Result<Vec<Value>, String> {
    let mut resp = ureq::get("https://dapp.fchain.io/v1")
        .config()
        .timeout_global(Some(Duration::from_secs(8)))
        .build()
        .call()
        .map_err(|e| format!("dApp catalog fetch error: {e}"))?;
    let body: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("invalid dApp catalog JSON: {e}"))?;
    if body.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err("unsupported dApp catalog schemaVersion".to_owned());
    }
    let all = body
        .get("all")
        .and_then(Value::as_array)
        .ok_or_else(|| "dApp catalog missing all[]".to_owned())?;
    let net_key = if network == "mainnet" {
        "mainnet"
    } else {
        "testnet"
    };
    let mut out = Vec::new();
    for raw in all {
        let stage = raw.get("stage").and_then(Value::as_str).unwrap_or("");
        if stage != "production" && stage != "beta" {
            continue;
        }
        let Some(url) = raw
            .get("launchUrls")
            .and_then(|l| l.get(net_key))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let Ok(origin) = normalize_https_origin(&extract_origin(url)) else {
            continue;
        };
        let Some(id) = raw.get("identifier").and_then(Value::as_str) else {
            continue;
        };
        let Some(name) = raw.get("name").and_then(Value::as_str) else {
            continue;
        };
        let desc = raw
            .get("shortDescription")
            .and_then(Value::as_str)
            .unwrap_or("");
        let category = raw
            .get("primaryCategory")
            .and_then(Value::as_str)
            .unwrap_or("App");
        let icon_url = raw.get("iconUrl").and_then(Value::as_str);
        out.push(json!({
            "id": id,
            "name": name,
            "description": desc,
            "category": category,
            "origin": origin,
            "url": url,
            "iconUrl": icon_url,
        }));
        if out.len() >= 60 {
            break;
        }
    }
    Ok(out)
}

fn extract_origin(url: &str) -> String {
    let trimmed = url.trim();
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
        format!("{scheme}://{host}")
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::{Limits, ReadXdr, WriteXdr};

    const DEST: &str = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

    #[test]
    fn builds_swap_claim_and_lp_withdraw_operations_cleanly() {
        let usdc = format!("USDC:{DEST}");
        let swap_op = build_swap_operation(DEST, "XLM", "10", &usdc, "1.5", &[]).unwrap();
        let bytes = swap_op.to_xdr(Limits::none()).unwrap();
        let back = OperationBody::from_xdr(&bytes, Limits::none()).unwrap();
        assert_eq!(back, swap_op);

        let cb_hex = "00000000".to_owned() + &"ab".repeat(32);
        let claim_op = build_claim_balance_operation(&cb_hex).unwrap();
        assert!(matches!(claim_op, OperationBody::ClaimClaimableBalance(_)));

        let lp_hex = "cd".repeat(32);
        let lp_op = build_lp_withdraw_operation(&lp_hex, "5.25", "0", "0").unwrap();
        assert!(matches!(lp_op, OperationBody::LiquidityPoolWithdraw(_)));
        assert!(build_lp_withdraw_operation(&lp_hex, "5.25", "-1", "0").is_err());
    }
}
