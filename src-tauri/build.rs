fn main() {
    println!("cargo:rerun-if-changed=../tauri-dist");
    println!("cargo:rerun-if-changed=../tauri-dist/index.html");
    println!("cargo:rerun-if-changed=../tauri-dist/style.css");
    println!("cargo:rerun-if-changed=../tauri-dist/glass.css");
    println!("cargo:rerun-if-changed=../tauri-dist/frontend-dist/launcher-ui.js");
    println!("cargo:rerun-if-changed=../tauri-dist/wallpapers");
    tauri_build::build()
}
