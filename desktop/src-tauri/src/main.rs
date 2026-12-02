// Niente finestra console nelle build di rilascio su Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    teamflow_desktop_lib::run()
}
