use base64::{Engine as _, engine::general_purpose::STANDARD};
use fresnica_client::{network_passphrase, parse_positive_stroops};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use stellar_strkey::ed25519::PublicKey as StrkeyPublicKey;
use stellar_strkey::Contract as StrkeyContract;
use stellar_xdr::{
    AccountId, Asset, FeeBumpTransactionInnerTx, HashIdPreimage, HostFunction, Limits, Memo,
    MuxedAccount, Operation, OperationBody, Preconditions, PublicKey, ReadXdr, ScAddress, ScVal,
    SorobanAuthorizationEntry, SorobanCredentials, TimeBounds, TransactionEnvelope,
};

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err("truncated percent encoding".to_owned());
                }
                let hex_str = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .map_err(|_| "invalid percent utf8".to_owned())?;
                let val =
                    u8::from_str_radix(hex_str, 16).map_err(|_| "invalid percent hex".to_owned())?;
                out.push(val);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| "invalid utf8 in SEP-0007 query".to_owned())
}

fn is_canonical_classic(value: &str) -> bool {
    StrkeyPublicKey::from_string(value).is_ok_and(|key| key.to_string().as_str() == value)
}

fn looks_sensitive(value: &str) -> bool {
    let words: Vec<_> = value.trim().split_whitespace().collect();
    if [12, 15, 18, 21, 24].contains(&words.len()) && words.iter().all(|w| w.bytes().all(|b| b.is_ascii_alphabetic())) {
        return true;
    }
    value.split(|c: char| !matches!(c, 'A'..='Z' | '2'..='7'))
        .any(|candidate| candidate.len() == 56 && candidate.starts_with('S'))
}

pub fn parse_sep7_uri(raw: &str) -> Result<serde_json::Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty payment URI".to_owned());
    }
    if is_canonical_classic(trimmed) {
        return Ok(json!({
            "kind": "address",
            "destination": trimmed,
        }));
    }
    if let Some(tx_rest) = trimmed.strip_prefix("web+stellar:tx?") {
        let mut xdr = None;
        let mut network_passphrase_opt = None;
        let mut msg = None;
        let mut origin_domain = None;
        for part in tx_rest.split('&') {
            if part.is_empty() {
                continue;
            }
            let (k, v) = part.split_once('=').unwrap_or((part, ""));
            let val = percent_decode(v)?;
            match k {
                "callback" => {
                    return Err("SEP-0007 callback parameter is rejected by security policy".to_owned());
                }
                "xdr" => {
                    if val.trim().is_empty() || val.len() > 200_000 {
                        return Err("invalid xdr in SEP-0007 tx URI".to_owned());
                    }
                    xdr = Some(val.trim().to_owned());
                }
                "network_passphrase" => network_passphrase_opt = Some(val),
                "msg" => msg = Some(val),
                "origin_domain" => origin_domain = Some(val),
                _ => {}
            }
        }
        let xdr_b64 = xdr.ok_or_else(|| "SEP-0007 tx URI missing xdr".to_owned())?;
        let inferred_network = match network_passphrase_opt.as_deref() {
            Some("Test SDF Network ; September 2015") => Some("testnet"),
            Some("Public Global Stellar Network ; September 2015") => Some("mainnet"),
            Some(_) => return Err("unsupported network_passphrase in SEP-0007 tx URI".to_owned()),
            None => None,
        };
        // Validate XDR bounds & structure immediately via decode
        let raw_bytes = STANDARD
            .decode(&xdr_b64)
            .map_err(|e| format!("invalid base64 xdr in SEP-0007 tx URI: {e}"))?;
        let _ = TransactionEnvelope::from_xdr(
            &raw_bytes,
            Limits {
                depth: 500,
                len: raw_bytes.len(),
            },
        )
        .map_err(|e| format!("invalid TransactionEnvelope XDR in SEP-0007 tx URI: {e}"))?;
        return Ok(json!({
            "kind": "tx",
            "xdr": xdr_b64,
            "network": inferred_network,
            "networkPassphrase": network_passphrase_opt,
            "message": msg,
            "originDomain": origin_domain,
        }));
    }
    // Port of ref-mobile requestUri.ts (dd4227b7): reject unknown/duplicate
    // parameters and never silently reinterpret an issued-asset or foreign-network request.
    if trimmed.contains('#') { return Err("request-malformed-uri".to_owned()); }
    let rest = trimmed.strip_prefix("web+stellar:pay?")
        .ok_or_else(|| "request-unsupported".to_owned())?;
    let mut params = std::collections::HashMap::new();
    for part in rest.split('&') {
        if part.is_empty() { return Err("request-malformed-uri".to_owned()); }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        let k = percent_decode(k)?;
        if !matches!(k.as_str(), "destination" | "amount" | "asset_code" | "asset_issuer" |
            "memo" | "memo_type" | "msg" | "network_passphrase") {
            return Err("request-unsupported".to_owned());
        }
        if params.insert(k, percent_decode(v)?).is_some() {
            return Err("request-duplicate-parameter".to_owned());
        }
    }
    let dest = params.get("destination").ok_or("request-invalid-destination")?.trim();
    if !is_canonical_classic(dest) { return Err("request-invalid-destination".to_owned()); }
    let passphrase = params.get("network_passphrase").map(String::as_str)
        .unwrap_or(network_passphrase("mainnet")?);
    let network = if passphrase == network_passphrase("mainnet")? { "mainnet" }
        else if passphrase == network_passphrase("testnet")? { "testnet" }
        else { return Err("request-network-mismatch".to_owned()); };
    let amount = params.get("amount").map(|v| {
        let v = v.trim();
        let mut pieces = v.split('.');
        let whole = pieces.next().unwrap_or("");
        let fraction = pieces.next();
        if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) ||
            (whole.len() > 1 && whole.starts_with('0')) ||
            fraction.is_some_and(|f| f.is_empty() || f.len() > 7 || !f.bytes().all(|b| b.is_ascii_digit())) ||
            pieces.next().is_some() || parse_positive_stroops(v).is_err() {
            return Err("request-invalid-amount".to_owned());
        }
        Ok(v.to_owned())
    }).transpose()?;
    let asset = match (params.get("asset_code"), params.get("asset_issuer")) {
        (None, None) => "XLM".to_owned(),
        (Some(code), Some(issuer)) if (1..=12).contains(&code.len())
            && code.bytes().all(|b| b.is_ascii_alphanumeric()) && is_canonical_classic(issuer) => format!("{code}:{issuer}"),
        _ => return Err("request-invalid-asset".to_owned()),
    };
    let (memo, memo_type) = match (params.get("memo"), params.get("memo_type")) {
        (None, None) => (None, None),
        (Some(v), Some(t)) => {
            let (text, kind) = match t.as_str() {
                "MEMO_TEXT" if looks_sensitive(v) => return Err("request-sensitive-input".to_owned()),
                "MEMO_TEXT" if !v.is_empty() && v.len() <= 28 => (v.clone(), "text"),
                "MEMO_ID" if !v.trim().is_empty() && v.trim().bytes().all(|b| b.is_ascii_digit()) =>
                    (v.trim().parse::<u64>().map_err(|_| "request-invalid-memo")?.to_string(), "id"),
                "MEMO_HASH" | "MEMO_RETURN" => {
                    let bytes = STANDARD.decode(v).map_err(|_| "request-invalid-memo")?;
                    if bytes.len() != 32 || STANDARD.encode(&bytes) != *v { return Err("request-invalid-memo".to_owned()); }
                    (hex::encode(bytes), if t == "MEMO_HASH" { "hash" } else { "return" })
                },
                _ => return Err("request-invalid-memo".to_owned()),
            };
            (Some(text), Some(kind))
        },
        _ => return Err("request-invalid-memo".to_owned()),
    };
    let message = params.get("msg");
    if message.is_some_and(|v| looks_sensitive(v)) { return Err("request-sensitive-input".to_owned()); }
    if message.is_some_and(|v| v.chars().count() > 300) { return Err("request-message-too-long".to_owned()); }
    Ok(json!({
        "kind": "pay",
        "destination": dest,
        "amount": amount,
        "asset": asset,
        "memo": memo,
        "memoType": memo_type,
        "message": message,
        "network": network,
        "networkPassphrase": passphrase,
    }))
}

pub fn build_sep7_pay_uri(params_json: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct UriParams {
        destination: String,
        #[serde(default)]
        amount: Option<String>,
        #[serde(default)]
        memo: Option<String>,
        #[serde(default)]
        network: Option<String>,
    }
    let p: UriParams =
        serde_json::from_str(params_json).map_err(|e| format!("invalid sep7 params: {e}"))?;
    StrkeyPublicKey::from_string(p.destination.trim())
        .map_err(|_| "invalid Stellar G... destination".to_owned())?;
    let mut qs = vec![format!("destination={}", percent_encode(p.destination.trim()))];
    if let Some(amt) = p.amount.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parse_positive_stroops(amt)?;
        qs.push(format!("amount={}", percent_encode(amt)));
    }
    if let Some(m) = p.memo.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        qs.push(format!("memo={}", percent_encode(m)));
        qs.push("memo_type=MEMO_TEXT".to_owned());
    }
    if let Some(net) = p.network.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let np = network_passphrase(net)?;
        qs.push(format!("network_passphrase={}", percent_encode(np)));
    }
    Ok(format!("web+stellar:pay?{}", qs.join("&")))
}

fn format_account_id(id: &AccountId) -> String {
    match &id.0 {
        PublicKey::PublicKeyTypeEd25519(key) => StrkeyPublicKey(key.0).to_string().as_str().to_owned(),
    }
}

fn format_muxed(m: &MuxedAccount) -> String {
    match m {
        MuxedAccount::Ed25519(key) => StrkeyPublicKey(key.0).to_string().as_str().to_owned(),
        MuxedAccount::MuxedEd25519(mx) => StrkeyPublicKey(mx.ed25519.0).to_string().as_str().to_owned(),
    }
}

fn format_asset_xdr(asset: &Asset) -> String {
    match asset {
        Asset::Native => "XLM".to_owned(),
        Asset::CreditAlphanum4(a) => {
            let code = String::from_utf8_lossy(a.asset_code.as_slice())
                .trim_end_matches('\0')
                .to_owned();
            format!("{code}:{}", format_account_id(&a.issuer))
        }
        Asset::CreditAlphanum12(a) => {
            let code = String::from_utf8_lossy(a.asset_code.as_slice())
                .trim_end_matches('\0')
                .to_owned();
            format!("{code}:{}", format_account_id(&a.issuer))
        }
    }
}

fn format_stroops_i64(amount: i64) -> String {
    let sign = if amount < 0 { "-" } else { "" };
    let abs = amount.unsigned_abs();
    let whole = abs / 10_000_000;
    let frac = abs % 10_000_000;
    if frac == 0 {
        format!("{sign}{whole}")
    } else {
        let frac_s = format!("{frac:07}").trim_end_matches('0').to_owned();
        format!("{sign}{whole}.{frac_s}")
    }
}

fn format_sc_address(addr: &ScAddress) -> String {
    match addr {
        ScAddress::Account(id) => format_account_id(id),
        ScAddress::Contract(cid) => StrkeyContract(cid.0.0).to_string().as_str().to_owned(),
        ScAddress::MuxedAccount(mx) => StrkeyPublicKey(mx.ed25519.0).to_string().as_str().to_owned(),
        ScAddress::ClaimableBalance(id) => format!("CB:{}", hex::encode(id.to_string().as_bytes())),
        ScAddress::LiquidityPool(id) => format!("LP:{}", hex::encode(id.0.0)),
        ScAddress::MuxedContract(mc) => StrkeyContract(mc.contract_id.0.0).to_string().as_str().to_owned(),
    }
}

fn display_muxed_account(account: &MuxedAccount) -> String {
    match account {
        MuxedAccount::MuxedEd25519(mx) => stellar_strkey::ed25519::MuxedAccount {
            ed25519: mx.ed25519.0,
            id: mx.id,
        }.to_string().as_str().to_owned(),
        _ => format_muxed(account),
    }
}

fn memo_value(memo: &Memo) -> serde_json::Value {
    match memo {
        Memo::None => serde_json::Value::Null,
        Memo::Text(text) => json!(text.to_string()),
        Memo::Id(id) => json!(id.to_string()),
        Memo::Hash(hash) | Memo::Return(hash) => json!(hex::encode(hash.0)),
    }
}

fn display_time_bounds(bounds: Option<&TimeBounds>) -> serde_json::Value {
    match bounds {
        Some(b) => json!({ "minTime": b.min_time.0.to_string(), "maxTime": b.max_time.0.to_string() }),
        None => serde_json::Value::Null,
    }
}

fn classic_time_bounds(preconditions: &Preconditions) -> Option<&TimeBounds> {
    match preconditions {
        Preconditions::None => None,
        Preconditions::Time(bounds) => Some(bounds),
        Preconditions::V2(v2) => v2.time_bounds.as_ref(),
    }
}

fn inspect_operation_detail(op: &Operation) -> serde_json::Value {
    let kind = op.body.name();
    let mut inspected = match &op.body {
        OperationBody::Payment(p) => {
            let amt = format_stroops_i64(p.amount);
            let asset = format_asset_xdr(&p.asset);
            let dest = format_muxed(&p.destination);
            json!({
                "kind": kind,
                "destination": dest,
                "destinationDisplay": display_muxed_account(&p.destination),
                "amount": amt,
                "asset": asset,
                "summary": format!("Payment {amt} {asset} -> {}..{}", &dest[..dest.len().min(6)], &dest[dest.len().saturating_sub(4)..]),
            })
        }
        OperationBody::CreateAccount(c) => {
            let amt = format_stroops_i64(c.starting_balance);
            let dest = format_account_id(&c.destination);
            json!({
                "kind": kind,
                "destination": dest,
                "amount": amt,
                "asset": "XLM",
                "summary": format!("Create account {amt} XLM -> {}..{}", &dest[..dest.len().min(6)], &dest[dest.len().saturating_sub(4)..]),
            })
        }
        OperationBody::InvokeHostFunction(inv) => match &inv.host_function {
            HostFunction::InvokeContract(args) => {
                let contract_id = format_sc_address(&args.contract_address);
                let fn_name = String::from_utf8_lossy(args.function_name.0.as_slice()).to_string();
                let short_c = if contract_id.len() > 12 {
                    format!("{}..{}", &contract_id[..6], &contract_id[contract_id.len() - 4..])
                } else {
                    contract_id.clone()
                };
                json!({
                    "kind": kind,
                    "contractId": contract_id,
                    "functionName": fn_name,
                    "argCount": args.args.len(),
                    "summary": format!("Contract {short_c}::{fn_name}()"),
                })
            }
            HostFunction::CreateContract(_) | HostFunction::CreateContractV2(_) => json!({
                "kind": kind,
                "functionName": "create_contract",
                "summary": "Create Soroban contract",
            }),
            HostFunction::UploadContractWasm(_) => json!({
                "kind": kind,
                "functionName": "upload_wasm",
                "summary": "Upload Soroban WASM",
            }),
        },
        OperationBody::ManageSellOffer(o) => {
            let selling = format_asset_xdr(&o.selling);
            let buying = format_asset_xdr(&o.buying);
            let amt = format_stroops_i64(o.amount);
            let is_cancel = o.amount == 0 && o.offer_id > 0;
            json!({
                "kind": kind,
                "offerId": o.offer_id.to_string(),
                "price": format!("{}/{}", o.price.n, o.price.d),
                "selling": selling,
                "buying": buying,
                "amount": amt,
                "isCancellation": is_cancel,
                "summary": if is_cancel {
                    format!("Cancel offer #{} ({selling} -> {buying})", o.offer_id)
                } else {
                    format!("Sell {amt} {selling} for {buying}")
                },
            })
        }
        OperationBody::ManageBuyOffer(o) => {
            let selling = format_asset_xdr(&o.selling);
            let buying = format_asset_xdr(&o.buying);
            let amt = format_stroops_i64(o.buy_amount);
            let is_cancel = o.buy_amount == 0 && o.offer_id > 0;
            json!({
                "kind": kind,
                "offerId": o.offer_id.to_string(),
                "price": format!("{}/{}", o.price.n, o.price.d),
                "selling": selling,
                "buying": buying,
                "amount": amt,
                "isCancellation": is_cancel,
                "summary": if is_cancel {
                    format!("Cancel offer #{} ({selling} -> {buying})", o.offer_id)
                } else {
                    format!("Buy {amt} {buying} with {selling}")
                },
            })
        }
        other => json!({
            "kind": kind,
            "summary": other.name(),
        }),
    };
    if let Some(source) = &op.source_account {
        inspected["sourceAccount"] = json!(display_muxed_account(source));
    }
    inspected
}

/// Bounded XDR inspection for external dApp `signTransaction` requests (supports TxV0, TxV1, and FeeBump + Soroban).
pub fn inspect_external_xdr(tx_xdr_b64: &str, network: &str) -> Result<serde_json::Value, String> {
    let pass = network_passphrase(network)?;
    let bytes = STANDARD
        .decode(tx_xdr_b64.trim())
        .map_err(|e| format!("invalid base64 XDR: {e}"))?;
    let env = TransactionEnvelope::from_xdr(
        &bytes,
        Limits {
            depth: 500,
            len: bytes.len(),
        },
    )
    .map_err(|e| format!("invalid Stellar TransactionEnvelope XDR: {e}"))?;
    let net_id: [u8; 32] = Sha256::digest(pass.as_bytes()).into();
    let hash_hex = hex::encode(env.hash(net_id).map_err(|e| e.to_string())?);

    let memo_type_of = |memo: &Memo| -> &'static str {
        match memo {
            Memo::None => "none",
            Memo::Text(_) => "text",
            Memo::Id(_) => "id",
            Memo::Hash(_) => "hash",
            Memo::Return(_) => "return",
        }
    };

    match &env {
        TransactionEnvelope::Tx(v1) => {
            let details: Vec<serde_json::Value> =
                v1.tx.operations.iter().map(inspect_operation_detail).collect();
            let ops: Vec<String> = v1.tx.operations.iter().map(|op| format_op_name(&op.body)).collect();
            Ok(json!({
                "txHashHex": hash_hex,
                "isFeeBump": false,
                "memoType": memo_type_of(&v1.tx.memo),
                "memoValue": memo_value(&v1.tx.memo),
                "timeBounds": display_time_bounds(classic_time_bounds(&v1.tx.cond)),
                "sourceAccountDisplay": display_muxed_account(&v1.tx.source_account),
                "sourceAccount": format_muxed(&v1.tx.source_account),
                "feeStroops": v1.tx.fee,
                "sequence": v1.tx.seq_num.0,
                "signatureCount": v1.signatures.len(),
                "operations": ops,
                "operationDetails": details,
            }))
        }
        TransactionEnvelope::TxV0(v0) => {
            let details: Vec<serde_json::Value> =
                v0.tx.operations.iter().map(inspect_operation_detail).collect();
            let ops: Vec<String> = v0.tx.operations.iter().map(|op| format_op_name(&op.body)).collect();
            let source = StrkeyPublicKey(v0.tx.source_account_ed25519.0).to_string().as_str().to_owned();
            Ok(json!({
                "txHashHex": hash_hex,
                "isFeeBump": false,
                "memoType": memo_type_of(&v0.tx.memo),
                "memoValue": memo_value(&v0.tx.memo),
                "timeBounds": display_time_bounds(v0.tx.time_bounds.as_ref()),
                "sourceAccount": source,
                "feeStroops": v0.tx.fee,
                "sequence": v0.tx.seq_num.0,
                "signatureCount": v0.signatures.len(),
                "operations": ops,
                "operationDetails": details,
            }))
        }
        TransactionEnvelope::TxFeeBump(fb) => {
            let fee_source = format_muxed(&fb.tx.fee_source);
            let outer_fee = fb.tx.fee;
            let FeeBumpTransactionInnerTx::Tx(inner) = &fb.tx.inner_tx;
            let (inner_fee, inner_seq, inner_source, inner_memo_type, ops, details) = match &fb.tx.inner_tx {
                FeeBumpTransactionInnerTx::Tx(inner) => (
                    inner.tx.fee,
                    inner.tx.seq_num.0,
                    format_muxed(&inner.tx.source_account),
                    memo_type_of(&inner.tx.memo),
                    inner.tx.operations.iter().map(|op| format_op_name(&op.body)).collect::<Vec<_>>(),
                    inner.tx.operations.iter().map(inspect_operation_detail).collect::<Vec<_>>(),
                ),
            };
            Ok(json!({
                "txHashHex": hash_hex,
                "isFeeBump": true,
                "memoType": inner_memo_type,
                "memoValue": memo_value(&inner.tx.memo),
                "timeBounds": display_time_bounds(classic_time_bounds(&inner.tx.cond)),
                "sourceAccountDisplay": display_muxed_account(&inner.tx.source_account),
                "feeSourceDisplay": display_muxed_account(&fb.tx.fee_source),
                "feeSource": fee_source,
                "outerMaxFeeStroops": outer_fee,
                "sourceAccount": inner_source,
                "feeStroops": outer_fee,
                "innerFeeStroops": inner_fee,
                "sequence": inner_seq,
                "signatureCount": fb.signatures.len(),
                "operations": ops,
                "operationDetails": details,
            }))
        }
    }
}

/// Inspects a base64 `HashIdPreimage` (`SorobanAuthorization` / `SorobanAuthorizationWithAddress`) or `SorobanAuthorizationEntry`.
pub fn inspect_auth_entry_xdr(entry_xdr_b64: &str, network: &str) -> Result<serde_json::Value, String> {
    let pass = network_passphrase(network)?;
    let expected_net_id: [u8; 32] = Sha256::digest(pass.as_bytes()).into();
    let bytes = STANDARD
        .decode(entry_xdr_b64.trim())
        .map_err(|e| format!("invalid base64 auth entry XDR: {e}"))?;
    let limits = Limits {
        depth: 500,
        len: bytes.len(),
    };

    if let Ok(preimage) = HashIdPreimage::from_xdr(&bytes, limits.clone()) {
        match preimage {
            HashIdPreimage::SorobanAuthorization(v) => {
                let net_hex = hex::encode(v.network_id.0);
                let mut val = json!({
                    "kind": "soroban-auth-preimage",
                    "networkIdHex": net_hex,
                    "networkMatches": v.network_id.0 == expected_net_id,
                    "nonce": v.nonce.to_string(),
                    "signatureExpirationLedger": v.signature_expiration_ledger,
                });
                if let stellar_xdr::SorobanAuthorizedFunction::ContractFn(cf) = &v.invocation.function {
                    val["contractId"] = json!(format_sc_address(&cf.contract_address));
                    val["functionName"] = json!(String::from_utf8_lossy(cf.function_name.0.as_slice()).to_string());
                }
                return Ok(val);
            }
            HashIdPreimage::SorobanAuthorizationWithAddress(v) => {
                let net_hex = hex::encode(v.network_id.0);
                let mut val = json!({
                    "kind": "soroban-auth-address-v2",
                    "networkIdHex": net_hex,
                    "networkMatches": v.network_id.0 == expected_net_id,
                    "authorizer": format_sc_address(&v.address),
                    "nonce": v.nonce.to_string(),
                    "signatureExpirationLedger": v.signature_expiration_ledger,
                });
                if let stellar_xdr::SorobanAuthorizedFunction::ContractFn(cf) = &v.invocation.function {
                    val["contractId"] = json!(format_sc_address(&cf.contract_address));
                    val["functionName"] = json!(String::from_utf8_lossy(cf.function_name.0.as_slice()).to_string());
                }
                return Ok(val);
            }
            _ => return Err("XDR HashIdPreimage is not a Soroban authorization".to_owned()),
        }
    }

    if let Ok(entry) = SorobanAuthorizationEntry::from_xdr(&bytes, limits) {
        let mut val = json!({
            "kind": match &entry.credentials {
                SorobanCredentials::AddressV2(_) => "soroban-auth-entry-v2",
                _ => "soroban-auth-entry",
            },
            "networkMatches": true,
        });
        match &entry.credentials {
            SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c) => {
                val["authorizer"] = json!(format_sc_address(&c.address));
                val["nonce"] = json!(c.nonce.to_string());
                val["signatureExpirationLedger"] = json!(c.signature_expiration_ledger);
            }
            _ => {}
        }
        if let stellar_xdr::SorobanAuthorizedFunction::ContractFn(cf) = &entry.root_invocation.function {
            val["contractId"] = json!(format_sc_address(&cf.contract_address));
            val["functionName"] = json!(String::from_utf8_lossy(cf.function_name.0.as_slice()).to_string());
        }
        return Ok(val);
    }

    Err("invalid Soroban authorization XDR (expected HashIdPreimage or SorobanAuthorizationEntry)".to_owned())
}

/// Extracts the 64-byte Ed25519 signature bytes from a signed `SorobanAuthorizationEntry` XDR.
pub fn extract_ed25519_sig_from_signed_auth_entry(signed_entry_xdr: &[u8]) -> Result<Vec<u8>, String> {
    let entry = SorobanAuthorizationEntry::from_xdr(
        signed_entry_xdr,
        Limits {
            depth: 500,
            len: signed_entry_xdr.len(),
        },
    )
    .map_err(|e| format!("invalid signed SorobanAuthorizationEntry XDR: {e}"))?;
    let sig_val = match &entry.credentials {
        SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c) => &c.signature,
        _ => return Err("unsupported Soroban credential type".to_owned()),
    };
    if let ScVal::Vec(Some(items)) = sig_val {
        for item in items.iter() {
            if let ScVal::Map(Some(entries)) = item {
                for kv in entries.iter() {
                    if let ScVal::Symbol(sym) = &kv.key {
                        if sym.0.as_slice() == b"signature" {
                            if let ScVal::Bytes(b) = &kv.val {
                                if b.0.len() == 64 {
                                    return Ok(b.0.to_vec());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Err("signed SorobanAuthorizationEntry did not contain a 64-byte ed25519 signature".to_owned())
}

fn format_op_name(body: &OperationBody) -> String {
    body.name().to_owned()
}


#[cfg(test)]
mod pay_request_parity_tests {
    use super::*;
    const DEST: &str = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    #[test]
    fn issued_asset_memo_types_and_network_are_not_reinterpreted() {
        let p = parse_sep7_uri(&format!("web+stellar:pay?destination={DEST}&asset_code=USDC&asset_issuer={DEST}&amount=12.5&memo=0007&memo_type=MEMO_ID&network_passphrase={}", percent_encode(network_passphrase("testnet").unwrap()))).unwrap();
        assert_eq!(p["asset"], format!("USDC:{DEST}"));
        assert_eq!(p["amount"], "12.5");
        assert_eq!(p["memo"], "7");
        assert_eq!(p["memoType"], "id");
        assert_eq!(p["network"], "testnet");
        let hash = STANDARD.encode([0x9a; 32]);
        let p = parse_sep7_uri(&format!("web+stellar:pay?destination={DEST}&memo={}&memo_type=MEMO_RETURN", percent_encode(&hash))).unwrap();
        assert_eq!(p["memoType"], "return");
        assert_eq!(p["memo"], "9a".repeat(32));
        assert_eq!(p["asset"], "XLM");
        assert_eq!(p["network"], "mainnet");
    }
    #[test]
    fn rejects_ambiguous_requests_and_never_echoes_sensitive_input() {
        let invalid = [
            "amount=12.5&amount=2", "amount=1.", "amount=01", "amount=0", "asset_code=USDC",
            "asset_issuer=none", "memo=dinner", "memo=x&memo_type=MEMO_UNKNOWN",
            "memo=18446744073709551616&memo_type=MEMO_ID", "memo=AAAA&memo_type=MEMO_HASH",
            "callback=https://example.invalid", "origin_domain=example.invalid&signature=abc",
            "network_passphrase=foreign", "amount=12#fragment", "foo=bar", "memo=foo&memo_type=MEMO_TEXT&",
        ];
        for body in invalid {
            assert!(parse_sep7_uri(&format!("web+stellar:pay?destination={DEST}&{body}")).is_err(), "{body}");
        }
        let synthetic = "S".to_owned() + &"A".repeat(55);
        let err = parse_sep7_uri(&format!("web+stellar:pay?destination={DEST}&memo={synthetic}&memo_type=MEMO_TEXT")).unwrap_err();
        assert_eq!(err, "request-sensitive-input");
    }
}
