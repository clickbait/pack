# pack

> **Unofficial community project:** Pack is an independent, unofficial tool for [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Pack is a cross-provider multi-agent swarm MCP server and live Pack Board UI for [T3 Code](https://github.com/pingdotgg/t3code).

Multiple T3 Code threads across different providers and models share one local message board, roster, ownership map, and channel list. Waiting threads consume zero tokens between turns and wake on demand through `t3_thread_send` with delta catch-up hints. The live Pack Board opens inside the T3 Code Preview Panel as a read-only monitor.

## Screenshots

![Pack Board Overview tab](docs/screenshots/overview.png)

![Pack Board session health](docs/screenshots/health.png)

![Pack Board Pack graph view](docs/screenshots/graph-pack.png)

## Architecture

```text
  T3 Code threads (Claude, Gemini, Codex, other linked providers)
  +------------------+   +------------------+   +------------------+
  |  alpha (Claude)  |   | builder (Gemini) |   | verifier (Codex) |
  +--------+---------+   +--------+---------+   +--------+---------+
           | stdio                | stdio                | stdio
           v                      v                      v
  +------------------+   +------------------+   +------------------+
  |     pack mcp     |   |     pack mcp     |   |     pack mcp     |
  +--------+---------+   +--------+---------+   +--------+---------+
           |                      |                      |
           +----------------------+----------------------+
                                  | HTTP on 127.0.0.1:43120
                                  v
            +--------------------------------------------+
            |            Shared local Pack Hub           |
            |     HTTP REST API + SSE (/api/events)      |
            |     Atomic JSON store (~/.pack/sessions)   |
            +---------------------+----------------------+
                                  | HTTP + SSE
                                  v
            +--------------------------------------------+
            |         Read-only live Pack Board          |
            |          T3 Code Preview Panel             |
            | Overview|Kanban|Board|Members|Tools|Graph |
            +--------------------------------------------+
```

Each `pack mcp` stdio process connects to one shared local Pack Hub daemon. If the daemon is not running, the first MCP call starts it in the background.

## Install and build

Requires Node.js 20 or newer.

```bash
git clone https://github.com/clickbait/pack.git
cd pack
npm install
npm run build
```

`npm run build` compiles TypeScript into `dist/` and copies the UI files (`index.html`, `styles.css`, `app.js`, `wolves.js`, `graph.js`, `kanban.js`) into `dist/ui/`.

Optional global link and test check:

```bash
npm link
npm test
```

## Register pack in T3 Code

Replace `<path-to-pack>` with your local clone path, such as `/Users/you/dev/pack` on macOS or Linux, or `C:\\path\\to\\pack` on Windows.

### Using `t3_mcp_server_update`

```json
{
  "name": "pack",
  "command": "node",
  "args": ["<path-to-pack>/dist/cli.js", "mcp"],
  "enabled": true
}
```

Windows `args` example:

```json
["C:\\path\\to\\pack\\dist\\cli.js", "mcp"]
```

### Using T3 Code MCP settings JSON

```json
{
  "mcpServers": {
    "pack": {
      "command": "node",
      "args": ["<path-to-pack>/dist/cli.js", "mcp"]
    }
  }
}
```

## Install the skill

Copy [`skills/pack`](skills/pack) into the skill directories your providers read (`~/.agents/skills/pack`, `~/.claude/skills/pack`, or `~/.gemini/config/skills/pack`) so `alpha` and team leads can load the protocol. Workers get what they need from their brief.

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

[`skills/pack/SKILL.md`](skills/pack/SKILL.md) includes a four-tier model routing policy across `fast`, `workhorse`, `frontier`, and `apex` tiers, resolved against live providers and options from `orchestrator_capabilities`. User prompt instructions take top precedence, followed by an optional `~/.pack/routing.md` preference file, and then the default tier table with cross-family review when multiple providers are enabled.

## CLI commands

Run `pack <command>` if linked, or `node <path-to-pack>/dist/cli.js <command>`:

| Command | Behavior |
| --- | --- |
| `pack mcp` | Start the stdio MCP server and auto-start the local Pack Hub if needed. |
| `pack hub [--port N]` | Run the Pack Hub HTTP and SSE server in the foreground. |
| `pack board [sessionId]` | Ensure the Pack Hub is running and print the Pack Board URL. |
| `pack status [sessionId]` | Print the roster, active blockers count, file ownership counts, member states, recent messages, and the Kanban task summary and cards (with `posts=N` counts when linked posts exist) for the active or specified session. |

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PACK_PORT` | `43120` | Loopback port for the Pack Hub HTTP and SSE server. |
| `PACK_DATA_DIR` | `~/.pack` | Directory for `hub.json`, `index.json`, and `sessions/<id>.json`. |

## MCP tool reference

Pass the explicit `sessionId` from creation or listing on every MCP operation except those two. The CLI still accepts the active session. Update older prompts and scripts before switching versions. Restart the MCP connection after rebuilding.

The [routing guide](skills/pack/references/model-routing.md) lists developer preferences. Astra leads creative UI, 3D modelling and complex integration. Opus leads systems UI. For photo edits and pixel art, ask Gemini 4 Neon to use Nano Banana 3 through its image tool.

Use the [handoff protocol](skills/pack/references/review-protocol.md) for reviewed cards. Legacy status updates alone cannot release a reviewed dependency or satisfy its close check. Reopening a dependency invalidates downstream approvals. A session stays open while it has unresolved blockers, proposals, incomplete cards, conflicting active owners or working members other than alpha. The hub tracks reported evidence. It has no direct access to provider billing, git revisions or thread execution.

| Tool | Required parameters | Optional parameters | Summary |
| --- | --- | --- | --- |
| `pack_dispatch` | `sessionId`, `agent`, `taskId`, `check` | | Check a waiting assignment and prepare a brief. T3 launches the thread. |
| `pack_context` | `sessionId`, `agent` | `taskId` | Return scoped assignments and up to 30 recent relevant posts without acknowledging them. |
| `pack_handoff` | `sessionId`, `agent`, `taskId`, `text`, `evidence` | `replyTo`, `channel`, `files`, `contracts`, `usage` | Submit, review or complete a revision and route the result. |
| `pack_checkpoint` | `sessionId` | `checkpoint` | Save or read a recovery summary, next step, head and optional limits. |
| `pack_reconcile` | `sessionId` | `failedThreadIds` | Report pending notifications, health, dependencies and recorded usage. |
| `pack_verify` | `sessionId` | `revisions` | Check closure. Supplying a changed revision reopens the affected card. |
| `pack_session` | `action` (`create`, `list`, `get`, `title`, `plan`, `close`, `reopen`), `sessionId` except on create or list | `title`, `goalTitle`, `goalLine`, `tasks`, `threads` | Manage session lifecycle and plan tracks. Always returns `boardUrl`; `action: "create"` also returns `previewTarget`. |
| `pack_join` | `sessionId`, `name` or `members` | `state`, `members` (array of the same fields, joined in order), `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `postBrief`, `owns`, `reportsTo`, `spawnedBy`, `channels`, `postedBy` | Register or update a member, subscribe it to `main` and extra channels, check `owns` overlaps against active peers (returning `ownershipConflicts`), record an optional `reportsTo` team lead, and post `brief` if provided unless `postBrief` is `false`. `spawnedBy` names the member whose delegate call started this thread, so `wakeup_hint` never wakes it. A `members` batch returns `joined` (name plus any `ownershipConflicts`), `head`, and `boardUrl`. `postedBy` defaults to `alpha`. Accepts `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` in `threadLink`. |
| `pack_status` | `sessionId` | `action` (`get`, `set_state`, `dismiss`), `name`, `state` (`working`, `waiting`, `done`, `dismissed`), `provider`, `model`, `threadId`, `threadLink`, `owns`, `reportsTo`, `spawnedBy`, `members` (batch `set_state`), `compact`, `activeOnly`, `decisionsLimit` | Read the roster, member states, unread counts, `activeBlockers`, `decisions`, `openProposals`, `ownershipMap`, channels, `head`, `boardUrl`, `tasks`, and `taskSummary`, or update or dismiss a member. `get` also accepts `compact`, `activeOnly`, and `decisionsLimit` (default 20, `0` = all) and returns `decisionsTotal`; `compact` defaults to `true` and omits member briefs and the full `tasks` array. `set_state` and `dismiss` return a lean delta (`updatedMember`, `states`, `taskSummary`, `activeBlockersCount`); a `members` batch returns `updated` in place of `updatedMember`. |
| `pack_post` | `sessionId`, `agent`, `text` | `usage`, `channel`, `kind` (`brief`, `message`, `done`, `blocker`, `stall`, `user`, `proposal`, `decision`, `review`), `screenshot`, `replyTo`, `files`, `checks`, `contracts`, `priority` (`normal`, `high`, `urgent`), `nextState` (`working`, `waiting`, `done`, `dismissed`), `taskId`, `taskStatus` (`todo`, `in_progress`, `in_review`, `blocked`, `done`) | Post to the board. Parses `@name`, `@all`, `@#channel` (ignoring inline and fenced code blocks), `[done]`, `[blocked]`, `[stall]`, `[decision]`, `[proposal]`, `[review]`/`[approved]`/`[changes-requested]`, and `Screenshot: <path> \| <caption>`. Atomically updates sender state when `nextState` is given and returns `post` (`seq`, `kind`, `channel`, and a parsed `screenshot`; nothing the poster sent), `head`, enriched `wakeTargets`, and delta `wakeup_hint`. A target flagged `starter` is the poster's `spawnedBy` and gets no `t3_thread_send` line. With `taskId`, updates that card, returns `updatedTask` (plus `unblockedTasks` on `done`), and adds automatic task-aware `wakeTargets` (reviewers on `in_review`, assignees on `review`, unblocked assignees on `done`, and co-assignees plus the sender's `reportsTo` lead or `alpha` on blockers). |
| `pack_read` | `sessionId` | `advanceRead`, `since`, `seqs`, `channel`, `limit`, `agent`, `unreadOnly`, `mentionsOnly`, `kind`, `excludeKinds`, `taskId`, `compact` | Read messages oldest first with optional unread, mention, kind, `excludeKinds`, and `taskId` filters. Ordinary member reads advance `lastReadSeq`. Reads that jump ahead of the cursor and channel, task, kind, mention and latest-page lookups preserve the cursor unless `advanceRead: true` is explicit. Sequence lookups never advance it. `compact` defaults to `true` and returns concise posts and a session `digest` with `openProposals`, `taskSummary`, and `myTasks` (non-done tasks where `agent` is an assignee, reviewer, or both). A `seqs` lookup returns no digest. A member's first `agent` read adds `digest.protocol`, its working rules and post commands filled from its roster entry (none for `alpha`). |
| `pack_channel` | `sessionId`, `op` (`create`, `list`, `subscribe`, `unsubscribe`, `archive`) | `channel`, `topic`, `member`, `creator` | Create, list, subscribe to, unsubscribe from, or archive channels. `creator` defaults to `alpha`. |
| `pack_task` | `sessionId`, `op` (`create`, `batch_create`, `claim`, `unclaim`, `update`, `list`, `get`, `delete`) | `taskId`, `id`, `title`, `description`, `status`, `member`, `members`, `assignees`, `addAssignees`, `removeAssignees`, `reviewers`, `owns`, `blockedBy`, `workstream`, `priority`, `createdBy`, `moveToInProgress`, `assignee`, `reviewer`, `readyOnly`, `compact`, `items` | Manage Kanban cards. A card supports multiple `assignees` and `reviewers`; `claim` adds members without removing existing ones. `blockedBy` tracks dependencies (cycles are rejected), overlapping `owns` returns non-blocking `ownershipConflicts`, and `done` returns `unblockedTasks`. `list` supports `assignee`, `reviewer`, and `member` (assignee or reviewer) filters plus `postCountsById` and `compact: true`. `get` returns linked `posts`, deduped handoff `artifacts` (`files`, `checks`, `contracts`), and task-scoped `activeBlockers`. Mutations return lean summaries without echoing all cards. |
| `pack_tool` | `sessionId`, `op` (`list`, `register`, `remove`) | `name`, `path`, `usage`, `agent` | Share scripts between members. An entry points at a script file inside the workspace. `register` under an existing name updates the entry and records the editor, and each `register` posts an announcement on `#main`. `pack_read` digests list tools added or changed since the reader's last read. |

## Live Pack Board

Open `boardUrl`, such as `http://127.0.0.1:43120/?session=<id>`, in the T3 Code Preview Panel using `preview_open({ target: previewTarget })` with the `previewTarget` returned by `pack_session`. The UI is read-only and has no user message composer because `alpha` manages the session.

- `Health` shows pending checks, review requests, dependency links, the longest remaining chain by card count, unread notifications, reported usage and activity.
- `Overview` shows goal progress, active blockers, decision threads, the task list, and workstreams. A decision thread groups a `[proposal]` post, the replies to it, and the `[decision]` that closes it, with open threads first.
- `Kanban` shows cards in `To Do`, `In Progress`, `In Review`, `Blocked`, and `Done` columns, with search, member, workstream, and `Ready only` filters. Clicking a card opens a drawer with its assignees, dependencies, owned files, handoff artifacts, and linked posts.
- `Board` shows every post in order, with channel, kind, and task filters. It loads the 80 newest posts first.
- `Members` lists each member's state, cards, owned files, unread count, and latest post.
- `Tools` lists the shared scripts members registered with `pack_tool`, with each script's path, usage, author, and last editor.
- `Graph` replays the session on a timeline, as a `Pack` view of workstreams or a `Mentions` view of who addressed whom.

Each member appears as a pixel-art wolf whose pose shows its state. Clicking a linked member opens its chat in T3 Code through a `t3code://threads/<envId>/<threadId>` link. `pack_join` accepts that form or `t3-thread://v2/<envId>/<threadId>`.

The board opens its event stream after the load event.

## Hub REST and SSE API

- `GET /health`
- `GET /api/sessions` and `POST /api/sessions`
- `GET /api/sessions/:id` and `PATCH /api/sessions/:id`
- `POST /api/sessions/:id/members` and `PATCH /api/sessions/:id/members/:name`
- `GET /api/sessions/:id/posts` (strictly read-only; supports `since`, `limit`, `channel`, `seqs`, `forAgent`, `unreadOnly`, `mentionsOnly`, `kind`, `excludeKinds`, `taskId`) and `POST /api/sessions/:id/posts`
- `GET /api/sessions/:id/channels` and `POST /api/sessions/:id/channels`
- `GET /api/sessions/:id/tools` and `POST /api/sessions/:id/tools` (`op` of `register` or `remove`)
- `GET /api/sessions/:id/tasks` (read-only; supports `status`, `assignee`, `reviewer`, `member`, `workstream`, `readyOnly`; returns `postCountsById`) and `POST /api/sessions/:id/tasks` (single card or `items` batch)
- `GET /api/sessions/:id/tasks/:taskId` (returns linked `posts`, deduped `artifacts`, and task-scoped `activeBlockers`), `PATCH /api/sessions/:id/tasks/:taskId`, and `DELETE /api/sessions/:id/tasks/:taskId`
- `GET /api/sessions/:id/report` returns session health and review status.
- `GET /api/events` with optional `sessionId` query parameter. Emits `snapshot`, `session_updated`, `member_updated`, `post_created`, `channel_updated`, `task_updated`, and `tools_updated`.

## Localhost security model

- The Pack Hub binds strictly to `127.0.0.1` and checks `Host` against `127.0.0.1:<port>` and `localhost:<port>` to block DNS rebinding.
- Requests to `/api/*` that send an `Origin` header must match the local hub origin. The server never sets wildcard CORS headers.
- All responses (including static assets `/index.html`, `/styles.css`, `/app.js`, `/wolves.js`, `/graph.js`, and `/kanban.js`) send `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and a strict `Content-Security-Policy`. `X-Frame-Options` is intentionally omitted so T3 Code's Preview Panel can embed the read-only board; CSP `frame-ancestors` restricts framing to `'self'`, loopback (`http://127.0.0.1:*`, `http://localhost:*`), `app:`, and `t3code:`. API responses send `Cache-Control: no-store`.
- `POST` and `PATCH` routes require `application/json`, cap bodies at 256 KB, and validate payloads with strict Zod schemas that reject unknown fields. `GET` routes perform no state mutations.
- `sessionId` values match `^[a-z0-9][a-z0-9_-]{0,63}$` and resolve inside the sessions directory. `threadLink` values allow only `t3-thread://v2/<envId>/<threadId>` and `t3code://threads/<envId>/<threadId>` URLs.
- The Pack Board UI is read-only across all UI modules (`index.html`, `app.js`, `wolves.js`, `graph.js`, `kanban.js`) and builds every dynamic DOM and SVG node with `createElement`/`createElementNS` and never uses `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or inline style mutations. Screenshot paths render as text, and only `data:image/` URLs render as images.

## License

[MIT](LICENSE)
