use sha2::{Digest, Sha256};
use std::{fs, path::Path};

fn main() {
    // The installer can compare storage compatibility without executing either app.
    let dir = Path::new("../../core/orbit-store/src");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut files = fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().path())
        .filter(|p| p.ends_with("migrate.rs") || p.extension().is_some_and(|s| s == "sql"))
        .collect::<Vec<_>>();
    files.sort();
    let mut hash = Sha256::new();
    for path in files {
        hash.update(path.file_name().unwrap().as_encoded_bytes());
        hash.update(Sha256::digest(fs::read(path).unwrap()));
    }
    let output = std::env::var_os("OUT_DIR").unwrap();
    fs::write(Path::new(&output).join("orbit-abi"), format!("{:x}", hash.finalize())).unwrap();
    tauri_build::build();
}
