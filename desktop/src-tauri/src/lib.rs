//! TeamFlow per Windows: client desktop della versione installata sulla VPS.
//!
//! L'interfaccia (la stessa della PWA) è inclusa nell'app; i dati arrivano dal server
//! indicato al primo avvio e restano anche sul PC per lavorare offline.

pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("errore durante l'avvio di TeamFlow");
}
