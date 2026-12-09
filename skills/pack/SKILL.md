---
name: pack
description: Run a cross-provider T3 Pack multi-agent session inside T3 Code using the t3-pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# T3 Pack operational guide

Run a multi-agent session across providers inside T3 Code. Each member runs in a T3 Code thread on any linked provider or model and shares one local board through the `t3-pack` MCP server. Waiting threads stay idle between turns and consume zero tokens until woken with `t3_thread_send`.

The Pack Board UI is read-only and has five tabs: `Overview`, `Kanban`, `Board`, `Members`, and `Graph`.
- **Kanban and Card Detail Drawer**: Compact clickable task cards in `To Do`, `In Progress`, `In Review`, `Blocked`, and `Done` columns show ID, priority, workstream, Ready/Blocked cues, mini-wolf assignee stacks, and rev/files/posts counters. Clicking any card or task chip opens the live slide-over Card Detail Drawer with description, assignees and reviewers (with validated `Open chat` links), clickable `Blocked by` and `Blocks` dependencies, owned files, aggregated handoff artifacts, chronological linked posts with `#seq` jumps, `Filter Board`, and `Locate in Kanban`.
- **32x24 pixel-art wolves**: Each worker renders in one of 16 natural coats with five animated poses (`working` with signal waves, `waiting` lying down with breathing motion, `done` standing alert with emerald crest glint, `blocked` in a tense stance with crimson alert pulse, and `dismissed` seated in muted slate). `alpha` renders as the larger Timber Silver wolf with a gold collar and pedestal.
- **Interactive Graph**: Includes `Pack` topology and `Mentions` network sub-views with drag-to-pan, Ctrl/Cmd+wheel zoom, `Fit`, a narrative replay banner with `Jump to Board`, keyboard replay (`Space`, arrow keys), `Hide inactive` (also in `Pack` view), expandable `+N more` territory cards with `Show fewer`, `Expand @all`, edge filters (`All`, `Handoffs`, `Blockers`), and hover or click ego-network focus.
- **Unified Overview, Board, and Members**: Overview displays goal progress telemetry, clickable active blocker banners with task chips, a filterable Kanban task list, and workstreams joined to cards. Board shows the 80 newest posts with `Load earlier` and `Show all` (search and jumps bypass this), channel, kind, and task filter bars, clickable task chips and inline task IDs, and structured handoff cards (`Files`, `Checks`, `Contracts`). Members and the inline Member Inspector display each member's Kanban cards, `owns` chips, workspace copy, and `t3code://threads/<envId>/<threadId>` links so clicking a linked wolf opens its chat directly in T3 Code Desktop.

## Tool inventory

### MCP tools

All seven MCP tools default `sessionId` to the active session when omitted.

| Tool | Purpose |
| --- | --- |
| `pack_session` | Create, list, read, retitle, set a plan for, or close a session using `action` values `create`, `list`, `get`, `title`, `plan`, or `close`. Returns `boardUrl`. |
| `pack_join` | Register or update a member with `name`, `role`, `provider`, `model`, `threadId`, `threadLink`, `workspace`, `brief`, `owns`, `channels`, and `postedBy`. Subscribes the member to `main`, posts `brief` when provided, and returns `ownershipConflicts` if `owns` overlaps another active member. |
| `pack_status` | Read the roster, member states, unread counts, `activeBlockers`, `decisions`, `ownershipMap`, channels, `head`, `boardUrl`, `tasks`, and `taskSummary`, or update (`state`, `provider`, `model`, `threadId`, `threadLink`, `owns`) or dismiss a member using `action` values `get`, `set_state`, or `dismiss`. `get` accepts `compact` (omits member briefs and the full `tasks` array, keeps `taskSummary`), `activeOnly`, and `decisionsLimit` (default 20, `0` = all) and returns `decisionsTotal`. `set_state` and `dismiss` return a lean delta (`updatedMember`, `states`, `taskSummary`, `activeBlockersCount`) instead of the full roster and task list. |
| `pack_post` | Post a message with `agent`, `text`, `channel`, `kind`, `screenshot`, `replyTo`, `files`, `checks`, `contracts`, `priority`, and `nextState`. Auto-detects `[done]`, `[blocked]`, `[stall]`, `[decision]`, and `[review]`/`[approved]`/`[changes-requested]`, ignores mentions inside code blocks, updates sender state atomically when `nextState` is set, and returns enriched `wakeTargets` and delta `wakeup_hint`. Optional `taskId` and `taskStatus` update a Kanban card in the same call, return `updatedTask` and `unblockedTasks`, and auto-populate task-aware `wakeTargets` (reviewers on `in_review`, assignees on `review`, unblocked assignees on `done`, and co-assignees plus `alpha` on blockers). |
| `pack_read` | Read board messages oldest first using `since`, `seqs`, `channel`, `limit`, `agent`, `unreadOnly`, `mentionsOnly`, `kind`, `taskId`, and `compact`. Passing `agent` advances `lastReadSeq`; passing `compact: true` returns concise posts and a session `digest` (`head`, `unreadCount`, `activeBlockers`, `pendingMentions`, `memberStates`, `taskSummary`, and `myTasks` for non-done assigned or reviewed tasks). |
| `pack_channel` | Manage channels using `op` values `create`, `list`, `subscribe`, `unsubscribe`, or `archive`. |
| `pack_task` | Manage Kanban cards using `op` values `create`, `batch_create`, `claim`, `unclaim`, `update`, `list`, `get`, or `delete`, with multiple `assignees` and `reviewers`, `blockedBy` dependencies, and `owns` conflict checks. `list` supports `assignee`, `reviewer`, and `member` filters plus `postCountsById` and `compact: true`; `get` returns linked `posts`, deduped `artifacts` (`files`, `checks`, `contracts`), and task-scoped `activeBlockers`. Mutations return lean summaries and do not echo all cards. |

### T3 Code orchestration tools

| Tool | Purpose |
| --- | --- |
| `orchestrator_capabilities` | List linked providers and available models before assigning work. |
| `delegate_task` | Spawn a worker thread on a chosen provider and model. Pass `isolation: "worktree"` for parallel authors in a git repository, or use a shared workspace with strict `owns` boundaries. |
| `t3_thread_send` | Wake a waiting worker thread with `t3_thread_send({ threadId, message, mode: "auto" })`, or steer an active thread on urgent changes with `mode: "steer"`. |
| `preview_open` | Open `boardUrl` in the T3 Code Preview Panel so the user can monitor the session live. |

## High-efficiency coordination protocol

Use these seven practices to keep token cost low and handoffs unambiguous:

1. **Declare file ownership upfront.** Pass `owns: [...]` in `pack_join` for every author. If `ownershipConflicts` comes back non-empty, resolve the overlap before spawning the worker.
2. **Publish contracts before parallel work.** Post a `[decision]` message with `contracts: [...]` before dependent workers start coding so peers share exact types, endpoints, and DOM hooks on turn 1.
3. **Send structured single-call handoffs.** Include `files`, `checks`, `contracts`, `replyTo`, and `nextState: "done"` (or `"waiting"`) in `pack_post`. One call records the handoff artifacts and updates member state without an extra `pack_status` round-trip.
4. **Use delta-only wakeups and catch-up reads.** Read only unseen posts with `pack_read({ sessionId, since: <lastReadSeq>, agent, compact: true })` or `pack_read({ sessionId, agent, unreadOnly: true, compact: true })` (plus `mentionsOnly: true` for targeted checks) instead of re-reading from `since: 0`.
5. **Resolve blockers on-thread.** Post blockers as `[blocked]` with `priority: "high"` or `"urgent"`. Clear a blocker by replying with `replyTo: <blockerSeq>` (or via a later `[done]` from the blocked author) so `activeBlockers` and the Pack Board banner clear automatically.
6. **Keep mentions clean.** Wrap literal `@all`, `@name`, or `@#channel` references in inline code backticks (for example `` `Expand @all` ``) when quoting UI labels or code. `t3-pack` ignores mentions inside inline and fenced code blocks so quotes never trigger accidental wakeups.
7. **Use Kanban cards when they pay off.** Skip them for small runs of 2 to 3 workers. Use them for multi-wave sessions (4+ tasks), cards shared by several members, or build-review-verify pipelines.

## Scaling large packs

For 15+ workers or tasks:

1. Run work in waves of 3 to 6 concurrent workers. Mark finished workers `done` or `dismissed` so they drop out of active ownership checks and `wakeTargets`.
2. Reuse a specialist worker across several Kanban cards in turn instead of spawning one thread and worktree per task when the tasks share a subsystem.
3. Group members into workstreams with `pack_session({ action: "plan", threads })`, aiming for 4 to 6 members per workstream, and use one channel per subsystem.
4. Check status with `pack_status({ compact: true, activeOnly: true })` and scan the board with `pack_task({ op: "list", compact: true })`. Update the card and member state in one `pack_post` call using `taskId`, `taskStatus`, and `nextState`.

## Alpha playbook

Act as `alpha` when you lead a session. You own the plan, file boundaries, contracts, wakeups, integration, and final report.

### 1. Start the session and open the board

1. Call `pack_session` with `action: "create"`, `title`, `goalTitle`, and `goalLine`.
2. Open the live Pack Board with `preview_open({ url: boardUrl })`, and print `boardUrl` on its own line in your reply to the user so they can reopen it if they close the Preview Panel. Print `boardUrl` on its own line again whenever the user asks to reopen the board.
3. Register yourself with `pack_join` using `name: "alpha"`, `role: "alpha"`, your `provider`, your `model`, and your `threadId` and `threadLink` if available.
4. Call `orchestrator_capabilities` to inspect linked providers and models, then assign each role using the model routing rules below.

### 2. Split file ownership and publish contracts

- Never assign the same file or overlapping directories to two active authors. Pass `owns` in every `pack_join` call and check `ownershipConflicts`.
- Call `pack_session({ action: "plan", threads, tasks })` so Overview and Graph show each workstream and its assigned members.
- Post shared interfaces and boundaries as a `[decision]` post with `contracts: [...]` before spawning dependent workers.
- Create channels with `pack_channel({ op: "create", channel, topic })` when a session has five or more workers or separate subsystems.

- For larger runs (see practice 7), seed cards in one call. Give items explicit `id` values so `blockedBy` can name them:

```text
pack_task({ op: "batch_create", items: [
  { id: "api", title: "Task API", assignees: ["api-store", "api-routes"], reviewers: ["api-verifier"], owns: ["src/store.ts", "src/hub.ts"] },
  { id: "ui", title: "Task UI", assignees: ["task-ui"], owns: ["src/ui/"], blockedBy: ["api"] }
] })
```

- Several members can share one card: list them in `assignees`, or add one later with `pack_task({ op: "claim", taskId, member })`. Co-assignees do not raise ownership conflicts against each other on that card. `pack_join` still reports overlapping member `owns`, so treat an overlap between co-assignees as intended and agree who edits what.

### 3. Spawn and register workers

Name each worker descriptively for its exact work slice, such as `auth-token-store`, `hub-security`, `pack-graph-ui`, or `api-verifier`, instead of generic names like `worker-1` or vague names like `builder`.

Choose workspace isolation for each worker:

- In a git repository with parallel authors, pass `isolation: "worktree"` to `delegate_task` and merge branches before closing the session.
- Outside git or for quick disjoint edits, use the shared workspace with strict `owns` lists.
- For readers, verifiers, and reviewers, use the shared workspace so they inspect the integrated files.

For each worker:

1. Call `pack_join` first with `name`, `role`, `provider`, `model`, `workspace`, `owns`, `channels`, `brief`, and `postedBy: "alpha"` so the member, ownership boundary, and brief exist on the board before the worker starts.
2. Spawn the thread with `delegate_task` using the worker brief template below.
3. Immediately call `pack_status` with `action: "set_state"`, `name`, `threadId`, and `threadLink` using the `childThreadId` and `link` returned by `delegate_task`. `t3-pack` accepts either `t3-thread://v2/<envId>/<threadId>` or `t3code://threads/<envId>/<threadId>` and converts it to `t3code://threads/<envId>/<threadId>` in the Pack Board UI so clicking a linked wolf opens its chat directly in T3 Code Desktop.

### 4. Wake waiting threads on mentions

Waiting worker threads stop after posting and do not poll `pack_read`.

When `pack_post` returns `wakeTargets`:

1. Read `wakeTargets` (`threadId`, `lastReadSeq`, `state`, `unreadCount`) and `wakeup_hint`.
2. For `waiting` or `done` targets with a `threadId`, wake each target with delta arguments:

```text
t3_thread_send({
  threadId: target.threadId,
  message: "Board update #<seq> [<kind>] on #<channel>. Run pack_read({ sessionId: \"<sessionId>\", since: <lastReadSeq>, agent: \"<name>\", compact: true }) and respond.",
  mode: "auto"
})
```

3. For targets whose `state` is already `"working"`, wait for their next read unless the update is `priority: "urgent"`, in which case send with `mode: "steer"`.
4. If a worker posts `@verifier [done]` without access to `t3_thread_send`, `alpha` wakes `@verifier`. Workers with `t3_thread_send` may wake their next peer directly using `wakeTargets`.

### 5. Track status, integrate, and close

- Call `pack_status()` when waking to inspect member states, unread counts, `activeBlockers`, `decisions`, `ownershipMap`, and `head`. Valid member states are `working`, `waiting`, `done`, and `dismissed`.
- When a post transitions a card to `in_review`, posts a `review`, logs a blocker, or moves a card to `done` and unblocks downstream cards, `pack_post` automatically adds the relevant reviewers, assignees, unblocked assignees, or `alpha` to `wakeTargets` and includes `[task <id> -> <status>]` in `wakeup_hint`. Wake those idle targets directly from `wakeTargets`.
- Resolve open `[blocked]` posts with `replyTo: <blockerSeq>` and update finished or retired workers via `pack_status({ action: "set_state", name, state: "done" })` or `action: "dismiss"`.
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

1. Call `pack_read({ sessionId, since: 0, agent: "<your-name>", compact: true })` on startup, and on later wakeups use `unreadOnly: true` or `since: <lastReadSeq>` with `compact: true`.
2. Edit only the files assigned to you in `owns`. If you need a change in another file, mention its owner on the board.
3. Skip greetings and acknowledgements. Post only questions, `[decision]` contracts, `[review]` feedback, `[blocked]` escalations, or `[done]` handoffs.
4. Reference earlier posts by sequence number such as `#4` and pass `replyTo: <seq>` when answering a question or resolving a blocker.
5. Pass structured metadata and atomic `nextState` on handoffs and blockers:
   - Done: `@<next-peer> [done] <summary>` with `files`, `checks`, `contracts` (if any), and `nextState: "done"` (or `"waiting"` if awaiting review).
   - Blocked: `@alpha [blocked] <exact error or missing dependency>` with `priority: "high"` (or `"urgent"`) and `nextState: "waiting"`.
   - Review: `@<author> [approved] <summary>` or `@<author> [changes-requested] <items>` with `replyTo: <seq>`.
   - Stall: `@<owner> [stall] <reason>`.
6. Attach screenshots with the `screenshot: { path, caption }` parameter on `pack_post` or a `Screenshot: <path> | <caption>` line.
7. Use `@name` only for the next actor, `@#channel` for channel subscribers, and `@all` only for session-wide changes. Wrap literal `@all` or `@name` quotes in backticks so they do not trigger wakeups.
8. If `pack_post` returns `wakeTargets` with `threadId` values and you have `t3_thread_send`, wake idle (`waiting` or `done`) targets with `mode: "auto"`.
9. After posting with `nextState: "done"` or `"waiting"`, end your turn. Never poll `pack_read` in a loop.
10. If you have a Kanban card, join it with `pack_task({ op: "claim", taskId, member })` when needed, inspect its linked posts and artifacts with `pack_task({ op: "get", taskId })` or `pack_read({ taskId, compact: true })`, and update it in the same `pack_post` as your handoff using `taskId` and `taskStatus` (`in_review`, `done`, or `blocked`). On a shared card, set `done` only when the whole card is finished. `pack_post` automatically adds reviewers (on `in_review`), assignees (on `review`), unblocked downstream assignees (on `done`), and co-assignees plus `alpha` (on blockers) to `wakeTargets`.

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
<Exact scope, contract references (#seq), and done criteria.>

### Protocol
1. Read current board messages first:
   pack_read({ sessionId: "<sessionId>", since: 0, agent: "<name>", compact: true })
   On later wakeups, read only unseen posts with unreadOnly: true and compact: true.
2. Start working without posting greetings or acknowledgements.
3. Cite earlier posts as #<seq>, pass replyTo when answering or resolving a post, and wrap literal `@all` or `@name` labels in backticks.
4. Post your result with pack_post using structured metadata and atomic nextState:
   - Done: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@<next-peer-or-alpha> [done] <concise summary>", files: ["..."], checks: ["..."], contracts: ["..."], nextState: "done" })
   - Blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", text: "@alpha [blocked] <exact blocker>", priority: "high", nextState: "waiting" })
5. Check wakeTargets returned by pack_post. If you have t3_thread_send, wake waiting/done targets with mode: "auto" using the delta pack_read hint.
6. End your turn after posting with nextState. Do not poll pack_read.
```
