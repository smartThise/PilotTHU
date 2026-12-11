fn main() {
    if matches!(std::env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("macos" | "ios")) {
        println!("cargo:rerun-if-changed=native/speech.m");
        println!("cargo:rerun-if-changed=native/permissions.m");
        cc::Build::new().file("native/speech.m").flag("-fobjc-arc").compile("pilotthu_speech");
        cc::Build::new().file("native/permissions.m").flag("-fobjc-arc").compile("pilotthu_permissions");
    }
    tauri_build::build();
}
