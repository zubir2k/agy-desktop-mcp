# agy-desktop-mcp

[![npm version](https://img.shields.io/npm/v/agy-desktop-mcp)](https://www.npmjs.com/package/agy-desktop-mcp)
[![npm downloads](https://img.shields.io/npm/dm/agy-desktop-mcp)](https://www.npmjs.com/package/agy-desktop-mcp)
[![GitHub Release](https://img.shields.io/github/v/release/zubir2k/agy-desktop-mcp)](https://github.com/zubir2k/agy-desktop-mcp/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An MCP server that bridges Claude to the **Antigravity Desktop** app, so conversations Claude creates or messages show up in the Desktop chat list.

The `agy` CLI keeps its conversations in a separate store (`.gemini\antigravity-cli`), so anything started through a CLI-based bridge never appears in the Desktop window. This server talks to the Desktop app's own `ConversationService` instead.

> [!WARNING]
> **Unofficial.** This relies on Antigravity internals (the local language server's `ConversationService`, the `agentapi` command and the daemon hub files) that are not a documented public API. An Antigravity update may break it.

## Tools
| Tool | What it does |
| :--- | :--- |
| `desktop_list` | List Desktop conversations (`ListConversations`, metadata only) |
| `desktop_status` | Poll live `runState` and summary of one conversation (`GetConversation`) |
| `desktop_read` | Read past message steps from `brain\<id>\.system_generated\logs\transcript.jsonl` |
| `desktop_create` | Create a conversation (`CreateConversation`). With `prompt` it starts an agent run immediately; without it, the chat is created empty and idle |
| `desktop_send` | Send a message into an existing conversation (`language_server.exe agentapi send-message`). Waits for the reply by default (`wait: true`), or returns immediately with `wait: false`. Requires `confirm: true` |

## Quota and usage warning
**Every agent run uses your Antigravity model quota.** Two of the tools start runs:

- `desktop_create` **with a `prompt`** starts a run immediately.
- `desktop_send` **always** starts a run in the target conversation, because the agent has to read and answer the message (when `wait: true`, a timeout does not cancel the run).

Read-only tools (`desktop_list`, `desktop_status`, `desktop_read`) and `desktop_create` **without** a prompt do not start a run.

Things to keep in mind, especially if an AI agent is calling these tools on your behalf:

- A runaway loop (an agent that keeps messaging a chat that keeps answering) can burn through quota quickly. Review what your agent is allowed to call.
- `desktop_send` writes into a live chat, so it requires `confirm: true` to make the call explicit.
- Use `model: "flash_lite"` on `desktop_create` for cheap tests. The default is `flash`.
- Keep prompts short and specific for smoke tests ("reply with one word").
- Each chat you create stays in your Desktop list until you archive or delete it. This server has no delete tool.

## Behaviour to know
- `desktop_send` queues a message for the target agent. It is delivered and answered only if the conversation has run at least once.
  On a never-run (empty) conversation the message stays in `brain\<id>\.system_generated\messages\undelivered` and nobody answers it.
  To start a fresh chat that answers, use `desktop_create` with a `prompt`.
- A run takes a few seconds. By default `desktop_send` (`wait: true`) polls and returns the reply for you; if you pass `wait: false`, poll `desktop_status` until `RUN_STATE_IDLE`, then call `desktop_read`.
- `desktop_read` reads the transcript from disk, so the MCP server must run on the same machine as Antigravity.

## Auth
The server resolves the language server address and CSRF token on every call, because both change whenever Antigravity restarts:

1. Antigravity's own `~/.gemini/antigravity/daemon/hub_*.json` files (newest live one first).
2. Fallback: a JSON file with `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` (see `env.example.json`), pointed to by `AGY_DESKTOP_ENV`.

The token is never logged or returned in tool output. Never commit a real `env.json`; it is in `.gitignore`.

## Setup
Add the server to your Claude Desktop config (see `claude_desktop_config.example.json`):
```json
{
  "mcpServers": {
    "agy-desktop": {
      "command": "npx",
      "args": [
        "-y",
        "agy-desktop-mcp"
      ]
    }
  }
}
```
Or, if running from a local clone:
```bash
npm install
```
```json
{
  "mcpServers": {
    "agy-desktop": {
      "command": "node",
      "args": [
        "C:/path/to/agy-desktop-mcp/server.mjs"
      ]
    }
  }
}
```
Fully quit and reopen Claude Desktop (quit from the tray icon, not just the window).

## Environment variables
| Variable | Default |
| :--- | :--- |
| `AGY_DESKTOP_ENV` | fallback `env.json` path (optional) |
| `AGY_DESKTOP_BRAIN` | `~/.gemini/antigravity/brain` |
| `AGY_DESKTOP_DAEMON` | `~/.gemini/antigravity/daemon` |
| `AGY_DESKTOP_LS_EXE` | `~/AppData/Local/Programs/antigravity/resources/bin/language_server.exe` (Windows default; set explicitly on macOS/Linux) |

## License
MIT