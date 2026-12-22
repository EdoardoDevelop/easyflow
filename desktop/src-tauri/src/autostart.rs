//! Avvio automatico all'accesso a Windows: un valore «EasyFlow» nella chiave Run dell'utente
//! (HKCU\Software\Microsoft\Windows\CurrentVersion\Run), scritto e letto con `reg.exe` (niente diritti di
//! amministratore). Con `--hidden` EasyFlow parte senza finestra, solo l'icona accanto all'orologio: avvisi, copia
//! locale e collegamento con Claude restano attivi.

use std::process::Command;

use serde::Serialize;

const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE: &str = "EasyFlow";
/// Argomento con cui l'avvio automatico lancia EasyFlow senza mostrare la finestra.
pub const HIDDEN_ARG: &str = "--hidden";

fn reg(args: &[&str]) -> std::io::Result<std::process::Output> {
    let mut cmd = Command::new("reg");
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.output()
}

fn this_exe() -> String {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

#[derive(Serialize)]
pub struct Autostart {
    /// EasyFlow parte all'accesso a Windows (con questa installazione).
    enabled: bool,
    /// Parte senza finestra, solo l'icona accanto all'orologio.
    hidden: bool,
    /// Il valore c'è ma lancia un altro EasyFlow (per esempio una vecchia cartella d'installazione).
    other: bool,
}

#[tauri::command]
pub fn autostart_status() -> Autostart {
    let none = Autostart { enabled: false, hidden: false, other: false };
    let Ok(out) = reg(&["query", KEY, "/v", VALUE]) else { return none };
    if !out.status.success() {
        return none;
    }
    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    let me = this_exe().to_lowercase();
    let mine = !me.is_empty() && text.contains(&me);
    Autostart { enabled: mine, hidden: mine && text.contains(HIDDEN_ARG), other: !mine }
}

#[tauri::command]
pub fn autostart_set(enabled: bool, hidden: bool) -> Result<Autostart, String> {
    let out = if enabled {
        let data = format!("\"{}\"{}", this_exe(), if hidden { format!(" {HIDDEN_ARG}") } else { String::new() });
        reg(&["add", KEY, "/v", VALUE, "/t", "REG_SZ", "/d", &data, "/f"])
    } else {
        reg(&["delete", KEY, "/v", VALUE, "/f"])
    }
    .map_err(|e| format!("Impossibile cambiare l'avvio automatico: {e}"))?;
    // Togliere un valore che non c'è non è un errore.
    if !out.status.success() && enabled {
        return Err(format!("Impossibile cambiare l'avvio automatico: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(autostart_status())
}
