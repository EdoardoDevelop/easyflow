//! Modalità VPN (facoltativa, per dispositivo): quando il server EasyFlow si raggiunge solo in VPN, l'interfaccia
//! mostra «Collega VPN» e qui si avvia il client OpenVPN già installato sul PC (OpenVPN GUI o OpenVPN Connect).
//! EasyFlow non contiene una VPN: comanda il programma ufficiale, che resta l'unico a gestire profili e certificati.

use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;

#[derive(Serialize)]
pub struct Clients {
    gui: bool,
    connect: bool,
}

fn program_dirs() -> Vec<PathBuf> {
    ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(|k| std::env::var_os(k).map(PathBuf::from)).collect()
}

fn find(rel: &str) -> Option<PathBuf> {
    program_dirs().into_iter().map(|d| d.join(rel)).find(|p| p.is_file())
}

fn gui_exe() -> Option<PathBuf> {
    find(r"OpenVPN\bin\openvpn-gui.exe")
}

fn connect_exe() -> Option<PathBuf> {
    find(r"OpenVPN Connect\OpenVPNConnect.exe")
}

fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn running(image: &str) -> bool {
    quiet(Command::new("tasklist").args(["/FI", &format!("IMAGENAME eq {image}"), "/NH"]))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains(&image.to_ascii_lowercase()))
        .unwrap_or(false)
}

/// Nome del profilo: solo caratteri da nome di file, così non diventa mai un'opzione o un altro comando.
fn check_profile(p: &str) -> Result<String, String> {
    let p = p.trim().trim_end_matches(".ovpn");
    if p.len() > 120 || p.starts_with('-') || !p.chars().all(|c| c.is_alphanumeric() || " _.-@()".contains(c)) {
        return Err("Nome del profilo VPN non valido".into());
    }
    Ok(p.to_string())
}

/// Quali client OpenVPN sono installati su questo PC.
#[tauri::command]
pub fn vpn_clients() -> Clients {
    Clients { gui: gui_exe().is_some(), connect: connect_exe().is_some() }
}

/// Avvia la connessione. `client`: "gui", "connect" o "auto" (il primo installato). `profile`: per OpenVPN GUI il
/// nome del file .ovpn (senza estensione); per OpenVPN Connect l'ID del profilo. Vuoto = apre solo il programma.
#[tauri::command]
pub fn vpn_connect(client: String, profile: String) -> Result<(), String> {
    let profile = check_profile(&profile)?;
    let use_gui = match client.as_str() {
        "gui" => true,
        "connect" => false,
        _ => gui_exe().is_some(),
    };
    if use_gui {
        let exe = gui_exe().ok_or("OpenVPN GUI non è installato su questo PC")?;
        let mut cmd = Command::new(exe);
        if profile.is_empty() {
            // Già aperto: si porta in primo piano la finestra di stato; altrimenti si avvia.
        } else if running("openvpn-gui.exe") {
            cmd.args(["--command", "connect", &profile]);
        } else {
            cmd.args(["--connect", &format!("{profile}.ovpn")]);
        }
        quiet(&mut cmd).spawn().map_err(|e| format!("OpenVPN GUI non si avvia: {e}"))?;
    } else {
        let exe = connect_exe().ok_or("OpenVPN Connect non è installato su questo PC")?;
        let mut cmd = Command::new(exe);
        if !profile.is_empty() {
            cmd.arg(format!("--connect-shortcut={profile}"));
        }
        cmd.spawn().map_err(|e| format!("OpenVPN Connect non si avvia: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check_profile;

    #[test]
    fn profili() {
        assert_eq!(check_profile(" ufficio.ovpn ").unwrap(), "ufficio");
        assert_eq!(check_profile("Azienda VPN (sede)").unwrap(), "Azienda VPN (sede)");
        assert_eq!(check_profile("").unwrap(), "");
        assert!(check_profile("--config x").is_err());
        assert!(check_profile("a&calc").is_err());
        assert!(check_profile(r"..\..\x").is_err());
    }
}
