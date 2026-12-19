//! "My Claude Code": the in-app chat sent through the user's own installed Claude Code (their Claude
//! plan, no API key).
//!
//! Each message starts `claude -p` in the background, locked down so it can only use Toonix: Claude
//! Code's built-in tools are all switched off (`--tools ""`, `--restricted`), the only MCP server is
//! Toonix's own bridge (`--strict-mcp-config`), only Toonix's tools are pre-approved and everything else
//! is refused without asking (`--permission-mode dontAsk`), the user's settings files are ignored, and it
//! runs in an empty folder. Before reading any reply, the session's `init` event is checked: if it offers
//! any tool that is not Toonix's, the run is stopped. Tool calls arrive through the MCP connection
//! (mcp.rs) and run in the window like any other; this module only streams Claude's text back.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};

use crate::error::{AppError, AppResult};
use crate::mcp::McpState;

const TOOL_PREFIX: &str = "mcp__toonix__";
const RUN_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const MAX_MESSAGE: usize = 100_000;
const MAX_PROMPT: usize = 20_000;

/// Finds Claude Code's executable: `claude.exe` on PATH, the exe behind npm's `claude.cmd` shim (so the
/// message never passes through `cmd.exe`), or the native installer's location. Debug builds can point
/// elsewhere for tests.
pub fn find_claude() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("TOONIX_CLAUDE_CODE") {
        return Some(PathBuf::from(path));
    }
    let path_var = std::env::var_os("PATH")?;
    let dirs: Vec<PathBuf> = std::env::split_paths(&path_var).collect();
    let exe = if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    };
    if let Some(found) = dirs.iter().map(|d| d.join(exe)).find(|p| p.is_file()) {
        return Some(found);
    }
    if cfg!(windows) {
        for dir in &dirs {
            if let Some(found) = exe_behind_shim(&dir.join("claude.cmd")) {
                return Some(found);
            }
        }
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    let native = PathBuf::from(home).join(".local").join("bin").join(exe);
    native.is_file().then_some(native)
}

/// npm's shim runs `"%dp0%\node_modules\...\claude.exe" %*`; returns that exe if it exists.
fn exe_behind_shim(shim: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(shim).ok()?;
    let start = text.find("\"%dp0%\\")? + "\"%dp0%\\".len();
    let end = start + text[start..].find('"')?;
    let relative = &text[start..end];
    if !relative.to_ascii_lowercase().ends_with("claude.exe") || relative.contains("..") {
        return None;
    }
    let exe = shim.parent()?.join(relative);
    exe.is_file().then_some(exe)
}

/// The arguments for one locked-down run.
pub fn run_args(mcp_config: &Path, system_prompt: &str, session: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--restricted",
        "--tools",
        "",
        "--strict-mcp-config",
        "--allowedTools",
        "mcp__toonix",
        "--permission-mode",
        "dontAsk",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    args.push("--mcp-config".into());
    args.push(mcp_config.display().to_string());
    args.push("--system-prompt".into());
    args.push(system_prompt.into());
    if let Some(id) = session {
        args.push("--resume".into());
        args.push(id.into());
    }
    args
}

/// Checks the session's `init` event: only Toonix's tools, and the Toonix server connected.
pub fn check_init(event: &Value) -> Result<String, String> {
    let tools = event["tools"].as_array().cloned().unwrap_or_default();
    let foreign: Vec<&str> = tools
        .iter()
        .filter_map(Value::as_str)
        .filter(|t| !t.starts_with(TOOL_PREFIX))
        .collect();
    if !foreign.is_empty() {
        return Err(format!(
            "Stopped: Claude Code offered tools other than Toonix's ({}).",
            foreign.join(", ")
        ));
    }
    let connected = event["mcp_servers"].as_array().is_some_and(|servers| {
        servers
            .iter()
            .any(|s| s["name"] == "toonix" && s["status"] == "connected")
    });
    if !connected || tools.is_empty() {
        return Err("Claude Code could not connect to Toonix. Check that \"Let Claude apps use Toonix\" is on.".into());
    }
    Ok(event["session_id"].as_str().unwrap_or("").to_string())
}

fn valid_run_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '-')
}

fn valid_session_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

#[derive(Default)]
pub struct ClaudeCodeState {
    runs: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeStatus {
    pub installed: bool,
    pub version: Option<String>,
}

#[tauri::command]
pub async fn claude_code_status() -> AppResult<ClaudeCodeStatus> {
    let Some(exe) = find_claude() else {
        return Ok(ClaudeCodeStatus {
            installed: false,
            version: None,
        });
    };
    let mut command = Command::new(exe);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    hide_window(&mut command);
    let output = tokio::time::timeout(Duration::from_secs(20), command.output()).await;
    let version = match output {
        Ok(Ok(out)) if out.status.success() => Some(
            String::from_utf8_lossy(&out.stdout)
                .trim()
                .chars()
                .take(80)
                .collect(),
        ),
        _ => None,
    };
    Ok(ClaudeCodeStatus {
        installed: version.is_some(),
        version,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeRequest {
    pub run_id: String,
    pub message: String,
    pub session_id: Option<String>,
    pub system_prompt: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeReply {
    pub session_id: String,
    pub result: String,
    pub is_error: bool,
    pub stopped: bool,
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(not(windows))]
    let _ = command;
}

/// What a line of Claude Code's stream means for the chat.
#[derive(Debug, PartialEq)]
pub enum StreamLine {
    Init(Result<String, String>),
    Text(String),
    Result {
        text: String,
        is_error: bool,
        session: String,
    },
    Other,
}

pub fn parse_line(line: &str) -> StreamLine {
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return StreamLine::Other;
    };
    match (event["type"].as_str(), event["subtype"].as_str()) {
        (Some("system"), Some("init")) => StreamLine::Init(check_init(&event)),
        (Some("assistant"), _) => {
            let text: Vec<&str> = event["message"]["content"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter(|b| b["type"] == "text")
                        .filter_map(|b| b["text"].as_str())
                        .filter(|t| !t.trim().is_empty())
                        .collect()
                })
                .unwrap_or_default();
            if text.is_empty() {
                StreamLine::Other
            } else {
                StreamLine::Text(text.join("\n\n"))
            }
        }
        (Some("result"), _) => StreamLine::Result {
            text: event["result"].as_str().unwrap_or("").to_string(),
            is_error: event["is_error"].as_bool().unwrap_or(false)
                || event["subtype"].as_str() != Some("success"),
            session: event["session_id"].as_str().unwrap_or("").to_string(),
        },
        _ => StreamLine::Other,
    }
}

async fn drive<R: Runtime>(
    app: &AppHandle<R>,
    run_id: &str,
    child: &mut Child,
    message: String,
    mut stop: tokio::sync::oneshot::Receiver<()>,
) -> AppResult<ClaudeCodeReply> {
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(message.as_bytes()).await?;
        stdin.shutdown().await?;
    }
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Unavailable("Claude Code did not start.".into()))?;
    let mut stderr = child.stderr.take();
    let mut lines = tokio::io::BufReader::new(stdout).lines();
    let mut session = String::new();
    let mut checked = false;
    let mut reply: Option<ClaudeCodeReply> = None;
    loop {
        let line = tokio::select! {
            _ = &mut stop => {
                return Ok(ClaudeCodeReply { session_id: session, result: String::new(), is_error: false, stopped: true });
            }
            line = lines.next_line() => line?,
        };
        let Some(line) = line else { break };
        match parse_line(&line) {
            StreamLine::Init(Ok(id)) => {
                session = id;
                checked = true;
            }
            StreamLine::Init(Err(problem)) => return Err(AppError::Unavailable(problem)),
            // Nothing is shown before the session has been checked.
            StreamLine::Text(text) if checked => {
                let _ = app.emit("claude-code-text", json!({ "runId": run_id, "text": text }));
            }
            StreamLine::Result {
                text,
                is_error,
                session: id,
            } if checked => {
                reply = Some(ClaudeCodeReply {
                    session_id: if id.is_empty() { session.clone() } else { id },
                    result: text,
                    is_error,
                    stopped: false,
                });
            }
            _ => {}
        }
    }
    let _ = child.wait().await;
    if let Some(reply) = reply {
        return Ok(reply);
    }
    let mut detail = String::new();
    if let Some(err) = stderr.as_mut() {
        let _ = err.take(4000).read_to_string(&mut detail).await;
    }
    let detail: String = detail.trim().chars().take(300).collect();
    Err(AppError::Provider(if detail.is_empty() {
        "Claude Code stopped without answering. Run `claude` in a terminal once to check that you are logged in.".into()
    } else {
        format!("Claude Code: {detail}")
    }))
}

/// Sends one message through the user's Claude Code and returns its final answer. Claude's text is
/// streamed as `claude-code-text` events while it works.
#[tauri::command]
pub async fn claude_code_send(
    app: AppHandle,
    state: State<'_, ClaudeCodeState>,
    request: ClaudeCodeRequest,
) -> AppResult<ClaudeCodeReply> {
    if !valid_run_id(&request.run_id) {
        return Err(AppError::InvalidInput("Invalid run ID.".into()));
    }
    let message_len = request.message.chars().count();
    if message_len == 0 || message_len > MAX_MESSAGE {
        return Err(AppError::InvalidInput(
            "The message is empty or too long.".into(),
        ));
    }
    if request.system_prompt.chars().count() > MAX_PROMPT {
        return Err(AppError::InvalidInput(
            "The instructions are too long.".into(),
        ));
    }
    if let Some(id) = &request.session_id {
        if !valid_session_id(id) {
            return Err(AppError::InvalidInput("Invalid session ID.".into()));
        }
    }
    if !app.state::<McpState>().is_running() {
        return Err(AppError::Unavailable(
            "Turn on \"Let Claude apps on this computer use Toonix\" in Settings → Assistant first.".into(),
        ));
    }
    let exe = find_claude().ok_or_else(|| {
        AppError::NotFound(
            "Claude Code is not installed (no `claude` found). Install it, or use an API key."
                .into(),
        )
    })?;

    // An empty folder of its own, and an MCP config naming only Toonix's bridge.
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::Unavailable("Toonix has no app data folder.".into()))?
        .join("claude-code");
    let work = base.join("work");
    std::fs::create_dir_all(&work)?;
    let me = std::env::current_exe()?;
    let config = json!({
        "mcpServers": { "toonix": { "command": me.display().to_string(), "args": ["--mcp-stdio"] } }
    });
    let config_path = base.join("mcp-config.json");
    std::fs::write(
        &config_path,
        serde_json::to_vec_pretty(&config).unwrap_or_default(),
    )?;

    let mut command = Command::new(exe);
    command
        .args(run_args(
            &config_path,
            &request.system_prompt,
            request.session_id.as_deref(),
        ))
        .current_dir(&work)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| AppError::Unavailable(format!("Could not start Claude Code: {e}")))?;

    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
    if let Ok(mut runs) = state.runs.lock() {
        runs.insert(request.run_id.clone(), stop_tx);
    }
    let outcome = tokio::time::timeout(
        RUN_TIMEOUT,
        drive(&app, &request.run_id, &mut child, request.message, stop_rx),
    )
    .await;
    if let Ok(mut runs) = state.runs.lock() {
        runs.remove(&request.run_id);
    }
    let _ = child.kill().await;
    match outcome {
        Ok(result) => result,
        Err(_) => Err(AppError::Network(
            "Claude Code took too long and was stopped.".into(),
        )),
    }
}

/// Stops a running message (the panel's Stop button).
#[tauri::command]
pub fn claude_code_stop(state: State<'_, ClaudeCodeState>, run_id: String) {
    if let Some(tx) = state.runs.lock().ok().and_then(|mut r| r.remove(&run_id)) {
        let _ = tx.send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_are_locked_down_to_toonix() {
        let args = run_args(Path::new("C:/cfg.json"), "Be brief.", None);
        let joined = args.join(" ");
        for flag in [
            "--restricted",
            "--strict-mcp-config",
            "--permission-mode dontAsk",
            "--allowedTools mcp__toonix",
            "--output-format stream-json",
        ] {
            assert!(joined.contains(flag), "missing {flag}");
        }
        let tools = args.iter().position(|a| a == "--tools").unwrap();
        assert_eq!(args[tools + 1], "");
        assert!(!args.contains(&"--resume".to_string()));
        let resumed = run_args(
            Path::new("C:/cfg.json"),
            "x",
            Some("4ada118a-edbb-4c55-941a-aad7910a3947"),
        );
        assert_eq!(resumed[resumed.len() - 2], "--resume");
    }

    #[test]
    fn init_must_offer_only_toonix_tools() {
        let good = json!({
            "type": "system", "subtype": "init", "session_id": "s1",
            "tools": ["mcp__toonix__scene_create", "mcp__toonix__get_project_summary"],
            "mcp_servers": [{ "name": "toonix", "status": "connected" }],
        });
        assert_eq!(check_init(&good), Ok("s1".into()));
        let mut shell = good.clone();
        shell["tools"] = json!(["Bash", "mcp__toonix__scene_create"]);
        assert!(check_init(&shell).unwrap_err().contains("Bash"));
        let mut offline = good.clone();
        offline["mcp_servers"] = json!([{ "name": "toonix", "status": "failed" }]);
        assert!(check_init(&offline).is_err());
    }

    #[test]
    fn stream_lines_become_text_and_a_result() {
        assert_eq!(
            parse_line(
                r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":""},{"type":"text","text":"Adding it."}]}}"#
            ),
            StreamLine::Text("Adding it.".into())
        );
        assert_eq!(
            parse_line(
                r#"{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"s2"}"#
            ),
            StreamLine::Result {
                text: "Done.".into(),
                is_error: false,
                session: "s2".into()
            }
        );
        assert!(matches!(
            parse_line(
                r#"{"type":"result","subtype":"error_max_turns","is_error":false,"result":""}"#
            ),
            StreamLine::Result { is_error: true, .. }
        ));
        assert_eq!(parse_line("not json"), StreamLine::Other);
    }

    #[test]
    fn the_npm_shim_leads_to_the_real_exe() {
        let dir = tempfile::tempdir().unwrap();
        let exe_dir = dir
            .path()
            .join("node_modules/@anthropic-ai/claude-code/bin");
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::write(exe_dir.join("claude.exe"), b"").unwrap();
        let shim = dir.path().join("claude.cmd");
        std::fs::write(
            &shim,
            "@ECHO off\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n",
        )
        .unwrap();
        assert!(exe_behind_shim(&shim).unwrap().ends_with("claude.exe"));
        std::fs::write(&shim, "\"%dp0%\\..\\evil\\claude.exe\" %*").unwrap();
        assert!(exe_behind_shim(&shim).is_none());
    }

    #[test]
    fn ids_are_checked() {
        assert!(valid_run_id("cc:abc-123"));
        assert!(!valid_run_id("a b"));
        assert!(valid_session_id("4ada118a-edbb-4c55-941a-aad7910a3947"));
        assert!(!valid_session_id("../../etc"));
    }
}
