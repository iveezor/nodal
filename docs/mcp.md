[← Nodal](../README.md) &nbsp; / &nbsp; AI integration

# Give your AI a Nodal canvas

**What happens when a player touches a crystal in Sky Islands?** Ask your AI to compare the design notes with the Luau code. Nodal’s local Rust server uses the Model Context Protocol (MCP) to share a canvas outline, then deliver individual cards on request.

## Connect a client

1. In Nodal’s desktop app, choose **Import .nodal** on the home screen to copy [Sky Islands.nodal](../examples/Sky%20Islands.nodal) into your workspace.
2. Open **Settings → MCP Servers → Scan Computer**. Select **Connect** beside your client, such as [Claude Code](https://code.claude.com/docs/en/mcp), [Antigravity for Gemini](https://antigravity.google/docs/mcp/) or [Codex with ChatGPT sign-in](https://developers.openai.com/codex/mcp/).
3. Reload the client’s MCP servers or restart it. Look for `nodal_active` in its tool list to confirm the connection.

**Missing tools?** Expand **Inspect Compact MCP Output & Manual Config** in the same panel. Merge the generated Nodal entry into your client’s JSON or Codex TOML configuration. For custom clients, select **stdio** and use **Copy CLI** for the command and arguments.

## Try a read-only handoff

In Sky Islands, choose **Connect Canvas → Send** beside your client. This pins the file and copies a prompt containing its local path. Review it, paste it into your client and add this request.

> Call `nodal_active` and confirm the canvas is Sky Islands. Use `nodal_read` for “Pickup checklist”, “Motion notes” and “GemPickup.luau”. What does the code already do, and which effects are still missing? Leave the canvas unchanged.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="media/reading-still.webp">
    <img src="media/reading.webp" width="82%" alt="Nodal highlights the checklist, motion notes and Luau module in order as the MCP server reads them.">
  </picture>
  <br>
  <sub>Desktop recording of one local <code>nodal_read</code> request for those three cards.</sub>
</p>

**Check the answer.** The function adds one point and removes the gem. The blue ring and the 115% counter animation appear only in the motion notes.

**Wrong canvas?** Clients share the latest pin. Without one, `nodal_active` may return the most recently updated canvas. Pin Sky Islands again or pass its exact path from `nodal_index` to `nodal_outline`.

## Choose what the client can do

Under **Settings → MCP Servers → Token Efficiency & Permissions**, each switch works independently.

| Setting | Default | Access |
| --- | --- | --- |
| Read Canvases & Graph | On | List and search canvases, inspect connections and read card text |
| Read Embedded Images | On | Request artwork separately, with a default raster size of 768 px on the longest side |
| Allow AI Write-Back | Off | Save notes, move and resize cards, and add connections |

Pinning sets the default canvas. A connected client can still request other boards in the workspace. An external file needs an explicit pin in Nodal before MCP can open it. Pins are shared across clients. Your AI client may send tool results to its model provider. Use a separate workspace if you only want to share a subset of boards.

To try one edit, enable **Allow AI Write-Back** on the settings panel.

> Confirm Sky Islands is active. Use `nodal_write_note` to link a new “Playtest” note from the pickup checklist. Include tests for one point per crystal and visible feedback on pickup.

## Take the idea into Roblox Studio

Connect the [Roblox Studio MCP server](https://create.roblox.com/docs/studio/mcp) separately to the **same AI client**. Nodal supplies the references. Studio provides the tools to edit scripts and run playtests. You can keep Nodal write-back off.

> Read the Sky Islands canvas. In Studio, identify the open place and propose how to implement the gem pickup. Show me the scripts you’d change and wait for my approval before editing.

## Connect a custom client

Nodal speaks JSON-RPC over standard input and output. You can run `nodal-mcp --workspace "/path/to/Nodal Workspace"` or use `nodal --mcp --workspace "/path/to/Nodal Workspace"` with the desktop executable. The generated configuration in Settings uses the executable Nodal found on your machine.

<details>
<summary>JSON and TOML examples</summary>

Use absolute paths for the executable and workspace. Merge the relevant entry with your existing servers. On Windows, escape backslashes in JSON and double-quoted TOML strings.

```json
{
  "mcpServers": {
    "nodal": {
      "command": "/path/to/nodal-mcp",
      "args": ["--workspace", "/path/to/Nodal Workspace"]
    }
  }
}
```

```toml
[mcp_servers.nodal]
command = "/path/to/nodal-mcp"
args = ["--workspace", "/path/to/Nodal Workspace"]
```

</details>

## Eight tools at a glance

| Tool | When to use it |
| --- | --- |
| `nodal_active` | Get the active path and outline in one call. |
| `nodal_index` | List workspace paths, titles, tags and graph sizes. |
| `nodal_outline` | Inspect one canvas’s groups, card summaries and connections. |
| `nodal_read` | Read selected `nodes` by title or short handle. Set `max_chars` to limit output. |
| `nodal_search` | Search the workspace by `query`, optionally filtering by `node_type`. |
| `nodal_image` | Request a `node`’s embedded image or external media metadata. |
| `nodal_write_note` | Add a `title` and `body`, optionally linking an existing card with `connect_to`. |
| `nodal_arrange` | Batch moves, resizes, connections and note edits in an ordered `ops` list. |

## What the film measured

The film’s **1,986 → 293 tokens** came from a separate 11-node, four-edge Roblox UI reference canvas. We counted its compact JSON manifest and its Ultra-Compact `nodal_outline` response with `tiktoken`’s `o200k_base` encoding. That’s **85% fewer text tokens for the initial overview**. Images, follow-up reads, tool definitions and model responses were excluded. Sky Islands will give different counts.

The [Settings estimate](../src-tauri/src/mcp_server.rs) compares byte sizes across your workspace, using pretty-printed JSON versus the index and outlines.
