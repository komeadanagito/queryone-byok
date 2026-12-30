mod desktop;
#[cfg(not(dev))]
mod frontend;
mod launch;
#[cfg(any(target_os = "macos", target_os = "windows"))]
#[path = "tray/quota.rs"]
mod quota;
mod resource_limits;
mod startup;
#[cfg(not(target_os = "macos"))]
mod tray;
mod update;
mod workspace;

// mimalloc 在释放时主动向操作系统归还内存,避免 glibc 保留页导致
// 关闭窗口后 RSS 无法回落到静默启动水平。
#[global_allocator]
static GLOBAL_ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

pub fn run() -> std::process::ExitCode {
    if let Some(exit_code) = cursor_server::local_app::browser_host::run_if_requested() {
        return exit_code;
    }
    if let Some(exit_code) = update::run_replacement_if_requested() {
        return exit_code;
    }
    desktop::run()
}
