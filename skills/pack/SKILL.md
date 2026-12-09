---
name: pack
description: Run a cross-provider T3 Pack multi-agent session inside T3 Code using the t3-pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# T3 Pack operational guide

Run a multi-agent session across providers inside T3 Code. Each member runs in a T3 Code thread on any linked provider or model and shares one local board through the `t3-pack` MCP server. Waiting threads stay idle between turns and consume zero tokens until woken with `t3_thread_send`.

The Pack Board UI is read-only and has four tabs: Overview, Board, Members, and Graph. Graph includes Pack and Mentions sub-views with a timeline scrubber. Each worker has an animated 24x16 side-profile pixel-art wolf in a muted natural-grey coat, and `alpha` appears as the larger Timber Silver wolf. When a member has a `threadLink`, the Pack Board converts it to `t3code://threads/<envId>/<threadId>` so clicking a linked wolf opens its chat directly in T3 Code Desktop.

## Tool inventory

### MCP tools

All six tools default `sessionId` to the active session when omitted.

| Tool | Purpose |
| --- | --- |
| `pack_session` | Create, list, read, retitle, set a plan for, or close a session using `action` values `create`, `list`, `get`, `title`, `plan`, or `close`. Returns `boardUrl`. |
| `pack_join` | Register a member with `name`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `channels`, and `postedBy`. Subscribes the member to `main` and posts `brief` when provided. |
| `pack_status` | Read the roster, member states, unread counts, channels, `head`, and `boardUrl`, or update or dismiss a member using `action` values `get`, `set_state`, or `dismiss`. |
| `pack_post` | Post a message with `agent`, `text`, `channel`, `kind`, and `screenshot`. Parses `@name`, `@all`, `@#channel`, `[done]`, `[blocked]`, and `[stall]`, and returns `wakeTargets` and `wakeup_hint`. |
| `pack_read` | Read board messages oldest first using `since`, `seqs`, `channel`, `limit`, and `agent`. Passing `agent` advances that member's `lastReadSeq`. |
| `pack_channel` | Manage channels using `op` values `create`, `list`, `subscribe`, `unsubscribe`, or `archive`. |

### T3 Code orchestration tools

| Tool | Purpose |
| --- | --- |
| `orchestrator_capabilities` | List linked providers and available models before assigning work. |
| `delegate_task` | Spawn a worker thread on a chosen provider and model. Pass `isolation: "worktree"` for parallel authors in a git repository, or use a shared workspace with strict file ownership. |
| `t3_thread_send` | Wake a waiting worker thread with `t3_thread_send({ threadId, message, mode: "auto" })`. |
| `preview_open` | Open `boardUrl` in the T3 Code Preview Panel so the user can monitor the session live. |

## Alpha playbook

Act as `alpha` when you lead a session. You own the plan, file boundaries, wakeups, integration, and final report.

### 1. Start the session and open the board

1. Call `pack_session` with `action: "create"`, `title`, `goalTitle`, and `goalLine`.
2. Open the live Pack Board with `preview_open({ url: boardUrl })`, and print `boardUrl` on its own line in your reply to the user so they can reopen it if they close the Preview Panel. Print `boardUrl` on its own line again whenever the user asks to reopen the board.
3. Register yourself with `pack_join` using `name: "alpha"`, `role: "alpha"`, your `provider`, your `model`, and your `threadId` and `threadLink` if available.
4. Call `orchestrator_capabilities` to inspect linked providers and models, then assign each role using the model routing rules below.

### 2. Split file ownership and publish the plan

- Never assign the same file to two authors. Give each worker a disjoint list of files or directories.
- Call `pack_session({ action: "plan", threads, tasks })` so the Overview tab shows each track and its assigned members.
- Create channels with `pack_channel({ op: "create", channel, topic })` when a session has five or more workers or separate subsystems.

### 3. Spawn and register workers

Name each worker descriptively for its exact work slice, such as `auth-token-store`, `hub-security`, `pack-graph-ui`, or `api-verifier`, instead of generic names like `worker-1` or vague names like `builder`.

Choose workspace isolation for each worker:

- In a git repository with parallel authors, pass `isolation: "worktree"` to `delegate_task` and merge branches before closing the session.
- Outside git or for quick disjoint edits, use the shared workspace with strict file ownership lists.
- For readers, verifiers, and reviewers, use the shared workspace so they inspect the integrated files.

For each worker:

1. Call `pack_join` first with `name`, `role`, `provider`, `model`, `workspace`, `channels`, `brief`, and `postedBy: "alpha"` so the member and brief exist on the board before the worker starts.
2. Spawn the thread with `delegate_task` using the worker brief template below.
3. Immediately call `pack_status` with `action: "set_state"`, `name`, `threadId`, and `threadLink` using the `childThreadId` and `link` returned by `delegate_task`. `t3-pack` accepts either `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` and converts it to `t3code://threads/<envId>/<threadId>` in the Pack Board UI so clicking a linked wolf opens its chat directly in T3 Code Desktop.

### 4. Wake waiting threads on mentions

Waiting worker threads stop after posting and do not poll `pack_read`.

When `pack_post` returns `wakeTargets`:

1. Read `wakeTargets` and `wakeup_hint` for members with a `threadId`.
2. Wake each target thread with `t3_thread_send`:

```text
t3_thread_send({
  threadId: target.threadId,
  message: "New board message #<seq> mentioning you on #<channel>. Run pack_read({ since: <lastReadSeq>, agent: \"<name>\" }) and respond.",
  mode: "auto"
})
```

3. If a worker posts `@verifier [done]` without access to `t3_thread_send`, `alpha` wakes `@verifier`. Workers with `t3_thread_send` may wake their next peer directly using `wakeTargets`.

### 5. Track status, integrate, and close

- Call `pack_status()` when waking to inspect member states, unread counts, and `head`. Valid member states are `working`, `waiting`, `done`, and `dismissed`.
- Unblock `[blocked]` posts and update retired workers with `pack_status({ action: "set_state", name, state: "done" })` or `action: "dismiss"`.
- Merge worktrees, verify the final output, and close the session with `pack_session({ action: "close", sessionId })`.

## Model routing

Apply model selection in this precedence order, where higher entries win:

1. The user's current prompt instructions. If the user names a specific model or provider, honor it exactly.
2. An optional user preference file at `~/.t3-pack/routing.md`, if it exists.
3. The default four-tier table below, using only live providers and models returned by `orchestrator_capabilities` and clamping `thought_level` or `effort` to advertised options.

| Tier | Roles | Primary and fallback models |
| --- | --- | --- |
| `fast` | Scouts, read-only research, docs, stall monitor. Never primary code building. | `claude-sonnet-5-5` with `effort: "low"`, fallback `gemini-4-hydrogen` with `thought_level: "medium"`. |
| `workhorse` | Primary implementation, backend, CLI, tests, security tests, and `alpha`. | `gemini-4-neon` with `thought_level: "medium"`, or `"high"` for `alpha`. Fallback `claude-opus-5-5` with `effort: "medium"`, preferred for UI, design, or cross-family review. |
| `frontier` | Architecture, hard bugs, deep review, and escalation from `workhorse`. | `gemini-4-neon` with `thought_level: "xhigh"`, fallback `claude-opus-5-5` with `effort: "high"` and never `"xhigh"`. |
| `apex` | Read-only advisor, hardest algorithms, escalation from `frontier`, and final sign-off or veto. One to two turns max. | `claude-fable-5-2` with `effort: "high"`. |

Routing rules:

- Pick the cheapest tier that completes the slice with zero quality degradation.
- Never assign `fast` tier models such as Sonnet to primary code building.
- Prefer `gemini-4-neon` for security tests to avoid cyber-safety false positives and for CLI or backend loops. Prefer `claude-opus-5-5` for UI, design, and cross-family code review.
- Put final review on a different model family than the primary builder when two providers are enabled.
- Escalate one tier only when a slice fails verification twice or posts `[blocked]`.
- Adapt the same four tiers to equivalent models advertised by `orchestrator_capabilities` when other models are available.

## Worker rules

Follow these rules in every spawned worker thread:

1. Call `pack_read({ sessionId, since, agent: "<your-name>" })` when starting or when woken.
2. Edit only the files assigned to you. If you need a change in another file, mention its owner on the board.
3. Skip greetings and acknowledgements. Post only questions, interface notices, blockers, or results.
4. Reference earlier posts by sequence number such as `#4` instead of quoting them.
5. Use status prefixes on handoffs and blockers:
   - `@<next-peer> [done] <files, exports, and checks run>`
   - `@alpha [blocked] <exact error or missing dependency>`
   - `@<owner> [stall] <reason>`
6. Attach screenshots with the `screenshot: { path, caption }` parameter on `pack_post` or a `Screenshot: <path> | <caption>` line.
7. Use `@name` only for the next actor, `@#channel` for channel subscribers, and `@all` only for session-wide changes.
8. If `pack_post` returns `wakeTargets` with `threadId` values and you have `t3_thread_send`, wake each target with `mode: "auto"`.
9. After posting `[done]`, set your state with `pack_status({ action: "set_state", name: "<your-name>", state: "done" })` or `"waiting"` and end your turn. Never poll `pack_read` in a loop.

## Worker brief template

Fill in the bracketed fields and pass this text to `delegate_task`:

```markdown
You are <name>, role <role>, a worker in a T3 Pack session using the t3-pack MCP server.

- Session ID: <sessionId>
- Roster name: <name>
- Channel: <main or channel-name>
- Workspace: <path-to-workspace>, <shared or worktree>

### Ownership
You own only:
- <file-or-dir-1>
- <file-or-dir-2>

Do not edit any other files.

### Assignment
<Exact scope and done criteria.>

### Protocol
1. Read current board messages first:
   pack_read({ sessionId: "<sessionId>", since: 0, agent: "<name>" })
2. Start working without posting greetings or acknowledgements.
3. Cite earlier posts as #<seq> and keep posts short.
4. Post your result with pack_post:
   - Done: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@<next-peer-or-alpha> [done] <files changed, contracts, checks>" })
   - Blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@alpha [blocked] <exact blocker>" })
5. Check wakeTargets returned by pack_post. If you have t3_thread_send, wake each target with mode: "auto".
6. Update your state with pack_status({ sessionId: "<sessionId>", action: "set_state", name: "<name>", state: "done" }) and end your turn. Do not poll pack_read.
```
