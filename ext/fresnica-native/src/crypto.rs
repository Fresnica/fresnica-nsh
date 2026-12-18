use base64::{Engine as _, engine::general_purpose::STANDARD};
use fresnica_sdk::{FresnicaSdk, SdkAccountKind};
use nsh_core::prelude::*;
use serde_json::json;
use zeroize::Zeroizing;

/// Cryptographic operations powered directly by `fresnica-sdk` (`fresnica-core`).
#[module]
pub struct FresnicaCrypto;

#[module]
impl FresnicaCrypto {
    /// Returns SDK and core client API versions as JSON.
    pub fn version() -> String {
        let v = FresnicaSdk::new().version();
        json!({
            "sdkApiVersion": v.sdk_api_version,
            "coreClientApiVersion": v.core_client_api_version,
        })
        .to_string()
    }

    /// Validates a Stellar Classic (`G...`) or Contract (`C...`) address.
    pub fn parse_account(address: String) -> Result<String, String> {
        let id = FresnicaSdk::new()
            .parse_account(address)
            .map_err(|e| e.to_string())?;
        let kind = match id.kind {
            SdkAccountKind::Classic => "classic",
            SdkAccountKind::Contract => "contract",
        };
        Ok(json!({
            "kind": kind,
            "address": id.address,
            "publicKey": id.public_key,
        })
        .to_string())
    }

    /// Generates a new BIP-39 mnemonic (12 or 24 words) and protects it with a passcode.
    pub fn generate_wallet(word_count: u32, passcode: String) -> Result<String, String> {
        let passcode = Zeroizing::new(passcode);
        if passcode.is_empty() {
            return Err("passcode must not be empty".to_owned());
        }
        let strength = match word_count {
            12 => 128,
            24 => 256,
            _ => return Err("wordCount must be 12 or 24".to_owned()),
        };
        let generated = FresnicaSdk::new()
            .generate_mnemonic(
                "english".to_owned(),
                strength,
                String::new(),
                0,
                passcode.as_str().to_owned(),
            )
            .map_err(|e| e.to_string())?;
        let phrase = Zeroizing::new(generated.mnemonic);
        Ok(json!({
            "phrase": phrase.as_str(),
            "publicKey": generated.signer.signer_public_key,
            "envelopeJson": generated.signer.envelope_json,
        })
        .to_string())
    }

    /// Protects an existing Stellar secret seed (`S...`) with a passcode.
    pub fn import_secret(secret: String, passcode: String) -> Result<String, String> {
        let secret = Zeroizing::new(secret);
        let passcode = Zeroizing::new(passcode);
        let protected = FresnicaSdk::new()
            .protect_secret(secret.as_str().to_owned(), passcode.as_str().to_owned(), None)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "publicKey": protected.signer_public_key,
            "envelopeJson": protected.envelope_json,
        })
        .to_string())
    }

    /// Protects an existing BIP-39 mnemonic phrase with a passcode.
    pub fn import_mnemonic(phrase: String, passcode: String) -> Result<String, String> {
        let phrase = Zeroizing::new(phrase);
        let passcode = Zeroizing::new(passcode);
        let protected = FresnicaSdk::new()
            .protect_mnemonic(
                phrase.as_str().to_owned(),
                String::new(),
                0,
                None,
                passcode.as_str().to_owned(),
                None,
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "publicKey": protected.signer_public_key,
            "envelopeJson": protected.envelope_json,
        })
        .to_string())
    }

    /// Verifies a passcode against a protected envelope bound to `public_key`.
    pub fn verify_passcode(
        envelope_json: String,
        public_key: String,
        passcode: String,
    ) -> Result<bool, String> {
        let passcode = Zeroizing::new(passcode);
        match FresnicaSdk::new().derive_unlock_key(
            envelope_json,
            passcode.as_str().to_owned(),
            public_key,
        ) {
            Ok(unlock_key) => {
                let _guard = Zeroizing::new(unlock_key);
                Ok(true)
            }
            Err(err) => {
                let msg = err.to_string();
                if msg.to_lowercase().contains("passcode") || msg.to_lowercase().contains("password")
                {
                    Ok(false)
                } else {
                    Err(msg)
                }
            }
        }
    }

    /// Rotates the passcode protecting an envelope bound to `public_key`.
    pub fn reprotect(
        envelope_json: String,
        public_key: String,
        old_passcode: String,
        new_passcode: String,
    ) -> Result<String, String> {
        let old_passcode = Zeroizing::new(old_passcode);
        let new_passcode = Zeroizing::new(new_passcode);
        let updated = FresnicaSdk::new()
            .reprotect(
                envelope_json,
                old_passcode.as_str().to_owned(),
                new_passcode.as_str().to_owned(),
                public_key,
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "publicKey": updated.signer_public_key,
            "envelopeJson": updated.envelope_json,
        })
        .to_string())
    }

    /// Signs a base64-encoded unsigned transaction XDR with passcode, returning base64 signed XDR.
    pub fn sign_transaction_xdr(
        envelope_json: String,
        public_key: String,
        passcode: String,
        tx_xdr_b64: String,
        network_passphrase: String,
    ) -> Result<String, String> {
        let passcode = Zeroizing::new(passcode);
        let tx_bytes = STANDARD
            .decode(tx_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 transaction XDR: {e}"))?;
        let signed = FresnicaSdk::new()
            .sign_transaction_xdr_with_passcode(
                envelope_json,
                passcode.as_str().to_owned(),
                public_key,
                tx_bytes,
                network_passphrase,
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "signedXdr": STANDARD.encode(signed),
        })
        .to_string())
    }

    /// Signs base64-encoded message bytes according to SEP-53, returning base64 signature.
    pub fn sign_message(
        envelope_json: String,
        public_key: String,
        passcode: String,
        message_b64: String,
    ) -> Result<String, String> {
        let passcode = Zeroizing::new(passcode);
        let msg_bytes = STANDARD
            .decode(message_b64.trim())
            .map_err(|e| format!("invalid base64 message: {e}"))?;
        let sig = FresnicaSdk::new()
            .sign_message_with_passcode(
                envelope_json,
                passcode.as_str().to_owned(),
                public_key,
                msg_bytes,
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "signature": STANDARD.encode(sig),
        })
        .to_string())
    }

    /// Signs a base64-encoded Soroban authorization entry XDR with passcode.
    pub fn sign_soroban_auth(
        envelope_json: String,
        public_key: String,
        passcode: String,
        auth_xdr_b64: String,
        network_passphrase: String,
    ) -> Result<String, String> {
        let passcode = Zeroizing::new(passcode);
        let auth_bytes = STANDARD
            .decode(auth_xdr_b64.trim())
            .map_err(|e| format!("invalid base64 authorization XDR: {e}"))?;
        let signed = FresnicaSdk::new()
            .sign_soroban_authorization_xdr_with_passcode(
                envelope_json,
                passcode.as_str().to_owned(),
                public_key,
                auth_bytes,
                network_passphrase,
            )
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "signedAuthXdr": STANDARD.encode(signed),
        })
        .to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fresnica_sdk::FresnicaSdk;

    #[test]
    fn account_parsing_and_wallet_lifecycle() {
        let ver: serde_json::Value = serde_json::from_str(&FresnicaCrypto::version()).unwrap();
        assert!(ver["sdkApiVersion"].as_u64().unwrap() >= 5);

        let g = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
        let parsed: serde_json::Value =
            serde_json::from_str(&FresnicaCrypto::parse_account(g.to_owned()).unwrap()).unwrap();
        assert_eq!(parsed["kind"], "classic");
        assert_eq!(parsed["publicKey"], g);

        let c = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
        let parsed_c: serde_json::Value =
            serde_json::from_str(&FresnicaCrypto::parse_account(c.to_owned()).unwrap()).unwrap();
        assert_eq!(parsed_c["kind"], "contract");

        assert!(FresnicaCrypto::parse_account("BADKEY".to_owned()).is_err());

        let wallet: serde_json::Value = serde_json::from_str(
            &FresnicaCrypto::generate_wallet(12, "correct-pass".to_owned()).unwrap(),
        )
        .unwrap();
        let pub_key = wallet["publicKey"].as_str().unwrap().to_owned();
        let env_json = wallet["envelopeJson"].as_str().unwrap().to_owned();
        let phrase = wallet["phrase"].as_str().unwrap();
        assert_eq!(phrase.split_whitespace().count(), 12);

        assert!(
            FresnicaCrypto::verify_passcode(
                env_json.clone(),
                pub_key.clone(),
                "correct-pass".to_owned()
            )
            .unwrap()
        );
        assert!(
            !FresnicaCrypto::verify_passcode(
                env_json.clone(),
                pub_key.clone(),
                "wrong-pass".to_owned()
            )
            .unwrap()
        );

        let rotated: serde_json::Value = serde_json::from_str(
            &FresnicaCrypto::reprotect(
                env_json,
                pub_key.clone(),
                "correct-pass".to_owned(),
                "new-pass-2".to_owned(),
            )
            .unwrap(),
        )
        .unwrap();
        let env2 = rotated["envelopeJson"].as_str().unwrap().to_owned();
        assert!(
            FresnicaCrypto::verify_passcode(env2.clone(), pub_key.clone(), "new-pass-2".to_owned())
                .unwrap()
        );

        let msg_b64 = STANDARD.encode(b"fresnica-sep53-test");
        let sig_resp: serde_json::Value = serde_json::from_str(
            &FresnicaCrypto::sign_message(env2, pub_key.clone(), "new-pass-2".to_owned(), msg_b64)
                .unwrap(),
        )
        .unwrap();
        let sig_bytes = STANDARD
            .decode(sig_resp["signature"].as_str().unwrap())
            .unwrap();
        FresnicaSdk::new()
            .verify_message_signature(b"fresnica-sep53-test".to_vec(), pub_key, sig_bytes)
            .unwrap();
    }
}
