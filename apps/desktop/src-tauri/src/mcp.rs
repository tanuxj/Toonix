//! Lets Claude apps on this computer (Claude Desktop, Claude Code) use Toonix's tools through the Model
//! Context Protocol, with the user's Claude plan instead of an API key.
//!
//! Two halves:
//! - **In the app**: when the user turns the connection on, Toonix listens on `127.0.0.1` (a random
//!   port) and writes the port, a random per-session token and the tool list to `mcp.json` in its app
//!   data folder. Each tool call that arrives with the right token is handed to the window as an
//!   `mcp-call` event; the window runs it through the command system (validation, confirmations, undo)
//!   and answers with `mcp_respond`.
//! - **The bridge**: Claude starts `toonix --mcp-stdio`, which speaks MCP over stdin/stdout. It answers
//!   `initialize` and `tools/list` from `mcp.json` and forwards `tools/call` to the running app. When
//!   Toonix is closed or the connection is off, calls fail with a message saying so.
//!
//! Nothing listens unless the user turns it on, only local connections are accepted, and the tools are
//! the same validated, undoable commands the in-app assistant uses (no files, no shell).

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

use crate::assistant::valid_tool_name;
use crate::error::{AppError, AppResult};

const CONFIG_FILE: &str = "mcp.json";
const IDENTIFIER: &str = "app.toonix.studio";
const MAX_LINE: u64 = 4 * 1024 * 1024;
const MAX_TOOLS: usize = 200;
/// How long a tool call may take, including the user answering a confirmation.
const CALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

// ------------------------------------------------------------------------------------------ Config

/// Where `mcp.json` lives: the app data folder (as Tauri resolves it). Debug builds can move it so the
/// e2e test never touches a real one.
fn config_path_from_data_dir(data_dir: Option<PathBuf>) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("TOONIX_MCP_CONFIG") {
        return Some(PathBuf::from(path));
    }
    data_dir.map(|d| d.join(CONFIG_FILE))
}

/// The OS data folder, as Tauri's `app_data_dir` uses it, without needing a Tauri app (for the bridge).
fn os_data_dir() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    };
    base.map(|b| b.join(IDENTIFIER))
}

fn app_config_path(app: &AppHandle) -> AppResult<PathBuf> {
    config_path_from_data_dir(app.path().app_data_dir().ok())
        .ok_or_else(|| AppError::Unavailable("Toonix has no app data folder.".into()))
}

fn random_token() -> AppResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| AppError::Unavailable("Could not create a connection token.".into()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Compares tokens without stopping at the first difference.
fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

/// Checks the tool list from the window and turns it into MCP's shape (`inputSchema`).
pub fn mcp_tools(tools: &[Value]) -> AppResult<Vec<Value>> {
    if tools.is_empty() || tools.len() > MAX_TOOLS {
        return Err(AppError::InvalidInput("The tool list is not valid.".into()));
    }
    tools
        .iter()
        .map(|tool| {
            let name = tool
                .get("name")
                .and_then(Value::as_str)
                .filter(|n| valid_tool_name(n));
            let description = tool.get("description").and_then(Value::as_str);
            let schema = tool.get("input_schema").filter(|s| s.is_object());
            match (name, description, schema) {
                (Some(name), Some(description), Some(schema)) => Ok(json!({
                    "name": name,
                    "description": description,
                    "inputSchema": schema,
                })),
                _ => Err(AppError::InvalidInput(
                    "A tool definition is not valid.".into(),
                )),
            }
        })
        .collect()
}

// ------------------------------------------------------------------------------------------ Server

struct Running {
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
pub struct McpState {
    running: Mutex<Option<Running>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    next_id: Arc<AtomicU64>,
}

impl McpState {
    /// True while Claude apps can connect.
    pub fn is_running(&self) -> bool {
        self.running.lock().map(|r| r.is_some()).unwrap_or(false)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    /// The program Claude should start, and its arguments.
    pub command: String,
    pub args: Vec<String>,
}

fn status(enabled: bool) -> McpStatus {
    let command = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "toonix".into());
    McpStatus {
        enabled,
        command,
        args: vec!["--mcp-stdio".into()],
    }
}

struct Session<R: Runtime> {
    app: AppHandle<R>,
    token: Arc<String>,
    tools: Arc<HashSet<String>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    next_id: Arc<AtomicU64>,
}

fn error_result(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

// Not derived: `R` itself need not be Clone.
impl<R: Runtime> Clone for Session<R> {
    fn clone(&self) -> Self {
        Session {
            app: self.app.clone(),
            token: self.token.clone(),
            tools: self.tools.clone(),
            pending: self.pending.clone(),
            next_id: self.next_id.clone(),
        }
    }
}

impl<R: Runtime> Session<R> {
    /// Runs one call from the bridge: `{token, name, arguments}` → an MCP tool result.
    async fn handle(&self, line: &str) -> Value {
        let Ok(request) = serde_json::from_str::<Value>(line) else {
            return json!({ "error": "invalid request" });
        };
        let token = request.get("token").and_then(Value::as_str).unwrap_or("");
        if !same_token(token, &self.token) {
            return json!({ "error": "unauthorized" });
        }
        let Some(name) = request.get("name").and_then(Value::as_str) else {
            return error_result("The call names no tool.");
        };
        if !self.tools.contains(name) {
            return error_result(&format!("Toonix has no tool called \"{name}\"."));
        }
        let arguments = match request.get("arguments") {
            None | Some(Value::Null) => json!({}),
            Some(v) if v.is_object() => v.clone(),
            Some(_) => return error_result("Tool arguments must be an object."),
        };
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, tx);
        }
        let event = json!({ "id": id, "name": name, "arguments": arguments });
        if self.app.emit("mcp-call", event).is_err() {
            self.forget(id);
            return error_result("The Toonix window is not available.");
        }
        match tokio::time::timeout(CALL_TIMEOUT, rx).await {
            Ok(Ok(result)) => result,
            _ => {
                self.forget(id);
                error_result(
                    "Toonix did not finish the call in time (a confirmation may still be open).",
                )
            }
        }
    }

    fn forget(&self, id: u64) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
    }

    async fn serve(self, stream: tokio::net::TcpStream) {
        let (read, mut write) = stream.into_split();
        let mut reader = tokio::io::BufReader::new(read);
        loop {
            let mut buf = Vec::new();
            match (&mut reader)
                .take(MAX_LINE)
                .read_until(b'\n', &mut buf)
                .await
            {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            if !buf.ends_with(b"\n") {
                return; // too long, or the connection ended mid-line
            }
            let line = String::from_utf8_lossy(&buf);
            let reply = self.handle(line.trim()).await;
            let unauthorized = reply.get("error").is_some();
            let mut out = reply.to_string();
            out.push('\n');
            if write.write_all(out.as_bytes()).await.is_err() || unauthorized {
                return;
            }
        }
    }
}

fn stop(state: &McpState) {
    if let Ok(mut running) = state.running.lock() {
        if let Some(r) = running.take() {
            r.task.abort();
        }
    }
    if let Ok(mut pending) = state.pending.lock() {
        pending.clear();
    }
}

#[tauri::command]
pub fn mcp_status(state: State<'_, McpState>) -> McpStatus {
    status(state.running.lock().map(|r| r.is_some()).unwrap_or(false))
}

/// Starts listening for Claude apps and writes `mcp.json` for the bridge.
#[tauri::command]
pub async fn mcp_enable(
    app: AppHandle,
    state: State<'_, McpState>,
    tools: Vec<Value>,
    instructions: String,
) -> AppResult<McpStatus> {
    let listed = mcp_tools(&tools)?;
    if instructions.chars().count() > 20_000 {
        return Err(AppError::InvalidInput(
            "The instructions are too long.".into(),
        ));
    }
    stop(&state);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let token = random_token()?;
    let names: HashSet<String> = listed
        .iter()
        .filter_map(|t| t["name"].as_str().map(str::to_string))
        .collect();

    let path = app_config_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let config = json!({
        "version": 1,
        "port": port,
        "token": token,
        "pid": std::process::id(),
        "instructions": instructions,
        "tools": listed,
    });
    std::fs::write(
        &path,
        serde_json::to_vec_pretty(&config).unwrap_or_default(),
    )?;

    let session = Session {
        app: app.clone(),
        token: Arc::new(token),
        tools: Arc::new(names),
        pending: state.pending.clone(),
        next_id: state.next_id.clone(),
    };
    let task = tauri::async_runtime::spawn(async move {
        while let Ok((stream, peer)) = listener.accept().await {
            if !peer.ip().is_loopback() {
                continue;
            }
            tauri::async_runtime::spawn(session.clone().serve(stream));
        }
    });
    if let Ok(mut running) = state.running.lock() {
        *running = Some(Running { task });
    }
    Ok(status(true))
}

/// Stops listening and removes `mcp.json`, so the bridge reports Toonix as unavailable.
#[tauri::command]
pub fn mcp_disable(app: AppHandle, state: State<'_, McpState>) -> AppResult<McpStatus> {
    stop(&state);
    if let Ok(path) = app_config_path(&app) {
        let _ = std::fs::remove_file(path);
    }
    Ok(status(false))
}

/// The window's answer to an `mcp-call` event.
#[tauri::command]
pub fn mcp_respond(state: State<'_, McpState>, id: u64, result: Value) -> AppResult<()> {
    let sender = state.pending.lock().ok().and_then(|mut p| p.remove(&id));
    let Some(sender) = sender else {
        return Err(AppError::NotFound("That call is no longer waiting.".into()));
    };
    let ok = result.get("content").is_some_and(Value::is_array);
    let _ = sender.send(if ok {
        result
    } else {
        error_result("Toonix returned an unreadable result.")
    });
    Ok(())
}

// ------------------------------------------------------------------------------------------ Bridge

fn read_config(path: &Option<PathBuf>) -> Option<Value> {
    let path = path.as_ref()?;
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

const NOT_RUNNING: &str = "Toonix is not running, or \"Let Claude apps use Toonix\" is off. Open Toonix and turn it on in Settings → Assistant, then try again.";

struct Bridge {
    config_path: Option<PathBuf>,
    connection: Option<(std::net::TcpStream, BufReader<std::net::TcpStream>)>,
}

impl Bridge {
    fn connect(&mut self) -> Option<String> {
        let config = read_config(&self.config_path)?;
        let port = u16::try_from(config.get("port")?.as_u64()?).ok()?;
        let token = config.get("token")?.as_str()?.to_string();
        if self.connection.is_none() {
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
            let stream =
                std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
            stream
                .set_read_timeout(Some(CALL_TIMEOUT + Duration::from_secs(30)))
                .ok()?;
            let reader = BufReader::new(stream.try_clone().ok()?);
            self.connection = Some((stream, reader));
        }
        Some(token)
    }

    fn call(&mut self, name: &str, arguments: &Value) -> Value {
        // One retry: the app may have restarted (new port and token) since the last call.
        for _ in 0..2 {
            let Some(token) = self.connect() else {
                self.connection = None;
                return error_result(NOT_RUNNING);
            };
            if let Some((stream, reader)) = self.connection.as_mut() {
                let mut line =
                    json!({ "token": token, "name": name, "arguments": arguments }).to_string();
                line.push('\n');
                let mut reply = String::new();
                if stream.write_all(line.as_bytes()).is_ok()
                    && reader.read_line(&mut reply).is_ok_and(|n| n > 0)
                {
                    if let Ok(value) = serde_json::from_str::<Value>(&reply) {
                        if value.get("error").is_none() {
                            return value;
                        }
                    }
                }
            }
            self.connection = None;
        }
        error_result(NOT_RUNNING)
    }

    /// Answers one MCP message, or returns None for notifications.
    fn answer(&mut self, message: &Value) -> Option<Value> {
        let id = message.get("id").cloned();
        let method = message.get("method").and_then(Value::as_str).unwrap_or("");
        let result = match method {
            "initialize" => {
                let asked = message["params"]["protocolVersion"].as_str().unwrap_or("");
                let version = PROTOCOL_VERSIONS
                    .iter()
                    .find(|v| **v == asked)
                    .copied()
                    .unwrap_or(PROTOCOL_VERSIONS[0]);
                let instructions = read_config(&self.config_path)
                    .and_then(|c| c["instructions"].as_str().map(str::to_string))
                    .unwrap_or_else(|| NOT_RUNNING.to_string());
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": { "name": "toonix", "title": "Toonix", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": instructions,
                })
            }
            "ping" => json!({}),
            "tools/list" => {
                let tools = read_config(&self.config_path)
                    .and_then(|c| c.get("tools").cloned())
                    .unwrap_or_else(|| json!([]));
                json!({ "tools": tools })
            }
            "tools/call" => {
                let name = message["params"]["name"].as_str().unwrap_or("");
                let arguments = message["params"]
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                self.call(name, &arguments)
            }
            _ if id.is_none() => return None, // notifications need no answer
            _ => {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("Method not found: {method}") },
                }))
            }
        };
        let id = id?;
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }
}

fn write_message(out: &Mutex<std::io::Stdout>, message: &Value) {
    if let Ok(stdout) = out.lock() {
        let mut lock = stdout.lock();
        let _ = writeln!(lock, "{message}");
        let _ = lock.flush();
    }
}

/// `toonix --mcp-stdio`: the MCP server Claude apps start. Returns the process exit code.
pub fn run_bridge() -> i32 {
    let config_path = config_path_from_data_dir(os_data_dir());
    let out = Arc::new(Mutex::new(std::io::stdout()));

    // Tell the client when Toonix turns the connection on or off (or restarts), so it lists tools again.
    {
        let out = out.clone();
        let path = config_path.clone();
        std::thread::spawn(move || {
            let stamp = |p: &Option<PathBuf>| {
                p.as_ref()
                    .and_then(|p| std::fs::metadata(p).ok())
                    .and_then(|m| m.modified().ok())
            };
            let mut last = stamp(&path);
            loop {
                std::thread::sleep(Duration::from_secs(2));
                let now = stamp(&path);
                if now != last {
                    last = now;
                    write_message(
                        &out,
                        &json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" }),
                    );
                }
            }
        });
    }

    let mut bridge = Bridge {
        config_path,
        connection: None,
    };
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(message) => bridge.answer(&message),
            Err(_) => Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": "Parse error" },
            })),
        };
        if let Some(reply) = reply {
            write_message(&out, &reply);
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(name: &str) -> Value {
        json!({ "name": name, "description": "Does it.", "input_schema": { "type": "object" } })
    }

    #[test]
    fn tools_are_checked_and_converted() {
        let listed = mcp_tools(&[tool("scene_create")]).unwrap();
        assert_eq!(listed[0]["inputSchema"]["type"], "object");
        assert!(mcp_tools(&[tool("scene.create")]).is_err());
        assert!(mcp_tools(&[]).is_err());
    }

    #[test]
    fn tokens_are_random_and_compared_exactly() {
        let a = random_token().unwrap();
        let b = random_token().unwrap();
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(same_token(&a, &a.clone()));
        assert!(!same_token(&a, &b));
        assert!(!same_token(&a, &a[..63]));
    }

    fn bridge_with(config: Option<Value>) -> (Bridge, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONFIG_FILE);
        if let Some(c) = config {
            std::fs::write(&path, c.to_string()).unwrap();
        }
        (
            Bridge {
                config_path: Some(path),
                connection: None,
            },
            dir,
        )
    }

    #[test]
    fn the_bridge_answers_the_handshake_and_lists_tools_from_the_config() {
        let (mut bridge, _dir) = bridge_with(Some(json!({
            "port": 1, "token": "t", "instructions": "Use Toonix.",
            "tools": [{ "name": "scene_create", "description": "Adds a scene.", "inputSchema": { "type": "object" } }],
        })));
        let init = bridge
            .answer(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } }))
            .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "toonix");
        assert_eq!(init["result"]["instructions"], "Use Toonix.");
        assert!(bridge
            .answer(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .is_none());
        let list = bridge
            .answer(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
            .unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], "scene_create");
        let unknown = bridge
            .answer(&json!({ "jsonrpc": "2.0", "id": 3, "method": "resources/list" }))
            .unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn calls_say_how_to_fix_it_when_toonix_is_not_listening() {
        let (mut bridge, _dir) = bridge_with(None);
        let reply = bridge
            .answer(&json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "scene_create", "arguments": {} } }))
            .unwrap();
        assert_eq!(reply["id"], 7);
        assert_eq!(reply["result"]["isError"], true);
        assert!(reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Settings → Assistant"));
    }

    #[tokio::test]
    async fn the_server_forwards_authorized_calls_and_refuses_bad_tokens() {
        use tokio::io::AsyncBufReadExt;
        let app = tauri::test::mock_app();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>> = Arc::default();
        let session = Session {
            app: app.handle().clone(),
            token: Arc::new("secret-token".into()),
            tools: Arc::new(["scene_create".to_string()].into_iter().collect()),
            pending: pending.clone(),
            next_id: Arc::default(),
        };
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = session.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(server.clone().serve(stream));
            }
        });
        // The window's side: answer every pending call.
        let answering = pending.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(10)).await;
                let ready: Vec<_> = answering.lock().unwrap().drain().collect();
                for (_, tx) in ready {
                    let _ = tx.send(json!({ "content": [{ "type": "text", "text": "done" }], "isError": false }));
                }
            }
        });

        let send = |line: String| async move {
            let stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .unwrap();
            let (read, mut write) = stream.into_split();
            write
                .write_all(format!("{line}\n").as_bytes())
                .await
                .unwrap();
            let mut reply = String::new();
            tokio::io::BufReader::new(read)
                .read_line(&mut reply)
                .await
                .unwrap();
            serde_json::from_str::<Value>(&reply).unwrap()
        };
        let ok = send(
            json!({ "token": "secret-token", "name": "scene_create", "arguments": {} }).to_string(),
        )
        .await;
        assert_eq!(ok["content"][0]["text"], "done");
        let unknown =
            send(json!({ "token": "secret-token", "name": "rm_rf", "arguments": {} }).to_string())
                .await;
        assert_eq!(unknown["isError"], true);
        let refused = send(json!({ "token": "wrong", "name": "scene_create" }).to_string()).await;
        assert_eq!(refused["error"], "unauthorized");
    }
}
