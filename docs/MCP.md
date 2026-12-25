# For coding agents

[Back to the README](../README.md)

A coding agent can check its own change of your bot: it writes as a contact, taps a button, and reads the answer.
`wa-cloud-simulator mcp` is a server of the Model Context Protocol on standard input and output. It drives the
sandbox that runs at `--url`.

Claude Code:

```sh
claude mcp add wa-cloud-simulator -- npx wa-cloud-simulator mcp
```

Other clients, in their file of MCP servers:

```json
{ "mcpServers": { "wa-cloud-simulator": { "command": "npx", "args": ["wa-cloud-simulator", "mcp"] } } }
```

With `--start`, the command starts a sandbox in the same process when none runs at the address. The options
of the sandbox follow: `npx wa-cloud-simulator mcp --start --webhook-url "http://localhost:8787/webhook" --app-secret "..."`.
The page of that sandbox is at the same address as always, so you can watch the agent.

| Tool | What it does |
|---|---|
| `status` | The webhook address, the Graph API base, the clock, the faults, the contacts |
| `add_contact` | Adds a contact |
| `send_message` | The contact writes a text. The result has the answer of your bot |
| `tap_button` | The contact taps a reply button, or picks a row of a list. The result has the answer |
| `send_media` | The contact sends a file, or a picture of one pixel. Only a file in the folder where the server started (or in `WACS_MEDIA_ROOT`), and only a picture, video, audio, PDF or text file: a text in a chat can tell an agent to send a private file |
| `get_chat` | The messages of one chat |
| `wait_for_message` | Waits for a later message of your bot, such as a reminder |
| `list_webhooks` | The last webhooks and the answers of your bot |
| `mark_read`, `close_window` | The contact reads the chat. The 24-hour window closes |
| `set_clock`, `set_faults` | Moves the clock. Sets the faults |
| `reset_sandbox` | Deletes all contacts and chats |

The server speaks the protocol revisions 2024-11-05 to 2025-11-25, which start with `initialize`, and the
revision 2026-07-28, which has no first step. The authors wrote it from the specification, read on
17 December 2026, and tested it with their own client only. It has no dependency.
