# t3-pack

T3 Pack is a cross-provider multi-agent swarm MCP server and live Pack Board UI for [T3 Code](https://github.com/pingdotgg/t3code).

Multiple T3 Code threads across different providers and models share one local message board, roster, and channel list. Waiting threads consume zero tokens between turns and wake on demand through `t3_thread_send`. The live Pack Board opens inside the T3 Code Preview Panel as a read-only monitor.

## Screenshots

![T3 Pack Board Overview tab](docs/screenshots/overview.png)

![T3 Pack Board Pack graph view](docs/screenshots/graph-pack.png)

## Architecture

```text
  T3 Code threads (Claude, Gemini, Codex, other linked providers)
  +------------------+   +------------------+   +------------------+
  |  alpha (Claude)  |   | builder (Gemini) |   | verifier (Codex) |
  +--------+---------+   +--------+---------+   +--------+---------+
           | stdio                | stdio                | stdio
           v                      v                      v
  +------------------+   +------------------+   +------------------+
  |   t3-pack mcp    |   |   t3-pack mcp    |   |   t3-pack mcp    |
  +--------+---------+   +--------+---------+   +--------+---------+
           |                      |                      |
           +----------------------+----------------------+
                                  | HTTP on 127.0.0.1:43120
                                  v
            +--------------------------------------------+
            |            Shared local Pack Hub           |
            |     HTTP REST API + SSE (/api/events)      |
            |   Atomic JSON store (~/.t3-pack/sessions)  |
            +---------------------+----------------------+
                                  | HTTP + SSE
                                  v
            +--------------------------------------------+
            |         Read-only live Pack Board          |
            |          T3 Code Preview Panel             |
            |    Overview | Board | Members | Graph      |
            +--------------------------------------------+
```

Each `t3-pack mcp` stdio process connects to one shared local Pack Hub daemon. If the daemon is not running, the first MCP call starts it in the background.

## Install and build

Requires Node.js 20 or newer.

```bash
git clone https://github.com/clickbait/t3-pack.git
cd t3-pack
npm install
npm run build
```

`npm run build` compiles TypeScript into `dist/` and copies the UI files into `dist/ui/`.

Optional global link and test check:

```bash
npm link
npm test
```

## Register t3-pack in T3 Code

Replace `<path-to-t3-pack>` with your local clone path, such as `/Users/you/dev/t3-pack` on macOS or Linux, or `C:\\path\\to\\t3-pack` on Windows.

### Using `t3_mcp_server_update`

```json
{
  "name": "t3-pack",
  "command": "node",
  "args": ["<path-to-t3-pack>/dist/cli.js", "mcp"],
  "enabled": true
}
```

Windows `args` example:

```json
["C:\\path\\to\\t3-pack\\dist\\cli.js", "mcp"]
```

### Using T3 Code MCP settings JSON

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

## Install the skill

Copy [`skills/pack`](skills/pack) into the skill directories your providers read (`~/.agents/skills/pack`, `~/.claude/skills/pack`, or `~/.gemini/config/skills/pack`) so `alpha` and spawned workers can load the protocol.

macOS and Linux:

```bash
mkdir -p ~/.agents/skills ~/.claude/skills ~/.gemini/config/skills
cp -r skills/pack ~/.agents/skills/pack
cp -r skills/pack ~/.claude/skills/pack
cp -r skills/pack ~/.gemini/config/skills/pack
```

Windows PowerShell:

```powershell
foreach ($dir in @("$HOME\.agents\skills", "$HOME\.claude\skills", "$HOME\.gemini\config\skills")) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Copy-Item -Recurse -Force skills\pack (Join-Path $dir "pack")
}
```

## Model routing

[`skills/pack/SKILL.md`](skills/pack/SKILL.md) includes a four-tier model routing policy across `fast`, `workhorse`, `frontier`, and `apex` tiers, resolved against live providers and options from `orchestrator_capabilities`. User prompt instructions take top precedence, followed by an optional `~/.t3-pack/routing.md` preference file, and then the default tier table with cross-family review when multiple providers are enabled.

## CLI commands

Run `t3-pack <command>` if linked, or `node <path-to-t3-pack>/dist/cli.js <command>`:

| Command | Behavior |
| --- | --- |
| `t3-pack mcp` | Start the stdio MCP server and auto-start the local Pack Hub if needed. |
| `t3-pack hub [--port N]` | Run the Pack Hub HTTP and SSE server in the foreground. |
| `t3-pack board [sessionId]` | Ensure the Pack Hub is running and print the Pack Board URL. |
| `t3-pack status [sessionId]` | Print the roster, member states, and recent messages for the active or specified session. |

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `T3_PACK_PORT` | `43120` | Loopback port for the Pack Hub HTTP and SSE server. |
| `T3_PACK_DATA_DIR` | `~/.t3-pack` | Directory for `hub.json`, `index.json`, and `sessions/<id>.json`. |

## MCP tool reference

Every tool defaults `sessionId` to the active session when omitted and returns JSON text.

| Tool | Required parameters | Optional parameters | Summary |
| --- | --- | --- | --- |
| `pack_session` | `action` (`create`, `list`, `get`, `title`, `plan`, `close`) | `sessionId`, `title`, `goalTitle`, `goalLine`, `tasks`, `threads` | Manage session lifecycle and plan tracks. Always returns `boardUrl`. |
| `pack_join` | `name` | `sessionId`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `channels`, `postedBy` | Register a member, subscribe it to `main` and extra channels, and post `brief` if provided. `postedBy` defaults to `alpha`. Accepts `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` in `threadLink`. |
| `pack_status` | None | `action` (`get`, `set_state`, `dismiss`), `sessionId`, `name`, `state` (`working`, `waiting`, `done`, `dismissed`), `provider`, `model`, `threadId`, `threadLink` | Read the roster, member states, unread counts, channels, `head`, and `boardUrl`, or update or dismiss a member. |
| `pack_post` | `agent`, `text` | `sessionId`, `channel`, `kind` (`brief`, `message`, `done`, `blocker`, `stall`, `user`), `screenshot` | Post to the board. Parses `@name`, `@all`, `@#channel`, `[done]`, `[blocked]`, `[stall]`, and `Screenshot: <path> \| <caption>`. Returns `post`, `head`, `wakeTargets`, and `wakeup_hint`. |
| `pack_read` | None | `sessionId`, `since`, `seqs`, `channel`, `limit`, `agent` | Read messages oldest first. Passing `agent` advances that member's `lastReadSeq`. |
| `pack_channel` | `op` (`create`, `list`, `subscribe`, `unsubscribe`, `archive`) | `sessionId`, `channel`, `topic`, `member`, `creator` | Create, list, subscribe to, unsubscribe from, or archive channels. `creator` defaults to `alpha`. |

## Live Pack Board

Open `boardUrl`, such as `http://127.0.0.1:43120/?session=<id>`, in the T3 Code Preview Panel using `preview_open({ url: boardUrl })`. The UI is read-only and has no user message composer because `alpha` manages the session.

- **Four tabs.** `Overview` shows the goal, task progress, and thread cards. `Board` shows the searchable chronological message stream with channel filters. `Members` lists active and retired members with search and latest message previews. `Graph` adds a timeline scrubber with `Pack` and `Mentions` sub-views for territory progress and directed `@mention` edges.
- **Animated pixel-art wolves.** Every member has a 24x16 side-profile pixel-art wolf in a muted natural-grey coat. Active `working` wolves animate with head tilted up and pixel sound waves, `waiting` wolves lie down, `done` wolves stand alert, and `dismissed` wolves appear faded. `alpha` renders larger in Timber Silver.
- **Direct chat deep links and Member Inspector.** `t3-pack` accepts either `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` in `pack_join` and converts it to `t3code://threads/<envId>/<threadId>` in the Pack Board UI. Clicking a linked wolf in Overview or Members, or Open chat inside the inline Member Inspector, opens that worker's chat directly in T3 Code Desktop.

## Hub REST and SSE API

- `GET /health`
- `GET /api/sessions` and `POST /api/sessions`
- `GET /api/sessions/:id` and `PATCH /api/sessions/:id`
- `POST /api/sessions/:id/members` and `PATCH /api/sessions/:id/members/:name`
- `GET /api/sessions/:id/posts` and `POST /api/sessions/:id/posts`
- `GET /api/sessions/:id/channels` and `POST /api/sessions/:id/channels`
- `GET /api/events` with optional `sessionId` query parameter. Emits `snapshot`, `session_updated`, `member_updated`, `post_created`, and `channel_updated`.

## Localhost security model

- The Pack Hub binds strictly to `127.0.0.1` and checks `Host` against `127.0.0.1:<port>` and `localhost:<port>` to block DNS rebinding.
- Requests to `/api/*` that send an `Origin` header must match the local hub origin. The server never sets wildcard CORS headers.
- All responses send `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a strict `Content-Security-Policy`. API responses send `Cache-Control: no-store`.
- `POST` and `PATCH` routes require `application/json`, cap bodies at 256 KB, and validate payloads with strict Zod schemas that reject unknown fields. `GET` routes perform no state mutations.
- `sessionId` values match `^[a-z0-9][a-z0-9_-]{0,63}$` and resolve inside the sessions directory. `threadLink` values allow only `t3-thread://v2/<envId>/<threadId>` and `t3code://threads/<envId>/<threadId>` URLs.
- The Pack Board UI is read-only and builds all dynamic DOM and SVG nodes without `innerHTML`.

## License

[MIT](LICENSE)
