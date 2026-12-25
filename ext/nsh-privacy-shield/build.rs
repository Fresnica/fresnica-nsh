fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=src/platform/clipboard.m");
        println!("cargo:rustc-link-lib=framework=UIKit");
        cc::Build::new().file("src/platform/clipboard.m").flag("-fobjc-arc")
            .flag("-fblocks").compile("nsh_private_clipboard");
    }
}
