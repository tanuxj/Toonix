/**
 * Settings → Assistant → "Use with Claude Desktop or Claude Code": the MCP connection switch and the
 * setup each Claude app needs. No API key is involved: the Claude app uses the user's own plan.
 */
import { Copy, PlugZap } from "lucide-react";
import { useEffect } from "react";
import { Button } from "../../ui/Button";
import { toast } from "../../ui/overlays";
import { refreshMcp, setMcpEnabled, useMcp } from "./mcpBridge";

function quote(arg: string): string {
  return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function CopyBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="mcp-snippet">
      <pre className="mcp-code selectable" aria-label={label}>
        {value}
      </pre>
      <Button
        size="sm"
        variant="ghost"
        icon={Copy}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => toast("success", "Copied"),
            () => toast("error", "Could not copy", "Select the text and copy it instead."),
          );
        }}
      >
        Copy
      </Button>
    </div>
  );
}

export function ClaudeAppsSettings() {
  const status = useMcp((s) => s.status);
  const error = useMcp((s) => s.error);
  const busy = useMcp((s) => s.busy);

  useEffect(() => {
    void refreshMcp();
  }, []);

  const enabled = status?.enabled === true;
  const desktopConfig = status
    ? JSON.stringify({ mcpServers: { toonix: { command: status.command, args: status.args } } }, null, 2)
    : "";
  const codeCommand = status
    ? `claude mcp add toonix -- ${[status.command, ...status.args].map(quote).join(" ")}`
    : "";

  return (
    <section className="mcp-section" aria-label="Claude apps">
      <h3 className="shortcut-group-title">Use with Claude Desktop or Claude Code</h3>
      <p className="settings-intro">
        No API key needed: your Claude app uses your own Claude plan and edits the project open here, with the
        same tools, confirmations and undo as the assistant. Only apps on this computer can connect, and only
        while Toonix is open. Any other app that supports MCP servers (for example Codex or Cursor) can use
        the same command and arguments.
      </p>
      {error && !status ? (
        <p className="tx-form-error" role="alert">
          {error}
        </p>
      ) : (
        <label className="mcp-switch">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !status}
            onChange={(e) => {
              void setMcpEnabled(e.target.checked);
            }}
          />
          Let Claude apps on this computer use Toonix
        </label>
      )}
      {error && status && (
        <p className="tx-form-error" role="alert">
          {error}
        </p>
      )}
      {enabled && (
        <div className="mcp-setup">
          <p className="mcp-ready" role="status">
            <PlugZap className="tx-icon" aria-hidden /> Ready for Claude apps
          </p>
          <div className="tx-field-label">Claude Desktop</div>
          <p className="tx-field-hint">
            Settings → Developer → Edit Config, add this to claude_desktop_config.json (merge it into an
            existing &quot;mcpServers&quot;), then restart Claude Desktop.
          </p>
          <CopyBlock label="Claude Desktop configuration" value={desktopConfig} />
          <div className="tx-field-label">Claude Code</div>
          <p className="tx-field-hint">Run once in a terminal:</p>
          <CopyBlock label="Claude Code command" value={codeCommand} />
        </div>
      )}
    </section>
  );
}
