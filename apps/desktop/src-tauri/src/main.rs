// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by a Claude app (Claude Desktop, Claude Code) as its MCP server: bridge stdin/stdout to the
    // running Toonix instead of opening a window.
    if std::env::args().any(|a| a == "--mcp-stdio") {
        std::process::exit(toonix_lib::mcp::run_bridge());
    }
    toonix_lib::run();
}
