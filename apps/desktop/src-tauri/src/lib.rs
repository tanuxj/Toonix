//! Toonix desktop backend.
//!
//! The Rust side owns everything that needs the operating system: the filesystem (projects, assets,
//! autosave), the OS credential store (API keys), FFmpeg (export) and network calls to AI providers
//! (so keys never enter the WebView). The editor, scene graph and animation engine live in TypeScript.
//! See docs/ARCHITECTURE.md.

pub mod assets;
pub mod assistant;
pub mod claude_code;
pub mod commands;
pub mod dialogs;
pub mod error;
pub mod fsutil;
pub mod llm;
pub mod mcp;
pub mod project;
pub mod recent;
pub mod secrets;
pub mod storage;
pub mod voice;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(assets::ActiveProject::default())
        .manage(mcp::McpState::default())
        .manage(claude_code::ClaudeCodeState::default());
    assets::register(builder)
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            dialogs::pick_folder,
            dialogs::pick_asset_files,
            project::project_create,
            project::project_open,
            project::project_save,
            project::project_import,
            project::project_close,
            storage::project_autosave,
            storage::project_discard_autosaves,
            storage::history_list,
            storage::history_read,
            storage::version_create,
            storage::version_delete,
            storage::assets_cleanup,
            assets::asset_import,
            assets::assets_missing,
            recent::recent_list,
            recent::recent_touch,
            recent::recent_remove,
            assistant::assistant_key_status,
            assistant::assistant_key_set,
            assistant::assistant_key_clear,
            assistant::assistant_test,
            assistant::assistant_send,
            llm::llm_key_status,
            llm::llm_key_set,
            llm::llm_key_clear,
            llm::llm_test,
            llm::llm_send,
            claude_code::claude_code_status,
            claude_code::claude_code_send,
            claude_code::claude_code_stop,
            mcp::mcp_status,
            mcp::mcp_enable,
            mcp::mcp_disable,
            mcp::mcp_respond,
            voice::voice_key_status,
            voice::voice_key_set,
            voice::voice_key_clear,
            voice::voice_account,
            voice::voice_list,
            voice::voice_preview,
            voice::voice_generate,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Toonix");
}
