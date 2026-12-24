//! Minimal NSH bridge over `fresnica-client` + `fresnica-sdk` + `redb` mobile dApp store + pure-Rust ops & QR codec.

mod app_protection;
mod account_avatar;
mod blind_sign;
mod bridge;
mod ledger_read;
mod history_read;
mod market_read;
mod ops;
mod policy;
mod qr;
mod sep7;
mod store;
mod wc;

use nsh_core::prelude::*;

pub use bridge::FresnicaBridge;
pub use qr::FresnicaQr;

/// Native module imported in TSX as `import { FresnicaBridge, FresnicaQr } from "fresnica/native"`.
#[native_module("fresnica/native")]
fn native(registry: &mut Registry) {
    registry.module::<FresnicaQr>().class::<FresnicaBridge>();
}
