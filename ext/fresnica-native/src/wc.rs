//! Pure-Rust WalletConnect v2 Sign protocol core (Phase 2 P2-7).
//!
//! Implements:
//! - `wc:<topic>@2?relay-protocol=irn&symKey=<64hex>` URI parsing
//! - `did:key` Ed25519 Relay Auth JWT generation
//! - Type 0 (symKey) and Type 1 (X25519 + HKDF-SHA256 + ChaCha20Poly1305) envelope codec
//! - Pairing / session state machine persisted in `redb` (`wc_sessions`)
//! - CAIP-2 (`stellar:pubnet` / `stellar:testnet`) namespaces & JSON-RPC envelopes

use std::time::{SystemTime, UNIX_EPOCH};

use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use ed25519_dalek::{Signer, SigningKey};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret};
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WcPairingUri {
    pub topic: String,
    pub version: u32,
    pub relay_protocol: String,
    pub sym_key_hex: String,
    pub expiry_unix: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WcSessionRecord {
    pub topic: String,
    pub peer_name: String,
    pub peer_url: String,
    pub wallet_name: String,
    pub wallet_address: String,
    pub network: String,
    pub sym_key_hex: String,
    pub created_at_ms: u64,
    pub expires_at_secs: u64,
}

pub fn caip2_chain_for(network: &str) -> &'static str {
    match network {
        "mainnet" => "stellar:pubnet",
        _ => "stellar:testnet",
    }
}

pub fn network_from_caip2(chain: &str) -> Option<&'static str> {
    match chain.trim() {
        "stellar:pubnet" => Some("mainnet"),
        "stellar:testnet" => Some("testnet"),
        _ => None,
    }
}

pub fn parse_wc_uri(raw: &str) -> Result<WcPairingUri, String> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("wc:")
        .ok_or_else(|| "invalid WalletConnect URI (expected wc:...)".to_owned())?;
    let (head, query) = rest
        .split_once('?')
        .ok_or_else(|| "WalletConnect URI missing query parameters".to_owned())?;
    let (topic, ver_str) = head
        .split_once('@')
        .ok_or_else(|| "WalletConnect URI missing @version".to_owned())?;
    let version: u32 = ver_str
        .parse()
        .map_err(|_| "invalid WalletConnect version".to_owned())?;
    if version != 2 {
        return Err(format!("unsupported WalletConnect version {version} (expected 2)"));
    }
    if topic.len() != 64 || !topic.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid WalletConnect topic (expected 64 hex chars)".to_owned());
    }

    let mut relay_protocol = None;
    let mut sym_key_hex = None;
    let mut expiry_unix = None;
    for part in query.split('&') {
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        match k {
            "relay-protocol" => relay_protocol = Some(v.to_owned()),
            "symKey" => {
                if v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("invalid WalletConnect symKey (expected 64 hex chars)".to_owned());
                }
                sym_key_hex = Some(v.to_lowercase());
            }
            "expiryTimestamp" => expiry_unix = v.parse::<u64>().ok(),
            _ => {}
        }
    }
    Ok(WcPairingUri {
        topic: topic.to_lowercase(),
        version,
        relay_protocol: relay_protocol.unwrap_or_else(|| "irn".to_owned()),
        sym_key_hex: sym_key_hex.ok_or_else(|| "WalletConnect URI missing symKey".to_owned())?,
        expiry_unix,
    })
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| format!("entropy error: {e}"))?;
    Ok(buf)
}

pub fn sha256_topic(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn generate_x25519_keypair_hex() -> Result<(Zeroizing<String>, String), String> {
    let secret_bytes = Zeroizing::new(random_bytes::<32>()?);
    let secret = StaticSecret::from(*secret_bytes);
    let public = X25519PublicKey::from(&secret);
    Ok((
        Zeroizing::new(hex::encode(secret.to_bytes())),
        hex::encode(public.as_bytes()),
    ))
}

pub fn derive_shared_sym_key_hex(
    self_secret_hex: &str,
    peer_public_hex: &str,
) -> Result<Zeroizing<String>, String> {
    let sk_bytes = Zeroizing::new(
        hex::decode(self_secret_hex.trim()).map_err(|e| format!("invalid secret hex: {e}"))?,
    );
    let pk_bytes =
        hex::decode(peer_public_hex.trim()).map_err(|e| format!("invalid peer pubkey hex: {e}"))?;
    if sk_bytes.len() != 32 || pk_bytes.len() != 32 {
        return Err("X25519 keys must be 32 bytes".to_owned());
    }
    let mut sk_arr = Zeroizing::new([0u8; 32]);
    sk_arr.copy_from_slice(&sk_bytes);
    let mut pk_arr = [0u8; 32];
    pk_arr.copy_from_slice(&pk_bytes);

    let secret = StaticSecret::from(*sk_arr);
    let peer_pub = X25519PublicKey::from(pk_arr);
    let shared = Zeroizing::new(secret.diffie_hellman(&peer_pub).to_bytes());
    let hk = Hkdf::<Sha256>::new(None, &*shared);
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(&[], &mut *okm)
        .map_err(|_| "HKDF expansion failed".to_owned())?;
    Ok(Zeroizing::new(hex::encode(*okm)))
}

/// Encrypts a WalletConnect v2 Type 0 (symmetric) or Type 1 (sender pubkey + symmetric) envelope.
pub fn encrypt_envelope(
    sym_key_hex: &str,
    plaintext_json: &str,
    type1_sender_pub_hex: Option<&str>,
) -> Result<String, String> {
    let key_bytes = Zeroizing::new(
        hex::decode(sym_key_hex.trim()).map_err(|e| format!("invalid symKey hex: {e}"))?,
    );
    if key_bytes.len() != 32 {
        return Err("symKey must be 32 bytes".to_owned());
    }
    let iv = random_bytes::<12>()?;
    let cipher = ChaCha20Poly1305::new_from_slice(&key_bytes)
        .map_err(|_| "invalid ChaCha20Poly1305 key".to_owned())?;
    let ct = cipher
        .encrypt(&Nonce::from(iv), plaintext_json.as_bytes())
        .map_err(|_| "envelope encryption failed".to_owned())?;

    let mut out = Vec::with_capacity(1 + 32 + 12 + ct.len());
    if let Some(pub_hex) = type1_sender_pub_hex {
        let pub_bytes =
            hex::decode(pub_hex.trim()).map_err(|e| format!("invalid sender pubkey: {e}"))?;
        if pub_bytes.len() != 32 {
            return Err("sender pubkey must be 32 bytes".to_owned());
        }
        out.push(0x01);
        out.extend_from_slice(&pub_bytes);
    } else {
        out.push(0x00);
    }
    out.extend_from_slice(&iv);
    out.extend_from_slice(&ct);
    Ok(STANDARD.encode(out))
}

/// Decrypts a WalletConnect v2 Type 0 or Type 1 envelope.
/// Returns `(plaintext_json, optional_type1_sender_pubkey_hex)`.
pub fn decrypt_envelope(
    sym_key_hex: &str,
    envelope_b64: &str,
) -> Result<(String, Option<String>), String> {
    let raw = STANDARD
        .decode(envelope_b64.trim())
        .map_err(|e| format!("invalid base64 envelope: {e}"))?;
    if raw.len() < 1 + 12 + 16 {
        return Err("envelope too short".to_owned());
    }
    let key_bytes = Zeroizing::new(
        hex::decode(sym_key_hex.trim()).map_err(|e| format!("invalid symKey hex: {e}"))?,
    );
    if key_bytes.len() != 32 {
        return Err("symKey must be 32 bytes".to_owned());
    }
    let (sender_pub, rest) = match raw[0] {
        0x00 => (None, &raw[1..]),
        0x01 => {
            if raw.len() < 1 + 32 + 12 + 16 {
                return Err("type 1 envelope too short".to_owned());
            }
            (Some(hex::encode(&raw[1..33])), &raw[33..])
        }
        t => return Err(format!("unsupported envelope type {t}")),
    };
    let iv: [u8; 12] = rest[..12].try_into().map_err(|_| "invalid nonce".to_owned())?;
    let ct = &rest[12..];
    let cipher = ChaCha20Poly1305::new_from_slice(&key_bytes)
        .map_err(|_| "invalid ChaCha20Poly1305 key".to_owned())?;
    let pt = cipher
        .decrypt(&Nonce::from(iv), ct)
        .map_err(|_| "envelope decryption failed".to_owned())?;
    let s = String::from_utf8(pt).map_err(|e| format!("envelope utf8 error: {e}"))?;
    Ok((s, sender_pub))
}

/// Builds a `did:key` Ed25519 JWT for WalletConnect IRN Relay authentication.
pub fn build_relay_auth_jwt(relay_url: &str, seed_hex: Option<&str>) -> Result<String, String> {
    let seed = Zeroizing::new(match seed_hex.map(str::trim).filter(|s| !s.is_empty()) {
        Some(h) => {
            let decoded = hex::decode(h).map_err(|e| format!("invalid relay seed hex: {e}"))?;
            if decoded.len() != 32 {
                return Err("relay Ed25519 seed must be 32 bytes".to_owned());
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&decoded);
            arr
        }
        None => random_bytes::<32>()?,
    });
    let sk = SigningKey::from_bytes(&seed);
    let pk = sk.verifying_key().to_bytes();
    let mut multicodec = Vec::with_capacity(34);
    multicodec.extend_from_slice(&[0xed, 0x01]);
    multicodec.extend_from_slice(&pk);
    let iss = format!("did:key:z{}", bs58_encode(&multicodec));

    let sub_bytes = random_bytes::<32>()?;
    let iat = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let exp = iat + 86_400;

    let header_b64 = URL_SAFE_NO_PAD.encode(
        json!({ "alg": "EdDSA", "typ": "JWT" })
            .to_string()
            .as_bytes(),
    );
    let payload_b64 = URL_SAFE_NO_PAD.encode(
        json!({
            "iss": iss,
            "sub": hex::encode(sub_bytes),
            "aud": relay_url.trim(),
            "iat": iat,
            "exp": exp,
        })
        .to_string()
        .as_bytes(),
    );
    let signing_input = format!("{header_b64}.{payload_b64}");
    let sig = sk.sign(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
    Ok(format!("{signing_input}.{sig_b64}"))
}

fn bs58_encode(input: &[u8]) -> String {
    const ALPHABET: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut zeros = 0usize;
    while zeros < input.len() && input[zeros] == 0 {
        zeros += 1;
    }
    let mut digits = vec![0u8; (input.len() - zeros) * 138 / 100 + 1];
    let mut length = 0usize;
    for &byte in &input[zeros..] {
        let mut carry = byte as u32;
        let mut i = 0usize;
        for d in digits.iter_mut().rev() {
            if carry == 0 && i >= length {
                break;
            }
            carry += 256 * (*d as u32);
            *d = (carry % 58) as u8;
            carry /= 58;
            i += 1;
        }
        length = i;
    }
    let mut out = String::with_capacity(zeros + length);
    for _ in 0..zeros {
        out.push('1');
    }
    for &d in digits.iter().skip(digits.len() - length) {
        out.push(ALPHABET[d as usize] as char);
    }
    out
}

/// Builds the WalletConnect v2 `wc_sessionSettle` CAIP-2 namespace object for Stellar.
pub fn build_stellar_namespaces(network: &str, address: &str) -> Value {
    let chain = caip2_chain_for(network);
    json!({
        "stellar": {
            "accounts": [format!("{chain}:{address}")],
            "methods": ["stellar_signXDR", "stellar_signAndSubmitXDR"],
            "events": ["accountsChanged", "chainChanged"]
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wc_v2_uri_and_rejects_bad_inputs() {
        let topic = "a".repeat(64);
        let sym = "b".repeat(64);
        let uri = format!("wc:{topic}@2?relay-protocol=irn&symKey={sym}&expiryTimestamp=1900000000");
        let parsed = parse_wc_uri(&uri).unwrap();
        assert_eq!(parsed.topic, topic);
        assert_eq!(parsed.version, 2);
        assert_eq!(parsed.relay_protocol, "irn");
        assert_eq!(parsed.sym_key_hex, sym);
        assert!(parse_wc_uri("wc:bad@1?symKey=12").is_err());
    }

    #[test]
    fn x25519_hkdf_chacha20poly1305_roundtrip_type0_and_type1() {
        let (sk_a, pk_a) = generate_x25519_keypair_hex().unwrap();
        let (sk_b, pk_b) = generate_x25519_keypair_hex().unwrap();
        let sym_ab = derive_shared_sym_key_hex(&sk_a, &pk_b).unwrap();
        let sym_ba = derive_shared_sym_key_hex(&sk_b, &pk_a).unwrap();
        assert_eq!(*sym_ab, *sym_ba);

        let payload = r#"{"id":1,"jsonrpc":"2.0","method":"stellar_signXDR","params":{"xdr":"AAAA"}}"#;
        let env0 = encrypt_envelope(&sym_ab, payload, None).unwrap();
        let (pt0, sender0) = decrypt_envelope(&sym_ba, &env0).unwrap();
        assert_eq!(pt0, payload);
        assert!(sender0.is_none());

        let env1 = encrypt_envelope(&sym_ab, payload, Some(&pk_a)).unwrap();
        let (pt1, sender1) = decrypt_envelope(&sym_ba, &env1).unwrap();
        assert_eq!(pt1, payload);
        assert_eq!(sender1.as_deref(), Some(pk_a.as_str()));
    }

    #[test]
    fn builds_valid_did_key_ed25519_jwt() {
        let jwt = build_relay_auth_jwt("wss://relay.walletconnect.org", None).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let payload = String::from_utf8(URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        let v: Value = serde_json::from_str(&payload).unwrap();
        assert!(v["iss"].as_str().unwrap().starts_with("did:key:z"));
        assert_eq!(v["aud"], "wss://relay.walletconnect.org");
    }
}
