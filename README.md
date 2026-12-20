# agy-desktop-mcp

MCP bridge to the **Antigravity Desktop** app, so conversations are visible in the Desktop chat list
(unlike the `agy` CLI bridge, which uses a separate `.gemini\antigravity-cli` store).

## Tools
| Tool | What it does |
| :--- | :--- |
| `desktop_list` | List Desktop conversations (ConversationService `ListConversations`) |
| `desktop_status` | Title and run state of one conversation (`GetConversation`) |
| `desktop_read` | Read recent transcript steps from `brain\<id>\.system_generated\logs\transcript.jsonl` |
| `desktop_create` | Create a conversation (`CreateConversation`). With `prompt` it starts a run immediately (uses quota); without it, it is created empty and idle |
| `desktop_send` | Send a message into an existing conversation (`language_server.exe agentapi send-message`). Requires `confirm: true` |

## Behaviour to know
- `desktop_send` queues a message for the target agent. It is delivered and answered only if the conversation has run at least once.
  On a never-run (empty) conversation the message stays in `brain\<id>\.system_generated\messages\undelivered`.
  To start a fresh chat that answers, use `desktop_create` with a `prompt`.
- A run takes a few seconds; poll `desktop_status` until `RUN_STATE_IDLE`, then `desktop_read`.

## Auth
Address and CSRF token come from Antigravity's own `%USERPROFILE%\.gemini\antigravity\daemon\hub_*.json` (newest live one first),
with `...\scratch\whatsapp-router\env.json` as a fallback (override with `AGY_DESKTOP_ENV`). Both change on every Antigravity restart,
so they are resolved on every call. The token is never logged or returned.

## Setup
`npm install`, then add to `claude_desktop_config.json`:
`"antigravity-desktop": { "command": "node", "args": ["D:\\Apps\\Gemini\\agy-desktop-mcp\\server.mjs"] }`
and fully restart Claude Desktop.