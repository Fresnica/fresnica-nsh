//! Clean NSH native module exporting Fresnica Core crypto (`fresnica-sdk`),
//! ACID persistence (`redb`), Stellar XDR tx builder/inspector, and QR codec.

mod crypto;
mod qr;
mod stellar;
mod store;

use nsh_core::prelude::*;

pub use crypto::FresnicaCrypto;
pub use qr::FresnicaQr;
pub use stellar::FresnicaTx;
pub use store::FresnicaStore;

/// Native module imported in TSX as `import { FresnicaCrypto, FresnicaStore, FresnicaTx, FresnicaQr } from "fresnica/native"`.
#[native_module("fresnica/native")]
fn native(registry: &mut Registry) {
    registry
        .module::<FresnicaCrypto>()
        .module::<FresnicaTx>()
        .module::<FresnicaQr>()
        .class::<FresnicaStore>();
}
