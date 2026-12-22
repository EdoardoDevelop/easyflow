//! EasyFlow per Windows: client desktop della versione installata sulla VPS.
//!
//! L'interfaccia (la stessa della PWA) è inclusa nell'app; i dati arrivano dal server
//! indicato al primo avvio e restano anche sul PC per lavorare offline.
//!
//! Aggiornamenti: l'interfaccia controlla le release GitHub (`plugins.updater` in `tauri.conf.json`),
//! scarica l'installer firmato e riavvia l'app (`web/src/lib/appUpdate.ts`).
//!
//! Avvisi: le notifiche di Windows partono dall'interfaccia (`web/src/lib/notify.ts`). Perché arrivino anche
//! «ad app chiusa», chiudere la finestra la nasconde soltanto: EasyFlow resta nell'area di notifica (accanto
//! all'orologio) e si chiude davvero da lì, con «Esci da EasyFlow».

pub mod ai;
mod autostart;
mod vpn;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;

/// La prima chiusura di ogni avvio spiega dove è finito EasyFlow.
static HINTED: AtomicBool = AtomicBool::new(false);

/// Mostra e porta in primo piano la finestra principale.
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().next()) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        // Per primo: un secondo avvio mostra la finestra già aperta invece di aprirne un'altra.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|a| a == autostart::HIDDEN_ARG) {
                show(app);
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        // Ticket di Zammad a server EasyFlow spento (web/src/lib/zammadDirect.ts).
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            vpn::vpn_clients,
            vpn::vpn_connect,
            ai::ai_tools_register,
            ai::ai_tool_result,
            ai::ai_engines,
            ai::ai_agy_models,
            ai::ai_agy_link,
            ai::ai_claude_status,
            ai::ai_claude_link,
            ai::ai_claude_diagnose,
            ai::ai_cli_turn,
            ai::ai_cli_stop,
            autostart::autostart_status,
            autostart::autostart_set
        ])
        .setup(|app| {
            // Ponte MCP per i motori dell'assistente che girano sul PC (Claude Code, Antigravity).
            ai::start(app.handle().clone());
            let open = MenuItem::with_id(app, "open", "Apri EasyFlow", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Esci da EasyFlow", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("EasyFlow")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            // La finestra nasce nascosta (tauri.conf.json): si mostra subito, tranne quando l'avvio automatico chiede di
            // restare accanto all'orologio.
            if !std::env::args().any(|a| a == autostart::HIDDEN_ARG) {
                show(app.handle());
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
                if !HINTED.swap(true, Ordering::Relaxed) {
                    let _ = w
                        .app_handle()
                        .notification()
                        .builder()
                        .title("EasyFlow resta attivo")
                        .body("Gli avvisi continuano ad arrivare. Lo riapri dall'icona accanto all'orologio, da lì anche «Esci».")
                        .show();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("errore durante l'avvio di EasyFlow");
}
