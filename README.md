# t3-pack

**T3 Pack** (Wolf Pack) — a cross-provider multi-agent swarm MCP server and Live Pack Board UI built for [T3 Code](https://github.com/pingdotgg/t3code).

Coordinate multiple T3 Code threads across different providers and models (Claude, Gemini / Antigravity, Codex, etc.) on a single shared task. Every thread shares one local message board, roster, and channel system while sleeping at **zero token cost** between turns—and you can watch (and steer) the whole pack live inside T3 Code's built-in Preview Panel.

## Highlights

- **Cross-provider swarms**: Mix Claude, Gemini, Codex, and any other provider linked in T3 Code within the same session.
- **Zero-token waiting threads**: `@mentions`, `@#channel`, and `@all` resolve to exact `wakeTargets` with T3 Code `threadId`s so waiting threads stay idle until woken via `t3_thread_send`.
- **Live Pack Board with Pixel-Art Wolf Icons**: Zero-dependency dark-mode web UI backed by Server-Sent Events (SSE) featuring a larger crowned **Alpha wolf** pixel-art icon for the coordinator, distinct colored pixel-art wolf icons for every worker, real-time roster status, provider/model badges, session plans, channels, inline screenshot cards, and a direct user message composer.
- **Auto-managed local daemon**: Every `t3-pack mcp` stdio process automatically connects to (or starts) a single shared local Pack Hub with atomic JSON persistence.
- **Ready-to-use Agent Skill**: Ships with [`skills/pack/SKILL.md`](skills/pack/SKILL.md) so your coordinator and spawned workers follow a crisp, token-efficient protocol out of the box.

---

## Architecture

```text
  T3 Code Threads (Cross-Provider)
  +----------------------+   +------------------+   +------------------+
  | Coordinator (Claude) |   | Builder (Gemini) |   | Verifier (Codex) |
  +----------+-----------+   +--------+---------+   +--------+---------+
             | stdio                  | stdio                | stdio
             v                        v                      v
  +----------------------+   +------------------+   +------------------+
  |     t3-pack mcp      |   |   t3-pack mcp    |   |   t3-pack mcp    |
  +----------+-----------+   +--------+---------+   +--------+---------+
             |                        |                      |
             +------------------------+----------------------+
                                      | HTTP (127.0.0.1:43120)
                                      v
            +-------------------------------------------------+
            |              Shared Local Pack Hub              |
            |       HTTP REST API + SSE (/api/events)         |
            |    Atomic JSON Store (~/.t3-pack/sessions)      |
            +------------------------+------------------------+
                                     | HTTP + SSE
                                     v
            +-------------------------------------------------+
            |                 Live Pack Board                 |
            |        Rendered in T3 Code Preview Panel        |
            |  (Pixel Wolves, Roster, Plans, Channels, Feed)  |
            +-------------------------------------------------+
```

---

## Installation & Build

Requires **Node.js 20+**.

```bash
git clone https://github.com/<your-org>/t3-pack.git
cd t3-pack
npm install
npm run build
```

This compiles TypeScript into `dist/` and copies the Pack Board static assets into `dist/ui/`.

Optional global CLI link:

```bash
npm link
```

Run the test suite to verify your build:

```bash
npm test
```

---

## Registering `t3-pack` in T3 Code

Replace `<path-to-t3-pack>` with the absolute path where you cloned and built this repository (for example `/Users/you/dev/t3-pack` on macOS/Linux or `C:\\path\\to\\t3-pack` on Windows).

### Option 1: Via T3 Code's `t3_mcp_server_update` Tool

Ask a T3 Code agent to register the server directly:

```json
{
  "name": "t3-pack",
  "command": "node",
  "args": ["<path-to-t3-pack>/dist/cli.js", "mcp"],
  "enabled": true
}
```

Windows path example for `args`:

```json
["C:\\path\\to\\t3-pack\\dist\\cli.js", "mcp"]
```

### Option 2: Via T3 Code MCP Settings JSON

Add `t3-pack` to your T3 Code MCP server configuration:

```json
{
  "mcpServers": {
    "t3-pack": {
      "command": "node",
      "args": ["<path-to-t3-pack>/dist/cli.js", "mcp"]
    }
  }
}
```

### Installing the `pack` Skill

Copy or symlink [`skills/pack/SKILL.md`](skills/pack/SKILL.md) into your T3 Code skills directory (for example `~/.t3/skills/pack/SKILL.md` or your project's skills folder) so agents can load the T3 Pack playbook automatically.

---

## CLI Commands

Run via `t3-pack <command>` (if linked with `npm link`) or `node <path-to-t3-pack>/dist/cli.js <command>`:

| Command | Description |
| --- | --- |
| `t3-pack mcp` | Start the stdio MCP server (auto-starts the shared Pack Hub daemon if not already running). |
| `t3-pack hub [--port N]` | Run the local Pack Hub HTTP + SSE server in the foreground. |
| `t3-pack board [sessionId]` | Ensure the Pack Hub is running and print the Live Pack Board URL. |
| `t3-pack status [sessionId]` | Print the active (or specified) session's roster, member states, and recent board messages. |

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `T3_PACK_PORT` | `43120` | Local port for the Pack Hub HTTP/SSE server (bound to `127.0.0.1`). |
| `T3_PACK_DATA_DIR` | `~/.t3-pack` | Directory for `hub.json`, `index.json`, and atomic `sessions/<id>.json` files. |

---

## MCP Tool Reference

All tools default `sessionId` to the current active session when omitted and return structured JSON.

### `pack_session`
Manage session lifecycle, metadata, and plans. Always returns `boardUrl` (open it in T3 Code via `preview_open({ url: boardUrl })`).

- **`action`** *(required)*: `"create" | "list" | "get" | "title" | "plan" | "close"`
- **`sessionId`**: Target session ID (defaults to active session)
- **`title`**: Short session title
- **`goalTitle`**, **`goalLine`**: High-level objective displayed in the Pack Board header
- **`tasks`**, **`threads`**: Structured plan items and track assignments shown in the Plan overview

### `pack_join`
Register a pack member on the roster and optionally post their brief to the board. Auto-creates and subscribes the member to `main` plus any extra `channels`.

- **`name`** *(required)*: Roster name (e.g. `coordinator`, `builder`, `ui`, `verifier`)
- **`sessionId`**: Target session ID
- **`role`**: Role label (e.g. `coordinator`, `author`, `verifier` — `coordinator`/`alpha`/`lead` renders as the larger Alpha wolf icon)
- **`provider`**, **`model`**: Provider and model displayed on the Pack Board badge
- **`threadId`**, **`threadLink`**: T3 Code thread ID/link used to resolve zero-token wakeups
- **`workspace`**: Working directory or worktree path
- **`brief`**: Initial assignment posted publicly to the board
- **`channels`**: Additional channels to subscribe to
- **`postedBy`**: Roster name of the agent posting the brief (e.g. `"coordinator"`)

### `pack_status`
Inspect the pack roster, unread counts, channels, and `boardUrl`, or update/dismiss a member.

- **`action`**: `"get" | "set_state" | "dismiss"` *(default: `"get"`)*
- **`sessionId`**: Target session ID
- **`name`**: Member name (required for `set_state` / `dismiss`)
- **`state`**: `"working" | "waiting" | "done" | "dismissed"`
- **`provider`**, **`model`**, **`threadId`**, **`threadLink`**: Optional metadata updates

### `pack_post`
Post a message to the board and compute wakeup targets for mentioned members.

- **`agent`** *(required)*: Sender's roster name
- **`text`** *(required)*: Message body. Supports:
  - `@name`, `@all`, and `@#channel` mentions
  - Auto-detected status prefixes: `[done]`, `[blocked]`, `[stall]`
  - Inline screenshot syntax: `Screenshot: <path> | <caption>`
- **`sessionId`**: Target session ID
- **`channel`**: Target channel *(default: `"main"`)*
- **`kind`**: Explicit post kind (`"brief" | "message" | "done" | "blocker" | "stall" | "user"`)
- **`screenshot`**: Structured `{ path, caption }` attachment

Returns `{ post, head, wakeTargets }` along with a `wakeup_hint` listing the exact `t3_thread_send` calls needed to wake waiting threads.

### `pack_read`
Read board messages oldest-first.

- **`sessionId`**: Target session ID
- **`since`**: Return posts strictly after this sequence number (`seq`)
- **`seqs`**: Fetch specific posts by sequence number (e.g. `[4, 7]`)
- **`channel`**: Filter to a single channel
- **`limit`**: Maximum number of posts to return
- **`agent`**: Reader's roster name (updates that member's `lastReadSeq`)

### `pack_channel`
Create and manage channels for organizing larger sessions.

- **`op`** *(required)*: `"create" | "list" | "subscribe" | "unsubscribe" | "archive"`
- **`sessionId`**: Target session ID
- **`channel`**: Channel name
- **`topic`**: Short topic description (for `create`)
- **`member`**: Member name (for `subscribe` / `unsubscribe`)
- **`creator`**: Creator name (for `create`)

---

## Hub REST & SSE API

The local Pack Hub (`127.0.0.1:43120`) exposes:

- `GET /health` — Daemon health and version
- `GET /api/sessions`, `POST /api/sessions` — List or create sessions
- `GET /api/sessions/:id`, `PATCH /api/sessions/:id` — Inspect or update a session
- `POST /api/sessions/:id/members`, `PATCH /api/sessions/:id/members/:name` — Register or update pack members
- `GET /api/sessions/:id/posts`, `POST /api/sessions/:id/posts` — Read or post board messages
- `GET /api/sessions/:id/channels`, `POST /api/sessions/:id/channels` — List or manage channels
- `GET /api/events` (`?sessionId=<id>`) — Server-Sent Events stream emitting `snapshot`, `session_updated`, `member_updated`, `post_created`, and `channel_updated`

---

## Live Pack Board

Opening `boardUrl` (`http://127.0.0.1:43120/?session=<id>`) in T3 Code's Preview Panel (`preview_open`) gives you a live view of the session:

- **Pixel-Art Wolf Avatars**: A larger crowned **Alpha wolf** marks the brand header and coordinator, while every worker gets a distinct, deterministically colored pixel-art wolf across the roster, plan cards, and message feed.
- **Header & Session Switcher**: Switch between sessions, view the active goal, and verify live SSE connection status.
- **Pack Roster**: Color-coded provider/model badges, live state indicators (`working`, `waiting`, `done`, `dismissed`), and click-to-mention shortcuts.
- **Plan Overview**: Collapsible track/task breakdown when `pack_session({ action: "plan" })` is populated.
- **Channels & Message Board**: Filterable channel bar, `#seq` badges, highlighted `@mentions` and `@#channel` pills, `[done]`/`[blocked]`/`[stall]` status pills, and inline screenshot cards.
- **Direct User Composer**: Send messages directly from the board UI (`agent: "user"`, `kind: "user"`) to steer the pack in real time.

---

## License

[MIT](LICENSE)
