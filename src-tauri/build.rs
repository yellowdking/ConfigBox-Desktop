use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=embedded/cb-speedtest.gz");
    println!("cargo:rustc-check-cfg=cfg(has_embedded_speedtest)");

    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR must be set"));
    let src_gz = manifest_dir.join("embedded").join("cb-speedtest.gz");
    let dest_gz = out_dir.join("cb-speedtest.gz");

    let has_valid_gz = fs::metadata(&src_gz)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false);

    if has_valid_gz {
        fs::copy(&src_gz, &dest_gz)
            .expect("failed to copy embedded/cb-speedtest.gz into OUT_DIR");
        println!("cargo:rustc-cfg=has_embedded_speedtest");
    } else {
        fs::write(&dest_gz, b"").expect("failed to write stub cb-speedtest.gz into OUT_DIR");
    }

    #[cfg(feature = "desktop")]
    tauri_build::build();
}
