//! EasyFlow per Windows: client desktop della versione installata sulla VPS.
//!
//! L'interfaccia (la stessa della PWA) è inclusa nell'app; i dati arrivano dal server
//! indicato al primo avvio e restano anche sul PC per lavorare offline.
//!
//! Aggiornamenti: l'interfaccia controlla le release GitHub (`plugins.updater` in `tauri.conf.json`),
//! scarica l'installer firmato e riavvia l'app (`web/src/lib/appUpdate.ts`).
//!
//! Avvisi: le notifiche di Windows partono dall'interfaccia (`web/src/lib/notify.ts`).

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .run(tauri::generate_context!())
        .expect("errore durante l'avvio di EasyFlow");
}
