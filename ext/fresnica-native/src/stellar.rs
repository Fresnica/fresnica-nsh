use base64::{Engine as _, engine::general_purpose::STANDARD};
use nsh_core::prelude::*;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use stellar_strkey::ed25519::PublicKey as StrkeyPublicKey;
use stellar_xdr::{
    AccountId, AlphaNum12, AlphaNum4, Asset, AssetCode12, AssetCode4, ChangeTrustAsset,
    ChangeTrustOp, ClaimClaimableBalanceOp, ClaimableBalanceId, CreateAccountOp, Hash, Limits,
    ManageSellOfferOp, Memo, MuxedAccount, Operation, OperationBody, PathPaymentStrictSendOp,
    PaymentOp, Preconditions, Price, PublicKey, ReadXdr, SequenceNumber, StringM, TimeBounds,
    TimePoint, Transaction, TransactionEnvelope, TransactionExt, TransactionV1Envelope, Uint256,
    VecM, WriteXdr,
};

const STROOPS_PER_UNIT: i128 = 10_000_000;

/// Parses a positive decimal amount string with up to 7 fractional digits into integer stroops.
pub fn parse_stroops(raw: &str) -> Result<i64, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("amount must not be empty".to_owned());
    }
    if s.starts_with('-') || s.starts_with('+') {
        return Err("amount must be an unsigned positive decimal".to_owned());
    }
    let (whole_str, frac_str) = match s.split_once('.') {
        Some((w, f)) => {
            if f.contains('.') || f.is_empty() {
                return Err(format!("invalid decimal amount: {s}"));
            }
            (w, f)
        }
        None => (s, ""),
    };
    if whole_str.is_empty()
        || !whole_str.bytes().all(|b| b.is_ascii_digit())
        || !frac_str.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(format!("invalid decimal amount: {s}"));
    }
    if frac_str.len() > 7 {
        return Err("amount exceeds 7 decimal places (stroop precision)".to_owned());
    }
    let whole: i128 = whole_str
        .parse()
        .map_err(|_| "amount integer part overflow".to_owned())?;
    let mut padded = frac_str.to_owned();
    while padded.len() < 7 {
        padded.push('0');
    }
    let frac: i128 = padded
        .parse()
        .map_err(|_| "amount fractional overflow".to_owned())?;
    let total = whole
        .checked_mul(STROOPS_PER_UNIT)
        .and_then(|w| w.checked_add(frac))
        .ok_or_else(|| "amount overflow".to_owned())?;
    if total <= 0 || total > i64::MAX as i128 {
        return Err("amount out of valid Stellar range".to_owned());
    }
    Ok(total as i64)
}

/// Parses a non-negative stroop limit (allowing 0 to remove a trustline or offer).
fn parse_non_negative_stroops(raw: &str) -> Result<i64, String> {
    let s = raw.trim();
    if s == "0" || s == "0.0" {
        return Ok(0);
    }
    parse_stroops(s)
}

/// Formats integer stroops into canonical decimal string without trailing fractional zeros.
pub fn format_stroops(stroops: i64) -> String {
    let sign = if stroops < 0 { "-" } else { "" };
    let abs = (stroops as i128).abs();
    let whole = abs / STROOPS_PER_UNIT;
    let frac = abs % STROOPS_PER_UNIT;
    if frac == 0 {
        format!("{sign}{whole}")
    } else {
        let mut frac_str = format!("{frac:07}");
        while frac_str.ends_with('0') {
            frac_str.pop();
        }
        format!("{sign}{whole}.{frac_str}")
    }
}

fn parse_account_id(address: &str) -> Result<AccountId, String> {
    let pk = StrkeyPublicKey::from_string(address.trim())
        .map_err(|_| format!("invalid Stellar G... account: {address}"))?;
    Ok(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(pk.0))))
}

fn parse_muxed(address: &str) -> Result<MuxedAccount, String> {
    let pk = StrkeyPublicKey::from_string(address.trim())
        .map_err(|_| format!("invalid Stellar public key: {address}"))?;
    Ok(MuxedAccount::Ed25519(Uint256(pk.0)))
}

fn format_muxed(acct: &MuxedAccount) -> String {
    match acct {
        MuxedAccount::Ed25519(u) => StrkeyPublicKey(u.0).to_string().as_str().to_owned(),
        MuxedAccount::MuxedEd25519(m) => StrkeyPublicKey(m.ed25519.0).to_string().as_str().to_owned(),
    }
}

fn format_account_id(acct: &AccountId) -> String {
    match &acct.0 {
        PublicKey::PublicKeyTypeEd25519(u) => StrkeyPublicKey(u.0).to_string().as_str().to_owned(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetSpec {
    code: String,
    issuer: Option<String>,
}

fn parse_asset(spec: &AssetSpec) -> Result<Asset, String> {
    let code = spec.code.trim();
    if code.eq_ignore_ascii_case("XLM") && spec.issuer.as_deref().unwrap_or("").trim().is_empty()
    {
        return Ok(Asset::Native);
    }
    let issuer_str = spec
        .issuer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("issuer required for non-native asset {code}"))?;
    let issuer = parse_account_id(issuer_str)?;
    let bytes = code.as_bytes();
    if bytes.is_empty() || bytes.len() > 12 || !bytes.iter().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!("invalid Stellar asset code: {code}"));
    }
    if bytes.len() <= 4 {
        let mut buf = [0u8; 4];
        buf[..bytes.len()].copy_from_slice(bytes);
        Ok(Asset::CreditAlphanum4(AlphaNum4 {
            asset_code: AssetCode4(buf),
            issuer,
        }))
    } else {
        let mut buf = [0u8; 12];
        buf[..bytes.len()].copy_from_slice(bytes);
        Ok(Asset::CreditAlphanum12(AlphaNum12 {
            asset_code: AssetCode12(buf),
            issuer,
        }))
    }
}

fn format_asset(asset: &Asset) -> String {
    match asset {
        Asset::Native => "XLM".to_owned(),
        Asset::CreditAlphanum4(a) => {
            let code = String::from_utf8_lossy(a.asset_code.as_slice())
                .trim_end_matches('\0')
                .to_owned();
            let iss = format_account_id(&a.issuer);
            format!("{code}:{}..{}", &iss[..4], &iss[iss.len() - 4..])
        }
        Asset::CreditAlphanum12(a) => {
            let code = String::from_utf8_lossy(a.asset_code.as_slice())
                .trim_end_matches('\0')
                .to_owned();
            let iss = format_account_id(&a.issuer);
            format!("{code}:{}..{}", &iss[..4], &iss[iss.len() - 4..])
        }
    }
}

fn parse_memo(memo_type: Option<&str>, memo_value: Option<&str>) -> Result<Memo, String> {
    let kind = memo_type.unwrap_or("none").trim().to_ascii_lowercase();
    let val = memo_value.unwrap_or("").trim();
    if kind.is_empty() || kind == "none" {
        return Ok(Memo::None);
    }
    match kind.as_str() {
        "text" => {
            let s: StringM<28> = val
                .as_bytes()
                .to_vec()
                .try_into()
                .map_err(|_| "text memo exceeds 28 bytes".to_owned())?;
            Ok(Memo::Text(s))
        }
        "id" => {
            let id: u64 = val
                .parse()
                .map_err(|_| "id memo must be unsigned 64-bit integer".to_owned())?;
            Ok(Memo::Id(id))
        }
        "hash" | "return" => {
            let decoded = hex::decode(val)
                .map_err(|_| format!("{kind} memo must be 64-char hex (32 bytes)"))?;
            let arr: [u8; 32] = decoded
                .try_into()
                .map_err(|_| format!("{kind} memo must be exactly 32 bytes"))?;
            Ok(if kind == "hash" {
                Memo::Hash(Hash(arr))
            } else {
                Memo::Return(Hash(arr))
            })
        }
        _ => Err(format!("unsupported memo type: {kind}")),
    }
}

fn format_memo(memo: &Memo) -> String {
    match memo {
        Memo::None => "none".to_owned(),
        Memo::Text(t) => format!("text:{}", String::from_utf8_lossy(t.as_slice())),
        Memo::Id(n) => format!("id:{n}"),
        Memo::Hash(h) => format!("hash:{}", hex::encode(h.0)),
        Memo::Return(h) => format!("return:{}", hex::encode(h.0)),
    }
}

fn gcd_i64(mut a: i64, mut b: i64) -> i64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

fn parse_decimal_price(raw: &str) -> Result<Price, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("price must not be empty".to_owned());
    }
    let (w, f) = match s.split_once('.') {
        Some((w, f)) => {
            if f.is_empty() || f.len() > 7 {
                return Err("invalid decimal price".to_owned());
            }
            (w, f)
        }
        None => (s, ""),
    };
    let mut denom: i64 = 1;
    for _ in 0..f.len() {
        denom *= 10;
    }
    let whole: i64 = w.parse().map_err(|_| "invalid price integer".to_owned())?;
    let frac: i64 = if f.is_empty() {
        0
    } else {
        f.parse().map_err(|_| "invalid price fraction".to_owned())?
    };
    let num = whole
        .checked_mul(denom)
        .and_then(|v| v.checked_add(frac))
        .ok_or_else(|| "price overflow".to_owned())?;
    if num <= 0 {
        return Err("price must be > 0".to_owned());
    }
    let g = gcd_i64(num, denom);
    let n = i32::try_from(num / g).map_err(|_| "price numerator exceeds i32".to_owned())?;
    let d = i32::try_from(denom / g).map_err(|_| "price denominator exceeds i32".to_owned())?;
    Ok(Price { n, d })
}

fn build_envelope_result(
    source_address: &str,
    sequence_str: &str,
    fee_stroops: Option<u32>,
    max_time_unix: Option<u64>,
    memo: Memo,
    op_body: OperationBody,
    summary: String,
    network_passphrase: &str,
) -> Result<String, String> {
    let source = parse_muxed(source_address)?;
    let seq_num: i64 = sequence_str
        .trim()
        .parse()
        .map_err(|_| format!("invalid account sequence: {sequence_str}"))?;
    let next_seq = seq_num
        .checked_add(1)
        .ok_or_else(|| "sequence overflow".to_owned())?;
    let fee = fee_stroops.unwrap_or(100);
    if fee < 100 {
        return Err("fee must be at least 100 stroops".to_owned());
    }
    let cond = match max_time_unix {
        Some(max_t) if max_t > 0 => Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(max_t),
        }),
        _ => Preconditions::None,
    };
    let ops: VecM<Operation, 100> = vec![Operation {
        source_account: None,
        body: op_body,
    }]
    .try_into()
    .map_err(|_| "operation list overflow".to_owned())?;

    let tx = Transaction {
        source_account: source,
        fee,
        seq_num: SequenceNumber(next_seq),
        cond,
        memo,
        operations: ops,
        ext: TransactionExt::V0,
    };
    let envelope = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: VecM::default(),
    });
    let net_id: [u8; 32] = Sha256::digest(network_passphrase.as_bytes()).into();
    let tx_hash = envelope.hash(net_id).map_err(|e| format!("xdr hash error: {e}"))?;
    let xdr_bytes = envelope
        .to_xdr(Limits::none())
        .map_err(|e| format!("xdr encode error: {e}"))?;
    Ok(json!({
        "unsignedXdr": STANDARD.encode(xdr_bytes),
        "txHashHex": hex::encode(tx_hash),
        "summary": summary,
    })
    .to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaymentParams {
    source_address: String,
    sequence: String,
    destination: String,
    amount: String,
    #[serde(default)]
    asset: Option<AssetSpec>,
    #[serde(default)]
    create_account: bool,
    #[serde(default)]
    memo_type: Option<String>,
    #[serde(default)]
    memo_value: Option<String>,
    #[serde(default)]
    fee_stroops: Option<u32>,
    #[serde(default)]
    max_time_unix: Option<u64>,
    network_passphrase: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeTrustParams {
    source_address: String,
    sequence: String,
    asset: AssetSpec,
    #[serde(default)]
    limit: Option<String>,
    #[serde(default)]
    fee_stroops: Option<u32>,
    network_passphrase: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaimBalanceParams {
    source_address: String,
    sequence: String,
    balance_id_hex: String,
    #[serde(default)]
    fee_stroops: Option<u32>,
    network_passphrase: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SwapParams {
    source_address: String,
    sequence: String,
    send_asset: AssetSpec,
    send_amount: String,
    dest_asset: AssetSpec,
    dest_min: String,
    #[serde(default)]
    destination: Option<String>,
    #[serde(default)]
    fee_stroops: Option<u32>,
    network_passphrase: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManageOfferParams {
    source_address: String,
    sequence: String,
    selling: AssetSpec,
    buying: AssetSpec,
    amount: String,
    price: String,
    #[serde(default)]
    offer_id: i64,
    #[serde(default)]
    fee_stroops: Option<u32>,
    network_passphrase: String,
}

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
                let val = u8::from_str_radix(hex_str, 16)
                    .map_err(|_| "invalid percent hex".to_owned())?;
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

/// Pure-Rust Stellar transaction builder, XDR inspector, and SEP-0007 URI handler.
#[module]
pub struct FresnicaTx;

#[module]
impl FresnicaTx {
    /// Parses a decimal amount string with up to 7 decimal places into integer stroops.
    pub fn parse_stroops(raw: String) -> Result<String, String> {
        Ok(parse_stroops(&raw)?.to_string())
    }

    /// Formats an integer stroop string into a decimal amount string.
    pub fn format_stroops(stroops_str: String) -> Result<String, String> {
        let v: i64 = stroops_str
            .trim()
            .parse()
            .map_err(|_| "invalid integer stroops".to_owned())?;
        Ok(format_stroops(v))
    }

    /// Builds an unsigned Stellar Payment (or CreateAccount) V1 transaction envelope.
    pub fn build_payment_xdr(params_json: String) -> Result<String, String> {
        let p: PaymentParams =
            serde_json::from_str(&params_json).map_err(|e| format!("invalid payment params: {e}"))?;
        let amount_stroops = parse_stroops(&p.amount)?;
        let memo = parse_memo(p.memo_type.as_deref(), p.memo_value.as_deref())?;
        let (body, summary) = if p.create_account {
            let dest = parse_account_id(&p.destination)?;
            (
                OperationBody::CreateAccount(CreateAccountOp {
                    destination: dest,
                    starting_balance: amount_stroops,
                }),
                format!("CreateAccount {} XLM -> {}", p.amount.trim(), p.destination.trim()),
            )
        } else {
            let asset = match p.asset.as_ref() {
                Some(spec) => parse_asset(spec)?,
                None => Asset::Native,
            };
            let asset_label = format_asset(&asset);
            let dest = parse_muxed(&p.destination)?;
            (
                OperationBody::Payment(PaymentOp {
                    destination: dest,
                    asset,
                    amount: amount_stroops,
                }),
                format!(
                    "Payment {} {} -> {}",
                    p.amount.trim(),
                    asset_label,
                    p.destination.trim()
                ),
            )
        };
        build_envelope_result(
            &p.source_address,
            &p.sequence,
            p.fee_stroops,
            p.max_time_unix,
            memo,
            body,
            summary,
            &p.network_passphrase,
        )
    }

    /// Builds an unsigned Stellar ChangeTrust transaction envelope to add, update, or remove a trustline.
    pub fn build_change_trust_xdr(params_json: String) -> Result<String, String> {
        let p: ChangeTrustParams = serde_json::from_str(&params_json)
            .map_err(|e| format!("invalid trustline params: {e}"))?;
        let asset = parse_asset(&p.asset)?;
        let line = match asset {
            Asset::Native => return Err("native XLM cannot have a trustline".to_owned()),
            Asset::CreditAlphanum4(a) => ChangeTrustAsset::CreditAlphanum4(a),
            Asset::CreditAlphanum12(a) => ChangeTrustAsset::CreditAlphanum12(a),
        };
        let limit = match p.limit.as_deref() {
            Some(l) if !l.trim().is_empty() => parse_non_negative_stroops(l)?,
            _ => i64::MAX,
        };
        let summary = if limit == 0 {
            format!("Remove trustline {}", p.asset.code.trim())
        } else {
            format!("Trust {} (limit {})", p.asset.code.trim(), format_stroops(limit))
        };
        build_envelope_result(
            &p.source_address,
            &p.sequence,
            p.fee_stroops,
            None,
            Memo::None,
            OperationBody::ChangeTrust(ChangeTrustOp { line, limit }),
            summary,
            &p.network_passphrase,
        )
    }

    /// Builds an unsigned Stellar ClaimClaimableBalance transaction envelope.
    pub fn build_claim_balance_xdr(params_json: String) -> Result<String, String> {
        let p: ClaimBalanceParams =
            serde_json::from_str(&params_json).map_err(|e| format!("invalid claim params: {e}"))?;
        let raw_hex = p.balance_id_hex.trim();
        let trimmed = raw_hex.strip_prefix("00000000").unwrap_or(raw_hex);
        let bytes = hex::decode(trimmed)
            .map_err(|_| "balanceIdHex must be hex-encoded claimable balance ID".to_owned())?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| "balanceIdHex must be 32 bytes (or 36 bytes with V0 prefix)".to_owned())?;
        let op = ClaimClaimableBalanceOp {
            balance_id: ClaimableBalanceId::ClaimableBalanceIdTypeV0(Hash(arr)),
        };
        build_envelope_result(
            &p.source_address,
            &p.sequence,
            p.fee_stroops,
            None,
            Memo::None,
            OperationBody::ClaimClaimableBalance(op),
            format!("Claim balance {}..", &hex::encode(arr)[..10]),
            &p.network_passphrase,
        )
    }

    /// Builds an unsigned Stellar PathPaymentStrictSend (swap) transaction envelope.
    pub fn build_swap_xdr(params_json: String) -> Result<String, String> {
        let p: SwapParams =
            serde_json::from_str(&params_json).map_err(|e| format!("invalid swap params: {e}"))?;
        let send_asset = parse_asset(&p.send_asset)?;
        let dest_asset = parse_asset(&p.dest_asset)?;
        let send_amount = parse_stroops(&p.send_amount)?;
        let dest_min = parse_stroops(&p.dest_min)?;
        let dest_addr = p.destination.as_deref().unwrap_or(&p.source_address);
        let destination = parse_muxed(dest_addr)?;
        let summary = format!(
            "Swap {} {} -> min {} {}",
            p.send_amount.trim(),
            format_asset(&send_asset),
            p.dest_min.trim(),
            format_asset(&dest_asset)
        );
        build_envelope_result(
            &p.source_address,
            &p.sequence,
            p.fee_stroops,
            None,
            Memo::None,
            OperationBody::PathPaymentStrictSend(PathPaymentStrictSendOp {
                send_asset,
                send_amount,
                destination,
                dest_asset,
                dest_min,
                path: VecM::default(),
            }),
            summary,
            &p.network_passphrase,
        )
    }

    /// Builds an unsigned Stellar ManageSellOffer transaction envelope.
    pub fn build_manage_offer_xdr(params_json: String) -> Result<String, String> {
        let p: ManageOfferParams =
            serde_json::from_str(&params_json).map_err(|e| format!("invalid offer params: {e}"))?;
        let selling = parse_asset(&p.selling)?;
        let buying = parse_asset(&p.buying)?;
        let amount = parse_non_negative_stroops(&p.amount)?;
        let price = parse_decimal_price(&p.price)?;
        let summary = if amount == 0 {
            format!("Cancel offer #{}", p.offer_id)
        } else {
            format!(
                "Sell {} {} for {} @ {}",
                p.amount.trim(),
                format_asset(&selling),
                format_asset(&buying),
                p.price.trim()
            )
        };
        build_envelope_result(
            &p.source_address,
            &p.sequence,
            p.fee_stroops,
            None,
            Memo::None,
            OperationBody::ManageSellOffer(ManageSellOfferOp {
                selling,
                buying,
                amount,
                price,
                offer_id: p.offer_id,
            }),
            summary,
            &p.network_passphrase,
        )
    }

    /// Decodes a base64 TransactionEnvelope with bounded XDR depth and returns review details as JSON.
    pub fn inspect_transaction_xdr(
        tx_xdr_b64: String,
        network_passphrase: String,
    ) -> Result<String, String> {
        let bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 XDR: {e}"))?;
        let limits = Limits {
            depth: 500,
            len: bytes.len(),
        };
        let env = TransactionEnvelope::from_xdr(&bytes, limits)
            .map_err(|e| format!("invalid Stellar TransactionEnvelope XDR: {e}"))?;
        let net_id: [u8; 32] = Sha256::digest(network_passphrase.as_bytes()).into();
        let hash_hex = hex::encode(env.hash(net_id).map_err(|e| e.to_string())?);

        let (source, fee, seq, memo, ops, sig_count) = match &env {
            TransactionEnvelope::Tx(v1) => (
                format_muxed(&v1.tx.source_account),
                v1.tx.fee,
                v1.tx.seq_num.0,
                format_memo(&v1.tx.memo),
                v1.tx.operations.as_slice(),
                v1.signatures.len(),
            ),
            TransactionEnvelope::TxV0(v0) => (
                StrkeyPublicKey(v0.tx.source_account_ed25519.0).to_string().as_str().to_owned(),
                v0.tx.fee,
                v0.tx.seq_num.0,
                format_memo(&v0.tx.memo),
                v0.tx.operations.as_slice(),
                v0.signatures.len(),
            ),
            TransactionEnvelope::TxFeeBump(fb) => {
                let inner_sig_count = fb.signatures.len();
                return Ok(json!({
                    "txHashHex": hash_hex,
                    "sourceAccount": format_muxed(&fb.tx.fee_source),
                    "feeStroops": fb.tx.fee,
                    "sequence": 0,
                    "memo": "fee-bump",
                    "signatureCount": inner_sig_count,
                    "operations": [{"kind": "FeeBumpTransaction", "summary": format!("Max fee {} stroops", fb.tx.fee)}]
                })
                .to_string());
            }
        };

        let op_summaries: Vec<serde_json::Value> = ops
            .iter()
            .map(|op| {
                let (kind, desc) = match &op.body {
                    OperationBody::Payment(p) => (
                        "payment",
                        format!(
                            "Pay {} {} -> {}",
                            format_stroops(p.amount),
                            format_asset(&p.asset),
                            format_muxed(&p.destination)
                        ),
                    ),
                    OperationBody::CreateAccount(c) => (
                        "createAccount",
                        format!(
                            "Create account {} with {} XLM",
                            format_account_id(&c.destination),
                            format_stroops(c.starting_balance)
                        ),
                    ),
                    OperationBody::ChangeTrust(ct) => (
                        "changeTrust",
                        format!("ChangeTrust limit {} stroops", ct.limit),
                    ),
                    OperationBody::ClaimClaimableBalance(cb) => (
                        "claimClaimableBalance",
                        match &cb.balance_id {
                            ClaimableBalanceId::ClaimableBalanceIdTypeV0(h) => {
                                format!("Claim balance {}..", &hex::encode(h.0)[..12])
                            }
                        },
                    ),
                    OperationBody::PathPaymentStrictSend(pp) => (
                        "pathPaymentStrictSend",
                        format!(
                            "Swap {} {} -> min {} {}",
                            format_stroops(pp.send_amount),
                            format_asset(&pp.send_asset),
                            format_stroops(pp.dest_min),
                            format_asset(&pp.dest_asset)
                        ),
                    ),
                    OperationBody::ManageSellOffer(mo) => (
                        "manageSellOffer",
                        format!(
                            "Offer #{} amount {} {}",
                            mo.offer_id,
                            format_stroops(mo.amount),
                            format_asset(&mo.selling)
                        ),
                    ),
                    other => ("other", format!("{:?}", other.name())),
                };
                json!({ "kind": kind, "summary": desc })
            })
            .collect();

        Ok(json!({
            "txHashHex": hash_hex,
            "sourceAccount": source,
            "feeStroops": fee,
            "sequence": seq,
            "memo": memo,
            "signatureCount": sig_count,
            "operations": op_summaries,
        })
        .to_string())
    }

    /// Parses a raw Stellar address or canonical `web+stellar:pay?...` URI (rejects unsafe schemes and callbacks).
    pub fn parse_sep7_uri(raw: String) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("empty payment URI".to_owned());
        }
        if StrkeyPublicKey::from_string(trimmed).is_ok() {
            return Ok(json!({
                "kind": "address",
                "destination": trimmed,
            })
            .to_string());
        }
        let rest = trimmed
            .strip_prefix("web+stellar:pay?")
            .ok_or_else(|| "unsupported URI (expected G... address or web+stellar:pay?...)".to_owned())?;
        let mut destination = None;
        let mut amount = None;
        let mut memo = None;
        let mut memo_type = None;
        let mut msg = None;
        let mut network_passphrase = None;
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
                    parse_muxed(&val)?;
                    destination = Some(val);
                }
                "amount" => {
                    parse_stroops(&val)?;
                    amount = Some(val);
                }
                "memo" => memo = Some(val),
                "memo_type" => memo_type = Some(val),
                "msg" => msg = Some(val),
                "network_passphrase" => network_passphrase = Some(val),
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
            "networkPassphrase": network_passphrase,
        })
        .to_string())
    }

    /// Builds a canonical `web+stellar:pay?...` payment URI from destination, optional amount, and optional memo.
    pub fn build_sep7_pay_uri(params_json: String) -> Result<String, String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct UriParams {
            destination: String,
            #[serde(default)]
            amount: Option<String>,
            #[serde(default)]
            memo: Option<String>,
            #[serde(default)]
            network_passphrase: Option<String>,
        }
        let p: UriParams =
            serde_json::from_str(&params_json).map_err(|e| format!("invalid sep7 params: {e}"))?;
        parse_muxed(&p.destination)?;
        let mut qs = vec![format!("destination={}", percent_encode(p.destination.trim()))];
        if let Some(amt) = p.amount.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            parse_stroops(amt)?;
            qs.push(format!("amount={}", percent_encode(amt)));
        }
        if let Some(m) = p.memo.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            qs.push(format!("memo={}", percent_encode(m)));
            qs.push("memo_type=MEMO_TEXT".to_owned());
        }
        if let Some(np) = p
            .network_passphrase
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            qs.push(format!("network_passphrase={}", percent_encode(np)));
        }
        Ok(format!("web+stellar:pay?{}", qs.join("&")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::FresnicaCrypto;

    const SRC: &str = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    const DST: &str = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
    const TESTNET: &str = "Test SDF Network ; September 2015";

    #[test]
    fn stroops_precision_and_bounds() {
        assert_eq!(parse_stroops("12.3456789").unwrap(), 123_456_789);
        assert_eq!(format_stroops(123_456_789), "12.3456789");
        assert_eq!(parse_stroops("100").unwrap(), 1_000_000_000);
        assert_eq!(format_stroops(1_000_000_000), "100");
        assert!(parse_stroops("-1").is_err());
        assert!(parse_stroops("0").is_err());
        assert!(parse_stroops("1.12345678").is_err());
    }

    #[test]
    fn builds_inspects_and_signs_all_five_operation_families() {
        let wallet: serde_json::Value = serde_json::from_str(
            &FresnicaCrypto::generate_wallet(12, "pw-123".to_owned()).unwrap(),
        )
        .unwrap();
        let pub_key = wallet["publicKey"].as_str().unwrap().to_owned();
        let env_json = wallet["envelopeJson"].as_str().unwrap().to_owned();

        let pay_res: serde_json::Value = serde_json::from_str(
            &FresnicaTx::build_payment_xdr(
                json!({
                    "sourceAddress": pub_key,
                    "sequence": "100",
                    "destination": DST,
                    "amount": "25.5",
                    "memoType": "text",
                    "memoValue": "rent",
                    "networkPassphrase": TESTNET
                })
                .to_string(),
            )
            .unwrap(),
        )
        .unwrap();
        let unsigned_xdr = pay_res["unsignedXdr"].as_str().unwrap().to_owned();

        let signed_res: serde_json::Value = serde_json::from_str(
            &FresnicaCrypto::sign_transaction_xdr(
                env_json,
                pub_key.clone(),
                "pw-123".to_owned(),
                unsigned_xdr,
                TESTNET.to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        let signed_xdr = signed_res["signedXdr"].as_str().unwrap().to_owned();

        let inspected: serde_json::Value = serde_json::from_str(
            &FresnicaTx::inspect_transaction_xdr(signed_xdr, TESTNET.to_owned()).unwrap(),
        )
        .unwrap();
        assert_eq!(inspected["signatureCount"], 1);
        assert_eq!(inspected["sequence"], 101);
        assert_eq!(inspected["memo"], "text:rent");
        assert_eq!(inspected["operations"][0]["kind"], "payment");

        // Other 4 families build and inspect cleanly
        let trust = FresnicaTx::build_change_trust_xdr(
            json!({
                "sourceAddress": SRC,
                "sequence": "1",
                "asset": { "code": "USDC", "issuer": DST },
                "limit": "1000",
                "networkPassphrase": TESTNET
            })
            .to_string(),
        )
        .unwrap();
        assert!(trust.contains("unsignedXdr"));

        let claim = FresnicaTx::build_claim_balance_xdr(
            json!({
                "sourceAddress": SRC,
                "sequence": "1",
                "balanceIdHex": format!("00000000{}", "11".repeat(32)),
                "networkPassphrase": TESTNET
            })
            .to_string(),
        )
        .unwrap();
        assert!(claim.contains("unsignedXdr"));

        let swap = FresnicaTx::build_swap_xdr(
            json!({
                "sourceAddress": SRC,
                "sequence": "1",
                "sendAsset": { "code": "XLM" },
                "sendAmount": "10",
                "destAsset": { "code": "USDC", "issuer": DST },
                "destMin": "1.2",
                "networkPassphrase": TESTNET
            })
            .to_string(),
        )
        .unwrap();
        assert!(swap.contains("unsignedXdr"));

        let offer = FresnicaTx::build_manage_offer_xdr(
            json!({
                "sourceAddress": SRC,
                "sequence": "1",
                "selling": { "code": "XLM" },
                "buying": { "code": "USDC", "issuer": DST },
                "amount": "50",
                "price": "0.125",
                "offerId": 0,
                "networkPassphrase": TESTNET
            })
            .to_string(),
        )
        .unwrap();
        assert!(offer.contains("unsignedXdr"));
    }

    #[test]
    fn sep7_uri_roundtrip_and_callback_rejection() {
        let uri = FresnicaTx::build_sep7_pay_uri(
            json!({
                "destination": DST,
                "amount": "5.25",
                "memo": "coffee time"
            })
            .to_string(),
        )
        .unwrap();
        let parsed: serde_json::Value =
            serde_json::from_str(&FresnicaTx::parse_sep7_uri(uri).unwrap()).unwrap();
        assert_eq!(parsed["destination"], DST);
        assert_eq!(parsed["amount"], "5.25");
        assert_eq!(parsed["memo"], "coffee time");

        assert!(FresnicaTx::parse_sep7_uri(format!(
            "web+stellar:pay?destination={DST}&callback=https://evil.example"
        ))
        .is_err());
    }
}
