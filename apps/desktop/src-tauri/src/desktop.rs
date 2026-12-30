//! Hosts the desktop Tauri runtime, local server lifecycle, and native window bridge.

use std::{
    process::{Command, ExitCode},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use axum::{
    extract::{Extension, Json},
    http::StatusCode,
    routing::post,
    Router,
};
use tauri::{
    async_runtime::JoinHandle, webview::Color, AppHandle, Manager, RunEvent, WebviewUrl,
    WebviewWindowBuilder, Window,
};
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;

#[cfg(dev)]
use cursor_server::config::ConsoleSource;
use cursor_server::{local_app::browser_host, App, Config, Result};

#[cfg(not(dev))]
use crate::frontend;
use crate::startup::{self, StartupDiagnostics};
#[cfg(not(target_os = "macos"))]
use crate::tray;

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) const SIDEBAR_MENU_ID: &str = "sidebar-toggle";
const AUTOSTART_ARG: &str = "--autostart";

struct DesktopRuntime {
    shutdown: CancellationToken,
    server: Mutex<Option<JoinHandle<Result<()>>>>,
    exiting: AtomicBool,
    server_addr: std::net::SocketAddr,
    startup_route: &'static str,
}

/// Tracks whether a second launch or tray click asked to open the main window
/// before `.setup()` finished binding the local server and managing `DesktopRuntime`.
#[derive(Default)]
struct PendingWindowOpen(Mutex<Option<String>>);

impl PendingWindowOpen {
    fn request(&self, route: &str) {
        let mut pending = self.0.lock().unwrap();
        if pending.is_none() || !route.is_empty() {
            *pending = Some(route.to_owned());
        }
    }

    fn take(&self) -> Option<String> {
        self.0.lock().unwrap().take()
    }
}

/// Decides whether `.setup()` should open the main window right after the server starts.
fn should_open_window_on_startup(
    silent_start: bool,
    started_by_autostart: bool,
    requested_during_startup: bool,
) -> bool {
    requested_during_startup || !(silent_start && started_by_autostart)
}

#[derive(serde::Deserialize, serde::Serialize)]
struct SearchRequest {
    placeholder: String,
    rows: Vec<String>,
}

#[tauri::command]
async fn search_workspace(
    window: tauri::WebviewWindow,
    request: SearchRequest,
) -> Result<i32, String> {
    #[cfg(target_os = "macos")]
    {
        let payload =
            std::ffi::CString::new(serde_json::to_vec(&request).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .run_on_main_thread(move || {
                extern "C" {
                    fn qo_search(json: *const std::ffi::c_char) -> i32;
                }
                // AppKit consumes the owned JSON synchronously on the main thread.
                let _ = tx.send(unsafe { qo_search(payload.as_ptr()) });
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, request);
        Err("AppKit search requires macOS".into())
    }
}

#[tauri::command]
async fn choose_agent_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .pick_folder()
        .await
        .map(|folder| folder.path().to_string_lossy().into_owned())
}

#[tauri::command]
fn open_terminal_with_command(command: String) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let _ = command;
        Command::new("open").args(["-a", "Terminal"]).status()?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", &command])
            .spawn()?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        const TERMINALS: &[(&str, &[&str])] = &[
            ("x-terminal-emulator", &["-e"]),
            ("gnome-terminal", &["--"]),
            ("konsole", &["-e"]),
            ("xfce4-terminal", &["--execute"]),
            ("alacritty", &["-e"]),
            ("kitty", &[]),
        ];
        let script = format!("{command}; exec bash");
        for (terminal, separator) in TERMINALS {
            let mut process = Command::new(terminal);
            process.args(*separator);
            process.arg("bash").arg("-c").arg(&script);
            match process.spawn() {
                Ok(_) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            }
        }
        Err(tauri::Error::from(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "no supported terminal emulator found",
        )))
    }
}

#[derive(serde::Deserialize)]
struct OpenExternalUrlRequest {
    url: String,
}

fn open_external_url(app: &AppHandle, url: &str) -> std::result::Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|error| format!("invalid URL: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("only absolute HTTP and HTTPS URLs are allowed".into());
    }

    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|error| format!("failed to open URL: {error}"))
}

async fn open_external_url_handler(
    Extension(app): Extension<AppHandle>,
    Json(request): Json<OpenExternalUrlRequest>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    open_external_url(&app, &request.url)
        .map(|_| StatusCode::NO_CONTENT)
        .map_err(|error| (StatusCode::BAD_REQUEST, error))
}

fn open_data_dir(app: &AppHandle) -> std::result::Result<(), String> {
    let dir = cursor_server::config::managed_data_dir()
        .map_err(|error| format!("cannot resolve data directory: {error}"))?;
    let path = dir
        .to_str()
        .ok_or_else(|| "data directory path is not valid UTF-8".to_string())?;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|error| format!("failed to open data directory: {error}"))
}

async fn open_data_dir_handler(
    Extension(app): Extension<AppHandle>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    open_data_dir(&app)
        .map(|_| StatusCode::NO_CONTENT)
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error))
}

#[cfg(not(target_os = "macos"))]
#[derive(serde::Deserialize)]
struct PendingApprovalsRequest {
    count: usize,
}

#[cfg(not(target_os = "macos"))]
async fn set_pending_approvals_handler(
    Extension(app): Extension<AppHandle>,
    Json(request): Json<PendingApprovalsRequest>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    tray::set_pending_approvals(&app, request.count)
        .map(|_| StatusCode::NO_CONTENT)
        .map_err(|error| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("failed to update tray pending approvals: {error}"),
            )
        })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(serde::Deserialize)]
struct SidebarSession {
    session: String,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn show_session(
    Extension(app): Extension<AppHandle>,
    Json(input): Json<SidebarSession>,
) -> std::result::Result<StatusCode, StatusCode> {
    if input.session.is_empty() || input.session.len() > 1024 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("session", &input.session)
        .finish();
    open_main_at(&app, &format!("#/remote/agent?{query}"))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

fn desktop_api_router(app: AppHandle) -> Router {
    let router = Router::new()
        .route(
            "/__byok-api__/api/desktop/open-external-url",
            post(open_external_url_handler),
        )
        .route(
            "/__byok-api__/api/desktop/open-data-dir",
            post(open_data_dir_handler),
        );
    #[cfg(not(target_os = "macos"))]
    let router = router.route(
        "/__byok-api__/api/desktop/pending-approvals",
        post(set_pending_approvals_handler),
    );
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let router = router.route("/__byok-api__/api/desktop/show-session", post(show_session));
    router.layer(Extension(app))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn toggle_sidebar(app: &AppHandle) -> tauri::Result<()> {
    match app.get_webview_window("dashboard") {
        Some(panel) if panel.is_visible()? => panel.hide(),
        Some(panel) => panel.show(),
        None => open_sidebar(app),
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn open_sidebar(app: &AppHandle) -> tauri::Result<()> {
    let Some(screen) = app.primary_monitor()? else {
        return Ok(());
    };
    let area = screen.work_area();
    let scale = screen.scale_factor();
    let x = area.position.x as f64;
    let y = area.position.y as f64 + (area.size.height as f64 * 0.22).round();
    let address = app.state::<DesktopRuntime>().server_addr;
    let url = format!("http://{address}/__byok-api__/#/tray")
        .parse()
        .expect("local sidebar URL");
    let panel = WebviewWindowBuilder::new(app, "dashboard", WebviewUrl::External(url))
        .title("QueryOne Sidebar")
        .inner_size(44., 244.)
        .max_inner_size(345., area.size.height as f64 * 0.76 / scale)
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .visible(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .always_on_top(true)
        .shadow(false)
        .skip_taskbar(true)
        .build()?;
    panel.set_position(tauri::PhysicalPosition::new(x, y))?;
    panel.show()
}

fn create_main_window(
    app: &AppHandle,
    address: std::net::SocketAddr,
    route: &str,
) -> tauri::Result<Window> {
    let url = format!("http://{address}/__byok-api__/{route}")
        .parse()
        .expect("local frontend URL");
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::External(url))
        .title("QueryOne-Byok")
        .inner_size(1080.0, 720.0)
        .min_inner_size(900.0, 620.0)
        .center()
        .background_color(Color(20, 20, 20, 255))
        .decorations(cfg!(target_os = "macos"))
        .shadow(true)
        .resizable(true)
        .visible(false);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    Ok(builder.build()?.as_ref().window())
}

fn bring_window_to_front(window: &Window) -> tauri::Result<()> {
    let _ = window.unminimize();
    window.show()?;
    // Windows' foreground lock often keeps an already-running app behind Chrome/Cursor
    // when activated via single-instance; a brief always-on-top pulse reliably surfaces it.
    #[cfg(target_os = "windows")]
    {
        let _ = window.set_always_on_top(true);
        let _ = window.set_always_on_top(false);
    }
    let _ = window.set_focus();
    Ok(())
}

/// 按需打开主窗口:webview 仅在需要界面时创建,关闭窗口即销毁释放内存。
/// 若应用仍在启动阶段,记录待打开标记避免 `state()` panic;若已有窗口在低内存下
/// 变为不可见的僵尸句柄,自动销毁并重建。
pub(crate) fn open_main_window(app: &AppHandle) -> tauri::Result<()> {
    open_main_at(app, "")
}

fn open_main_at(app: &AppHandle, route: &str) -> tauri::Result<()> {
    let Some(runtime) = app.try_state::<DesktopRuntime>() else {
        if let Some(pending) = app.try_state::<PendingWindowOpen>() {
            pending.request(route);
        }
        tracing::info!("main window open requested before server was ready; deferring");
        return Ok(());
    };

    if let Some(window) = app.get_window(MAIN_WINDOW_LABEL) {
        match bring_window_to_front(&window) {
            Ok(()) if window.is_visible().unwrap_or(false) => {
                if !route.is_empty() {
                    if let Some(view) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        view.eval(format!("location.hash={}", serde_json::json!(route)))?;
                    }
                }
                return Ok(());
            }
            Ok(()) => {
                tracing::warn!("existing main window stayed invisible after show(); recreating");
            }
            Err(error) => {
                tracing::warn!(%error, "existing main window failed to surface; recreating");
            }
        }
        let _ = window.destroy();
    }

    let route = if route.is_empty() {
        runtime.startup_route
    } else {
        route
    };
    let window = create_main_window(app, runtime.server_addr, route)?;
    if let Err(error) = bring_window_to_front(&window) {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(())
}

/// 销毁现有主窗口并重新创建,用于低内存导致 WebView 渲染进程白屏/卡死时一键恢复。
pub(crate) fn recreate_main_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_window(MAIN_WINDOW_LABEL) {
        let _ = window.destroy();
    }
    open_main_window(app)
}

/// Routes the macOS app-menu Quit item through `app.exit`, so ⌘Q takes the same
/// graceful path as the tray's Quit.
///
/// The default menu's Quit item calls `NSApp.terminate:`, which ends the
/// process without emitting `RunEvent::ExitRequested`; the server then never
/// disables the Cursor proxy and Cursor keeps pointing at a dead port. Replacing
/// the item with one that exits through Tauri keeps the cleanup.
#[cfg(target_os = "macos")]
fn install_quit_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};

    const QUIT_MENU_ID: &str = "app-quit";
    let menu = Menu::default(app)?;
    let top_level = menu.items()?;
    let Some(app_submenu) = top_level.first().and_then(|item| item.as_submenu()) else {
        return Ok(());
    };
    // The app submenu is the one holding "About <name>"; the standard menu puts
    // Quit last, after a separator.
    let items = app_submenu.items()?;
    let Some(quit_index) = items
        .iter()
        .position(|item| {
            item.as_predefined_menuitem().is_some_and(|item| {
                item.text()
                    .is_ok_and(|text| text == "Quit" || text.starts_with("Quit "))
            })
        })
        .or_else(|| items.len().checked_sub(1))
    else {
        return Ok(());
    };
    app_submenu.remove_at(quit_index)?;
    let quit = MenuItem::with_id(
        app,
        QUIT_MENU_ID,
        "Quit QueryOne-Byok",
        true,
        Some("CmdOrCtrl+Q"),
    )?;
    app_submenu.insert(&quit, quit_index)?;
    for (id, title) in [
        (SIDEBAR_MENU_ID, "Show / Hide Sidebar"),
        ("app-open", "Open QueryOne"),
        ("app-rebuild", "Rebuild Window"),
    ] {
        app_submenu.insert(
            &MenuItem::with_id(app, id, title, true, None::<&str>)?,
            quit_index,
        )?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let result = match event.id().as_ref() {
            SIDEBAR_MENU_ID => toggle_sidebar(app),
            "app-open" => open_main_window(app),
            "app-rebuild" => recreate_main_window(app),
            QUIT_MENU_ID => return app.exit(0),
            _ => return,
        };
        if let Err(error) = result {
            tracing::error!(%error,"application menu action failed");
        }
    });
    Ok(())
}

pub fn run() -> ExitCode {
    let diagnostics = match StartupDiagnostics::initialize() {
        Ok(diagnostics) => diagnostics,
        Err(error) => {
            startup::report_logging_failure(error.as_ref());
            return ExitCode::FAILURE;
        }
    };
    #[cfg(unix)]
    {
        let open_file_limit = match crate::resource_limits::raise_open_file_limit() {
            Ok(limit) => limit,
            Err(error) => {
                diagnostics.report_fatal(&error);
                return ExitCode::FAILURE;
            }
        };
        tracing::info!(
            requested = crate::resource_limits::REQUESTED_OPEN_FILE_LIMIT,
            previous = open_file_limit.previous,
            effective = open_file_limit.effective,
            hard = open_file_limit.hard,
            "open file limit configured"
        );
    }
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        os = std::env::consts::OS,
        architecture = std::env::consts::ARCH,
        log_directory = %diagnostics.log_directory().display(),
        "desktop starting"
    );

    let started_by_autostart = std::env::args_os().any(|arg| arg == AUTOSTART_ARG);

    let app = tauri::Builder::default()
        .manage(PendingWindowOpen::default())
        .manage(crate::workspace::terminal::Terminal::default())
        .manage(crate::workspace::github::Login::default())
        .invoke_handler(tauri::generate_handler![
            open_terminal_with_command,
            choose_agent_folder,
            search_workspace,
            crate::workspace::terminal::workspace_terminal,
            crate::workspace::ide::workspace_ide,
            crate::workspace::github::workspace_github_login,
            crate::workspace::workspace_browser,
            crate::workspace::workspace_preview,
            crate::workspace::entries::workspace_create,
            crate::workspace::entries::workspace_rename,
            crate::workspace::entries::workspace_delete,
            crate::workspace::workspace_save,
            crate::update::check_portable_update,
            crate::update::install_portable_update,
        ])
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if !args.iter().any(|arg| arg == AUTOSTART_ARG) {
                let route = args.iter().skip(1).find_map(|arg| crate::launch::project_route(&std::path::Path::new(&cwd).join(arg)));
                if let Err(error) = open_main_at(app, route.as_deref().unwrap_or_default()) {
                    tracing::error!(%error, "failed to open main window from second launch");
                }
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            app.handle().plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec![AUTOSTART_ARG]),
            ))?;
            let config = {
                let mut config = Config::desktop()?;
                // 插件的 minAppVersion 按桌面应用版本判定,而不是内嵌 server 库的版本。
                config.app_version = env!("CARGO_PKG_VERSION").into();
                config
            };
            #[cfg(dev)]
            let config = {
                let mut config = config;
                config.console = Some(ConsoleSource::Proxy(
                    "http://127.0.0.1:1420"
                        .parse()
                        .expect("Vite development URL"),
                ));
                config
            };
            let server = tauri::async_runtime::block_on(App::new(config))?
                .merge_router(desktop_api_router(app.handle().clone()));
            let completer = server.inline_completer();
            let ide = queryone_ide::Ide::new(app.path().app_local_data_dir()?.join("ide"));
            app.manage(ide.with_completion(move |input, stop| {
                let provider = completer.clone();
                async move {
                    provider
                        .generate(&input.model, &input.path, &input.before, &input.after, stop)
                        .await
                        .map_err(|error| error.to_string())
                }
            }));
            #[cfg(not(dev))]
            let server = server.merge_router(frontend::router(app.handle().clone()));
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            app.manage(server.remote_control());
            let listener = tauri::async_runtime::block_on(server.bind())?;
            let address = listener.local_addr()?;
            if let Err(error) =
                tauri::async_runtime::block_on(server.harness().restore_desktop(address))
            {
                // A broken integration must not prevent opening Settings to repair it.
                tracing::error!(%error, "failed to restore the local Cursor proxy");
            }
            if let Err(error) = browser_host::open(address) {
                // Everything but the browser tools works without it.
                tracing::error!(%error, "failed to let the browser extension in");
            }
            let desktop_settings =
                tauri::async_runtime::block_on(server.store().desktop_settings())
                    .unwrap_or_default();
            #[cfg(target_os = "macos")]
            app.handle()
                .set_dock_visibility(desktop_settings.show_dock_icon)?;
            let shutdown = CancellationToken::new();
            let server_shutdown = shutdown.clone();
            let app_handle = app.handle().clone();
            let task = tauri::async_runtime::spawn(async move {
                let result = server.serve_on(listener, server_shutdown).await;
                if let Err(error) = &result {
                    tracing::error!(%error, "desktop server stopped unexpectedly");
                    app_handle.exit(1);
                }
                result
            });
            app.manage(DesktopRuntime {
                shutdown,
                server: Mutex::new(Some(task)),
                exiting: AtomicBool::new(false),
                server_addr: address,
                startup_route: crate::launch::startup_route(desktop_settings.startup_page),
            });
            #[cfg(not(target_os = "macos"))]
            tray::create(app)?;
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            crate::quota::start(app.handle())?;
            #[cfg(target_os = "macos")]
            install_quit_menu(app.handle())?;
            let requested = app.state::<PendingWindowOpen>().take().or_else(|| {
                std::env::args_os().skip(1).filter(|arg|!arg.to_string_lossy().starts_with('-')).find_map(|arg| crate::launch::project_route(std::path::Path::new(&arg)))
            });
            let show_main = should_open_window_on_startup(
                desktop_settings.silent_start,
                started_by_autostart,
                requested.is_some(),
            );
            // Windows silent startup leaves only the tray. macOS uses the sidebar as its entry point.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            if cfg!(target_os = "macos") || show_main {
                if let Err(error) = open_sidebar(app.handle()) {
                    tracing::error!(%error, "failed to open sidebar");
                }
            }
            if show_main {
                // If WebView creation fails temporarily (e.g. low memory right at launch),
                // keep the tray and server alive so reopening once memory is freed succeeds.
                if let Err(error) = open_main_at(app.handle(), requested.as_deref().unwrap_or_default()) {
                    tracing::error!(%error, "initial main window open failed; tray remains active for retry");
                }
            } else {
                tracing::info!("silent autostart enabled; starting without the main window");
            }
            crate::update::signal_ready_if_requested()?;
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            diagnostics.report_fatal(&error);
            return ExitCode::FAILURE;
        }
    };

    app.run(|app, event| match event {
        // code 为 None 表示所有窗口已被关闭(轻量模式),阻止退出,
        // 转发服务继续在托盘后台运行;code 为 Some 时是显式退出请求。
        RunEvent::ExitRequested { code, api, .. } => match code {
            None => api.prevent_exit(),
            Some(_) => {
                let runtime = app.state::<DesktopRuntime>();
                if !runtime.exiting.swap(true, Ordering::AcqRel) {
                    api.prevent_exit();
                    runtime.shutdown.cancel();
                    let server = runtime.server.lock().expect("server lock poisoned").take();
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(server) = server {
                            match tokio::time::timeout(Duration::from_secs(11), server).await {
                                Ok(Ok(Ok(()))) => {}
                                Ok(Ok(Err(error))) => {
                                    tracing::error!(%error, "desktop server shutdown failed")
                                }
                                Ok(Err(error)) => {
                                    tracing::error!(%error, "desktop server task failed")
                                }
                                Err(_) => tracing::warn!("desktop server shutdown timed out"),
                            }
                        }
                        if let Err(error) = browser_host::close() {
                            tracing::warn!(%error, "the browser extension still looks for this run");
                        }
                        app.exit(0);
                    });
                }
            }
        },
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            if let Some(route) = urls.iter().filter_map(|url| url.to_file_path().ok()).find_map(|path| crate::launch::project_route(&path)) {
                if let Err(error) = open_main_at(app, &route) {
                    tracing::error!(%error, "failed to open Finder selection in IDE");
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Err(error) = open_main_window(app) {
                tracing::error!(%error, "failed to reopen main window from Dock");
            }
        }
        _ => {}
    });

    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_launch_during_silent_autostart_opens_the_window_once_ready() {
        let pending = PendingWindowOpen::default();
        assert!(!should_open_window_on_startup(
            true,
            true,
            pending.take().is_some()
        ));

        pending.request("");
        assert!(should_open_window_on_startup(
            true,
            true,
            pending.take().is_some()
        ));
        assert!(pending.take().is_none());
        pending.request("#/remote/agent?ide=1&project=demo");
        pending.request("");
        assert_eq!(
            pending.take().as_deref(),
            Some("#/remote/agent?ide=1&project=demo")
        );
    }

    #[test]
    fn normal_launch_always_opens_the_main_window() {
        assert!(should_open_window_on_startup(false, false, false));
        assert!(should_open_window_on_startup(true, false, false));
        assert!(should_open_window_on_startup(false, true, false));
    }
}
