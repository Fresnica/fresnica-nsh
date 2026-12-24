//! Pure-Rust Stellar operations & directory helpers complementing `fresnica-client`:
//! strict-send Swap quoting/building, Claimable Balances, Liquidity Pool Withdraw, and fchain dApp catalog.

use std::time::Duration;

use fresnica_client::{
    parse_positive_stroops, parse_stroops, BalanceAsset, FresnicaClient, HorizonGateway,
};
use serde_json::{json, Value};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use stellar_strkey::ed25519::PublicKey as StrkeyPublicKey;
use stellar_strkey::Contract as StrkeyContract;
use stellar_xdr::{
    AccountId, AlphaNum12, AlphaNum4, Asset, AssetCode12, AssetCode4, ClaimClaimableBalanceOp,
    ClaimableBalanceId, Hash, HostFunction, InvokeContractArgs, InvokeHostFunctionOp, Limits,
    LiquidityPoolWithdrawOp, Memo, MuxedAccount, Operation, OperationBody,
    PathPaymentStrictSendOp, PoolId, Preconditions, PublicKey, ReadXdr, ScAddress, ScSymbol,
    ScVal, SequenceNumber, StringM, Transaction, TransactionEnvelope, TransactionExt,
    TransactionV1Envelope, Uint256, VecM, WriteXdr,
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
    if code.is_empty() || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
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
    let source_stroops = crate::policy::parse_stroops_i64(source_amount.trim())?;
    let clamped_bps = crate::policy::validate_slippage_bps(slippage_bps)?;
    if src_asset == dst_asset { return Err("invalid_request".to_owned()); }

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

    // Original loadPathPaymentQuotes validates every candidate and refuses a mixed
    // request, mismatched fixed side, or pathological path; do not truncate or
    // replace invalid candidates with an apparently valid quote.
    let source_label = format_asset_label(&src_asset);
    let dest_label = format_asset_label(&dst_asset);
    let mut ranked = Vec::new();
    for rec in records {
        let source_amt = rec.get("source_amount").and_then(Value::as_str).ok_or("quote_unavailable")?;
        let dst_amt_str = rec.get("destination_amount").and_then(Value::as_str).ok_or("quote_unavailable")?;
        let dst_stroops = crate::policy::parse_stroops_i64(dst_amt_str)?;
        let asset_of = |prefix: &str| -> Result<String, String> {
            let kind = rec.get(format!("{prefix}_asset_type")).and_then(Value::as_str).ok_or("quote_unavailable")?;
            if kind == "native" { return Ok("XLM".to_owned()); }
            if kind != "credit_alphanum4" && kind != "credit_alphanum12" { return Err("quote_unavailable".to_owned()); }
            let code = rec.get(format!("{prefix}_asset_code")).and_then(Value::as_str).ok_or("quote_unavailable")?;
            let issuer = rec.get(format!("{prefix}_asset_issuer")).and_then(Value::as_str).ok_or("quote_unavailable")?;
            Ok(format_asset_label(&parse_stellar_asset(&format!("{code}:{issuer}"))?))
        };
        if crate::policy::parse_stroops_i64(source_amt)? != source_stroops ||
            asset_of("source")? != source_label || asset_of("destination")? != dest_label {
            return Err("quote_unavailable".to_owned());
        }
        let hops = rec.get("path").and_then(Value::as_array).ok_or("quote_unavailable")?;
        if hops.len() > 5 { return Err("quote_unavailable".to_owned()); }
        let path: Vec<String> = hops.iter().map(|hop| {
            let kind = hop.get("asset_type").and_then(Value::as_str).ok_or("quote_unavailable")?;
            if !matches!(kind, "native" | "credit_alphanum4" | "credit_alphanum12") {
                return Err("quote_unavailable".to_owned());
            }
            let asset = parse_stellar_asset(&format_path_hop_value(hop))?;
            let label = format_asset_label(&asset);
            if label == source_label || label == dest_label { return Err("quote_unavailable".to_owned()); }
            Ok(label)
        }).collect::<Result<Vec<_>, String>>()?;
        let min_stroops = crate::policy::compute_dest_min_stroops(dst_stroops, clamped_bps)?;
        ranked.push((dst_stroops, path.len(), path.join(","), json!({
            "destinationAmount": dst_amt_str,
            "destMin": fresnica_client::format_stroops(min_stroops),
            "path": path,
        })));
    }
    // Exact stroops, shortest paths, then identity, matching quotePolicy.ts.
    ranked.sort_by(|a,b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let quotes: Vec<_> = ranked.into_iter().map(|(_,_,_,v)|v).collect();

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
        .filter_map(|r| parse_claimable_balance_record(r, address))
        .collect();
    Ok(rows)
}

pub(crate) fn parse_claimable_balance_record(r: &Value, address: &str) -> Option<Value> {
    let id = r.get("id")?.as_str()?;
    let asset = r.get("asset").and_then(Value::as_str).unwrap_or("native");
    let amount = r.get("amount").and_then(Value::as_str).unwrap_or("0");
    let sponsor = r.get("sponsor").and_then(Value::as_str);
    let claimants = r.get("claimants").and_then(Value::as_array);
    let claimants_count = claimants.map(|a| a.len()).unwrap_or(0);
    let target = address.trim();
    let predicate = claimants
        .and_then(|arr| {
            arr.iter().find(|c| {
                c.get("destination").and_then(Value::as_str) == Some(target)
            })
        })
        .and_then(|c| c.get("predicate"))
        .cloned()
        .unwrap_or(Value::Null);
    let last_modified_time = r.get("last_modified_time").and_then(Value::as_str);
    Some(json!({
        "id": id,
        "asset": if asset == "native" { "XLM" } else { asset },
        "amount": amount,
        "sponsor": sponsor,
        "claimantsCount": claimants_count,
        "predicate": predicate,
        "lastModifiedTime": last_modified_time,
    }))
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
                "feeBp": pool.get("fee_bp").and_then(Value::as_u64),
                "totalTrustlines": pool.get("total_trustlines").and_then(Value::as_u64),
                "lastModifiedLedger": pool.get("last_modified_ledger").and_then(Value::as_u64),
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
pub fn fetch_fchain_dapp_catalog(network:&str)->Result<Value,String>{
    let config=ureq::Agent::config_builder().https_only(true).proxy(None).timeout_global(Some(Duration::from_secs(15)))
        .max_redirects(0).max_redirects_will_error(false).http_status_as_error(false).build();
    let agent=ureq::Agent::with_parts(config,ureq::unversioned::transport::DefaultConnector::default(),DappPublicResolver);
    let mut resp=agent.get("https://dapp.fchain.io/v1").header("Accept","application/json").header("Cache-Control","no-cache").call()
        .map_err(|_|"dapp-catalog-unavailable")?;
    if resp.status().as_u16()!=200{return Err("dapp-catalog-http".into())}
    if resp.headers().get("content-length").is_some_and(|v|v.to_str().ok().and_then(|s|s.parse::<usize>().ok()).is_none_or(|n|n>1_000_000)){
        return Err("dapp-catalog-size".into())
    }
    let bytes=resp.body_mut().with_config().limit(1_000_000).read_to_vec().map_err(|_|"dapp-catalog-size")?;
    let body:Value=serde_json::from_slice(&bytes).map_err(|_|"dapp-catalog-schema")?;
    normalize_fchain_dapp_catalog(&body,network)
}

fn normalize_catalog_url(raw:&str)->Result<(String,String),String>{
    let raw=raw.trim();
    if raw.len()>2048||raw.contains('#')||raw.chars().any(|c|c.is_control()||c.is_whitespace()||c=='\\'||matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')){return Err("dapp-catalog-entry".into());}
    let origin=normalize_https_origin(&extract_origin(raw))?;
    let uri=origin.parse::<ureq::http::Uri>().map_err(|_|"dapp-catalog-entry")?;
    let host=uri.host().ok_or("dapp-catalog-entry")?;
    if host.parse::<std::net::IpAddr>().is_ok()||host.rsplit('.').next().is_some_and(|p|p.bytes().all(|b|b.is_ascii_digit()))||
        host.split('.').any(|x|x.is_empty()||x.len()>63||x.starts_with('-')||x.ends_with('-')||x=="localhost"||!x.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'))||
        matches!(host.rsplit('.').next(),Some("localhost"|"local"|"internal"|"invalid"|"test"|"onion")){
        return Err("dapp-catalog-entry".into())
    }
    let prefix=extract_origin(raw);
    let suffix=&raw[prefix.len()..];
    let url=if suffix.is_empty(){format!("{origin}/")}else if suffix.starts_with('?'){format!("{origin}/{suffix}")}else{format!("{origin}{suffix}")};
    Ok((origin,url))
}

pub fn normalize_fchain_dapp_catalog(body:&Value,network:&str)->Result<Value,String>{
    let key=match network{"mainnet"=>"mainnet","testnet"=>"testnet",_=>return Err("dapp-catalog-network".into())};
    if body["schemaVersion"]!=1{return Err("dapp-catalog-schema".into())}
    let parse=|values:&Value|->Result<Vec<Value>,String>{
        let all=values.as_array().ok_or("dapp-catalog-schema")?;
        let mut seen=std::collections::HashSet::new();let mut out=Vec::new();
        for raw in all{
            let field=|k:&str,max:usize|->Result<&str,String>{raw[k].as_str().filter(|s|!s.trim().is_empty()&&s.encode_utf16().count()<=max).map(str::trim).ok_or("dapp-catalog-entry".into())};
            if !matches!(field("stage",64)?,"production"|"beta"){continue}
            let id=field("identifier",128)?;let name=field("name",128)?;let desc=field("shortDescription",280)?;let category=field("primaryCategory",64)?;
            let urls=raw["launchUrls"].as_object().ok_or("dapp-catalog-entry")?;
            let Some(u)=urls.get(key)else{continue};
            if u.is_null()||u==""{continue}
            let (origin,url)=normalize_catalog_url(u.as_str().ok_or("dapp-catalog-entry")?)?;
            if !seen.insert(id.to_owned())||out.len()>=500{continue}
            let icon=raw["iconUrl"].as_str().and_then(|url|normalize_dapp_icon_url(url).ok());
            out.push(json!({"id":id,"name":name,"description":desc,"category":category,"origin":origin,"url":url,"iconUrl":icon}));
        }
        Ok(out)
    };
    let mut result=json!({"entries":parse(&body["all"])?});
    if let Some(featured)=body.get("featured"){result["featured"]=json!(parse(featured)?);}
    Ok(result)
}

pub fn valid_dapp_detail_id(id:&str)->bool{
    (1..=128).contains(&id.len())&&id.as_bytes()[0].is_ascii_alphanumeric()&&id.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'.'|b'_'|b'-'))
}
pub fn normalize_fchain_dapp_detail(raw:&Value,network:&str,id:&str)->Result<Value,String>{
    if !valid_dapp_detail_id(id)||!matches!(network,"mainnet"|"testnet")||raw["identifier"]!=id||!matches!(raw["stage"].as_str(),Some("production"|"beta")){
        return Err("dapp-detail-invalid".into())
    }
    fn field<'a>(raw:&'a Value,key:&str,max:usize)->Result<&'a str,String>{
        raw[key].as_str().filter(|s|!s.is_empty()&&s.trim()==*s&&s.encode_utf16().count()<=max&&!s.chars().any(char::is_control)).ok_or("dapp-detail-invalid".into())
    }
    let urls=raw["launchUrls"].as_object().ok_or("dapp-detail-invalid")?;
    let (_,website)=normalize_catalog_url(urls.get(network).and_then(Value::as_str).ok_or("dapp-detail-invalid")?)?;
    let dev=raw["developer"].as_object().ok_or("dapp-detail-invalid")?;
    let supported=["mainnet","testnet"].into_iter().filter(|n|urls.get(*n).and_then(Value::as_str).is_some_and(|u|normalize_catalog_url(u).is_ok())).map(|n|format!("stellar-{n}")).collect::<Vec<_>>();
    let mut result=json!({"id":id,"title":field(raw,"name",128)?,"description":field(raw,"shortDescription",280)?,"category":field(raw,"primaryCategory",64)?,
        "websiteUrl":website,"longDescription":field(raw,"description",2000)?,"developerName":field(&raw["developer"],"name",160)?,"supportedNetworks":supported});
    for (key,target) in [("websiteUrl","developerWebsite"),("termsUrl","termsUrl"),("privacyUrl","privacyUrl"),("supportUrl","supportUrl")]{
        if let Some(url)=dev.get(key).and_then(Value::as_str).and_then(|u|normalize_dapp_icon_url(u).ok()){result[target]=json!(url)}
    }
    if let Some(url)=raw["iconUrl"].as_str().and_then(|u|normalize_dapp_icon_url(u).ok()){result["iconUrl"]=json!(url)}
    if result.to_string().len()>8192{return Err("dapp-detail-invalid".into())}
    Ok(result)
}
pub fn fetch_fchain_dapp_detail(network:&str,id:&str)->Result<Value,String>{
    if !valid_dapp_detail_id(id)||!matches!(network,"mainnet"|"testnet"){return Err("dapp-detail-invalid".into())}
    let config=ureq::Agent::config_builder().https_only(true).proxy(None).timeout_global(Some(Duration::from_secs(15)))
        .max_redirects(0).max_redirects_will_error(false).http_status_as_error(false).build();
    let agent=ureq::Agent::with_parts(config,ureq::unversioned::transport::DefaultConnector::default(),DappPublicResolver);
    let mut resp=agent.get(format!("https://dapp.fchain.io/v1/dapps/{id}")).header("Accept","application/json").call().map_err(|_|"dapp-detail-unavailable")?;
    if resp.status().as_u16()!=200{return Err("dapp-detail-unavailable".into())}
    let bytes=resp.body_mut().with_config().limit(65536).read_to_vec().map_err(|_|"dapp-detail-invalid")?;
    let raw:Value=serde_json::from_slice(&bytes).map_err(|_|"dapp-detail-invalid")?;
    normalize_fchain_dapp_detail(&raw,network,id)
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


/// Deterministic `redb` cache key for a persisted dApp icon.
pub fn dapp_icon_cache_key(icon_url: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(icon_url.trim().as_bytes());
    format!("cache:dapp_icon:{}", hex::encode(hasher.finalize()))
}

/// Deterministic `redb` cache key for a persisted token icon.
pub fn token_icon_cache_key(icon_url: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(icon_url.trim().as_bytes());
    format!("cache:token_icon:{}", hex::encode(hasher.finalize()))
}

/// Validates that an icon URL is a public HTTPS URL (rejecting loopback, LAN, and non-HTTPS URLs).
pub fn validate_public_https_icon_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| "icon URL must use https".to_owned())?;
    if !scheme.eq_ignore_ascii_case("https") {
        return Err("icon URL must use https".to_owned());
    }
    if rest.is_empty() || rest.contains('@') || rest.chars().any(char::is_whitespace) {
        return Err("invalid icon URL".to_owned());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('[') || authority.contains(']') {
        return Err("invalid host in icon URL".to_owned());
    }
    let host = authority
        .rsplit_once(':')
        .map(|(h, _)| h)
        .unwrap_or(authority)
        .to_ascii_lowercase();
    if host.is_empty()
        || !host.contains('.')
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err("non-public host in icon URL".to_owned());
    }
    if host.chars().all(|c| c.is_ascii_digit() || c == '.') {
        let ip: std::net::Ipv4Addr = host
            .parse()
            .map_err(|_| "invalid numeric host in icon URL".to_owned())?;
        let octets = ip.octets();
        let is_cgnat = octets[0] == 100 && (octets[1] & 0xc0) == 64;
        if ip.is_loopback()
            || ip.is_private()
            || ip.is_link_local()
            || ip.is_unspecified()
            || ip.is_multicast()
            || is_cgnat
        {
            return Err("private IP host in icon URL".to_owned());
        }
    } else if host.starts_with("0x") || host.parse::<u64>().is_ok() {
        return Err("numeric host not allowed in icon URL".to_owned());
    }
    Ok(trimmed.to_owned())
}

/// Validates and encodes downloaded PNG/JPEG/SVG icon bytes into a compact `data:` URI for local persistence.
pub fn encode_dapp_icon_bytes(bytes: &[u8], content_type: Option<&str>) -> Result<String, String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use std::io::Cursor;

    const MAX_ICON_BYTES: usize = 512 * 1024;
    if bytes.is_empty() || bytes.len() > MAX_ICON_BYTES {
        return Err("icon payload empty or exceeds 512KB limit".to_owned());
    }

    let ct_lower = content_type.unwrap_or("").to_ascii_lowercase();
    let looks_svg = ct_lower.contains("image/svg+xml")
        || std::str::from_utf8(bytes)
            .ok()
            .map(|s| {
                let t = s.trim_start();
                (t.starts_with("<svg") || t.starts_with("<?xml")) && t.contains("<svg")
            })
            .unwrap_or(false);

    if looks_svg {
        let raw_svg = std::str::from_utf8(bytes)
            .map_err(|_| "invalid UTF-8 in SVG icon".to_owned())?
            .trim();
        let lower = raw_svg.to_ascii_lowercase();
        for forbidden in [
            "<script",
            "</script",
            "foreignobject",
            "<image",
            "xlink:href",
            "href=\"http",
            "href='http",
            "javascript:",
            "vbscript:",
            "data:text/html",
            "onload=",
            "onerror=",
            "onclick=",
            "onmouseover=",
        ] {
            if lower.contains(forbidden) {
                return Err(format!("unsafe SVG icon content ({forbidden})"));
            }
        }
        let svg_start = raw_svg
            .find("<svg")
            .ok_or_else(|| "missing <svg> root".to_owned())?;
        let svg = normalize_svg_dimensions(&raw_svg[svg_start..])?;
        return Ok(format!(
            "data:image/svg+xml;base64,{}",
            STANDARD.encode(svg.as_bytes())
        ));
    }

    // Pass through WebP magic-byte payloads cleanly (our `image` crate only enables jpeg/png).
    if bytes.len() >= 16 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(format!(
            "data:image/webp;base64,{}",
            STANDARD.encode(bytes)
        ));
    }

    let img = image::load_from_memory(bytes)
        .map_err(|e| format!("unsupported dApp icon image: {e}"))?;
    let resized = if img.width() > 96 || img.height() > 96 {
        img.resize(96, 96, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let mut png_buf = Vec::new();
    resized
        .write_to(&mut Cursor::new(&mut png_buf), image::ImageFormat::Png)
        .map_err(|e| format!("encode dApp icon PNG failed: {e}"))?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(&png_buf)
    ))
}

/// Strips existing `width`/`height` attributes from the opening `<svg ...>` tag and enforces `132x132` (3x 44dp).
fn normalize_svg_dimensions(svg_raw: &str) -> Result<String, String> {
    let open_end = svg_raw
        .find('>')
        .ok_or_else(|| "malformed <svg> opening tag".to_owned())?;
    let self_closing = open_end > 0 && svg_raw.as_bytes()[open_end - 1] == b'/';
    let inner_end = if self_closing { open_end - 1 } else { open_end };
    let attrs = svg_raw[4..inner_end].trim();

    let mut cleaned = String::with_capacity(attrs.len() + 64);
    let bytes = attrs.as_bytes();
    let mut i = 0;
    let mut has_xmlns = false;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let name = &attrs[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut val_part = "";
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                let vs = i;
                i += 1;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                val_part = &attrs[vs..i];
            } else {
                let vs = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                val_part = &attrs[vs..i];
            }
        }
        let lower_name = name.to_ascii_lowercase();
        if lower_name == "width" || lower_name == "height" {
            continue;
        }
        if lower_name == "xmlns" {
            has_xmlns = true;
        }
        if !cleaned.is_empty() {
            cleaned.push(' ');
        }
        cleaned.push_str(name);
        if !val_part.is_empty() {
            cleaned.push('=');
            cleaned.push_str(val_part);
        }
    }

    let mut tag = String::from("<svg");
    if !has_xmlns {
        tag.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
    }
    tag.push_str(" width=\"132\" height=\"132\"");
    if !cleaned.is_empty() {
        tag.push(' ');
        tag.push_str(&cleaned);
    }
    if self_closing {
        tag.push('/');
    }
    tag.push('>');
    tag.push_str(&svg_raw[open_end + 1..]);
    Ok(tag)
}

/// Downloads a remote dApp icon once with manual SSRF-validated redirects and encodes it into a compact `data:` URI.
pub fn fetch_and_encode_dapp_icon(icon_url: &str) -> Result<String, String> {
    let mut current_url = validate_public_https_icon_url(icon_url)?;
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .new_agent();

    for _hop in 0..=3 {
        let mut resp = agent
            .get(&current_url)
            .call()
            .map_err(|e| format!("dApp icon fetch error: {e}"))?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("redirect ({status}) missing Location"))?;
            current_url = validate_public_https_icon_url(loc)?;
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(format!("dApp icon HTTP {status}"));
        }
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(512 * 1024)
            .read_to_vec()
            .map_err(|e| format!("dApp icon read error: {e}"))?;
        return encode_dapp_icon_bytes(&bytes, content_type.as_deref());
    }
    Err("too many redirects fetching dApp icon".to_owned())
}

// Dedicated directory icon transport, with the same DNS pinning as account
// avatars. No proxy or redirect can bypass the all-answer public-IP check.
#[derive(Debug)]
struct DappPublicResolver;
impl ureq::unversioned::resolver::Resolver for DappPublicResolver{
    fn resolve(&self,uri:&ureq::http::Uri,_:&ureq::config::Config,_:ureq::unversioned::transport::NextTimeout)
        ->Result<ureq::unversioned::resolver::ResolvedSocketAddrs,ureq::Error>{
        use std::net::ToSocketAddrs;
        let host=uri.host().ok_or_else(||ureq::Error::BadUri("asset-download-blocked".into()))?;
        if uri.scheme_str()!=Some("https")||uri.port_u16().unwrap_or(443)!=443{
            return Err(ureq::Error::BadUri("asset-download-blocked".into()))
        }
        let answers=crate::account_avatar::validate_answers((host,443).to_socket_addrs()?)?;
        let mut result=self.empty();for address in answers{result.push(address);}Ok(result)
    }
}
pub fn normalize_dapp_icon_url(raw:&str)->Result<String,String>{
    if raw!=raw.trim(){return Err("asset-download-blocked".into())}
    let (origin,url)=normalize_catalog_url(raw).map_err(|_|"asset-download-blocked")?;
    let uri=origin.parse::<ureq::http::Uri>().map_err(|_|"asset-download-blocked")?;
    if uri.port_u16().is_some()||uri.host().is_none_or(|h|h.rsplit('.').next().is_none_or(|t|t.bytes().all(|b|b.is_ascii_digit()))){
        return Err("asset-download-blocked".into())
    }
    Ok(url)
}
pub fn fetch_public_dapp_icon(icon_url:&str)->Result<String,String>{
    use std::io::Cursor;
    let url=normalize_dapp_icon_url(icon_url)?;
    let config=ureq::Agent::config_builder().https_only(true).proxy(None).max_redirects(0)
        .max_redirects_will_error(false).http_status_as_error(false).timeout_global(Some(Duration::from_secs(15))).build();
    let agent=ureq::Agent::with_parts(config,ureq::unversioned::transport::DefaultConnector::default(),DappPublicResolver);
    let mut resp=agent.get(&url).call().map_err(|e|if matches!(e,ureq::Error::BadUri(_)){"asset-download-blocked"}else{"asset-download-transient"})?;
    let status=resp.status().as_u16();
    if status!=200{return Err(if status==429||status>=500{"asset-download-transient"}else{"asset-download-blocked"}.into())}
    let mime=resp.headers().get("content-type").and_then(|v|v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let bytes=resp.body_mut().with_config().limit(262_144).read_to_vec().map_err(|_|"asset-download-invalid")?;
    if mime=="image/svg+xml"{
        // Raw bounded source is passed ONLY to the exact original TS validator;
        // it must never be painted or persisted as a native image verbatim.
        if bytes.is_empty()||bytes.len()>65_536||std::str::from_utf8(&bytes).is_err(){return Err("asset-download-invalid".into())}
        return Ok(format!("data:image/svg+xml;base64,{}",STANDARD.encode(bytes)))
    }
    let (format,expected)= match image::guess_format(&bytes){Ok(image::ImageFormat::Png)=>(image::ImageFormat::Png,"image/png"),Ok(image::ImageFormat::Jpeg)=>(image::ImageFormat::Jpeg,"image/jpeg"),_=>return Err("asset-download-invalid".into())};
    if mime!=expected{return Err("asset-download-invalid".into())}
    let mut reader=image::ImageReader::with_format(Cursor::new(&bytes),format);
    let mut limits=image::Limits::default();limits.max_image_width=Some(512);limits.max_image_height=Some(512);limits.max_alloc=Some(8*1024*1024);reader.limits(limits);
    let image=reader.decode().map_err(|_|"asset-download-invalid")?;
    if image.width()==0||image.height()==0{return Err("asset-download-invalid".into())}
    // Re-encode to strip metadata and bound the serialized bytes.
    let resized=if image.width()>96||image.height()>96{image.resize(96,96,image::imageops::FilterType::Triangle)}else{image};
    let mut png=Vec::new();resized.write_to(&mut Cursor::new(&mut png),image::ImageFormat::Png).map_err(|_|"asset-download-invalid")?;
    Ok(format!("data:image/png;base64,{}",STANDARD.encode(png)))
}

/// Strips quotes from a single TOML key/value string assignment.
fn parse_toml_quoted_value(line: &str, key: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix(key)?;
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let inner = &rest[1..];
    let end = inner.find(quote)?;
    Some(inner[..end].trim().to_owned())
}

/// Extracts a safe HTTPS token icon URL from a `stellar.toml` document:
/// checks matching `[[CURRENCIES]]` (`code` + optional `issuer`) `image`, falling back to `[DOCUMENTATION]` `ORG_LOGO`.
pub fn extract_stellar_toml_token_icon_url(document: &str, code: &str, issuer: &str) -> Option<String> {
    let mut section = String::new();
    let mut cur_code: Option<String> = None;
    let mut cur_issuer: Option<String> = None;
    let mut cur_image: Option<String> = None;
    let mut org_logo: Option<String> = None;
    let mut matched_image: Option<String> = None;

    let flush_currency = |cur_code: &mut Option<String>,
                          cur_issuer: &mut Option<String>,
                          cur_image: &mut Option<String>,
                          matched: &mut Option<String>| {
        if matched.is_none() {
            let code_ok = cur_code.as_deref() == Some(code);
            let issuer_ok = match cur_issuer.as_deref() {
                Some(i) if !i.is_empty() => i == issuer,
                _ => true,
            };
            if code_ok && issuer_ok {
                if let Some(img) = cur_image.as_deref() {
                    if let Ok(safe) = validate_public_https_icon_url(img) {
                        *matched = Some(safe);
                    }
                }
            }
        }
        *cur_code = None;
        *cur_issuer = None;
        *cur_image = None;
    };

    for raw_line in document.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            if section == "[[CURRENCIES]]" {
                flush_currency(&mut cur_code, &mut cur_issuer, &mut cur_image, &mut matched_image);
            }
            if line.starts_with("[[CURRENCIES]]") {
                section = "[[CURRENCIES]]".to_owned();
            } else if line.starts_with("[DOCUMENTATION]") {
                section = "[DOCUMENTATION]".to_owned();
            } else {
                section = line.to_owned();
            }
            continue;
        }
        if section == "[[CURRENCIES]]" {
            if let Some(v) = parse_toml_quoted_value(line, "code") {
                cur_code = Some(v);
            } else if let Some(v) = parse_toml_quoted_value(line, "issuer") {
                cur_issuer = Some(v);
            } else if let Some(v) = parse_toml_quoted_value(line, "image") {
                cur_image = Some(v);
            }
        } else if section == "[DOCUMENTATION]" && org_logo.is_none() {
            if let Some(v) = parse_toml_quoted_value(line, "ORG_LOGO") {
                if let Ok(safe) = validate_public_https_icon_url(&v) {
                    org_logo = Some(safe);
                }
            }
        }
    }
    if section == "[[CURRENCIES]]" {
        flush_currency(&mut cur_code, &mut cur_issuer, &mut cur_image, &mut matched_image);
    }
    matched_image.or(org_logo)
}

/// Fetches a small UTF-8 text resource over public HTTPS with SSRF-validated redirects (<= 512 KB).
fn fetch_public_https_text(url: &str, max_bytes: usize) -> Result<String, String> {
    let mut current_url = validate_public_https_icon_url(url)?;
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .new_agent();

    for _hop in 0..=3 {
        let mut resp = agent
            .get(&current_url)
            .call()
            .map_err(|e| format!("HTTPS fetch error: {e}"))?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("redirect ({status}) missing Location"))?;
            current_url = validate_public_https_icon_url(loc)?;
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(format!("HTTP {status}"));
        }
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(max_bytes as u64)
            .read_to_vec()
            .map_err(|e| format!("body read error: {e}"))?;
        return String::from_utf8(bytes).map_err(|_| "invalid UTF-8 response".to_owned());
    }
    Err("too many redirects".to_owned())
}

/// Resolves a classic Stellar asset icon via Horizon issuer `home_domain` -> `/.well-known/stellar.toml`.
pub fn resolve_stellar_toml_token_icon(
    horizon_url: &str,
    code: &str,
    issuer: &str,
) -> Result<Option<String>, String> {
    let code = code.trim();
    let issuer = issuer.trim();
    if code.is_empty() || code.len() > 12 || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("invalid asset code".to_owned());
    }
    stellar_strkey::ed25519::PublicKey::from_string(issuer)
        .map_err(|_| "invalid issuer public key".to_owned())?;

    let base = horizon_url.trim().trim_end_matches('/');
    let acct_url = format!("{base}/accounts/{issuer}");
    let acct_body = fetch_public_https_text(&acct_url, 256 * 1024)?;
    let acct_val: Value = serde_json::from_str(&acct_body).map_err(|e| e.to_string())?;
    let home_domain = match acct_val.get("home_domain").and_then(Value::as_str) {
        Some(d) if !d.trim().is_empty() => d.trim().to_ascii_lowercase(),
        _ => return Ok(None),
    };
    let toml_url = format!("https://{home_domain}/.well-known/stellar.toml");
    let toml_text = fetch_public_https_text(&toml_url, 512 * 1024)?;
    let Some(icon_url) = extract_stellar_toml_token_icon_url(&toml_text, code, issuer) else {
        return Ok(None);
    };
    match fetch_and_encode_dapp_icon(&icon_url) {
        Ok(uri) => Ok(Some(uri)),
        Err(_) => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn extracts_stellar_toml_token_icon_and_encodes_webp() {
        let toml = r#"
[DOCUMENTATION]
ORG_LOGO = "https://example.org/org-logo.png"

[[CURRENCIES]]
code = "USDC"
issuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
image = "https://www.centre.io/images/usdc/usdc-icon-86x86.png"

[[CURRENCIES]]
code = "NOIMG"
issuer = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY"
"#;
        assert_eq!(
            super::extract_stellar_toml_token_icon_url(
                toml,
                "USDC",
                "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
            )
            .as_deref(),
            Some("https://www.centre.io/images/usdc/usdc-icon-86x86.png")
        );
        assert_eq!(
            super::extract_stellar_toml_token_icon_url(
                toml,
                "NOIMG",
                "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY"
            )
            .as_deref(),
            Some("https://example.org/org-logo.png")
        );
        assert_eq!(
            super::extract_stellar_toml_token_icon_url(toml, "USDC", DEST).as_deref(),
            Some("https://example.org/org-logo.png")
        );
        let fake_webp = b"RIFF$   WEBPVP8    ";
        let uri = super::encode_dapp_icon_bytes(fake_webp, Some("image/webp")).expect("webp ok");
        assert!(uri.starts_with("data:image/webp;base64,"));
    }
    use super::*;
    use stellar_xdr::{Limits, ReadXdr, WriteXdr};

    const DEST: &str = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

    #[test]
    fn parses_claimable_balance_record_with_matching_predicate() {
        let rec = json!({
            "id": "00000000abc",
            "asset": "native",
            "amount": "12.5000000",
            "sponsor": DEST,
            "last_modified_time": "2026-12-01T00:00:00Z",
            "claimants": [
                { "destination": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "predicate": { "unconditional": true } },
                { "destination": DEST, "predicate": { "not": { "abs_before": "2027-01-01T00:00:00Z" } } }
            ]
        });
        let parsed = parse_claimable_balance_record(&rec, DEST).unwrap();
        assert_eq!(parsed["asset"], "XLM");
        assert_eq!(parsed["claimantsCount"], 2);
        assert_eq!(parsed["lastModifiedTime"], "2026-12-01T00:00:00Z");
        assert_eq!(parsed["predicate"]["not"]["abs_before"], "2027-01-01T00:00:00Z");
    }

    #[test]
    fn soroban_readonly_invoke_xdr_roundtrips_and_validates_strkeys() {
        let cid = StrkeyContract([7u8; 32]).to_string().as_str().to_owned();
        let b64 = build_readonly_invoke_xdr(DEST, &cid, "symbol", vec![]).unwrap();
        let env = TransactionEnvelope::from_xdr_base64(&b64, Limits::none()).unwrap();
        match env {
            TransactionEnvelope::Tx(v1) => {
                assert_eq!(v1.tx.seq_num.0, 0);
                assert_eq!(v1.tx.operations.len(), 1);
                assert_eq!(v1.signatures.len(), 0);
            }
            _ => panic!("expected TransactionEnvelope::Tx"),
        }
        assert!(build_readonly_invoke_xdr(DEST, "NOTACONTRACT", "symbol", vec![]).is_err());
        assert!(valid_contract_metadata("USD Coin", "USDC", 7));
        assert!(!valid_contract_metadata(" bad ", "USDC", 7));
        assert!(!valid_contract_metadata("USD Coin", "USDC", 39));
    }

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

    #[test]
    fn catalog_validates_all_rows_and_featured_no_truncation_at_sixty(){
        let row=json!({"stage":"production","identifier":"a","name":"Wallet","shortDescription":"Description","primaryCategory":"App",
            "launchUrls":{"mainnet":"https://app.example.com","testnet":"https://testnet.example.com/"},"iconUrl":"https://cdn.example.com/icon.png"});
        let mut rows=(0..501).map(|i|{let mut v=row.clone();v["identifier"]=json!(format!("app{i}"));v}).collect::<Vec<_>>();
        let mut raw=json!({"schemaVersion":1,"all":rows,"featured":[row]});
        let v=normalize_fchain_dapp_catalog(&raw,"testnet").unwrap();
        assert_eq!(v["entries"].as_array().unwrap().len(),500);assert_eq!(v["featured"][0]["url"],"https://testnet.example.com/");
        raw["all"].as_array_mut().unwrap().push(json!({"stage":"production"}));
        assert!(normalize_fchain_dapp_catalog(&raw,"testnet").is_err());
        rows=vec![json!({"stage":"inactive"}),json!({"stage":"beta","identifier":"b","name":"App","shortDescription":"Text","primaryCategory":"App","launchUrls":{"mainnet":"https://127.0.0.1/"}})];
        assert!(normalize_fchain_dapp_catalog(&json!({"schemaVersion":1,"all":rows}),"mainnet").is_err());
        assert!(normalize_dapp_icon_url("https://example.com:8443/icon.png").is_err());
        assert!(normalize_dapp_icon_url("https://10.0.0.1/icon.png").is_err());
    }

    #[test]
    fn validates_and_encodes_dapp_icons_safely() {
        assert!(validate_public_https_icon_url("https://cdn.example.org/app.png").is_ok());
        assert!(validate_public_https_icon_url("http://cdn.example.org/app.png").is_err());
        assert!(validate_public_https_icon_url("https://127.0.0.1/app.png").is_err());
        assert!(validate_public_https_icon_url("https://localhost/app.png").is_err());
        assert!(validate_public_https_icon_url("https://192.168.1.5/app.png").is_err());
        assert!(validate_public_https_icon_url("https://100.64.0.1/app.png").is_err());
        assert!(validate_public_https_icon_url("https://2130706433/app.png").is_err());

        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let svg_large = b"<svg width=\"1920\" height=\"1920\" viewBox=\"0 0 1920 1920\"><circle cx=\"960\" cy=\"960\" r=\"800\" fill=\"#0F7954\"/></svg>";
        let svg_uri = encode_dapp_icon_bytes(svg_large, Some("image/svg+xml")).unwrap();
        assert!(svg_uri.starts_with("data:image/svg+xml;base64,"));
        let decoded_large = String::from_utf8(
            STANDARD.decode(svg_uri.trim_start_matches("data:image/svg+xml;base64,")).unwrap()
        ).unwrap();
        assert!(decoded_large.contains("width=\"132\" height=\"132\""));
        assert!(!decoded_large.contains("width=\"1920\""));

        let svg_small = b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><rect width=\"32\" height=\"32\" fill=\"#2563eb\"/></svg>";
        let small_uri = encode_dapp_icon_bytes(svg_small, Some("image/svg+xml")).unwrap();
        let decoded_small = String::from_utf8(
            STANDARD.decode(small_uri.trim_start_matches("data:image/svg+xml;base64,")).unwrap()
        ).unwrap();
        assert!(decoded_small.contains("width=\"132\" height=\"132\""));
        assert!(decoded_small.contains("viewBox=\"0 0 32 32\""));
        assert!(decoded_small.contains("<rect width=\"32\" height=\"32\""));

        let bad_svg = b"<svg><script>alert(1)</script></svg>";
        assert!(encode_dapp_icon_bytes(bad_svg, Some("image/svg+xml")).is_err());
        let img_svg = b"<svg><image href=\"https://evil.example/x.png\"/></svg>";
        assert!(encode_dapp_icon_bytes(img_svg, Some("image/svg+xml")).is_err());
        let xlink_svg = b"<svg><use xlink:href=\"https://evil.example/x.svg#a\"/></svg>";
        assert!(encode_dapp_icon_bytes(xlink_svg, Some("image/svg+xml")).is_err());

        let img = image::RgbaImage::from_pixel(160, 160, image::Rgba([15, 121, 84, 255]));
        let mut raw_png = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut raw_png), image::ImageFormat::Png)
            .unwrap();
        let png_uri = encode_dapp_icon_bytes(&raw_png, Some("image/png")).unwrap();
        assert!(png_uri.starts_with("data:image/png;base64,"));
        let decoded = STANDARD
            .decode(png_uri.trim_start_matches("data:image/png;base64,"))
            .unwrap();
        let out_img = image::load_from_memory(&decoded).unwrap();
        assert!(out_img.width() <= 96 && out_img.height() <= 96);
    }
}


pub const DEFAULT_MAINNET_HORIZON: &str = "https://horizon.stellar.org";
pub const DEFAULT_TESTNET_HORIZON: &str = "https://horizon-testnet.stellar.org";
pub const MAX_CUSTOM_HORIZON_NODES: usize = 20;

pub fn default_horizon_for(network: &str) -> Result<&'static str, String> {
    match network {
        "mainnet" => Ok(DEFAULT_MAINNET_HORIZON),
        "testnet" => Ok(DEFAULT_TESTNET_HORIZON),
        other => Err(format!("unsupported network: {other}")),
    }
}

pub fn expected_network_passphrase(network: &str) -> Result<&'static str, String> {
    match network {
        "mainnet" => Ok("Public Global Stellar Network ; September 2015"),
        "testnet" => Ok("Test SDF Network ; September 2015"),
        other => Err(format!("unsupported network: {other}")),
    }
}

/// Strict HTTPS Horizon endpoint normalizer (no userinfo, query, fragment, trailing slash).
pub fn normalize_horizon_endpoint(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("invalid-endpoint".to_owned());
    }
    if trimmed.contains(char::is_whitespace) {
        return Err("invalid-endpoint".to_owned());
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return Err("invalid-endpoint".to_owned());
    };
    if rest.is_empty() || rest.contains('@') || rest.contains('?') || rest.contains('#') {
        return Err("invalid-endpoint".to_owned());
    }
    let (authority, path_rest) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };
    if authority.is_empty() {
        return Err("invalid-endpoint".to_owned());
    }
    let (host, port_opt) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port: u16 = p.parse().map_err(|_| "invalid-endpoint".to_owned())?;
        if port == 0 {
            return Err("invalid-endpoint".to_owned());
        }
        (h, if port == 443 { None } else { Some(port) })
    } else {
        (authority, None)
    };
    let host_lc = host.to_ascii_lowercase();
    if host_lc.is_empty()
        || !host_lc.contains('.')
        || host_lc.contains('[')
        || host_lc.contains(']')
        || host_lc.starts_with('.')
        || host_lc.ends_with('.')
        || host_lc.contains("..")
        || !host_lc
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        return Err("invalid-endpoint".to_owned());
    }
    let path_clean = path_rest.trim_end_matches('/');
    let mut out = String::from("https://");
    out.push_str(&host_lc);
    if let Some(port) = port_opt {
        out.push(':');
        out.push_str(&port.to_string());
    }
    out.push_str(path_clean);
    Ok(out)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkNodesConfig {
    pub mainnet_active: String,
    pub testnet_active: String,
    pub mainnet_custom: Vec<String>,
    pub testnet_custom: Vec<String>,
    #[serde(default)]
    pub mainnet_rpc: Option<String>,
    #[serde(default)]
    pub testnet_rpc: Option<String>,
}

impl Default for NetworkNodesConfig {
    fn default() -> Self {
        Self {
            mainnet_active: DEFAULT_MAINNET_HORIZON.to_owned(),
            testnet_active: DEFAULT_TESTNET_HORIZON.to_owned(),
            mainnet_custom: Vec::new(),
            testnet_custom: Vec::new(),
            mainnet_rpc: None,
            testnet_rpc: None,
        }
    }
}

impl NetworkNodesConfig {
    pub fn active_horizon(&self, network: &str) -> Result<&str, String> {
        match network {
            "mainnet" => Ok(self.mainnet_active.as_str()),
            "testnet" => Ok(self.testnet_active.as_str()),
            other => Err(format!("unsupported network: {other}")),
        }
    }

    pub fn rpc_url(&self, network: &str) -> Option<&str> {
        match network {
            "mainnet" => self.mainnet_rpc.as_deref(),
            "testnet" => self.testnet_rpc.as_deref(),
            _ => None,
        }
    }

    pub fn set_rpc_url(&mut self, network: &str, rpc: Option<String>) -> Result<(), String> {
        match network {
            "mainnet" => self.mainnet_rpc = rpc,
            "testnet" => self.testnet_rpc = rpc,
            other => return Err(format!("unsupported network: {other}")),
        }
        Ok(())
    }

    pub fn custom_list(&self, network: &str) -> Result<&[String], String> {
        match network {
            "mainnet" => Ok(&self.mainnet_custom),
            "testnet" => Ok(&self.testnet_custom),
            other => Err(format!("unsupported network: {other}")),
        }
    }

    pub fn add_custom_node(&mut self, network: &str, raw_endpoint: &str) -> Result<String, String> {
        let default = default_horizon_for(network)?;
        let normalized = normalize_horizon_endpoint(raw_endpoint)?;
        let list = match network {
            "mainnet" => &mut self.mainnet_custom,
            "testnet" => &mut self.testnet_custom,
            other => return Err(format!("unsupported network: {other}")),
        };
        if normalized == default || list.iter().any(|item| item == &normalized) {
            return Err("duplicate-node".to_owned());
        }
        if list.len() >= MAX_CUSTOM_HORIZON_NODES {
            return Err("node-limit".to_owned());
        }
        list.push(normalized.clone());
        Ok(normalized)
    }

    pub fn replace_custom_node(
        &mut self,
        network: &str,
        raw_existing: &str,
        raw_replacement: &str,
    ) -> Result<String, String> {
        let default = default_horizon_for(network)?;
        let existing = normalize_horizon_endpoint(raw_existing)?;
        let replacement = normalize_horizon_endpoint(raw_replacement)?;
        if existing == default {
            return Err("built-in-node".to_owned());
        }
        if self.active_horizon(network)? == existing {
            return Err("selected-node-protected".to_owned());
        }
        let list = match network {
            "mainnet" => &mut self.mainnet_custom,
            "testnet" => &mut self.testnet_custom,
            other => return Err(format!("unsupported network: {other}")),
        };
        let index = list
            .iter()
            .position(|item| item == &existing)
            .ok_or_else(|| "unknown-node".to_owned())?;
        if replacement == default || list.iter().any(|item| item == &replacement) {
            return Err("duplicate-node".to_owned());
        }
        list[index] = replacement.clone();
        Ok(replacement)
    }

    pub fn select_node(&mut self, network: &str, raw_endpoint: &str) -> Result<String, String> {
        let default = default_horizon_for(network)?;
        let normalized = normalize_horizon_endpoint(raw_endpoint)?;
        let allowed = normalized == default
            || self.custom_list(network)?.iter().any(|item| item == &normalized);
        if !allowed {
            return Err("unknown-node".to_owned());
        }
        match network {
            "mainnet" => self.mainnet_active = normalized.clone(),
            "testnet" => self.testnet_active = normalized.clone(),
            other => return Err(format!("unsupported network: {other}")),
        }
        Ok(normalized)
    }

    pub fn remove_custom_node(&mut self, network: &str, raw_endpoint: &str) -> Result<String, String> {
        let default = default_horizon_for(network)?;
        let normalized = normalize_horizon_endpoint(raw_endpoint)?;
        if normalized == default {
            return Err("built-in-node".to_owned());
        }
        let (list, active) = match network {
            "mainnet" => (&mut self.mainnet_custom, &mut self.mainnet_active),
            "testnet" => (&mut self.testnet_custom, &mut self.testnet_active),
            other => return Err(format!("unsupported network: {other}")),
        };
        let before = list.len();
        list.retain(|item| item != &normalized);
        if list.len() == before {
            return Err("unknown-node".to_owned());
        }
        if *active == normalized {
            *active = default.to_owned();
        }
        Ok(normalized)
    }

    pub fn sanitize(&mut self) {
        if normalize_horizon_endpoint(&self.mainnet_active).is_err() {
            self.mainnet_active = DEFAULT_MAINNET_HORIZON.to_owned();
        }
        if normalize_horizon_endpoint(&self.testnet_active).is_err() {
            self.testnet_active = DEFAULT_TESTNET_HORIZON.to_owned();
        }
        self.mainnet_custom.retain(|u| normalize_horizon_endpoint(u).is_ok() && u != DEFAULT_MAINNET_HORIZON);
        self.testnet_custom.retain(|u| normalize_horizon_endpoint(u).is_ok() && u != DEFAULT_TESTNET_HORIZON);
        if self.mainnet_active != DEFAULT_MAINNET_HORIZON
            && !self.mainnet_custom.contains(&self.mainnet_active)
        {
            self.mainnet_active = DEFAULT_MAINNET_HORIZON.to_owned();
        }
        if self.testnet_active != DEFAULT_TESTNET_HORIZON
            && !self.testnet_custom.contains(&self.testnet_active)
        {
            self.testnet_active = DEFAULT_TESTNET_HORIZON.to_owned();
        }
    }

    pub fn to_json_value(&self) -> Value {
        json!({
            "mainnet": {
                "defaultEndpoint": DEFAULT_MAINNET_HORIZON,
                "activeEndpoint": self.mainnet_active,
                "customNodes": self.mainnet_custom,
                "rpcUrl": self.mainnet_rpc,
            },
            "testnet": {
                "defaultEndpoint": DEFAULT_TESTNET_HORIZON,
                "activeEndpoint": self.testnet_active,
                "customNodes": self.testnet_custom,
                "rpcUrl": self.testnet_rpc,
            },
        })
    }
}

pub fn probe_horizon_node_sync(network: &str, raw_endpoint: &str) -> Result<Value, String> {
    let endpoint = normalize_horizon_endpoint(raw_endpoint)?;
    let expected_pass = expected_network_passphrase(network)?;
    let url = format!("{endpoint}/");
    let start = std::time::Instant::now();
    let checked_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .build()
        .into();
    match agent.get(&url).call() {
        Ok(mut resp) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            match resp.body_mut().read_json::<Value>() {
                Ok(root) => {
                    let passphrase = root
                        .get("network_passphrase")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let latest_ledger = root
                        .get("history_latest_ledger")
                        .or_else(|| root.get("core_latest_ledger"))
                        .and_then(Value::as_u64);
                    let horizon_version = root.get("horizon_version").and_then(Value::as_str);
                    let protocol_version = root
                        .get("current_protocol_version")
                        .and_then(Value::as_u64);
                    let status = if passphrase == expected_pass {
                        "reachable"
                    } else if !passphrase.is_empty() {
                        "wrong-network"
                    } else {
                        "unavailable"
                    };
                    Ok(json!({
                        "network": network,
                        "endpoint": endpoint,
                        "status": status,
                        "latencyMs": latency_ms,
                        "checkedAt": checked_at,
                        "latestLedger": latest_ledger,
                        "horizonVersion": horizon_version,
                        "protocolVersion": protocol_version,
                        "networkPassphrase": passphrase,
                    }))
                }
                Err(_) => Ok(json!({
                    "network": network,
                    "endpoint": endpoint,
                    "status": "unavailable",
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                })),
            }
        }
        Err(_) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            Ok(json!({
                "network": network,
                "endpoint": endpoint,
                "status": "unavailable",
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
            }))
        }
    }
}


// --- R3: Soroban SAC read-only simulation & metadata reader ---

pub fn default_soroban_rpc_url(network: &str) -> &'static str {
    match network.trim().to_ascii_lowercase().as_str() {
        "testnet" => "https://soroban-testnet.stellar.org",
        _ => "https://mainnet.sorobanrpc.com",
    }
}

fn is_safe_contract_text(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.chars().count() <= max_len
        && value.trim() == value
        && value.chars().all(|ch| {
            let cp = ch as u32;
            cp >= 32
                && !(127..=159).contains(&cp)
                && !matches!(
                    cp,
                    0x200B..=0x200F | 0x202A..=0x202E | 0x2066..=0x2069 | 0xFEFF
                )
        })
}

pub fn valid_contract_metadata(name: &str, symbol: &str, decimals: u32) -> bool {
    is_safe_contract_text(name, 128) && is_safe_contract_text(symbol, 32) && decimals <= 38
}

fn parse_contract_hash(contract_id: &str) -> Result<stellar_xdr::ContractId, String> {
    let parsed = StrkeyContract::from_string(contract_id.trim())
        .map_err(|_| format!("invalid Soroban contract ID (C...): {contract_id}"))?;
    Ok(stellar_xdr::ContractId(Hash(parsed.0)))
}

pub(crate) fn build_readonly_invoke_xdr(
    account_address: &str,
    contract_id: &str,
    fn_name: &str,
    args: Vec<ScVal>,
) -> Result<String, String> {
    let source = parse_muxed(account_address)?;
    let cid = parse_contract_hash(contract_id)?;
    let sym = StringM::try_from(fn_name.as_bytes().to_vec())
        .map_err(|_| format!("invalid contract function name: {fn_name}"))?;
    let invoke = InvokeHostFunctionOp {
        host_function: HostFunction::InvokeContract(InvokeContractArgs {
            contract_address: ScAddress::Contract(cid),
            function_name: ScSymbol(sym),
            args: VecM::try_from(args).map_err(|_| "too many contract args".to_owned())?,
        }),
        auth: VecM::default(),
    };
    let tx = Transaction {
        source_account: source,
        fee: 100,
        seq_num: SequenceNumber(0),
        cond: Preconditions::None,
        memo: Memo::None,
        operations: VecM::try_from(vec![Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(invoke),
        }])
        .map_err(|_| "failed to construct invoke operation".to_owned())?,
        ext: TransactionExt::V0,
    };
    let env = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: VecM::default(),
    });
    let bytes = env
        .to_xdr(Limits::none())
        .map_err(|e| format!("failed to encode Soroban read tx XDR: {e}"))?;
    Ok(STANDARD.encode(bytes))
}

fn rpc_post(rpc_url: &str, method: &str, params: Value) -> Result<Value, String> {
    let url = rpc_url.trim();
    if !url.starts_with("https://") {
        return Err("Soroban RPC URL must use https://".to_owned());
    }
    let payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    });
    let mut resp = ureq::post(url)
        .config()
        .timeout_global(Some(Duration::from_secs(12)))
        .build()
        .send_json(&payload)
        .map_err(|e| format!("Soroban RPC {method} request failed: {e}"))?;
    let body: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("Soroban RPC {method} invalid JSON: {e}"))?;
    if let Some(err) = body.get("error") {
        return Err(format!("Soroban RPC {method} error: {err}"));
    }
    body.get("result")
        .cloned()
        .ok_or_else(|| format!("Soroban RPC {method} missing result"))
}

fn simulate_readonly_call(rpc_url: &str, tx_xdr: &str) -> Result<(ScVal, u64), String> {
    let result = rpc_post(rpc_url, "simulateTransaction", json!({ "transaction": tx_xdr }))?;
    if let Some(err) = result.get("error").and_then(Value::as_str) {
        return Err(format!("Soroban simulation error: {err}"));
    }
    if result.get("restorePreamble").is_some_and(|v| !v.is_null()) {
        return Err("contract-read-unavailable: restore required".to_owned());
    }
    if result
        .get("stateChanges")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
    {
        return Err("contract-read-unavailable: unexpected state changes".to_owned());
    }
    let latest_ledger = result
        .get("latestLedger")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if latest_ledger == 0 {
        return Err("contract-read-unavailable: invalid latestLedger".to_owned());
    }
    let first = result
        .get("results")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .ok_or_else(|| "contract-read-unavailable: empty simulation results".to_owned())?;
    if first
        .get("auth")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
    {
        return Err("contract-read-unavailable: authorization unexpectedly required".to_owned());
    }
    let xdr_b64 = first
        .get("xdr")
        .and_then(Value::as_str)
        .ok_or_else(|| "contract-read-unavailable: missing retval XDR".to_owned())?;
    let val = ScVal::from_xdr_base64(xdr_b64, Limits::none())
        .map_err(|e| format!("invalid retval ScVal XDR: {e}"))?;
    Ok((val, latest_ledger))
}

fn scval_to_utf8(val: &ScVal) -> Result<String, String> {
    match val {
        ScVal::String(s) => String::from_utf8(s.0.to_vec())
            .map_err(|_| "contract string is not valid UTF-8".to_owned()),
        _ => Err("contract-metadata-invalid: expected scvString".to_owned()),
    }
}

/// Reads Soroban SAC token metadata (`name`, `symbol`, `decimals`) and optional `balance(account)`
/// strictly via unsigned read-only simulation. Never signs or submits transactions.
pub fn read_soroban_contract_token(
    rpc_url: &str,
    expected_passphrase: &str,
    contract_id: &str,
    account_address: &str,
) -> Result<Value, String> {
    let cid = contract_id.trim();
    let acct = account_address.trim();
    let _ = parse_contract_hash(cid)?;
    let acct_id = parse_account_id(acct)?;

    let net_info = rpc_post(rpc_url, "getNetwork", json!({}))?;
    let remote_passphrase = net_info
        .get("passphrase")
        .and_then(Value::as_str)
        .unwrap_or("");
    if remote_passphrase != expected_passphrase {
        return Err(format!(
            "contract-network: RPC passphrase mismatch (got '{remote_passphrase}')"
        ));
    }

    let name_xdr = build_readonly_invoke_xdr(acct, cid, "name", vec![])?;
    let (name_val, _) = simulate_readonly_call(rpc_url, &name_xdr)?;
    let name = scval_to_utf8(&name_val)?;

    let sym_xdr = build_readonly_invoke_xdr(acct, cid, "symbol", vec![])?;
    let (sym_val, _) = simulate_readonly_call(rpc_url, &sym_xdr)?;
    let symbol = scval_to_utf8(&sym_val)?;

    let dec_xdr = build_readonly_invoke_xdr(acct, cid, "decimals", vec![])?;
    let (dec_val, _) = simulate_readonly_call(rpc_url, &dec_xdr)?;
    let decimals = match dec_val {
        ScVal::U32(n) => n,
        _ => return Err("contract-metadata-invalid: expected scvU32 decimals".to_owned()),
    };

    if !valid_contract_metadata(&name, &symbol, decimals) {
        return Err("contract-metadata-invalid".to_owned());
    }

    let bal_xdr = build_readonly_invoke_xdr(
        acct,
        cid,
        "balance",
        vec![ScVal::Address(ScAddress::Account(acct_id))],
    )?;
    let balance = match simulate_readonly_call(rpc_url, &bal_xdr) {
        Ok((ScVal::I128(parts), ledger)) => {
            let v: i128 = ((parts.hi as i128) << 64) | (parts.lo as u128 as i128);
            if v >= 0 {
                Some(json!({
                    "baseUnits": v.to_string(),
                    "ledger": ledger,
                }))
            } else {
                None
            }
        }
        _ => None,
    };

    Ok(json!({
        "metadata": {
            "name": name,
            "symbol": symbol,
            "decimals": decimals,
        },
        "balance": balance,
    }))
}

// ---------------------------------------------------------------------------
// Phase 2 P2-9: Multi-Node Failover, Dynamic /fee_stats, Fee-Bump Acceleration
// ---------------------------------------------------------------------------

impl NetworkNodesConfig {
    /// Ordered candidate Horizon endpoints: active -> custom -> built-in default (deduped).
    pub fn candidate_horizons(&self, network: &str) -> Result<Vec<String>, String> {
        let active = self.active_horizon(network)?.to_owned();
        let default = default_horizon_for(network)?.to_owned();
        let custom = self.custom_list(network)?;
        let mut out = vec![active];
        for c in custom {
            if !out.contains(c) {
                out.push(c.clone());
            }
        }
        if !out.contains(&default) {
            out.push(default);
        }
        Ok(out)
    }
}

pub fn is_failover_worthy_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("timeout")
        || lower.contains("connection")
        || lower.contains("dns")
        || lower.contains("unreachable")
        || lower.contains("502")
        || lower.contains("503")
        || lower.contains("504")
        || lower.contains("429")
        || lower.contains("io error")
        || lower.contains("reset")
}

pub fn is_tx_bad_seq_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("tx_bad_seq")
}

/// Fetches Horizon `/fee_stats` recommended fee (p60 charged fee), clamped safely `100..=100_000`.
pub fn fetch_dynamic_fee_stroops(horizon_url: &str, fallback_base_fee: u32) -> u32 {
    let url = format!("{}/fee_stats", horizon_url.trim_end_matches('/'));
    let resp = match ureq::get(&url)
        .config()
        .timeout_global(Some(std::time::Duration::from_secs(4)))
        .build()
        .call()
    {
        Ok(r) => r,
        Err(_) => return crate::policy::clamp_dynamic_fee_stroops(fallback_base_fee as u64),
    };
    let parsed: Value = match resp.into_body().read_json() {
        Ok(v) => v,
        Err(_) => return crate::policy::clamp_dynamic_fee_stroops(fallback_base_fee as u64),
    };
    let raw = parsed
        .get("fee_charged")
        .and_then(|fc| fc.get("p60").or_else(|| fc.get("p50")))
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(fallback_base_fee as u64);
    crate::policy::clamp_dynamic_fee_stroops(raw.max(fallback_base_fee as u64))
}

/// Wraps a signed inner `TransactionV1Envelope` inside an unsigned `FeeBumpTransactionEnvelope`.
pub fn build_fee_bump_envelope(
    inner_tx_xdr_b64: &str,
    fee_source_addr: &str,
    outer_fee_stroops: i64,
) -> Result<Vec<u8>, String> {
    use stellar_xdr::{
        FeeBumpTransaction, FeeBumpTransactionEnvelope, FeeBumpTransactionExt,
        FeeBumpTransactionInnerTx, Limits, MuxedAccount, ReadXdr, TransactionEnvelope, WriteXdr,
    };
    if outer_fee_stroops < 200 || outer_fee_stroops > 50_000_000 {
        return Err("outer fee must be between 200 and 50,000,000 stroops".to_owned());
    }
    let inner_bytes = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        inner_tx_xdr_b64.trim(),
    )
    .map_err(|e| format!("invalid inner tx base64: {e}"))?;
    let env = TransactionEnvelope::from_xdr(
        &inner_bytes,
        Limits {
            depth: 500,
            len: inner_bytes.len(),
        },
    )
    .map_err(|e| format!("invalid inner TransactionEnvelope XDR: {e}"))?;
    let inner_v1 = match env {
        TransactionEnvelope::Tx(v1) => v1,
        _ => return Err("fee-bump only wraps TransactionV1 envelopes".to_owned()),
    };
    if outer_fee_stroops <= inner_v1.tx.fee as i64 {
        return Err(format!(
            "outer fee ({outer_fee_stroops}) must exceed inner fee ({})",
            inner_v1.tx.fee
        ));
    }
    let pk = stellar_strkey::ed25519::PublicKey::from_string(fee_source_addr.trim())
        .map_err(|_| "invalid fee source G... address".to_owned())?;
    let fb = TransactionEnvelope::TxFeeBump(FeeBumpTransactionEnvelope {
        tx: FeeBumpTransaction {
            fee_source: MuxedAccount::Ed25519(stellar_xdr::Uint256(pk.0)),
            fee: outer_fee_stroops,
            inner_tx: FeeBumpTransactionInnerTx::Tx(inner_v1),
            ext: FeeBumpTransactionExt::V0,
        },
        signatures: stellar_xdr::VecM::default(),
    });
    fb.to_xdr(Limits::none()).map_err(|e| e.to_string())
}

/// Replaces the sequence number on an unsigned `TransactionV1Envelope` with `fresh_seq + 1`
/// (used for single auto-retry when Horizon rejects submission with `tx_bad_seq`).
pub fn bump_envelope_sequence(unsigned_xdr: &[u8], fresh_seq: i64) -> Result<Vec<u8>, String> {
    use stellar_xdr::{Limits, ReadXdr, SequenceNumber, TransactionEnvelope, WriteXdr};
    let mut env = TransactionEnvelope::from_xdr(
        unsigned_xdr,
        Limits {
            depth: 500,
            len: unsigned_xdr.len(),
        },
    )
    .map_err(|e| format!("invalid envelope XDR for seq bump: {e}"))?;
    match &mut env {
        TransactionEnvelope::Tx(v1) => {
            v1.tx.seq_num = SequenceNumber(fresh_seq.saturating_add(1));
        }
        _ => return Err("sequence bump only supported for TransactionV1 envelopes".to_owned()),
    }
    env.to_xdr(Limits::none()).map_err(|e| e.to_string())
}
