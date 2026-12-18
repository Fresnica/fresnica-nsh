use base64::{Engine as _, engine::general_purpose::STANDARD};
use fresnica_client::{network_passphrase, parse_positive_stroops};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use stellar_strkey::ed25519::PublicKey as StrkeyPublicKey;
use stellar_xdr::{Limits, OperationBody, ReadXdr, TransactionEnvelope};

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

pub fn parse_sep7_uri(raw: &str) -> Result<serde_json::Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty payment URI".to_owned());
    }
    if StrkeyPublicKey::from_string(trimmed).is_ok() {
        return Ok(json!({
            "kind": "address",
            "destination": trimmed,
        }));
    }
    let rest = trimmed
        .strip_prefix("web+stellar:pay?")
        .ok_or_else(|| "unsupported URI (expected G... or web+stellar:pay?...)".to_owned())?;
    let mut destination = None;
    let mut amount = None;
    let mut memo = None;
    let mut memo_type = None;
    let mut msg = None;
    for part in rest.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        let val = percent_decode(v)?;
        match k {
            "callback" => {
                return Err("SEP-0007 callback parameter is rejected by security policy".to_owned());
            }
            "destination" => {
                StrkeyPublicKey::from_string(val.trim())
                    .map_err(|_| "invalid destination in SEP-0007 URI".to_owned())?;
                destination = Some(val);
            }
            "amount" => {
                parse_positive_stroops(&val)?;
                amount = Some(val);
            }
            "memo" => memo = Some(val),
            "memo_type" => memo_type = Some(val),
            "msg" => msg = Some(val),
            _ => {}
        }
    }
    let dest = destination.ok_or_else(|| "SEP-0007 URI missing destination".to_owned())?;
    Ok(json!({
        "kind": "pay",
        "destination": dest,
        "amount": amount,
        "memo": memo,
        "memoType": memo_type,
        "message": msg,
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

/// Bounded XDR inspection for external dApp `signTransaction` requests.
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
    let (fee, seq, ops, sig_count): (u32, i64, Vec<String>, usize) = match &env {
        TransactionEnvelope::Tx(v1) => (
            v1.tx.fee,
            v1.tx.seq_num.0,
            v1.tx
                .operations
                .iter()
                .map(|op| format_op_name(&op.body))
                .collect(),
            v1.signatures.len(),
        ),
        TransactionEnvelope::TxV0(v0) => (
            v0.tx.fee,
            v0.tx.seq_num.0,
            v0.tx
                .operations
                .iter()
                .map(|op| format_op_name(&op.body))
                .collect(),
            v0.signatures.len(),
        ),
        TransactionEnvelope::TxFeeBump(fb) => (
            fb.tx.fee as u32,
            0,
            vec!["FeeBumpTransaction".to_owned()],
            fb.signatures.len(),
        ),
    };
    Ok(json!({
        "txHashHex": hash_hex,
        "feeStroops": fee,
        "sequence": seq,
        "signatureCount": sig_count,
        "operations": ops,
    }))
}

fn format_op_name(body: &OperationBody) -> String {
    body.name().to_owned()
}
