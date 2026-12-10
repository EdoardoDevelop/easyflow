// Niente finestra console nelle build di rilascio su Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Lanciato da Claude Code o Antigravity come server MCP: collega il motore all'app già aperta.
    if std::env::args().any(|a| a == "--mcp-bridge") {
        easyflow_desktop_lib::ai::bridge_main();
    }
    easyflow_desktop_lib::run()
}
