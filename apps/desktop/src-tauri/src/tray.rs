//! Manages the desktop system tray icon, menu actions, and pending-approval indicator.

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Manager, Runtime,
};

#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};

use crate::desktop::{open_main_window, recreate_main_window};

const TRAY_ID: &str = "main";
const PENDING_APPROVALS_MENU_ID: &str = "tray-pending-approvals";
const OPEN_MENU_ID: &str = "tray-open";
const RELOAD_MENU_ID: &str = "tray-reload";
const QUIT_MENU_ID: &str = "tray-quit";
const BASE_TOOLTIP: &str = "QueryOne-Byok";

/// Tracks the last pending-approval count applied to the tray so redundant polls
/// do not rebuild the native menu while the user has it open.
struct PendingApprovalTrayState(Mutex<usize>);

/// Formats the tray hover tooltip for the current pending-approval count.
pub(crate) fn tray_tooltip(pending_approvals: usize) -> String {
    if pending_approvals == 0 {
        BASE_TOOLTIP.to_string()
    } else {
        format!("{BASE_TOOLTIP} ({pending_approvals} 项待审批)")
    }
}

/// Formats the quick-open tray menu item label when approvals are waiting.
/// Returns `None` when no approvals are pending so the normal menu stays uncluttered.
pub(crate) fn pending_approval_menu_label(pending_approvals: usize) -> Option<String> {
    (pending_approvals > 0).then(|| format!("待审批请求 ({pending_approvals})"))
}

/// Formats the compact menu-bar badge title shown beside the macOS tray icon.
#[cfg(any(target_os = "macos", test))]
fn tray_title(pending_approvals: usize) -> Option<String> {
    (pending_approvals > 0).then(|| pending_approvals.to_string())
}

fn build_menu<R: Runtime, M: Manager<R>>(
    manager: &M,
    pending_approvals: usize,
) -> tauri::Result<Menu<R>> {
    let open = MenuItem::with_id(
        manager,
        OPEN_MENU_ID,
        "打开 QueryOne-Byok",
        true,
        None::<&str>,
    )?;
    let reload = MenuItem::with_id(manager, RELOAD_MENU_ID, "重建窗口", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(manager)?;
    let quit = MenuItem::with_id(manager, QUIT_MENU_ID, "退出", true, None::<&str>)?;

    if let Some(label) = pending_approval_menu_label(pending_approvals) {
        let pending = MenuItem::with_id(
            manager,
            PENDING_APPROVALS_MENU_ID,
            label,
            true,
            None::<&str>,
        )?;
        let pending_separator = PredefinedMenuItem::separator(manager)?;
        Menu::with_items(
            manager,
            &[
                &pending,
                &pending_separator,
                &open,
                &reload,
                &separator,
                &quit,
            ],
        )
    } else {
        Menu::with_items(manager, &[&open, &reload, &separator, &quit])
    }
}

pub fn create(app: &mut App) -> tauri::Result<()> {
    app.manage(PendingApprovalTrayState(Mutex::new(0)));
    let menu = build_menu(app, 0)?;

    // macOS draws template images in the menu bar's own ink (white on a dark
    // bar, black on a light one); Windows and Linux trays have no such mode and
    // keep the colored app icon.
    #[cfg(target_os = "macos")]
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("./icons/tray-template.png"))
        .icon_as_template(true);
    #[cfg(not(target_os = "macos"))]
    let builder =
        TrayIconBuilder::with_id(TRAY_ID).icon(tauri::include_image!("./icons/32x32.png"));

    builder
        .tooltip(tray_tooltip(0))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            PENDING_APPROVALS_MENU_ID | OPEN_MENU_ID => {
                if let Err(error) = open_main_window(app) {
                    tracing::error!(%error, "failed to open main window from tray menu");
                }
            }
            RELOAD_MENU_ID => {
                if let Err(error) = recreate_main_window(app) {
                    tracing::error!(%error, "failed to recreate main window from tray menu");
                }
            }
            QUIT_MENU_ID => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(target_os = "windows")]
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Err(error) = open_main_window(tray.app_handle()) {
                    tracing::error!(%error, "failed to open main window from tray click");
                }
            }

            #[cfg(target_os = "macos")]
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } = event
            {
                if let Err(error) =
                    crate::desktop::toggle_dashboard(tray.app_handle(), position, rect)
                {
                    tracing::error!(%error, "failed to open menu bar dashboard");
                    let _ = open_main_window(tray.app_handle());
                }
            }
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            let _ = (tray, event);
        })
        .build(app)?;
    Ok(())
}

/// Updates the tray tooltip, macOS badge title, and quick-open menu item for pending approvals.
pub(crate) fn set_pending_approvals(app: &AppHandle, count: usize) -> tauri::Result<()> {
    let state = app.try_state::<PendingApprovalTrayState>();
    let mut last_count = state.as_ref().map(|state| {
        state
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    });
    if last_count.as_deref() == Some(&count) {
        return Ok(());
    }

    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return Ok(());
    };

    // Rebuild the menu before updating tooltip/title so the quick-open entry always
    // matches the count shown in the tray indicator.
    let menu = build_menu(app, count)?;
    tray.set_menu(Some(menu))?;
    tray.set_tooltip(Some(tray_tooltip(count)))?;
    #[cfg(target_os = "macos")]
    tray.set_title(tray_title(count))?;

    if let Some(ref mut current) = last_count {
        **current = count;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_pending_approvals_uses_base_tooltip_and_omits_quick_open_item() {
        assert_eq!(tray_tooltip(0), "QueryOne-Byok");
        assert_eq!(pending_approval_menu_label(0), None);
        assert_eq!(tray_title(0), None);
    }

    #[test]
    fn nonzero_pending_approvals_formats_tooltip_menu_label_and_badge_title() {
        assert_eq!(tray_tooltip(1), "QueryOne-Byok (1 项待审批)");
        assert_eq!(tray_tooltip(3), "QueryOne-Byok (3 项待审批)");
        assert_eq!(
            pending_approval_menu_label(1).as_deref(),
            Some("待审批请求 (1)")
        );
        assert_eq!(
            pending_approval_menu_label(3).as_deref(),
            Some("待审批请求 (3)")
        );
        assert_eq!(tray_title(1).as_deref(), Some("1"));
        assert_eq!(tray_title(3).as_deref(), Some("3"));
    }
}
