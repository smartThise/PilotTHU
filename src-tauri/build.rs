fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/speech.m");
        cc::Build::new().file("native/speech.m").flag("-fobjc-arc").compile("pilotthu_speech");
    }
    tauri_build::build();
}
