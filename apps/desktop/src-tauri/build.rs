//! Generates per-command permissions for the QueryOne desktop window.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/search.m");
        cc::Build::new()
            .file("src/search.m")
            .flag("-fobjc-arc")
            .compile("workspace_search");
    }
    let manifest = tauri_build::AppManifest::new().commands(&[
        "open_terminal_with_command",
        "choose_agent_folder",
        "search_workspace",
        "workspace_terminal",
        "workspace_ide",
        "workspace_github_login",
        "workspace_browser",
        "workspace_preview",
        "workspace_create",
        "workspace_rename",
        "workspace_delete",
        "workspace_save",
        "check_portable_update",
        "install_portable_update",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to build Tauri application")
}
