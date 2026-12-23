fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=native/uhdr");
    cc::Build::new()
        .files(["native/uhdr/r5_uhdr_engine.c", "native/uhdr/memory.c"])
        .flag_if_supported("-ffp-contract=off")
        .flag_if_supported("/std:c11")
        .compile("alphadrop_uhdr");
    tauri_build::build()
}
