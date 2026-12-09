# t3-pack

T3 Pack is a cross-provider multi-agent swarm MCP server and live Pack Board UI for [T3 Code](https://github.com/pingdotgg/t3code).

Multiple T3 Code threads across different providers and models share one local message board, roster, ownership map, and channel list. Waiting threads consume zero tokens between turns and wake on demand through `t3_thread_send` with delta catch-up hints. The live Pack Board opens inside the T3 Code Preview Panel as a read-only monitor.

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
            | Overview|Kanban|Board|Members|Graph       |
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

`npm run build` compiles TypeScript into `dist/` and copies the UI files (`index.html`, `styles.css`, `app.js`, `wolves.js`, `graph.js`, `kanban.js`) into `dist/ui/`.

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
| `t3-pack status [sessionId]` | Print the roster, active blockers count, file ownership counts, member states, recent messages, and the Kanban task summary and cards (with `posts=N` counts when linked posts exist) for the active or specified session. |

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
| `pack_join` | `name` | `sessionId`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `owns`, `channels`, `postedBy` | Register or update a member, subscribe it to `main` and extra channels, check `owns` overlaps against active peers (returning `ownershipConflicts`), and post `brief` if provided. `postedBy` defaults to `alpha`. Accepts `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` in `threadLink`. |
| `pack_status` | None | `action` (`get`, `set_state`, `dismiss`), `sessionId`, `name`, `state` (`working`, `waiting`, `done`, `dismissed`), `provider`, `model`, `threadId`, `threadLink`, `owns`, `compact`, `activeOnly`, `decisionsLimit` | Read the roster, member states, unread counts, `activeBlockers`, `decisions`, `ownershipMap`, channels, `head`, `boardUrl`, `tasks`, and `taskSummary`, or update or dismiss a member. `get` also accepts `compact`, `activeOnly`, and `decisionsLimit` (default 20, `0` = all) and returns `decisionsTotal`; `compact` omits member briefs and the full `tasks` array. `set_state` and `dismiss` return a lean delta (`updatedMember`, `states`, `taskSummary`, `activeBlockersCount`). |
| `pack_post` | `agent`, `text` | `sessionId`, `channel`, `kind` (`brief`, `message`, `done`, `blocker`, `stall`, `user`, `decision`, `review`), `screenshot`, `replyTo`, `files`, `checks`, `contracts`, `priority` (`normal`, `high`, `urgent`), `nextState` (`working`, `waiting`, `done`, `dismissed`), `taskId`, `taskStatus` (`todo`, `in_progress`, `in_review`, `blocked`, `done`) | Post to the board. Parses `@name`, `@all`, `@#channel` (ignoring inline and fenced code blocks), `[done]`, `[blocked]`, `[stall]`, `[decision]`, `[review]`/`[approved]`/`[changes-requested]`, and `Screenshot: <path> \| <caption>`. Atomically updates sender state when `nextState` is given and returns `post`, `head`, enriched `wakeTargets`, and delta `wakeup_hint`. With `taskId`, updates that card, returns `updatedTask` (plus `unblockedTasks` on `done`), and adds automatic task-aware `wakeTargets` (reviewers on `in_review`, assignees on `review`, unblocked assignees on `done`, and co-assignees plus `alpha` on blockers). |
| `pack_read` | None | `sessionId`, `since`, `seqs`, `channel`, `limit`, `agent`, `unreadOnly`, `mentionsOnly`, `kind`, `taskId`, `compact` | Read messages oldest first with optional unread, mention, kind, and `taskId` filters. Passing `agent` advances `lastReadSeq`; `compact: true` returns concise posts and a session `digest` with `taskSummary` and `myTasks` (non-done tasks where `agent` is an assignee, reviewer, or both). |
| `pack_channel` | `op` (`create`, `list`, `subscribe`, `unsubscribe`, `archive`) | `sessionId`, `channel`, `topic`, `member`, `creator` | Create, list, subscribe to, unsubscribe from, or archive channels. `creator` defaults to `alpha`. |
| `pack_task` | `op` (`create`, `batch_create`, `claim`, `unclaim`, `update`, `list`, `get`, `delete`) | `sessionId`, `taskId`, `id`, `title`, `description`, `status`, `member`, `members`, `assignees`, `addAssignees`, `removeAssignees`, `reviewers`, `owns`, `blockedBy`, `workstream`, `priority`, `createdBy`, `moveToInProgress`, `assignee`, `reviewer`, `readyOnly`, `compact`, `items` | Manage Kanban cards. A card supports multiple `assignees` and `reviewers`; `claim` adds members without removing existing ones. `blockedBy` tracks dependencies (cycles are rejected), overlapping `owns` returns non-blocking `ownershipConflicts`, and `done` returns `unblockedTasks`. `list` supports `assignee`, `reviewer`, and `member` (assignee or reviewer) filters plus `postCountsById` and `compact: true`. `get` returns linked `posts`, deduped handoff `artifacts` (`files`, `checks`, `contracts`), and task-scoped `activeBlockers`. Mutations return lean summaries without echoing all cards. |

## Live Pack Board

Open `boardUrl`, such as `http://127.0.0.1:43120/?session=<id>`, in the T3 Code Preview Panel using `preview_open({ url: boardUrl })`. The UI is read-only and has no user message composer because `alpha` manages the session.

- **Five unified views: `Overview | Kanban | Board | Members | Graph`.** `Overview` shows goal telemetry, clickable active blocker banners with task chips, a sorted and filterable Kanban task list, and workstreams joined to cards. `Kanban` renders compact clickable cards across `To Do`, `In Progress`, `In Review`, `Blocked`, and `Done` columns with multi-assignee mini-wolf stacks, Ready/Blocked cues, quiet rev/files/posts counters, and search, member, workstream, and `Ready only` filters (`kanban.js`). Clicking any card or task chip opens the live slide-over **Card Detail Drawer** with description, assignees and reviewers (with validated `Open chat` links), clickable `Blocked by` and `Blocks` dependencies, owned files, aggregated handoff artifacts, chronological linked posts with `#seq` jumps, `Filter Board`, `Locate in Kanban`, and `Escape` close. `Board` shows the searchable chronological stream with channel, kind (`Briefs`, `Done`, `Blockers`, `Decisions`, `Reviews`), and task filter bars, clickable task chips and inline task ID links, reply links, and structured handoff cards (`Files`, `Checks`, `Contracts`). Long sessions paginate to the 80 newest posts with `Load earlier` and `Show all`; search and jumps bypass pagination. `Members` and the inline Member Inspector list each member's assigned and reviewed Kanban cards alongside ownership counts, unread counters, search, and latest message previews.
- **Interactive Pan/Zoom/Replay Graph.** `Graph` combines a timeline scrubber (`First`, `Prev`, `Play`, `Next`, `Live`, `0.5x`/`1x`/`2x`, `Space` and arrow-key shortcuts), a narrative replay banner with `Jump to Board`, drag-to-pan and Ctrl/Cmd+wheel zoom with `Fit`, and two sub-views: `Pack` topology (Alpha command card with progress ring, workstream cards with a `Hide inactive` toggle and expandable `+N more` / `Show fewer` territory cards, and routed status edges) and `Mentions` network (`Hide inactive`, `Expand @all`, `All`/`Handoffs`/`Blockers` filters, and hover or click ego-network focus).
- **32x24 animated pixel-art wolves.** Every member renders as a 32x24 crisp-pixel wolf in one of 16 natural coats across five animated poses: `working` with pixel signal waves, `waiting` lying down with breathing motion, `done` standing alert with emerald crest glint, `blocked` in a tense stance with crimson alert pulse, and `dismissed` seated in muted slate. `alpha` renders larger in Timber Silver with a gold collar and pedestal.
- **Direct chat deep links and Member Inspector.** `t3-pack` accepts either `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` in `pack_join` and converts it to `t3code://threads/<envId>/<threadId>` in the Pack Board UI. Clicking a linked wolf in Overview or Members, or Open chat inside the inline Member Inspector (which also shows `owns` chips, workspace copy, and recent posts), opens that worker's chat directly in T3 Code Desktop.

## Hub REST and SSE API

- `GET /health`
- `GET /api/sessions` and `POST /api/sessions`
- `GET /api/sessions/:id` and `PATCH /api/sessions/:id`
- `POST /api/sessions/:id/members` and `PATCH /api/sessions/:id/members/:name`
- `GET /api/sessions/:id/posts` (strictly read-only; supports `since`, `limit`, `channel`, `seqs`, `forAgent`, `unreadOnly`, `mentionsOnly`, `kind`, `taskId`) and `POST /api/sessions/:id/posts`
- `GET /api/sessions/:id/channels` and `POST /api/sessions/:id/channels`
- `GET /api/sessions/:id/tasks` (read-only; supports `status`, `assignee`, `reviewer`, `member`, `workstream`, `readyOnly`; returns `postCountsById`) and `POST /api/sessions/:id/tasks` (single card or `items` batch)
- `GET /api/sessions/:id/tasks/:taskId` (returns linked `posts`, deduped `artifacts`, and task-scoped `activeBlockers`), `PATCH /api/sessions/:id/tasks/:taskId`, and `DELETE /api/sessions/:id/tasks/:taskId`
- `GET /api/events` with optional `sessionId` query parameter. Emits `snapshot`, `session_updated`, `member_updated`, `post_created`, `channel_updated`, and `task_updated`.

## Localhost security model

- The Pack Hub binds strictly to `127.0.0.1` and checks `Host` against `127.0.0.1:<port>` and `localhost:<port>` to block DNS rebinding.
- Requests to `/api/*` that send an `Origin` header must match the local hub origin. The server never sets wildcard CORS headers.
- All responses (including static assets `/index.html`, `/styles.css`, `/app.js`, `/wolves.js`, `/graph.js`, and `/kanban.js`) send `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a strict `Content-Security-Policy`. API responses send `Cache-Control: no-store`.
- `POST` and `PATCH` routes require `application/json`, cap bodies at 256 KB, and validate payloads with strict Zod schemas that reject unknown fields. `GET` routes perform no state mutations.
- `sessionId` values match `^[a-z0-9][a-z0-9_-]{0,63}$` and resolve inside the sessions directory. `threadLink` values allow only `t3-thread://v2/<envId>/<threadId>` and `t3code://threads/<envId>/<threadId>` URLs.
- The Pack Board UI is read-only across all UI modules (`index.html`, `app.js`, `wolves.js`, `graph.js`, `kanban.js`) and builds every dynamic DOM and SVG node with `createElement`/`createElementNS` with zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or inline style mutations.

## License

[MIT](LICENSE)
