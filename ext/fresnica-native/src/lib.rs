//! Clean NSH native module exporting Fresnica Core crypto (`fresnica-sdk`)
//! and embedded ACID persistence (`redb`).

mod crypto;
mod store;

use nsh_core::prelude::*;

pub use crypto::FresnicaCrypto;
pub use store::FresnicaStore;

/// Native module imported in TSX as `import { FresnicaCrypto, FresnicaStore } from "fresnica/native"`.
#[native_module("fresnica/native")]
fn native(registry: &mut Registry) {
    registry.module::<FresnicaCrypto>().class::<FresnicaStore>();
}
